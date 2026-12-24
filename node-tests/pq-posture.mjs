/* pq-posture.mjs — crypto-posture gate for the mesh.
 *
 * The fabric now runs ONE fixed suite, SecMesh-TriHybrid-v2, with no negotiation
 * and no fallback lane. This probe holds that posture in place:
 *
 *   1. runtime capability   — X448 + ML-KEM-1024 + Ed25519 + ML-DSA-87 +
 *                             SLH-DSA-SHA2-256f + ChaCha20-Poly1305 +
 *                             SHAKE256/128 + HKDF-SHA3-512 must all exist; the
 *                             pure-JS FrodoKEM-1344-SHAKE is always present
 *   2. live link            — a real handshake reports suite, kex, classical floor
 *                             (~224-bit), PQ category 5 and the Frodo hedge
 *   3. rigidity             — old allowPq/requirePq flags are inert; no quoted
 *                             x25519 / ml-kem-768 lane exists in the link code
 *   4. fabric wiring        — entangle-peer defaults to sealed links and publishes
 *                             the suite, kex, runtime capabilities and identity
 *   5. banned primitives    — HAWK must not appear in shipped code; legacy
 *                             link primitives must not be selectable
 *   6. claim/doc drift      — user-facing text names X448 + ML-KEM-1024 +
 *                             FrodoKEM-1344-SHAKE; the posture doc states the
 *                             lattice assumption, the combiner and its limits
 *
 * It is a drift guard, not a proof. Cryptography review still belongs to a human.
 *
 *   node pq-posture.mjs            (exit 0 = posture intact)
 */
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { fileURLToPath } from 'node:url';
import {
  capabilities, loadIdentity, handshakeInitiator, handshakeResponder,
  SUITE_ID, KEX_LABEL, LINK_VERSION, KEM_TYPE, IDENTITY_SCHEME,
} from './mesh-link.mjs';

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
      if (f === 'pq-posture.mjs') continue;              // this file names banned schemes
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
console.log('pq-posture — node ' + process.version +
  ' · x448=' + caps.x448 + ' mlkem1024=' + caps.mlkem1024 + ' mlDsa87=' + caps.mlDsa87 +
  ' slhDsa256f=' + caps.slhDsa256f + ' frodo=' + caps.frodokem);

/* 1. runtime capability — all mandatory, no fallback fields */
check(caps.x448, 'X448 available');
check(caps.mlkem1024, 'ML-KEM-1024 available (NIST Category 5)');
check(caps.frodokem, 'FrodoKEM-1344-SHAKE available (pure-JS unstructured LWE)');
check(caps.ed25519, 'Ed25519 available (classical half of the hybrid identity)');
check(caps.mlDsa87, 'ML-DSA-87 available (module-lattice half of the hybrid identity, FIPS 204)');
check(caps.slhDsa256f, 'SLH-DSA-SHA2-256f available (hash-based identity half, FIPS 205)');
check(caps.chacha20Poly1305, 'ChaCha20-Poly1305 available');
check(caps.shake256 && caps.shake128, 'SHAKE256 + SHAKE128 available');
check(caps.hkdfSha3_512, 'HKDF-SHA3-512 available');
check(caps.available, 'full TriHybrid suite available on this runtime');
check(!('x25519' in caps) && !('mlkem' in caps), 'capability surface exposes no X25519 / ML-KEM-768 lane');
check(LINK_VERSION === 4 && SUITE_ID === 'SecMesh-TriHybrid-v2' && KEM_TYPE === 'ml-kem-1024' &&
      IDENTITY_SCHEME === 'ed25519+ml-dsa-87+slh-dsa-sha2-256f',
  'fixed suite/identity constants: v4 / SecMesh-TriHybrid-v2 / ml-kem-1024 / ed25519+ml-dsa-87+slh-dsa-sha2-256f');

/* 2. live link suite reporting */
const live = await liveLink();
check(live.meta.suite === SUITE_ID, 'live handshake reports suite=' + live.meta.suite);
check(live.meta.kex === KEX_LABEL, 'live handshake reports kex=' + live.meta.kex);
check(live.meta.pq === true && live.meta.classicalBits === 224 && live.meta.pqCategory === 5,
  'live handshake reports pq=true · classical floor ~224-bit · PQ Category 5');
