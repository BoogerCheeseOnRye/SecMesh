/* hybrid-suite.mjs — SecMesh-TriHybrid-v2: the fixed, non-negotiable suite.
 *
 * Three independent key-agreement components, all mandatory:
 *
 *   1. X448 (Curve448, RFC 7748)          native node:crypto  -> 56-byte secret
 *      High classical margin (~224-bit), rigid parameters (no unexplained seed
 *      or committee curve). Replaces X25519 and forbids every NIST P-curve.
 *   2. ML-KEM-1024 (FIPS 203, Cat. 5)     native node:crypto  -> 32-byte secret
 *      Highest standardized ML-KEM parameter set. There is NO ML-KEM-768 lane
 *      and NO classical-only fallback: a runtime without X448 + ML-KEM-1024
 *      fails closed (SUITE_UNAVAILABLE).
 *   3. FrodoKEM-1344-SHAKE (ISO salted)   pure JS frodo1344   -> 32-byte secret
 *      Unstructured LWE over Z_65536 with a fresh random matrix A: no
 *      cyclotomic ring, no NTT, no module structure. Hedges the structured
 *      module-lattice family used by ML-KEM.
 *
 * Combiner (exact):
 *   lp(label, value) = u8(len(label)) || label || u32be(len(value)) || value
 *   IKM = SHAKE256(
 *       "SecMesh-TriHybrid-v2|combiner-ikm|" ||
 *       lp("X448",          ss_x448)   ||
 *       lp("MLKEM1024",     ss_mlkem)  ||
 *       lp("FRODO1344SHAKE",ss_frodo)  ||
 *       lp("TRANSCRIPT",    transcript), 64)
 *   key_A2B = HKDF-SHA3-512(ikm = IKM, salt = transcript,
 *               info = "SecMesh-TriHybrid-v2|traffic|A->B", 32)
 *   key_B2A = HKDF-SHA3-512(ikm = IKM, salt = transcript,
 *               info = "SecMesh-TriHybrid-v2|traffic|B->A", 32)
 *
 * Security: the KDF is a random oracle / dual-PRF over independent,
 * length-prefixed secrets. The traffic key is unpredictable if ANY ONE of
 * X448, ML-KEM-1024 or FrodoKEM-1344-SHAKE holds. An attacker must therefore
 * break all three components to recover a session key (in particular, breaking
 * at least two of the three is never enough). The transcript is bound into
 * both the combiner and the HKDF salt, so handshakes cannot be spliced or
 * replayed across sessions. The HKDF info strings give direction separation;
 * the "SecMesh-TriHybrid-v2" prefix gives cross-protocol separation.
 *
 * X448 and ML-KEM-1024 run in OpenSSL (constant-time native code). The pure-JS
 * FrodoKEM code avoids secret-dependent branches/table indices, but JavaScript
 * JIT and GC cannot offer hard constant-time guarantees; see docs for scope.
 */
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';
import * as frodo from './frodo1344.mjs';

export const SUITE_ID = 'SecMesh-TriHybrid-v2';
export const X448_TYPE = 'x448';
export const MLKEM_TYPE = 'ml-kem-1024';
export const MLKEM_SK_TYPE = 'ml-kem-1024';
export const FRODO_NAME = frodo.FRODO1344_SHAKE.name;

export const SIZES = Object.freeze({
  x448PublicDer: 68,          // SPKI DER for X.448 public key
  x448Secret: 56,
  mlkemPublicDer: 1590,       // SPKI DER for ML-KEM-1024 public key
  mlkemCiphertext: 1568,
  mlkemSecret: 32,
  frodoPublicKey: frodo.FRODO1344_SHAKE.publicKeyBytes,     // 21520
  frodoSecretKey: frodo.FRODO1344_SHAKE.secretKeyBytes,     // 43088
  frodoCiphertext: frodo.FRODO1344_SHAKE.ciphertextBytes,   // 21696
  frodoSecret: frodo.FRODO1344_SHAKE.sharedSecretBytes,     // 32
});

export const KEX_LABEL = 'x448+ml-kem-1024+frodokem-1344-shake';
export const COMBINER_IKM_LABEL = 'SecMesh-TriHybrid-v2|combiner-ikm|';
export const KEY_A2B_INFO = 'SecMesh-TriHybrid-v2|traffic|A->B';
export const KEY_B2A_INFO = 'SecMesh-TriHybrid-v2|traffic|B->A';

const SHAKE_ALG = 'shake256';
const HKDF_HASH = 'sha3-512';

/* ── capability probe (fail-closed: every required native primitive) ───────── */

