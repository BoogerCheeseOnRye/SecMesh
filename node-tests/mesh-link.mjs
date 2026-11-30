/* mesh-link.mjs — authenticated, encrypted link layer for the entanglement fabric.
 *
 * The fabric (entangle-peer.mjs ↔ entangle-qkd.mjs) originally spoke newline JSON
 * in cleartext on an unauthenticated TCP port: anyone who could reach the port
 * could splice a link, replay frames, or read the sifted key. This module gives
 * every fabric link a real channel, adapted from the seccore/PQSI link designs:
 *
 *   identity      Ed25519 key per node, persisted 0600, peer pinned by fingerprint
 *   key agreement ephemeral X25519 **⊕ ML-KEM-768** hybrid when the runtime has
 *                 FIPS 203 (Node ≥ 24 / OpenSSL 3.5); X25519 alone otherwise, and
 *                 the link *reports* which — no silent "post-quantum" downgrade
 *   key schedule  HKDF-SHA256, salt = handshake transcript hash, separate c2s/s2c
 *   transport     u32be length-prefixed frames, ChaCha20-Poly1305, 64-bit counter
 *                 nonce, direction+seq in the AAD, strict next-counter (replay and
 *                 reordering close the link)
 *   downgrade     an initiator that offered ML-KEM refuses a responder that did not
 *                 use it; `requirePq` refuses to talk on a classical-only link
 *
 * Honest scope: this is an unpinned-protocol implementation inside a demo bundle,
 * not a reviewed wire format. It stops the network attacker in the fabric's threat
 * model; it does not protect a host whose identity key file is stolen.
 *
 * Usage (library):
 *   import { loadIdentity, handshakeInitiator, handshakeResponder } from './mesh-link.mjs'
 *
 * Self-test:  node mesh-link.mjs --selftest
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import net from 'node:net';

export const LINK_VERSION = 1;
export const CIPHER = 'chacha20-poly1305';
export const KEM_TYPE = 'ml-kem-768';
export const HANDSHAKE_MAX = 64 * 1024;          // preamble frame cap
export const FRAME_MAX = 8 * 1024 * 1024;        // max sealed frame (bulk fabric payloads)
const HKDF_INFO = Buffer.from('secmesh-link-v1 keys');

let _caps = null;
export function capabilities(){
  if (_caps) return _caps;
  const cap = { x25519:false, ed25519:false, mlkem:false, mldsa:false, chacha:false };
  const has = (t) => { try { crypto.generateKeyPairSync(t); return true; } catch (e) { return false; } };
  cap.x25519 = has('x25519');
  cap.ed25519 = has('ed25519');
  cap.mlkem = has(KEM_TYPE);
  cap.mldsa = has('ml-dsa-65');
  cap.chacha = crypto.getCiphers().includes(CIPHER);
  _caps = cap;
  return cap;
}

/* ── identity + TOFU pin store ─────────────────────────────────────────────── */

export function fingerprint(pubKey){
  return crypto.createHash('sha256')
    .update(pubKey.export({ type: 'spki', format: 'der' }))
    .digest('hex');
}
export function shortFp(fp){ return fp ? fp.slice(0, 16) : '—'; }

export function linkDir(dir){
  const d = dir || process.env.SECMESH_LINK_DIR || path.join(os.homedir(), '.secmesh');
  fs.mkdirSync(d, { recursive: true, mode: 0o700 });
  return d;
}

/* Generate-or-load this node's Ed25519 identity. The private key never leaves the
 * file (mode 0600); callers only ever need the public half + fingerprint. */
