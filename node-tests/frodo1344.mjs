/* frodo1344.mjs — FrodoKEM-1344-SHAKE (ISO/IEC 18033-2:2006/Amd 2:2026, Clause 14).
 *
 * Why this file exists: SecMesh's third key-agreement component must come from a
 * different assumption family than ML-KEM. FrodoKEM is plain unstructured LWE
 * (A*S + E over Z_q with a fresh random q x q matrix A derived from a public
 * seed, q = 2^16, noise sigma = 2.8). It uses no cyclotomic ring, no NTT and no
 * module structure, so a future improvement on power-of-two module lattices
 * does not transfer to it.
 *
 * This is a clean-room JavaScript port of the salted ISO parameter set
 * FrodoKEM-1344-SHAKE as specified in Clause 14 (BouncyCastle's ISO engine and
 * the FrodoKEM team reference were used as cross-checks):
 *   n = 1344, nbar = mbar = 8, D = 16, q = 2^16, B = 4, sigma = 2.8
 *   pk = seedA(16) || b(21504)                              = 21520 bytes
 *   sk = s(32) || pk(21520) || S^T(21504) || pkh(32)        = 43088 bytes
 *   ct = c1(21504) || c2(128) || salt(64)                   = 21696 bytes
 *   ss = 32 bytes (SHAKE256(ct || kbar))
 *   SHAKE256 for hashing / secret seeds, SHAKE128 for A generation.
 *   Salted Fujisaki-Okamoto transform (salt = 64 bytes, seedSE = 64 bytes).
 *
 * Constant-time notes (JS cannot give hard timing guarantees because of JIT and
 * GC, but the code avoids secret-dependent branches and table lookups):
 *   - noise sampling is a branchless linear scan over the fixed CDF table;
 *   - decapsulation re-encrypts and compares in full, then selects k' vs s
 *     with a branchless byte mask (no early exit, no throw on invalid ct);
 *   - matrix loops always run the full length; no secret-zero skipping.
 *
 * Verification: `node node-tests/frodo1344-kat.mjs` checks the FrodoKEM team's
 * reference KAT (counts 0–4, salted ISO FrodoKEM-1344-SHAKE) via NIST AES-256
 * CTR_DRBG, plus random/tampered round-trips and implicit rejection.
 */
import crypto from 'node:crypto';

export const FRODO1344_SHAKE = Object.freeze({
  name: 'FrodoKEM-1344-SHAKE',
  standard: 'ISO/IEC 18033-2:2006/Amd 2:2026 Clause 14',
  n: 1344, nbar: 8, mbar: 8, D: 16, q: 65536, B: 4,
  sigma: 2.8,
  publicKeyBytes: 21520,
  secretKeyBytes: 43088,
  ciphertextBytes: 21696,
  sharedSecretBytes: 32,
});

const N = 1344, NBAR = 8, MBAR = 8, D = 16, B_BITS = 4;
const SEED_A_BYTES = 16, LEN_MU = 32, LEN_SEED_SE = 64, LEN_SALT = 64, LEN_K = 32, LEN_PKH = 32;
const PK_BYTES = 21520, SK_BYTES = 43088, CT_BYTES = 21696, SS_BYTES = 32;
const C1_BYTES = (D * MBAR * N) / 8;          // 21504
const C2_BYTES = (D * MBAR * NBAR) / 8;       // 128
const ST_BYTES = 2 * N * NBAR;                // 21504
const KEYGEN_SEED_BYTES = 32 + 64 + 16;       // s || seedSE || z = 112
const ENCAPS_SEED_BYTES = LEN_MU + LEN_SALT;  // mu || salt = 96
// Noise CDF table (ISO/IEC 18033-2 Table 14.9-4, sigma = 2.8)
const CDF = Object.freeze([9142, 23462, 30338, 32361, 32725, 32765, 32767]);