let _caps = null;
export function capabilities(){
  if (_caps) return _caps;
  const hasKeyType = (type) => {
    try { crypto.generateKeyPairSync(type); return true; } catch (e) { return false; }
  };
  const hasHash = (h) => {
    try { crypto.createHash(h, h.startsWith('shake') ? { outputLength: 32 } : undefined); return true; }
    catch (e) { return false; }
  };
  const cap = {
    x448: hasKeyType(X448_TYPE),
    mlkem1024: hasKeyType(MLKEM_TYPE),
    ed25519: hasKeyType('ed25519'),
    mlDsa87: hasKeyType('ml-dsa-87'),
    slhDsa256f: hasKeyType('slh-dsa-sha2-256f'),
    shake256: hasHash('shake256'),
    shake128: hasHash('shake128'),
    hkdfSha3_512: (() => { try { crypto.hkdfSync(HKDF_HASH, Buffer.alloc(32), Buffer.alloc(32), Buffer.alloc(8), 32); return true; } catch (e) { return false; } })(),
    frodokem: true,             // pure JS module is always present
    chacha20Poly1305: crypto.getCiphers().includes('chacha20-poly1305'),
  };
  cap.available = cap.x448 && cap.mlkem1024 && cap.ed25519 && cap.mlDsa87 && cap.slhDsa256f && cap.shake256 && cap.shake128 && cap.hkdfSha3_512;
  _caps = Object.freeze(cap);
  return _caps;
}

export function requireSuite(){
  const c = capabilities();
  if (!c.available){
    const missing = ['x448', 'mlkem1024', 'ed25519', 'mlDsa87', 'slhDsa256f', 'shake256', 'shake128', 'hkdfSha3_512'].filter(k => !c[k]);
    const err = new Error('SecMesh-TriHybrid-v2 requires Node/OpenSSL with ' + missing.join(', ') +
      ' — no fallback lane exists');
    err.code = 'SUITE_UNAVAILABLE';
    throw err;
  }
  return c;
}

/* ── constant-time helpers ─────────────────────────────────────────────────── */

export function ctEqual(a, b){
  if (!a || !b || a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a[i] ^ b[i];
  return d === 0;
}

export function zeroize(...bufs){
  for (const b of bufs) if (Buffer.isBuffer(b) && typeof b.fill === 'function') b.fill(0);
}

/* ── length-prefixed framing (no ambiguity between concatenated fields) ────── */

function u32be(n){
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n >>> 0, 0);
  return b;
}
function lp(label, value){
  const l = Buffer.isBuffer(label) ? label : Buffer.from(String(label), 'utf8');
  const v = Buffer.isBuffer(value) ? value : Buffer.from(value);
  if (l.length > 255) throw new Error('label too long');
  return Buffer.concat([Buffer.from([l.length]), l, u32be(v.length), v]);
}

export function labeledHash(outLen, domain, ...parts){
  const h = crypto.createHash(SHAKE_ALG, { outputLength: outLen });
  h.update(lp('DOMAIN', Buffer.from(String(domain), 'utf8')));
  for (const p of parts) h.update(lp('PART', p));
  return h.digest();
}

/* ── primitive wrappers ────────────────────────────────────────────────────── */

export function generateX448(){
  const kp = crypto.generateKeyPairSync(X448_TYPE);
  return {
    privateKey: kp.privateKey,
    publicKey: kp.publicKey,
    publicDer: kp.publicKey.export({ type: 'spki', format: 'der' }),
  };
}

export function x448Shared(privateKey, peerPublicDer){
  if (!Buffer.isBuffer(peerPublicDer) || peerPublicDer.length !== SIZES.x448PublicDer)
    throw new Error('x448 public key must be ' + SIZES.x448PublicDer + ' SPKI DER bytes');
  const peer = crypto.createPublicKey({ key: peerPublicDer, format: 'der', type: 'spki' });
  const ss = crypto.diffieHellman({ privateKey, publicKey: peer });
  if (ss.length !== SIZES.x448Secret) throw new Error('x448 shared secret size mismatch');
  return ss;
}

export function generateMlKem1024(){
  const kp = crypto.generateKeyPairSync(MLKEM_TYPE);
  return {
    privateKey: kp.privateKey,
    publicKey: kp.publicKey,
    publicDer: kp.publicKey.export({ type: 'spki', format: 'der' }),
  };
}

