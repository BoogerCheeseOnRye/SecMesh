/* Entanglement fabric peer — one process per phone in the cluster.
 *
 * Runs the E91 (Ekert) simulator endpoint for every link that touches this peer:
 *   --entangle  TCP port where OTHER peers dial us (we act as responder 'B')
 *   --control   TCP port where the coordinator tells us to dial other peers ('A')
 *   --status    HTTP /e91 status for the Security Console streamdeck (default control+1)
 *   --name      node id shown in telemetry
 *
 * Usage:  node entangle-peer.mjs --entangle 7200 --control 7300 --status 7301 --name node-0
 *
 * The coordinator drives a full mesh: for each pair (i<j) it tells peer i to dial
 * peer j. Lower index plays initiator ('A', pair source), higher index responder
 * ('B', measurement station) — so every phone genuinely holds half the state and
 * does its own measurement, exactly the multiparty device layout claimed.
 */
import { createServer, connect as tcpConnect } from 'node:net';
import { createServer as httpServe } from 'node:http';
import { runLink } from './entangle-qkd.mjs';
import {
  loadIdentity, pinPeer, pinnedFp, shortFp,
  handshakeInitiator, handshakeResponder, capabilities,
  SUITE_ID, KEX_LABEL, IDENTITY_SCHEME,
} from './mesh-link.mjs';

const ARGS = process.argv.slice(2);
function arg(name, def){
  const i = ARGS.indexOf('--' + name);
  return i >= 0 && ARGS[i + 1] ? ARGS[i + 1] : def;
}
const P_ENT = +arg('entangle', 7200);
const P_CTL = +arg('control', P_ENT + 1000);
const P_STA = +arg('status', P_CTL + 1);
// /e91 is read-only telemetry and no longer carries key material; bind it to
// loopback by default. Use --status-host 0.0.0.0 only on a trusted LAN when the
// console runs on another machine.
const STATUS_HOST = arg('status-host', '127.0.0.1');
// The control channel hands the E91 link key back to the coordinator for the
// conference-key computation, so it also binds to loopback by default. Use
// --control-host 0.0.0.0 only for a trusted LAN coordinator without adb.
const CONTROL_HOST = arg('control-host', '127.0.0.1');
const NAME  = arg('name', 'node');
// ── sealed link layer (default ON) ──────────────────────────────────────────
// Every fabric link is an authenticated, encrypted channel with ONE fixed suite:
// hybrid Ed25519 + ML-DSA-87 + SLH-DSA-SHA2-256f identity (exchanged inside the
// sealed channel, responder-first, proof bound to role + both fingerprints) +
// X448 ⊕ ML-KEM-1024 ⊕ FrodoKEM-1344-SHAKE, SHAKE256 + HKDF-SHA3-512 combiner,
// AEAD frames with a strict counter. /e91 carries no key material and binds to
// 127.0.0.1 by default (--status-host overrides). There is no
// allow-pq / require-pq switch and no classical fallback: a runtime that lacks
// X448 or ML-KEM-1024 fails closed (SUITE_UNAVAILABLE). `--sealed 0` restores
// the legacy cleartext newline-JSON wire ONLY for compatibility debugging; the
// console reports which mode is live.
const SEALED = arg('sealed', '1') !== '0';
const LINK_DIR = arg('link-dir', process.env.SECMESH_LINK_DIR || '');
// --peer-key name=fp;name=fp  → out-of-band pins (skip TOFU for those names)
const EXPLICIT_PINS = (() => {
  const out = {};
  for (const pair of arg('peer-key', '').split(';')){
    const i = pair.indexOf('=');
    if (i > 0) out[pair.slice(0, i).trim()] = pair.slice(i + 1).trim();
  }
  return out;
})();

const identity = SEALED ? loadIdentity({ dir: LINK_DIR || undefined, name: NAME }) : null;
const caps = capabilities();

/* Resolve the expected fingerprint from the peer's clear name: explicit
 * --peer-key wins, otherwise the TOFU pin from known_links.json. Passed into
 * the handshake so a pinned initiator checks the responder BEFORE sending its
 * own link-id (responder-first reveal). */
function pinFor(peerName){
  if (!peerName) return undefined;
  return EXPLICIT_PINS[peerName] || pinnedFp({ dir: LINK_DIR || undefined, name: peerName });
}
/* After the handshake, record the first fingerprint (TOFU). A mismatch was
 * already rejected inside the handshake with PIN_MISMATCH. */
function enforcePin(peerName, peerFp){
  if (!peerName || !peerFp) return;
  const explicit = EXPLICIT_PINS[peerName];
  if (explicit){
    if (explicit !== peerFp) throw new Error(`PIN_MISMATCH ${peerName}: ${shortFp(peerFp)} != ${shortFp(explicit)}`);
    return;
  }
  pinPeer({ dir: LINK_DIR || undefined, name: peerName, fp: peerFp });
}
async function sealResponder(sock){
  const link = await handshakeResponder(sock, { identity, name: NAME, expectedFp: pinFor });
  await enforcePin(link.meta.peerName, link.meta.peerFp);
  return link;
}
async function sealInitiator(sock, expectedName){
  const link = await handshakeInitiator(sock, { identity, name: NAME, expectedName, expectedFp: pinFor });
  await enforcePin(link.meta.peerName, link.meta.peerFp);
  return link;
}