function shake(alg, ...parts){
  const h = crypto.createHash(alg);
  for (const p of parts) h.update(p);
  return h.digest();
}
function shake256(...parts){ return shake('shake256', ...parts); }
function shake128(...parts){ return shake('shake128', ...parts); }

/* Deterministic SHAKE-exact output: Node's XOF needs outputLength in the hash
 * constructor, so these two helpers re-create it per call. */
function xof(alg, outLen, ...parts){
  const h = crypto.createHash(alg, { outputLength: outLen });
  for (const p of parts) h.update(p);
  return h.digest();
}
const xof256 = (outLen, ...parts) => xof('shake256', outLen, ...parts);
const xof128 = (outLen, ...parts) => xof('shake128', outLen, ...parts);

function bytesToLeWords(bytes){
  const n = bytes.length >>> 1;
  const w = new Uint16Array(n);
  for (let i = 0; i < n; i++) w[i] = bytes[2 * i] | (bytes[2 * i + 1] << 8);
  return w;
}

/* Frodo.Gen(seedA): each row i is SHAKE128(LE16(i) || seedA, 2n bytes), parsed
 * as n little-endian 16-bit values. */
function genMatrix(seedA){
  const A = new Uint16Array(N * N);
  const input = Buffer.alloc(2 + SEED_A_BYTES);
  seedA.copy(input, 2);
  for (let i = 0; i < N; i++){
    input[0] = i & 0xFF;
    input[1] = (i >>> 8) & 0xFF;
    const row = xof128(2 * N, input);
    const off = i * N;
    for (let j = 0; j < N; j++) A[off + j] = row[2 * j] | (row[2 * j + 1] << 8);
  }
  return A;
}

/* Branchless discrete-Gaussian sampler. Values are stored as uint16 two's
 * complement, which is exactly the mod-2^16 representation used in products
 * and in the S^T secret-key encoding. */
function sample(r, offset, count){
  const out = new Uint16Array(count);
  const cdfLen = CDF.length - 1;
  for (let i = 0; i < count; i++){
    const ri = r[offset + i];
    const prnd = ri >>> 1;          // drop LSB
    const sign = ri & 1;            // LSB selects sign
    let s = 0;
    for (let j = 0; j < cdfLen; j++) s += ((CDF[j] - prnd) >>> 31);
    s = ((-sign) ^ s) + sign;       // negate iff sign = 1
    out[i] = s & 0xFFFF;
  }
  return out;
}

/* Schoolbook matrix product mod 2^16. No zero-skipping: the inner loop length
 * is fixed so secret coefficients do not affect control flow. */
function mul(X, xRows, xCols, Y, yCols){
  const out = new Uint16Array(xRows * yCols);
  if (yCols === NBAR){
    for (let i = 0; i < xRows; i++){
      let a0 = 0, a1 = 0, a2 = 0, a3 = 0, a4 = 0, a5 = 0, a6 = 0, a7 = 0;
      const xoff = i * xCols;
      for (let k = 0; k < xCols; k++){
        const x = X[xoff + k];
        const yoff = k * NBAR;
        a0 += Math.imul(x, Y[yoff]);
        a1 += Math.imul(x, Y[yoff + 1]);
        a2 += Math.imul(x, Y[yoff + 2]);
        a3 += Math.imul(x, Y[yoff + 3]);
        a4 += Math.imul(x, Y[yoff + 4]);
        a5 += Math.imul(x, Y[yoff + 5]);
        a6 += Math.imul(x, Y[yoff + 6]);
        a7 += Math.imul(x, Y[yoff + 7]);
      }
      const o = i * NBAR;
      out[o] = a0 & 0xFFFF; out[o + 1] = a1 & 0xFFFF;
      out[o + 2] = a2 & 0xFFFF; out[o + 3] = a3 & 0xFFFF;
      out[o + 4] = a4 & 0xFFFF; out[o + 5] = a5 & 0xFFFF;
      out[o + 6] = a6 & 0xFFFF; out[o + 7] = a7 & 0xFFFF;
    }
    return out;
  }
  const acc = new Int32Array(yCols);
  for (let i = 0; i < xRows; i++){
    acc.fill(0);
    const xoff = i * xCols;
    for (let k = 0; k < xCols; k++){
      const x = X[xoff + k];
      const yoff = k * yCols;
      for (let j = 0; j < yCols; j++) acc[j] = (acc[j] + Math.imul(x, Y[yoff + j])) | 0;
    }
    const o = i * yCols;
    for (let j = 0; j < yCols; j++) out[o + j] = acc[j] & 0xFFFF;
  }
  return out;
}

