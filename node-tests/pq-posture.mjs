/* pq-posture.mjs — crypto-posture gate for the mesh.
 *
 * The fabric now says which key-agreement lane each link is on. This probe holds
 * that honesty in place, and keeps the shipped claims tied to what the code does:
 *
 *   1. runtime capability   — X25519 + Ed25519 + ChaCha20-Poly1305 must exist;
 *                             ML-KEM-768 is reported (Node ≥ 24 / OpenSSL 3.5), not assumed
 *   2. live link            — a real handshake runs, and its reported lane matches reality
 *   3. downgrade honesty    — the classical lane reports pq=false; `requirePq` refuses it
 *   4. fabric wiring        — entangle-peer defaults to sealed links and publishes the lane
 *   5. no HAWK              — the scheme whose effective key size Anthropic halved (2026-07)
 *                             must not appear in shipped code
 *   6. claim/doc drift      — user-facing docs must not say an unqualified "PQ capable", and
 *                             the posture doc must state the lattice assumption + its status
 *
 * It is a drift guard, not a proof. Cryptography review still belongs to a human.
 *
 *   node pq-posture.mjs            (exit 0 = posture intact)
 */
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { fileURLToPath } from 'node:url';
import { capabilities, loadIdentity, handshakeInitiator, handshakeResponder } from './mesh-link.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const exists = (p) => fs.existsSync(path.join(ROOT, p));

let pass = 0, fail = 0;
const ok = (m) => { pass++; console.log('OK   ' + m); };
const bad = (m) => { fail++; console.log('FAIL ' + m); };
const check = (cond, good, evil) => cond ? ok(good) : bad(evil || good);

/* Collect shipped JS that runs on a user device (no vendored libs, no refs). Docs are
 * excluded on purpose: the posture doc has to name HAWK to explain why it is banned. */
function shippedSources(){
  const out = [];
  for (const dir of ['node-tests', 'app', 'app/crosslab']){
    const abs = path.join(ROOT, dir);
    if (!fs.existsSync(abs)) continue;
    for (const f of fs.readdirSync(abs)){
      if (!/\.(mjs|js)$/.test(f)) continue;
      if (f === 'pq-posture.mjs') continue;              // this file names the banned scheme
      out.push(path.join(dir, f));
    }
  }
  return out;
}

async function liveLink(initiatorOpts = {}, responderOpts = {}){
  const dir = fs.mkdtempSync(path.join(process.env.TMPDIR || '/tmp', 'secmesh-posture-'));
  const idA = loadIdentity({ dir, name: 'a' });
  const idB = loadIdentity({ dir, name: 'b' });
  const srv = net.createServer();
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  const port = srv.address().port;
  const acc = new Promise(r => srv.once('connection', r));
  const c = net.connect(port, '127.0.0.1');
  const sockB = await acc;
  const [la] = await Promise.all([
    handshakeInitiator(c, { identity: idA, name: 'a', ...initiatorOpts }),
    handshakeResponder(sockB, { identity: idB, name: 'b', ...responderOpts }),
  ]);
  srv.close();
  return la;
}

const caps = capabilities();
console.log('pq-posture — node ' + process.version + ' · mlkem=' + caps.mlkem + ' mldsa=' + caps.mldsa);

/* 1. runtime capability */
check(caps.x25519, 'X25519 available');
check(caps.ed25519, 'Ed25519 available');
check(caps.chacha, 'ChaCha20-Poly1305 available');
if (caps.mlkem) ok('ML-KEM-768 available — hybrid lane is live on this runtime');
else ok('ML-KEM-768 NOT available on this runtime — links run classical-only and report pq=false (honest degradation, not a silent claim)');

/* 2. live link lane reporting */
const live = await liveLink();
const wantPq = caps.mlkem;
check(live.meta.pq === wantPq, 'live handshake reports pq=' + live.meta.pq + ' (kex ' + live.meta.kex + ')',
  'live handshake reports pq=' + live.meta.pq + ' but runtime mlkem=' + caps.mlkem);
check(live.meta.cipher === 'chacha20-poly1305', 'live link seals with ChaCha20-Poly1305');
live.close();

/* 3. downgrade honesty: classical lane is visible and is refused under requirePq */
if (caps.mlkem){
  const cls = await liveLink({ allowPq: false });
  check(cls.meta.pq === false && cls.meta.kex === 'x25519', 'classical lane reports pq=false / kex=x25519');
  cls.close();
  let refused = false;
  try { const l = await liveLink({ allowPq: false }, { requirePq: true }); l.close(); }
  catch (e) { refused = e.code === 'PQ_REQUIRED'; }
  check(refused, 'requirePq refuses a classical-only link');
}

/* 4. fabric wiring */
{
  const peer = read('node-tests/entangle-peer.mjs');
  check(peer.includes("from './mesh-link.mjs'"), 'entangle-peer imports the sealed link layer');
  check(/const SEALED = arg\('sealed', '1'\) !== '0'/.test(peer), 'sealed links are ON by default in entangle-peer');
  check(peer.includes('identityFp') && peer.includes('requirePq') && peer.includes("mode:"), 'peer status publishes identity, PQ requirement and link mode');
  check(peer.includes('enforcePin'), 'peer pins the authenticated fingerprint (explicit or TOFU)');
  const qkd = read('node-tests/entangle-qkd.mjs');
  check(/import \{ createHash, randomInt \}/.test(qkd), 'E91 key bits come from the CSPRNG (randomInt), never Math.random');
}

/* 5. banned primitives in shipped code */
{
  const hits = [];
  for (const f of shippedSources()){
    const src = read(f);
    if (/\bhawk\b/i.test(src)) hits.push(f);
  }
  check(hits.length === 0, 'no HAWK in shipped code (effective key size halved by the 2026-07 result)',
    'HAWK referenced in shipped code: ' + hits.join(', '));
}

/* 6. claim + documentation drift */
{
  const deck = read('app/pitchdeck.html');
  check(!/PQ[-\s]capable/i.test(deck), 'pitchdeck makes no unqualified "PQ capable" claim');
  check(/hybrid/i.test(deck) && /ML-KEM-768|MLKEM768/i.test(deck), 'pitchdeck states the hybrid construction');
  check(!/Post-quantum by default/i.test(deck), 'pitchdeck no longer claims unconditional post-quantum security');

  const docPath = 'docs/secmesh-pq-posture.md';
  check(exists(docPath), 'posture doc exists (' + docPath + ')');
  if (exists(docPath)){
    const doc = read(docPath);
    for (const [needle, label] of [
      ['power-of-two', 'names the lattice family (power-of-two cyclotomic)'],
      ['no practical attack', 'states there is no practical attack on deployed algorithms'],
      ['ML-KEM-768', 'names the deployed KEM'],
      ['HAWK', 'records the HAWK result'],
      ['requirePq', 'documents the fail-closed PQ switch'],
    ]) check(doc.includes(needle), 'posture doc ' + label, 'posture doc missing "' + needle + '"');

    const readme = read('README.md');
    check(/## Crypto posture/.test(readme), 'README has a Crypto posture section');
    check(readme.includes('mesh-link.mjs') && readme.includes('pq-posture.mjs'), 'README lists the link layer and this gate');
  }
}

console.log(fail
  ? `PQ-POSTURE-FAIL: ${fail} red / ${pass} green`
  : `PQ-POSTURE-OK: ${pass}/${pass} green · lane=${caps.mlkem ? 'x25519+ml-kem-768' : 'x25519 classical (runtime lacks ML-KEM)'} · no HAWK · claims tied to code`);
process.exit(fail ? 1 : 0);