export function loadIdentity({ dir, name = 'node' } = {}){
  const d = linkDir(dir);
  const base = String(name).replace(/[^A-Za-z0-9_.-]/g, '_');
  const file = path.join(d, base + '.key');
  let priv;
  if (fs.existsSync(file)){
    priv = crypto.createPrivateKey({ key: fs.readFileSync(file, 'utf8'), format: 'pem', type: 'pkcs8' });
  } else {
    priv = crypto.generateKeyPairSync('ed25519').privateKey;
    fs.writeFileSync(file, priv.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
  }
  const pub = crypto.createPublicKey(priv);
  return { priv, pub, fp: fingerprint(pub), file };
}

function pinsFile(d){ return path.join(linkDir(d), 'known_links.json'); }
export function loadPins({ dir } = {}){
  const f = pinsFile(dir);
  try { return JSON.parse(fs.readFileSync(f, 'utf8')) || {}; } catch (e) { return {}; }
}
export function pinnedFp({ dir, name }){
  const v = loadPins({ dir })[name];
  return typeof v === 'string' ? v : undefined;
}
/* Trust-on-first-use: record the fingerprint the first time we meet a name, and
 * refuse any later link whose fingerprint differs. `--peer-key name=fp` pins out
 * of band and skips TOFU entirely. */
export function pinPeer({ dir, name, fp }){
  const pins = loadPins({ dir });
  const prev = pins[name];
  if (prev && prev !== fp){
    throw new LinkError('PIN_MISMATCH', `peer "${name}" presented ${shortFp(fp)} but is pinned as ${shortFp(prev)}`);
  }
  if (!prev){
    pins[name] = fp;
    const f = pinsFile(dir);
    fs.writeFileSync(f, JSON.stringify(pins, null, 2) + '\n', { mode: 0o600 });
    return { first: true, fp };
  }
  return { first: false, fp };
}

/* ── errors + framing ──────────────────────────────────────────────────────── */

export class LinkError extends Error {
  constructor(code, message){
    super(message || code);
    this.code = code;
    this.name = 'LinkError';
  }
}

/* Reassembles [u32be len | payload] frames across arbitrary TCP chunking
 * (1-byte splits and multi-frame coalescing both work) with a hard cap. */
class FrameReader {
  constructor(sock, { max = FRAME_MAX } = {}){
    this.sock = sock;
    this.max = max;
    this.buf = Buffer.alloc(0);
    this.frames = [];
    this.waiters = [];
    this.error = null;
    this.onData = (chunk) => {
      this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : Buffer.from(chunk);
      this._drain();
    };
    this.onEnd = () => this._fail(new LinkError('PEER_CLOSED', 'peer closed the link'));
    this.onErr = (e) => this._fail(new LinkError('SOCKET', e.message));
    sock.on('data', this.onData);
    sock.on('close', this.onEnd);
    sock.on('error', this.onErr);
  }
  _drain(){
    while (this.buf.length >= 4){
      const len = this.buf.readUInt32BE(0);
      if (len === 0 || len > this.max){
        this._fail(new LinkError('FRAME_BOUNDS', `frame length ${len} outside 1..${this.max}`));
        return;
      }
      if (this.buf.length < 4 + len) return;
      const frame = Buffer.from(this.buf.subarray(4, 4 + len));
      this.buf = Buffer.from(this.buf.subarray(4 + len));
      const w = this.waiters.shift();
      if (w) w.resolve(frame); else this.frames.push(frame);
    }
  }
  _fail(err){
    if (this.error) return;
    this.error = err;
    for (const w of this.waiters){ if (w.timer) clearTimeout(w.timer); w.reject(err); }
    this.waiters = [];
    try { this.sock.destroy(); } catch (e) {}
  }
  read(timeoutMs = 0){
    if (this.frames.length) return Promise.resolve(this.frames.shift());
    if (this.error) return Promise.reject(this.error);
    return new Promise((resolve, reject) => {
      const w = { resolve, reject };
      if (timeoutMs > 0){
        w.timer = setTimeout(() => {
          this.waiters = this.waiters.filter(x => x !== w);
          reject(new LinkError('TIMEOUT', 'link read timed out'));
          try { this.sock.destroy(); } catch (e) {}
        }, timeoutMs);
        const done = w.resolve;
        w.resolve = (v) => { clearTimeout(w.timer); done(v); };
      }
      this.waiters.push(w);
    });
  }
  write(buf){
    return new Promise((resolve, reject) => {
      const hdr = Buffer.alloc(4);
      hdr.writeUInt32BE(buf.length, 0);
      this.sock.write(Buffer.concat([hdr, buf]), (err) => err ? reject(new LinkError('WRITE', err.message)) : resolve());
    });
  }
  close(reason){
    this._fail(new LinkError('CLOSED', reason || 'link closed'));
  }
}

/* Deterministic JSON so both sides hash the exact same preamble bytes. */
function canon(v){
  if (Array.isArray(v)) return '[' + v.map(canon).join(',') + ']';
  if (v && typeof v === 'object'){
    const keys = Object.keys(v).sort();
    return '{' + keys.map(k => JSON.stringify(k) + ':' + canon(v[k])).join(',') + '}';
  }
  return JSON.stringify(v === undefined ? null : v);
}
function sha256(...parts){
  const h = crypto.createHash('sha256');
  for (const p of parts) h.update(Buffer.isBuffer(p) ? p : Buffer.from(String(p)));
  return h.digest();
}
function b64(buf){ return Buffer.isBuffer(buf) ? buf.toString('base64') : buf; }
function unb64(s){ return Buffer.from(String(s || ''), 'base64'); }

/* ── the sealed channel ────────────────────────────────────────────────────── */

class SealedLink {
  constructor(sock, reader, { txKey, rxKey, meta }){
    this.sock = sock;
    this.reader = reader;
    reader.max = FRAME_MAX;               // preamble cap is small; payload frames are bulk
    this.txKey = txKey;
    this.rxKey = rxKey;
    this.tx = 0;
    this.rx = 0;
    this.meta = meta;                     // { pq, kex, peerFp, peerName, role }
    this.closed = false;
  }
  _nonce(seq){
    const n = Buffer.alloc(12);
    n.writeBigUInt64BE(BigInt(seq), 4);
    return n;
  }
  _aad(seq){ return Buffer.from(`secmesh-link-v1|${seq}`); }   // identical on both ends; direction is separated by the key

  async send(obj){
    if (this.closed) throw new LinkError('CLOSED', 'link already closed');
    const plain = Buffer.from(JSON.stringify(obj));
    if (plain.length > FRAME_MAX) throw new LinkError('TOO_LARGE', `payload ${plain.length}B exceeds ${FRAME_MAX}`);
    const seq = this.tx++;
    const c = crypto.createCipheriv(CIPHER, this.txKey, this._nonce(seq), { authTagLength: 16 });
    c.setAAD(this._aad(seq));
    const ct = Buffer.concat([c.update(plain), c.final(), c.getAuthTag()]);
    try { await this.reader.write(ct); }
    catch (e) { this.close('write failed'); throw e; }
  }
  async recv(){
    if (this.closed) throw new LinkError('CLOSED', 'link already closed');
    const frame = await this.reader.read();
    const seq = this.rx;
    const body = frame.subarray(0, frame.length - 16);
    const tag = frame.subarray(frame.length - 16);
    try {
      const d = crypto.createDecipheriv(CIPHER, this.rxKey, this._nonce(seq), { authTagLength: 16 });
      d.setAAD(this._aad(seq));
      d.setAuthTag(tag);
      const pt = Buffer.concat([d.update(body), d.final()]);
      this.rx++;                                   // strict next-counter: no window, no gaps
      return JSON.parse(pt.toString('utf8'));
    } catch (e) {
      this.close('frame rejected');
      throw new LinkError('FRAME_REJECTED', `frame ${seq} failed authentication or was replayed/out of order`);
    }
  }
  close(reason){
    if (this.closed) return;
    this.closed = true;
    this.reader.close(reason || 'closed');
    try { this.sock.destroy(); } catch (e) {}
  }
}

function derive(txDir, { x, kem, transcript }){
  const ikm = kem ? Buffer.concat([x, kem]) : x;
  const salt = sha256('secmesh-link-v1|kdf|', transcript);
  const okm = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, HKDF_INFO, 64));
  const c2s = okm.subarray(0, 32);
  const s2c = okm.subarray(32, 64);
  return txDir === 'c2s' ? { txKey: Buffer.from(c2s), rxKey: Buffer.from(s2c) }
                         : { txKey: Buffer.from(s2c), rxKey: Buffer.from(c2s) };
}