function addModQ(X, Y, len = X.length){
  const out = new Uint16Array(len);
  for (let i = 0; i < len; i++) out[i] = (X[i] + Y[i]) & 0xFFFF;
  return out;
}

/* Frodo.Pack / Frodo.Unpack with D = 16: bit strings are copied MSB first, so
 * each 16-bit coefficient occupies two big-endian bytes in packed form. */
function pack16(values){
  const out = Buffer.alloc(values.length * 2);
  for (let i = 0; i < values.length; i++){
    out[2 * i] = (values[i] >>> 8) & 0xFF;
    out[2 * i + 1] = values[i] & 0xFF;
  }
  return out;
}
function unpack16(bytes, count){
  const out = new Uint16Array(count);
  for (let i = 0; i < count; i++) out[i] = (bytes[2 * i] << 8) | bytes[2 * i + 1];
  return out;
}

/* Encode(mu): each 4-byte little-endian word becomes 8 coefficients, lowest
 * nibble first, scaled by q/2^B = 2^12. */
function encodeMu(mu){
  const out = new Uint16Array(MBAR * NBAR);
  for (let i = 0; i < 8; i++){
    let temp = (mu[4 * i] | (mu[4 * i + 1] << 8) | (mu[4 * i + 2] << 16) | (mu[4 * i + 3] << 24)) >>> 0;
    for (let j = 0; j < 8; j++){
      out[i * 8 + j] = ((temp & 0xF) << 12) & 0xFFFF;
      temp = temp >>> 4;
    }
  }
  return out;
}

/* Decode(M): inverse of Encode, rounding to nearest. */
function decodeMu(M){
  const out = Buffer.alloc(LEN_MU);
  for (let i = 0; i < M.length; i++){
    const nib = (((M[i] + (1 << (D - B_BITS - 1))) >>> (D - B_BITS)) & 0xF);
    const byte = i >>> 1;
    if ((i & 1) === 0) out[byte] |= nib;
    else out[byte] |= (nib << 4);
  }
  return out;
}

/* ── key generation ────────────────────────────────────────────────────────── */

/* seed = s(32) || seedSE(64) || z(16), exactly the random bytes consumed by
 * KeyGen. Deterministic entry point for KATs and tests. */
export function keypairFromSeed(seed){
  if (!Buffer.isBuffer(seed) || seed.length !== KEYGEN_SEED_BYTES)
    throw new Error('frodo1344: keygen seed must be ' + KEYGEN_SEED_BYTES + ' bytes');
  const s = seed.subarray(0, 32);
  const seedSE = seed.subarray(32, 96);
  const z = seed.subarray(96, 112);

  const seedA = xof256(SEED_A_BYTES, z);
  const A = genMatrix(seedA);

  const rbytes = xof256(2 * N * NBAR * 2, Buffer.from([0x5F]), seedSE);
  const r = bytesToLeWords(rbytes);
  const ST = sample(r, 0, NBAR * N);                 // S^T is nbar x n
  const S = new Uint16Array(N * NBAR);
  for (let k = 0; k < NBAR; k++)
    for (let i = 0; i < N; i++) S[i * NBAR + k] = ST[k * N + i];
  const E = sample(r, N * NBAR, N * NBAR);

  let B = mul(A, N, N, S, NBAR);
  for (let i = 0; i < B.length; i++) B[i] = (B[i] + E[i]) & 0xFFFF;
  const b = pack16(B);
  const publicKey = Buffer.concat([seedA, b]);
  const pkh = xof256(LEN_PKH, publicKey);

  const secretKey = Buffer.alloc(SK_BYTES);
  s.copy(secretKey, 0);
  publicKey.copy(secretKey, 32);
  const stOff = 32 + PK_BYTES;
  for (let i = 0; i < ST.length; i++){
    secretKey[stOff + 2 * i] = ST[i] & 0xFF;
    secretKey[stOff + 2 * i + 1] = (ST[i] >>> 8) & 0xFF;
  }
  pkh.copy(secretKey, stOff + ST_BYTES);
  return { publicKey, secretKey };
}