check(/FrodoKEM-1344-SHAKE/.test(live.meta.hedge || ''), 'live handshake reports the FrodoKEM-1344-SHAKE hedge');
check(live.meta.identity === IDENTITY_SCHEME && live.meta.pqIdentity === true,
  'live handshake reports a hybrid identity (Ed25519 + ML-DSA-87 + SLH-DSA-SHA2-256f)');
check(live.meta.cipher === 'chacha20-poly1305', 'live link seals with ChaCha20-Poly1305');
live.close();

/* 3. rigidity: old opt-out flags cannot weaken the suite */
{
  const forced = await liveLink({ allowPq: false, requirePq: false }, { allowPq: false, requirePq: false });
  check(forced.meta.kex === KEX_LABEL && forced.meta.pq === true,
    'allowPq:false / requirePq:false are inert — suite stays tri-hybrid');
  forced.close();

  const linkFiles = ['node-tests/mesh-link.mjs', 'node-tests/hybrid-suite.mjs', 'node-tests/entangle-peer.mjs'];
  const badLanes = [];
  for (const f of linkFiles){
    let src = read(f);
    // selftests deliberately name the rejected legacy suite; production code must not.
    if (f === 'node-tests/mesh-link.mjs') src = src.split('/* ── loopback self-test')[0];
    if (/['"](x25519|ml-kem-768|mlkem768|X25519MLKEM768)['"]/i.test(src)) badLanes.push(f);
  }
  check(badLanes.length === 0, 'no quoted x25519 / ml-kem-768 / X25519MLKEM768 lane in link code',
    'legacy lane literal in: ' + badLanes.join(', '));
  check(/SUITE_UNAVAILABLE/.test(read('node-tests/mesh-link.mjs')) &&
        /SUITE_MISMATCH/.test(read('node-tests/mesh-link.mjs')),
    'link layer fails closed with SUITE_UNAVAILABLE / SUITE_MISMATCH');
  check(/ml-dsa-87/.test(read('node-tests/mesh-link.mjs')) &&
        /slh-dsa-sha2-256f/.test(read('node-tests/mesh-link.mjs')) &&
        /identity-proof/.test(read('node-tests/mesh-link.mjs')) &&
        /ID_PROOF_DOMAIN/.test(read('node-tests/mesh-link.mjs')),
    'link identity requires ML-DSA-87 + SLH-DSA-SHA2-256f and signs a domain-separated identity proof');
  check(/peerRole/.test(read('node-tests/mesh-link.mjs')) && /ownFp/.test(read('node-tests/mesh-link.mjs')) &&
        /SELF_LINK/.test(read('node-tests/mesh-link.mjs')),
    'identity proof is bound to role + both fingerprints, and a self-fingerprint peer is refused');
  check(!/allowPq\s*=|requirePq\s*=/.test(read('node-tests/entangle-peer.mjs')) &&
        !/arg\('allow-pq'/.test(read('node-tests/entangle-peer.mjs')),
    'entangle-peer exposes no allow-pq / require-pq option');
}

/* 4. fabric wiring */
{
  const peer = read('node-tests/entangle-peer.mjs');
  check(peer.includes("from './mesh-link.mjs'"), 'entangle-peer imports the sealed link layer');
  check(/const SEALED = arg\('sealed', '1'\) !== '0'/.test(peer), 'sealed links are ON by default in entangle-peer');
  check(peer.includes('identityFp') && peer.includes('runtimeMlKem1024') && peer.includes('runtimeX448') &&
        peer.includes('runtimeMlDsa87') && peer.includes('runtimeSlhDsa256f') && peer.includes('SUITE_ID') && peer.includes("mode:"),
    'peer status publishes identity, fixed suite, runtime capabilities (incl. ML-DSA-87 + SLH-DSA) and link mode');
  check(!/key\s*:\s*l\.key\b/.test(peer) && !/out\.push\(\{[^\n]*key\s*:\s*r\.key\b/.test(peer),
    'entangle-peer /e91 and /bench HTTP responses omit per-link key material');
  check(/const STATUS_HOST = arg\('status-host', '127\.0\.0\.1'\)/.test(peer) &&
        /\.listen\(P_STA, STATUS_HOST/.test(peer) &&
        /const CONTROL_HOST = arg\('control-host', '127\.0\.0\.1'\)/.test(peer) &&
        /\.listen\(P_CTL, CONTROL_HOST/.test(peer),
    'entangle-peer binds /e91 status and the key-bearing control channel to loopback (127.0.0.1) by default');
  check(peer.includes('enforcePin'), 'peer pins the authenticated fingerprint (explicit or TOFU)');
  const cluster = read('node-tests/qkd-cluster.mjs');
  check(peer.includes('expectedName') && /sealInitiator\(c, m\.expect\)/.test(peer) &&
        /EXPECTED_NAME_REQUIRED/.test(peer) && /expect: resp\.name/.test(cluster) &&
        /PEER_NAME_MISMATCH/.test(read('node-tests/mesh-link.mjs')),
    'sealed dial requires the expected peer name, resolves pins by it, and rejects a different claimed name');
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
  check(/hybrid/i.test(deck) && /X448/.test(deck) && /ML-KEM-1024|MLKEM1024/i.test(deck) &&
        /FrodoKEM-1344/i.test(deck),
    'pitchdeck states the X448 + ML-KEM-1024 + FrodoKEM-1344-SHAKE triple hybrid');
  check(!/Post-quantum by default/i.test(deck), 'pitchdeck no longer claims unconditional post-quantum security');
  check(!/x25519\s*\+\s*ML-KEM-768/i.test(deck), 'pitchdeck no longer advertises the old link suite');

  const docPath = 'docs/secmesh-pq-posture.md';
  check(exists(docPath), 'posture doc exists (' + docPath + ')');
  if (exists(docPath)){
    const doc = read(docPath);
    for (const [needle, label] of [
      ['power-of-two', 'names the lattice family (power-of-two cyclotomic)'],
      ['no practical attack', 'states there is no practical attack on deployed algorithms'],
      ['ML-KEM-1024', 'names the deployed ML-KEM parameter set'],
      ['ML-DSA-87', 'names the module-lattice identity signature (FIPS 204)'],
      ['SLH-DSA-SHA2-256f', 'names the hash-based identity signature (FIPS 205)'],
      ['encrypted inside the sealed channel', 'records that identities travel encrypted'],
      ['responder-first', 'records the responder-first identity reveal'],
      ['X448', 'names the classical component'],
      ['FrodoKEM-1344-SHAKE', 'names the unstructured-lattice hedge'],
      ['SHAKE256', 'names the combiner KDF'],
      ['HKDF-SHA3-512', 'names the key schedule KDF'],
      ['HAWK', 'records the HAWK result'],
      ['no fallback', 'documents the fail-closed no-fallback rule'],
    ]) check(doc.includes(needle), 'posture doc ' + label, 'posture doc missing "' + needle + '"');

    const roadPath = 'docs/secmesh-roadmap.md';
    check(exists(roadPath) && /HQC/.test(read(roadPath)) && /external review/i.test(read(roadPath)) &&
          /Node 24/.test(read(roadPath)),
      'long-term roadmap exists and tracks HQC, the Node 24 run and external review');
    const readme = read('README.md');
    check(/## Crypto posture/.test(readme), 'README has a Crypto posture section');
    check(readme.includes('mesh-link.mjs') && readme.includes('pq-posture.mjs'), 'README lists the link layer and this gate');
    check(/TriHybrid|Tri-Hybrid/.test(readme) && /FrodoKEM-1344-SHAKE/.test(readme),
      'README names the triple-hybrid suite and Frodo hedge');
  }
}

console.log(fail
  ? `PQ-POSTURE-FAIL: ${fail} red / ${pass} green`
  : `PQ-POSTURE-OK: ${pass}/${pass} green · suite=${SUITE_ID} · ${KEX_LABEL} · no HAWK · claims tied to code`);
process.exit(fail ? 1 : 0);