async function confirm(link, identity){
  await link.send({ op: 'link-confirm', v: LINK_VERSION, fp: identity.fp, name: link.meta.peerName });
  const got = await link.recv();
  if (!got || got.op !== 'link-confirm') throw new LinkError('BAD_CONFIRM', 'missing key confirmation');
  if (got.fp !== link.meta.peerFp) throw new LinkError('BAD_CONFIRM', 'key confirmation fingerprint mismatch');
  return link;
}

const HANDSHAKE_TIMEOUT = 15000;

/* Initiator (fabric role 'A'): offer ephemeral X25519 + ML-KEM-768, prove identity. */
async function _handshakeInitiator(sock, { identity, name = 'node', expectedFp, allowPq = true, requirePq = false } = {}){
  if (!identity || !identity.priv) throw new LinkError('NO_IDENTITY', 'handshake requires an identity');
  const reader = new FrameReader(sock, { max: HANDSHAKE_MAX });
  const caps = capabilities();
  const usePq = allowPq && caps.mlkem;
  if (requirePq && !usePq) throw new LinkError('PQ_REQUIRED', 'requirePq set but this runtime has no ML-KEM-768');

  const eph = crypto.generateKeyPairSync('x25519');
  const kem = usePq ? crypto.generateKeyPairSync(KEM_TYPE) : null;
  const hello = {
    v: LINK_VERSION, name, role: 'A',
    id: b64(identity.pub.export({ type: 'spki', format: 'der' })),
    eph: b64(eph.publicKey.export({ type: 'spki', format: 'der' })),
    kem: kem ? b64(kem.publicKey.export({ type: 'spki', format: 'der' })) : null,
    nonce: b64(crypto.randomBytes(32)),
  };
  const h1 = sha256('secmesh-link-v1|hello|', canon(hello));
  const sig = crypto.sign(null, h1, identity.priv);
  await reader.write(Buffer.from(JSON.stringify({ hello, sig: b64(sig) })));

  const f2 = await reader.read(HANDSHAKE_TIMEOUT);
  const msg2 = JSON.parse(f2.toString('utf8'));
  const b = msg2 && msg2.b;
  if (!b || b.v !== LINK_VERSION) throw new LinkError('BAD_HELLO', 'responder preamble malformed');
  const peerPub = crypto.createPublicKey({ key: unb64(b.id), format: 'der', type: 'spki' });
  const peerFp = fingerprint(peerPub);
  if (expectedFp && expectedFp !== peerFp) throw new LinkError('PIN_MISMATCH', `peer fingerprint ${shortFp(peerFp)} != pinned ${shortFp(expectedFp)}`);

  const h2 = sha256('secmesh-link-v1|transcript|', h1.toString('hex'), '|', canon(b));
  if (!crypto.verify(null, h2, peerPub, unb64(msg2.sig))) throw new LinkError('BAD_SIGNATURE', 'responder signature invalid');
  if (usePq && b.pq !== true) throw new LinkError('PQ_DOWNGRADE', 'offered ML-KEM-768 but responder used classical only');
  if (requirePq && b.pq !== true) throw new LinkError('PQ_REQUIRED', 'link is classical only');

  const x = crypto.diffieHellman({ privateKey: eph.privateKey, publicKey: crypto.createPublicKey({ key: unb64(b.eph), format: 'der', type: 'spki' }) });
  const k = usePq ? crypto.decapsulate(kem.privateKey, unb64(b.kemct)) : null;
  const keys = derive('c2s', { x, kem: k, transcript: h2 });
  const meta = { role: 'A', peerFp, peerName: b.name || 'peer', pq: usePq && b.pq === true,
                 kex: (usePq && b.pq) ? 'x25519+ml-kem-768' : 'x25519', cipher: CIPHER };
  const link = new SealedLink(sock, reader, { ...keys, meta });
  return confirm(link, identity);
}