export function keypair(){
  const seed = crypto.randomBytes(KEYGEN_SEED_BYTES);
  try { return keypairFromSeed(seed); }
  finally { seed.fill(0); }
}

/* ── encapsulation ─────────────────────────────────────────────────────────── */

/* randomness = mu(32) || salt(64), exactly the random bytes consumed by Encaps. */
export function encapsulateFrom(publicKey, randomness){
  if (!Buffer.isBuffer(publicKey) || publicKey.length !== PK_BYTES)
    throw new Error('frodo1344: public key must be ' + PK_BYTES + ' bytes');
  if (!Buffer.isBuffer(randomness) || randomness.length !== ENCAPS_SEED_BYTES)
    throw new Error('frodo1344: encaps randomness must be ' + ENCAPS_SEED_BYTES + ' bytes');
  const seedA = publicKey.subarray(0, SEED_A_BYTES);
  const b = publicKey.subarray(SEED_A_BYTES);
  const mu = randomness.subarray(0, LEN_MU);
  const salt = randomness.subarray(LEN_MU, LEN_MU + LEN_SALT);

  const pkh = xof256(LEN_PKH, publicKey);
  const seedSE_k = xof256(LEN_SEED_SE + LEN_K, pkh, mu, salt);
  const seedSE = seedSE_k.subarray(0, LEN_SEED_SE);
  const k = seedSE_k.subarray(LEN_SEED_SE, LEN_SEED_SE + LEN_K);

  const rbytes = xof256((2 * MBAR * N + MBAR * NBAR) * 2, Buffer.from([0x96]), seedSE);
  const r = bytesToLeWords(rbytes);
  const Sprime = sample(r, 0, MBAR * N);
  const Eprime = sample(r, MBAR * N, MBAR * N);
  const A = genMatrix(seedA);
  let Bprime = mul(Sprime, MBAR, N, A, N);
  for (let i = 0; i < Bprime.length; i++) Bprime[i] = (Bprime[i] + Eprime[i]) & 0xFFFF;
  const c1 = pack16(Bprime);

  const Epp = sample(r, 2 * MBAR * N, MBAR * NBAR);
  const B = unpack16(b, N * NBAR);
  let V = mul(Sprime, MBAR, N, B, NBAR);
  const encMu = encodeMu(mu);
  for (let i = 0; i < V.length; i++) V[i] = (V[i] + Epp[i] + encMu[i]) & 0xFFFF;
  const c2 = pack16(V);

  const ciphertext = Buffer.concat([c1, c2, salt]);
  const sharedSecret = xof256(SS_BYTES, ciphertext, k);
  return { ciphertext, sharedSecret };
}

export function encapsulate(publicKey){
  const randomness = crypto.randomBytes(ENCAPS_SEED_BYTES);
  try { return encapsulateFrom(publicKey, randomness); }
  finally { randomness.fill(0); }
}

/* ── decapsulation (implicit rejection, constant-time select) ──────────────── */