export function mlkemEncapsulate(peerPublicDer){
  if (!Buffer.isBuffer(peerPublicDer) || peerPublicDer.length !== SIZES.mlkemPublicDer)
    throw new Error('ml-kem-1024 public key must be ' + SIZES.mlkemPublicDer + ' SPKI DER bytes');
  const pub = crypto.createPublicKey({ key: peerPublicDer, format: 'der', type: 'spki' });
  const enc = crypto.encapsulate(pub);
  const ciphertext = Buffer.from(enc.ciphertext);
  const sharedSecret = Buffer.from(enc.sharedKey);
  if (ciphertext.length !== SIZES.mlkemCiphertext || sharedSecret.length !== SIZES.mlkemSecret)
    throw new Error('ml-kem-1024 encapsulation size mismatch');
  return { ciphertext, sharedSecret };
}

export function mlkemDecapsulate(privateKey, ciphertext){
  if (!Buffer.isBuffer(ciphertext) || ciphertext.length !== SIZES.mlkemCiphertext)
    throw new Error('ml-kem-1024 ciphertext must be ' + SIZES.mlkemCiphertext + ' bytes');
  const ss = Buffer.from(crypto.decapsulate(privateKey, ciphertext));
  if (ss.length !== SIZES.mlkemSecret) throw new Error('ml-kem-1024 shared secret size mismatch');
  return ss;
}

export const frodokem = Object.freeze({
  keypair: frodo.keypair,
  keypairFromSeed: frodo.keypairFromSeed,
  encapsulate: frodo.encapsulate,
  encapsulateFrom: frodo.encapsulateFrom,
  decapsulate: frodo.decapsulate,
  params: frodo.FRODO1344_SHAKE,
});

/* ── the combiner ──────────────────────────────────────────────────────────── */

/* combineSecrets -> { keyAB, keyBA } (32-byte ChaCha20-Poly1305 keys).
 * `transcript` is the 64-byte SHAKE256 handshake transcript hash. */
export function combineSecrets({ x448Secret, mlkemSecret, frodoSecret, transcript }){
  if (!Buffer.isBuffer(x448Secret) || x448Secret.length !== SIZES.x448Secret)
    throw new Error('combiner: X448 secret must be 56 bytes');
  if (!Buffer.isBuffer(mlkemSecret) || mlkemSecret.length !== SIZES.mlkemSecret)
    throw new Error('combiner: ML-KEM-1024 secret must be 32 bytes');
  if (!Buffer.isBuffer(frodoSecret) || frodoSecret.length !== SIZES.frodoSecret)
    throw new Error('combiner: FrodoKEM-1344 secret must be 32 bytes');
  if (!Buffer.isBuffer(transcript) || transcript.length < 32)
    throw new Error('combiner: transcript hash missing');

  const h = crypto.createHash(SHAKE_ALG, { outputLength: 64 });
  h.update(COMBINER_IKM_LABEL);
  h.update(lp('X448', x448Secret));
  h.update(lp('MLKEM1024', mlkemSecret));
  h.update(lp('FRODO1344SHAKE', frodoSecret));
  h.update(lp('TRANSCRIPT', transcript));
  const ikm = h.digest();

  try {
    const keyAB = Buffer.from(crypto.hkdfSync(HKDF_HASH, ikm, transcript, KEY_A2B_INFO, 32));
    const keyBA = Buffer.from(crypto.hkdfSync(HKDF_HASH, ikm, transcript, KEY_B2A_INFO, 32));
    return { keyAB, keyBA };
  } finally {
    zeroize(ikm);
  }
}

/* ── built-in self-test ────────────────────────────────────────────────────── */