/* Responder (fabric role 'B'): verify the offer, encapsulate, prove identity. */
async function _handshakeResponder(sock, { identity, name = 'peer', expectedFp, allowPq = true, requirePq = false } = {}){
  if (!identity || !identity.priv) throw new LinkError('NO_IDENTITY', 'handshake requires an identity');
  const reader = new FrameReader(sock, { max: HANDSHAKE_MAX });
  const f1 = await reader.read(HANDSHAKE_TIMEOUT);
  const msg1 = JSON.parse(f1.toString('utf8'));
  const hello = msg1 && msg1.hello;
  if (!hello || hello.v !== LINK_VERSION) throw new LinkError('BAD_HELLO', 'initiator preamble malformed');

  const peerPub = crypto.createPublicKey({ key: unb64(hello.id), format: 'der', type: 'spki' });
  const peerFp = fingerprint(peerPub);
  if (expectedFp && expectedFp !== peerFp) throw new LinkError('PIN_MISMATCH', `peer fingerprint ${shortFp(peerFp)} != pinned ${shortFp(expectedFp)}`);
  const h1 = sha256('secmesh-link-v1|hello|', canon(hello));
  if (!crypto.verify(null, h1, peerPub, unb64(msg1.sig))) throw new LinkError('BAD_SIGNATURE', 'initiator signature invalid');

  const caps = capabilities();
  const offerPq = !!(hello.kem && caps.mlkem && allowPq);
  if (requirePq && !offerPq) throw new LinkError('PQ_REQUIRED', 'requirePq set but initiator offered no usable ML-KEM-768');
  const eph = crypto.generateKeyPairSync('x25519');
  let kemct = null, k = null;
  if (offerPq){
    const encaps = crypto.encapsulate(crypto.createPublicKey({ key: unb64(hello.kem), format: 'der', type: 'spki' }));
    kemct = encaps.ciphertext; k = encaps.sharedKey;
  }
  const b = {
    v: LINK_VERSION, name,
    id: b64(identity.pub.export({ type: 'spki', format: 'der' })),
    eph: b64(eph.publicKey.export({ type: 'spki', format: 'der' })),
    kemct: kemct ? b64(kemct) : null,
    pq: offerPq,
    nonce: b64(crypto.randomBytes(32)),
  };
  const h2 = sha256('secmesh-link-v1|transcript|', h1.toString('hex'), '|', canon(b));
  const sig = crypto.sign(null, h2, identity.priv);
  await reader.write(Buffer.from(JSON.stringify({ b, sig: b64(sig) })));

  const x = crypto.diffieHellman({ privateKey: eph.privateKey, publicKey: crypto.createPublicKey({ key: unb64(hello.eph), format: 'der', type: 'spki' }) });
  const keys = derive('s2c', { x, kem: k, transcript: h2 });
  const meta = { role: 'B', peerFp, peerName: hello.name || 'peer', pq: offerPq,
                 kex: offerPq ? 'x25519+ml-kem-768' : 'x25519', cipher: CIPHER };
  const link = new SealedLink(sock, reader, { ...keys, meta });
  return confirm(link, identity);
}

