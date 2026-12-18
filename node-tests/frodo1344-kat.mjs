/* frodo1344-kat.mjs — known-answer test for the pure-JS FrodoKEM-1344-SHAKE.
 *
 * Vector source: the FrodoKEM team's reference KAT for the salted ISO
 * FrodoKEM-1344-SHAKE (bc-test-data pqc/crypto/frodo/frodokem1344shake.rsp,
 * count = 0). Only SHA-256 digests of the 21–43 KiB outputs are embedded so the
 * repository stays small; the randomness is the official NIST AES-256 CTR_DRBG
 * seeded with the KAT's 48-byte seed.
 *
 *   node node-tests/frodo1344-kat.mjs
 */
import crypto from 'node:crypto';
import { keypairFromSeed, encapsulateFrom, decapsulate } from './frodo1344.mjs';

const KAT_SEED = Buffer.from('061550234D158C5EC95595FE04EF7A25767F2E24CC2BC479D09D86DC9ABCFDE7056A8C266F9EF97ED08541DBD2E1FFA1', 'hex');
const WANT = {
  pk: '974d5514fb13114bb667527e84090b6de0dfeea01435c60a3edc570d331a5bd6',
  sk: '02d4f71096b36f46a903f77fcc9b7764366d9a8f84f06c9f86c464cf69526d8f',
  ct: 'aa07799759e87ad1d080b2d1eb31d11e3ef93e665df9a8bae5027f4e40fc7a46',
  ss: '3232ed9f7602c12677d40c3712ab1cb3f1c640ed0fccc49653d718f170a6c521',
};

// NIST AES-256 CTR_DRBG (Bassham 2017), matching the KAT harness.
function aesBlock(key, v){
  const c = crypto.createCipheriv('aes-256-ecb', key, null);
  c.setAutoPadding(false);
  return Buffer.concat([c.update(v), c.final()]);
}
function inc(buf){
  for (let j = buf.length - 1; j >= 0; j--){
    if (buf[j] === 0xff) buf[j] = 0;
    else { buf[j]++; break; }
  }
}
function makeDrbg(seed){
  let key = Buffer.alloc(32), v = Buffer.alloc(16);
  const update = (provided) => {
    const parts = [];
    for (let i = 0; i < 3; i++){ inc(v); parts.push(aesBlock(key, v)); }
    const temp = Buffer.concat(parts);
    if (provided) for (let i = 0; i < 48; i++) temp[i] ^= provided[i];
    key = temp.subarray(0, 32);
    v = temp.subarray(32, 48);
  };
  update(seed);
  return (len) => {
    const out = Buffer.alloc(len);
    for (let i = 0; i < len; i += 16){
      inc(v);
      aesBlock(key, v).copy(out, i, 0, Math.min(16, len - i));
    }
    update(null);
    return out;
  };
}

const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
let fail = 0;
const check = (label, got, want) => {
  const ok = got === want;
  if (!ok) fail++;
  console.log((ok ? 'OK   ' : 'FAIL ') + label + (ok ? '' : ` — got ${got}, want ${want}`));
};

const rng = makeDrbg(KAT_SEED);
const kp = keypairFromSeed(rng(112));
const enc = encapsulateFrom(kp.publicKey, rng(96));
const dec = decapsulate(kp.secretKey, enc.ciphertext);

check('pk digest matches reference KAT count 0', sha(kp.publicKey), WANT.pk);
check('sk digest matches reference KAT count 0', sha(kp.secretKey), WANT.sk);
check('ct digest matches reference KAT count 0', sha(enc.ciphertext), WANT.ct);
check('ss digest matches reference KAT count 0', sha(enc.sharedSecret), WANT.ss);
check('decapsulated ss matches reference KAT count 0', sha(dec), WANT.ss);

// Implicit rejection: tampered ct must yield SHAKE256(ct || s), not an error.
const bad = Buffer.from(enc.ciphertext); bad[7] ^= 0x80;
const rejected = decapsulate(kp.secretKey, bad);
const h = crypto.createHash('shake256', { outputLength: 32 });
h.update(bad); h.update(kp.secretKey.subarray(0, 32));
const expected = h.digest();
check('tampered ct gives implicit-rejection SHAKE256(ct || s)',
  crypto.createHash('sha256').update(rejected).digest('hex'),
  crypto.createHash('sha256').update(expected).digest('hex'));

console.log(fail ? `FRODO1344-KAT-FAIL: ${fail} red` : 'FRODO1344-KAT-OK: 6/6 green · ISO salted FrodoKEM-1344-SHAKE count 0');
process.exit(fail ? 1 : 0);