const links = new Map();          // id -> last E91 session (telemetry only)
const peers = new Map();          // id -> 'host:port' we dialed for this link
let upSince = Date.now();

function jsonFrame(buf){ return buf.join('') + '\n'; }
function makeSend(sock){ return msg => new Promise((res, rej) => sock.write(jsonFrame([JSON.stringify(msg)]), res)); }
function makeRecv(sock){
  let buf = '';
  return () => new Promise((res, rej) => {
    const flush = () => {
      const nl = buf.indexOf('\n');
      if (nl >= 0){ const line = buf.slice(0, nl); buf = buf.slice(nl + 1); res(JSON.parse(line)); return true; }
      return false;
    };
    if (flush()) return;
    sock.on('data', function h(chunk){
      buf += chunk.toString();
      if (flush()) sock.off('data', h);
    });
    sock.on('close', () => rej(new Error('closed')));
  });
}

// ── responder side: another peer dials us and we are 'B' ──────────────────
const entangleSrv = createServer(sock => {
  const peerAddr = sock.remoteAddress + ':' + sock.remotePort;
  if (!SEALED){
    const send = makeSend(sock), recv = makeRecv(sock);
    runLink('B', { n: 4000 }, send, recv).then(r => {
      links.set(r.id, { ...r, peer: peerAddr, at: Date.now(), sealed: false, pq: false });
      sock.end();
    }).catch(() => sock.destroy());
    return;
  }
  sealResponder(sock).then(link => {
    runLink('B', { n: 4000 }, m => link.send(m), () => link.recv()).then(r => {
      links.set(r.id, { ...r, peer: peerAddr, at: Date.now(),
        sealed: true, pq: link.meta.pq, kex: link.meta.kex, peerFp: link.meta.peerFp });
      link.close('done');
    }).catch(() => link.close('runLink failed'));
  }).catch(() => sock.destroy());
});
entangleSrv.listen(P_ENT, '0.0.0.0', () => console.log(`entangle-peer ${NAME} entangle :${P_ENT}`));

// ── coordinator side: we dial another peer and are 'A' ─────────────────────
const ctlSrv = createServer(sock => {
  let buf = '';
  sock.on('data', async chunk => {
    buf += chunk.toString();
    const nl = buf.indexOf('\n');
    if (nl < 0) return;
    const line = buf.slice(0, nl); buf = buf.slice(nl + 1);
    let m; try{ m = JSON.parse(line); }catch(e){ return; }
    if (m.op === 'shutdown'){
      sock.write(jsonFrame([JSON.stringify({ ok: true })]));
      setTimeout(() => process.exit(0), 30);
      return;
    }
    if (m.op === 'dial'){
      // A sealed dial must say which peer it expects. Pins then resolve by that
      // expected name, and the responder's clear name must match it; otherwise
      // a rogue responder could pick an unpinned name and get TOFU treatment.
      if (SEALED && (typeof m.expect !== 'string' || !m.expect)){
        sock.write(jsonFrame([JSON.stringify({ op: 'link', id: m.id,
          error: 'EXPECTED_NAME_REQUIRED: sealed dial requires expect=<peer name>',
          sealed: false, pq: false, kex: 'none' })]));
        return;
      }
      const [h, pt] = m.peer.split(':');
      const c = tcpConnect({ host: h, port: +pt });
      await new Promise((res, rej) => { c.once('connect', res); c.once('error', rej); });
      let link = null, r;
      try{
        const send = SEALED ? null : makeSend(c), recv = SEALED ? null : makeRecv(c);
        if (SEALED) link = await sealInitiator(c, m.expect);
        r = await (SEALED ? runLink('A', { id: m.id, n: m.n || 4000, eve: m.eve || 0 }, x => link.send(x), () => link.recv())
                          : runLink('A', { id: m.id, n: m.n || 4000, eve: m.eve || 0 }, send, recv));
      }catch(e){ r = { id: m.id, error: String(e) }; }
      links.set(m.id, { ...r, peer: m.peer, at: Date.now(), sealed: !!link,
        pq: link ? link.meta.pq : false, kex: link ? link.meta.kex : 'cleartext',
        peerFp: link ? link.meta.peerFp : null });
      peers.set(m.id, m.peer);
      if (link) link.close('done'); else c.destroy();
      // Control reply to the coordinator only (loopback by default): carries the
      // E91 link key for the conference key. HTTP /e91 and /bench carry no keys.
      sock.write(jsonFrame([JSON.stringify({ op: 'link', id: m.id, chsh: r.chsh, verdict: r.verdict, keyBits: r.keyBits, key: r.key, certBits: r.certBits, qber: r.qber, agreed: r.agreed, error: r.error, sealed: !!link, pq: link ? link.meta.pq : false, kex: link ? link.meta.kex : 'cleartext' }) ]));
      return;
    }
  });
});
ctlSrv.listen(P_CTL, CONTROL_HOST, () => console.log(`entangle-peer ${NAME} control ${CONTROL_HOST}:${P_CTL} status http://${STATUS_HOST}:${P_STA}/e91`));