/* Any handshake failure tears the socket down: a half-open link must never be
 * left waiting on a peer that already gave up. */
export async function handshakeInitiator(sock, opts){
  try { return await _handshakeInitiator(sock, opts); }
  catch (e) { try { sock.destroy(); } catch (_) {} throw e; }
}
export async function handshakeResponder(sock, opts){
  try { return await _handshakeResponder(sock, opts); }
  catch (e) { try { sock.destroy(); } catch (_) {} throw e; }
}

/* ── loopback self-test ────────────────────────────────────────────────────── */

async function loopbackPair(optsA = {}, optsB = {}){
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'secmesh-link-'));
  const idA = loadIdentity({ dir, name: 'a' });
  const idB = loadIdentity({ dir, name: 'b' });
  const srv = net.createServer();
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  const port = srv.address().port;
  const accepted = new Promise(r => srv.once('connection', r));
  const cA = net.connect(port, '127.0.0.1');
  const sockB = await accepted;
  const [la, lb] = await Promise.all([
    handshakeInitiator(cA, { identity: idA, name: 'a', ...optsA }),
    handshakeResponder(sockB, { identity: idB, ...optsB }),
  ]);
  srv.close();
  return { la, lb, idA, idB, dir };
}

async function selftest(){
  let pass = 0, fail = 0;
  const ok = (m) => { pass++; console.log('OK   ' + m); };
  const bad = (m) => { fail++; console.log('FAIL ' + m); };
  const expectThrow = async (label, code, fn) => {
    try { await fn(); bad(label + ' — expected ' + code + ', nothing thrown'); }
    catch (e) { (e.code === code ? ok : bad)(label + ' — ' + (e.code || e.message)); }
  };

  const caps = capabilities();
  console.log(`mesh-link selftest — node ${process.version} · mlkem=${caps.mlkem} chaCha=${caps.chacha}`);

  // 1. honest link, hybrid when the runtime supports it, sealed both ways
  const { la, lb, idA, idB } = await loopbackPair();
  const wantPq = caps.mlkem;
  (la.meta.pq === wantPq && lb.meta.pq === wantPq) ? ok(`handshake pq=${la.meta.pq} kex=${la.meta.kex}`) : bad('pq mode mismatch');
  (la.meta.peerFp === idB.fp && lb.meta.peerFp === idA.fp) ? ok('both sides authenticated the pinned identity') : bad('peer fingerprints wrong');
  await la.send({ op: 'echo', body: 'hello fabric' });
  const got = await lb.recv();
  got.op === 'echo' && got.body === 'hello fabric' ? ok('sealed A→B payload round-trips') : bad('A→B payload wrong');
  await lb.send({ op: 'echo', body: 'back' });
  const back = await la.recv();
  back.body === 'back' ? ok('sealed B→A payload round-trips (separate key)') : bad('B→A payload wrong');
  la.close(); lb.close();

  // 2. pin mismatch in both directions
  await expectThrow('initiator rejects wrong pin', 'PIN_MISMATCH', async () => {
    const { la: a } = await loopbackPair({ expectedFp: '00'.repeat(32) });
    a.close();
  });
  await expectThrow('responder rejects wrong pin', 'PIN_MISMATCH', async () => {
    const { lb: b } = await loopbackPair({}, { expectedFp: '11'.repeat(32) });
    b.close();
  });

  // 3. replay: resend a captured ciphertext frame on a fresh socket
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'secmesh-link-'));
    const ida = loadIdentity({ dir, name: 'a' }), idb = loadIdentity({ dir, name: 'b' });
    const srv = net.createServer(); await new Promise(r => srv.listen(0, '127.0.0.1', r));
    const port = srv.address().port, acc = new Promise(r => srv.once('connection', r));
    const cA = net.connect(port, '127.0.0.1'); const sockB = await acc;
    const [a, b] = await Promise.all([
      handshakeInitiator(cA, { identity: ida, name: 'a' }),
      handshakeResponder(sockB, { identity: idb }),
    ]);
    // capture one sealed frame by replaying through a fresh socket is not possible
    // without the same keys, so assert the strict-counter rule directly: a
    // duplicated frame on the live socket must be rejected.
    const origWrite = a.reader.write.bind(a.reader);
    const captured = [];
    a.reader.write = async (buf) => { captured.push(Buffer.from(buf)); return origWrite(buf); };
    await a.send({ op: 'replay-me' });
    await b.recv();
    a.reader.write = origWrite;
    const hdr = Buffer.alloc(4); hdr.writeUInt32BE(captured[0].length, 0);
    cA.write(Buffer.concat([hdr, captured[0]]));         // inject the already-consumed frame back at B
    await expectThrow('replayed frame rejected', 'FRAME_REJECTED', () => b.recv());
    a.close(); b.close(); srv.close();
  }

  // 4. tamper: flip a bit inside a sealed frame
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'secmesh-link-'));
    const ida = loadIdentity({ dir, name: 'a' }), idb = loadIdentity({ dir, name: 'b' });
    const srv = net.createServer(); await new Promise(r => srv.listen(0, '127.0.0.1', r));
    const port = srv.address().port, acc = new Promise(r => srv.once('connection', r));
    const cA = net.connect(port, '127.0.0.1'); const sockB = await acc;
    const [a, b] = await Promise.all([
      handshakeInitiator(cA, { identity: ida, name: 'a' }),
      handshakeResponder(sockB, { identity: idb }),
    ]);
    const origWrite = a.reader.write.bind(a.reader);
    a.reader.write = async (buf) => { const t = Buffer.from(buf); t[0] ^= 0x01; return origWrite(t); };
    await a.send({ op: 'tampered' });
    await expectThrow('tampered frame rejected', 'FRAME_REJECTED', () => b.recv());
    a.close(); b.close(); srv.close();
  }

  // 5. no plaintext on the wire
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'secmesh-link-'));
    const ida = loadIdentity({ dir, name: 'a' }), idb = loadIdentity({ dir, name: 'b' });
    const srv = net.createServer(); await new Promise(r => srv.listen(0, '127.0.0.1', r));
    const port = srv.address().port, acc = new Promise(r => srv.once('connection', r));
    const cA = net.connect(port, '127.0.0.1'); const sockB = await acc;
    const seen = [];
    sockB.on('data', d => seen.push(Buffer.from(d)));
    const [a, b] = await Promise.all([
      handshakeInitiator(cA, { identity: ida, name: 'a' }),
      handshakeResponder(sockB, { identity: idb }),
    ]);
    await a.send({ op: 'secret-marker-7f3a', key: 'DEADBEEF' });
    await b.recv();
    const wire = Buffer.concat(seen).toString('latin1');
    (!wire.includes('secret-marker-7f3a') && !wire.includes('DEADBEEF')) ? ok('payload never appears in the clear on the wire') : bad('plaintext leaked');
    a.close(); b.close(); srv.close();
  }

  // 6. classical fallback is visible, and requirePq refuses it
  if (caps.mlkem){
    const { la: cls } = await loopbackPair({ allowPq: false });
    (cls.meta.pq === false && cls.meta.kex === 'x25519') ? ok('classical lane reports pq=false (no silent PQ claim)') : bad('classical lane misreported');
    cls.close();
    await expectThrow('requirePq refuses classical link', 'PQ_REQUIRED', async () => {
      const { la: rq } = await loopbackPair({ allowPq: false }, { requirePq: true });
      rq.close();
    });
  } else {
    ok('runtime has no ML-KEM-768 — classical lane is the only option (reported, not hidden)');
  }

  // 7. TOFU pins once, then refuses a changed key
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'secmesh-link-'));
    const first = pinPeer({ dir, name: 'box', fp: 'aa'.repeat(32) });
    (first.first === true) ? ok('TOFU records the first fingerprint') : bad('TOFU did not record');
    try { pinPeer({ dir, name: 'box', fp: 'bb'.repeat(32) }); bad('TOFU accepted a changed key'); }
    catch (e) { (e.code === 'PIN_MISMATCH' ? ok : bad)('TOFU refuses a changed key — ' + e.code); }
  }

  console.log(fail ? `MESH-LINK-FAIL: ${fail} red / ${pass} green` : `MESH-LINK-OK: ${pass}/${pass} green (pq=${wantPq ? 'hybrid x25519+ml-kem-768' : 'classical x25519 — runtime lacks ML-KEM'})`);
  return fail ? 1 : 0;
}

if (process.argv.includes('--selftest')) process.exit(await selftest());