async function selfTest(){
  let pass = 0, fail = 0;
  const ok = (cond, msg) => { if (cond){ pass++; console.log('OK   ' + msg); } else { fail++; console.log('FAIL ' + msg); } };
  const throws = (fn) => { try { fn(); return false; } catch (e) { return true; } };

  const caps = capabilities();
  ok(caps.x448, 'X448 available in node:crypto');
  ok(caps.mlkem1024, 'ML-KEM-1024 available in node:crypto');
  ok(caps.ed25519, 'Ed25519 available in node:crypto');
  ok(caps.mlDsa87, 'ML-DSA-87 available in node:crypto');
  ok(caps.slhDsa256f, 'SLH-DSA-SHA2-256f available in node:crypto');
  ok(caps.shake256 && caps.shake128, 'SHAKE256 + SHAKE128 available');
  ok(caps.hkdfSha3_512, 'HKDF-SHA3-512 available');
  ok(caps.available, 'full TriHybrid suite available (fail-closed if not)');

  // X448
  const a = generateX448(), b = generateX448();
  const sx = x448Shared(a.privateKey, b.publicDer), sx2 = x448Shared(b.privateKey, a.publicDer);
  ok(sx.length === 56 && ctEqual(sx, sx2), 'X448 agreement matches (56-byte secret)');

  // ML-KEM-1024
  const mk = generateMlKem1024();
  const me = mlkemEncapsulate(mk.publicDer);
  const ms = mlkemDecapsulate(mk.privateKey, me.ciphertext);
  ok(me.ciphertext.length === 1568 && ctEqual(me.sharedSecret, ms), 'ML-KEM-1024 encaps/decaps match (32-byte secret)');

  // FrodoKEM-1344-SHAKE
  const fk = frodokem.keypair();
  const fe = frodokem.encapsulate(fk.publicKey);
  const fs = frodokem.decapsulate(fk.secretKey, fe.ciphertext);
  ok(fk.publicKey.length === 21520 && fe.ciphertext.length === 21696 && ctEqual(fe.sharedSecret, fs),
     'FrodoKEM-1344-SHAKE encaps/decaps match (32-byte secret)');
  const badCt = Buffer.from(fe.ciphertext); badCt[1234] ^= 0x01;
  const fsBad = frodokem.decapsulate(fk.secretKey, badCt);
  ok(!ctEqual(fsBad, fe.sharedSecret), 'FrodoKEM-1344 rejects a tampered ciphertext (implicit rejection)');

  // combiner
  const transcript = labeledHash(64, 'SecMesh-TriHybrid-v2|selftest-transcript', Buffer.from('x'));
  const base = combineSecrets({ x448Secret: sx, mlkemSecret: me.sharedSecret, frodoSecret: fs, transcript });
  ok(base.keyAB.length === 32 && base.keyBA.length === 32 && !ctEqual(base.keyAB, base.keyBA),
     'combiner derives distinct 32-byte A->B and B->A keys');
  const again = combineSecrets({ x448Secret: sx, mlkemSecret: me.sharedSecret, frodoSecret: fs, transcript });
  ok(ctEqual(base.keyAB, again.keyAB) && ctEqual(base.keyBA, again.keyBA), 'combiner is deterministic');

  const flip = (buf, i = 0, bit = 1) => { const c = Buffer.from(buf); c[i] ^= bit; return c; };
  const variants = {
    x448: combineSecrets({ x448Secret: flip(sx), mlkemSecret: me.sharedSecret, frodoSecret: fs, transcript }),
    mlkem: combineSecrets({ x448Secret: sx, mlkemSecret: flip(me.sharedSecret), frodoSecret: fs, transcript }),
    frodo: combineSecrets({ x448Secret: sx, mlkemSecret: me.sharedSecret, frodoSecret: flip(fs), transcript }),
    transcript: combineSecrets({ x448Secret: sx, mlkemSecret: me.sharedSecret, frodoSecret: fs, transcript: flip(transcript) }),
  };
  ok(!ctEqual(base.keyAB, variants.x448.keyAB), 'changing the X448 secret changes the session key');
  ok(!ctEqual(base.keyAB, variants.mlkem.keyAB), 'changing the ML-KEM-1024 secret changes the session key');
  ok(!ctEqual(base.keyAB, variants.frodo.keyAB), 'changing the FrodoKEM-1344 secret changes the session key');
  ok(!ctEqual(base.keyAB, variants.transcript.keyAB), 'changing the transcript changes the session key');
  const swapped = combineSecrets({ x448Secret: sx, mlkemSecret: fs, frodoSecret: me.sharedSecret, transcript });
  ok(!ctEqual(base.keyAB, swapped.keyAB), 'equal-length component secrets are domain-separated by labels');
  ok(throws(() => combineSecrets({ x448Secret: sx.subarray(1), mlkemSecret: me.sharedSecret, frodoSecret: fs, transcript })),
     'combiner rejects a wrong-size X448 secret');
  ok(throws(() => mlkemEncapsulate(Buffer.alloc(1568))), 'ML-KEM-1024 wrapper rejects wrong-size public key');
  ok(throws(() => frodokem.decapsulate(fk.secretKey, fe.ciphertext.subarray(1))), 'FrodoKEM rejects wrong-size ciphertext');

  console.log(fail ? `HYBRID-SUITE-FAIL: ${fail} red / ${pass} green`
                   : `HYBRID-SUITE-OK: ${pass}/${pass} green · ${SUITE_ID} · ${KEX_LABEL}`);
  return fail ? 1 : 0;
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain && process.argv.includes('--selftest')) process.exit(await selfTest());