// ── status for the Security Console streamdeck ────────────────────────────
// POST /bench?n=<rounds>&eve=<0|1>  — re-run every link THIS peer initiates (the
// A/initiator side) at the requested length. Each link has exactly one A side, so
// hitting /bench on every peer refreshes the whole mesh once per link. The console
// uses this as the "ramp up / longer key" control (browser cannot raw-TCP).
async function bench(n, eve){
  const out = [];
  for (const [id, target] of [...peers]){
    const [h, pt] = target.split(':');
    const c = tcpConnect({ host: h, port: +pt });
    await new Promise((res, rej) => { c.once('connect', res); c.once('error', rej); });
    const prev = links.get(id);
    const peve = eve !== undefined ? eve : (prev && prev.eve ? prev.eve : 0);
    let link = null, r;
    try{
      if (SEALED) link = await sealInitiator(c);
      const send = SEALED ? null : makeSend(c), recv = SEALED ? null : makeRecv(c);
      r = await (SEALED ? runLink('A', { id, n, eve: peve }, x => link.send(x), () => link.recv())
                        : runLink('A', { id, n, eve: peve }, send, recv));
    }catch(e){ r = { id, error: String(e) }; }
    links.set(id, { ...r, peer: target, at: Date.now(), sealed: !!link,
      pq: link ? link.meta.pq : false, kex: link ? link.meta.kex : 'cleartext',
      peerFp: link ? link.meta.peerFp : null });
    if (link) link.close('done'); else c.destroy();
    out.push({ id, role: 'A', n, eve: peve, chsh: r.chsh, verdict: r.verdict, keyBits: r.keyBits, certBits: r.certBits, qber: r.qber, agreed: r.agreed, error: r.error, sealed: !!link, pq: link ? link.meta.pq : false, kex: link ? link.meta.kex : 'cleartext' });
  }
  return out;
}
httpServe((req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  if (req.method === 'POST' && req.url.startsWith('/bench')){
    const u = new URL(req.url, 'http://x');
    const n = Math.min(100000, Math.max(100, +u.searchParams.get('n') || 1000));
    const eve = u.searchParams.get('eve') === null ? undefined : +u.searchParams.get('eve');
    bench(n, eve).then(linksOut => {
      res.end(JSON.stringify({ ok: true, node: NAME, n, bench: linksOut }));
    }).catch(e => { res.statusCode = 500; res.end(JSON.stringify({ ok: false, error: String(e) })); });
    return;
  }
  if (req.url === '/e91' || req.url === '/'){
    const live = [...links.values()];
    res.end(JSON.stringify({
      up: true, name: 'entangle-peer', node: NAME, fabric: 'e91',
      entangle: P_ENT, control: P_CTL,
      uptimeMs: Date.now() - upSince,
      link: {
        sealed: SEALED,
        suite: SUITE_ID,
        kex: KEX_LABEL,
        requirePq: true,
        identityFp: identity ? shortFp(identity.fp) : null,
        identityScheme: IDENTITY_SCHEME,
        pqIdentity: true,
        runtimeX448: caps.x448,
        runtimeMlKem1024: caps.mlkem1024,
        runtimeMlDsa87: caps.mlDsa87,
        runtimeSlhDsa256f: caps.slhDsa256f,
        runtimeFrodoKem: caps.frodokem ? '1344-shake-js' : 'missing',
        pqLinks: live.filter(l => l.pq).length,
        links: live.length,
        mode: live.length ? (live.every(l => l.pq) ? 'tri-hybrid-pq' : 'degraded') : (SEALED ? 'idle' : 'cleartext'),
      },
      links: live.map(l => ({
        link: l.id, role: l.role, peer: l.peer, n: l.n, eve: l.eve || 0,
        chsh: l.chsh, verdict: l.verdict, keyBits: l.keyBits,
        certBits: l.certBits, qber: l.qber, agreed: l.agreed, error: l.error,
        sealed: l.sealed !== false, pq: !!l.pq, kex: l.kex || 'cleartext', peerFp: l.peerFp ? shortFp(l.peerFp) : null,
      })),
    }));
  } else { res.statusCode = 404; res.end('{}'); }
}).listen(P_STA, STATUS_HOST, () => console.log(`entangle-peer ${NAME} status http://${STATUS_HOST}:${P_STA}/e91`));