export function decapsulate(secretKey, ciphertext){
  if (!Buffer.isBuffer(secretKey) || secretKey.length !== SK_BYTES)
    throw new Error('frodo1344: secret key must be ' + SK_BYTES + ' bytes');
  if (!Buffer.isBuffer(ciphertext) || ciphertext.length !== CT_BYTES)
    throw new Error('frodo1344: ciphertext must be ' + CT_BYTES + ' bytes');

  const c1 = ciphertext.subarray(0, C1_BYTES);
  const c2 = ciphertext.subarray(C1_BYTES, C1_BYTES + C2_BYTES);
  const salt = ciphertext.subarray(C1_BYTES + C2_BYTES);
  const s = secretKey.subarray(0, 32);
  const seedA = secretKey.subarray(32, 32 + SEED_A_BYTES);
  const b = secretKey.subarray(32 + SEED_A_BYTES, 32 + PK_BYTES);
  const stOff = 32 + PK_BYTES;
  const ST = new Uint16Array(NBAR * N);
  for (let i = 0; i < ST.length; i++)
    ST[i] = secretKey[stOff + 2 * i] | (secretKey[stOff + 2 * i + 1] << 8);
  const pkh = secretKey.subarray(stOff + ST_BYTES, stOff + ST_BYTES + LEN_PKH);

  const Bprime = unpack16(c1, MBAR * N);
  const C = unpack16(c2, MBAR * NBAR);

  // M = C - B' * S, where S = (S^T)^T and S^T is nbar x n.
  const M = new Uint16Array(MBAR * NBAR);
  for (let i = 0; i < MBAR; i++){
    for (let k = 0; k < NBAR; k++){
      let acc = 0;
      for (let j = 0; j < N; j++) acc = (acc + Math.imul(Bprime[i * N + j], ST[k * N + j])) | 0;
      M[i * NBAR + k] = (C[i * NBAR + k] - acc) & 0xFFFF;
    }
  }
  const muPrime = decodeMu(M);

  const seedSE_k = xof256(LEN_SEED_SE + LEN_K, pkh, muPrime, salt);
  const seedSE = seedSE_k.subarray(0, LEN_SEED_SE);
  const kPrime = seedSE_k.subarray(LEN_SEED_SE, LEN_SEED_SE + LEN_K);

  const rbytes = xof256((2 * MBAR * N + MBAR * NBAR) * 2, Buffer.from([0x96]), seedSE);
  const r = bytesToLeWords(rbytes);
  const Sprime = sample(r, 0, MBAR * N);
  const Eprime = sample(r, MBAR * N, MBAR * N);
  const A = genMatrix(seedA);
  let Bpp = mul(Sprime, MBAR, N, A, N);
  for (let i = 0; i < Bpp.length; i++) Bpp[i] = (Bpp[i] + Eprime[i]) & 0xFFFF;
  const c1Check = pack16(Bpp);

  const Epp = sample(r, 2 * MBAR * N, MBAR * NBAR);
  const B = unpack16(b, N * NBAR);
  let V = mul(Sprime, MBAR, N, B, NBAR);
  const encMuPrime = encodeMu(muPrime);
  for (let i = 0; i < V.length; i++) V[i] = (V[i] + Epp[i] + encMuPrime[i]) & 0xFFFF;
  const c2Check = pack16(V);

  // Full-length comparison, no early exit: diff == 0 iff the ciphertext is valid.
  let diff = 0;
  for (let i = 0; i < C1_BYTES; i++) diff |= c1[i] ^ c1Check[i];
  for (let i = 0; i < C2_BYTES; i++) diff |= c2[i] ^ c2Check[i];
  const nz = (diff | -diff) >>> 31;       // 1 if diff != 0, else 0
  const mask = (nz - 1) & 0xFF;           // 0xFF if valid, 0x00 if invalid
  const kbar = Buffer.alloc(LEN_K);
  for (let i = 0; i < LEN_K; i++) kbar[i] = (kPrime[i] & mask) | (s[i] & (mask ^ 0xFF));

  const sharedSecret = xof256(SS_BYTES, ciphertext, kbar);
  kbar.fill(0);
  return sharedSecret;
}

export const _internal = Object.freeze({ genMatrix, sample, pack16, unpack16, encodeMu, decodeMu });
