/* frodo1344-kat.mjs — known-answer tests for the pure-JS FrodoKEM-1344-SHAKE.
 *
 * Vector source: the FrodoKEM team's reference KAT for the salted ISO
 * FrodoKEM-1344-SHAKE (bc-test-data pqc/crypto/frodo/frodokem1344shake.rsp,
 * counts 0–4). Only SHA-256 digests of the 21–43 KiB outputs are embedded so the
 * repository stays small; the randomness is the official NIST AES-256 CTR_DRBG
 * seeded with each KAT's 48-byte seed. Counts 1–4 were added on 2026-12-24 after
 * an external measurement noted that one vector was not enough coverage.
 *
 * Also runs 20 random keypair/encapsulate/decapsulate round-trips and 20 tampered
 * ciphertexts, which must never reproduce the shared secret.
 *
 *   node node-tests/frodo1344-kat.mjs
 */
import crypto from 'node:crypto';
import { keypairFromSeed, encapsulateFrom, keypair, encapsulate, decapsulate } from './frodo1344.mjs';

const VECTORS = [
  {
    count: 0,
    seed: '061550234D158C5EC95595FE04EF7A25767F2E24CC2BC479D09D86DC9ABCFDE7056A8C266F9EF97ED08541DBD2E1FFA1',
    pk: '974d5514fb13114bb667527e84090b6de0dfeea01435c60a3edc570d331a5bd6',
    sk: '02d4f71096b36f46a903f77fcc9b7764366d9a8f84f06c9f86c464cf69526d8f',
    ct: 'aa07799759e87ad1d080b2d1eb31d11e3ef93e665df9a8bae5027f4e40fc7a46',
    ss: '3232ed9f7602c12677d40c3712ab1cb3f1c640ed0fccc49653d718f170a6c521',
  },
  {
    count: 1,
    seed: 'D81C4D8D734FCBFBEADE3D3F8A039FAA2A2C9957E835AD55B22E75BF57BB556AC81ADDE6AEEB4A5A875C3BFCADFA958F',
    pk: '4ba76e7b901df4a9302aadd5b0c265235d5f08385ff14d7b3990a34cb8134c04',
    sk: 'd405d3d7dd5e860ba9d81e1684450aec2023a3a94382d7d36982852141d9fdda',
    ct: '4769cab26dc461b83ed0c99cc620b0df95b401e2fc1f169761f26fe81231e3aa',
    ss: 'cf7760ee034bc4d79295a13baf6ba9c30bcfd4a6e0b0256a78e9c4820aa79a07',
  },
  {
    count: 2,
    seed: '64335BF29E5DE62842C941766BA129B0643B5E7121CA26CFC190EC7DC3543830557FDD5C03CF123A456D48EFEA43C868',
    pk: '1b69ec45849d7ac6399f638ef395d3a3f667ab7b9e813a9605bc67074cffcae6',
    sk: '53f5d74b92ffc03b4dd2842fcc3cc00d832e734a652db8dd850f3c260b4ae6e9',
    ct: '838f13d37b64f3efb4dffc437f48065d52fd4b7100e15627c696947dd0dd1461',
    ss: '2817516ba70b2c3a283044115de808abfbaa16e1087ed11e138dfe95dc211d2f',
  },
  {
    count: 3,
    seed: '225D5CE2CEAC61930A07503FB59F7C2F936A3E075481DA3CA299A80F8C5DF9223A073E7B90E02EBF98CA2227EBA38C1A',
    pk: '23ad7dcfda42a551dc6d897f459df5516a1940ad8258b9665b1483641bb95771',
    sk: '30d352cde5ca1dec7ba006a1c7993f0ad0e2e9d30f21bb5747e2e53fb4ab057c',
    ct: '3525169e62f2d489a22e29e8f150f1b52495f923a1b041ce6315d950e1effd79',
    ss: '1b0044e6eb5cfd7a689a0b114477f320db2708198cf04142fa266758c6958fbc',
  },
  {
    count: 4,
    seed: 'EDC76E7C1523E3862552133FEA4D2AB05C69FB54A9354F0846456A2A407E071DF4650EC0E0A5666A52CD09462DBC51F9',
    pk: 'a5638f502dcdbbb2dc8fcad894c7589753535b7c307922944513f407840e625e',
    sk: '10afbbe8eea861b0104db188419113190398f70076acea69fb0f6c99ca7ce57f',
    ct: 'ca72eecbabdae1b073bdbad7ca995a8de954cfe690d0442b723d7367f5399c5c',
    ss: '9231f9c9cfd7dccfea29908a8c6ec7672b67ac08c50529ac233bb3db1f49ef50',
  },
];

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
const check = (label, ok, detail = '') => {
  if (!ok) fail++;
  console.log((ok ? 'OK   ' : 'FAIL ') + label + (ok ? '' : ' — ' + detail));
};

for (const vec of VECTORS){
  const rng = makeDrbg(Buffer.from(vec.seed, 'hex'));
  const kp = keypairFromSeed(rng(112));
  const enc = encapsulateFrom(kp.publicKey, rng(96));
  const dec = decapsulate(kp.secretKey, enc.ciphertext);
  const n = vec.count;
  check(`count ${n}: pk digest matches reference KAT`, sha(kp.publicKey) === vec.pk, sha(kp.publicKey));
  check(`count ${n}: sk digest matches reference KAT`, sha(kp.secretKey) === vec.sk, sha(kp.secretKey));
  check(`count ${n}: ct digest matches reference KAT`, sha(enc.ciphertext) === vec.ct, sha(enc.ciphertext));
  check(`count ${n}: ss digest matches reference KAT`, sha(enc.sharedSecret) === vec.ss, sha(enc.sharedSecret));
  check(`count ${n}: decapsulated ss matches reference KAT`, sha(dec) === vec.ss, sha(dec));
}

// Implicit rejection: tampered ct must yield SHAKE256(ct || s), not an error.
{
  const vec = VECTORS[0];
  const rng = makeDrbg(Buffer.from(vec.seed, 'hex'));
  const kp = keypairFromSeed(rng(112));
  const enc = encapsulateFrom(kp.publicKey, rng(96));
  const bad = Buffer.from(enc.ciphertext); bad[7] ^= 0x80;
  const rejected = decapsulate(kp.secretKey, bad);
  const h = crypto.createHash('shake256', { outputLength: 32 });
  h.update(bad); h.update(kp.secretKey.subarray(0, 32));
  const expected = h.digest();
  check('tampered ct gives implicit-rejection SHAKE256(ct || s)',
    crypto.createHash('sha256').update(rejected).digest('hex') ===
    crypto.createHash('sha256').update(expected).digest('hex'));
}

// Random round-trips: 20 of 20 must agree.
{
  let ok = 0;
  for (let i = 0; i < 20; i++){
    const kp = keypair();
    const enc = encapsulate(kp.publicKey);
    const ss = decapsulate(kp.secretKey, enc.ciphertext);
    if (ss.equals(enc.sharedSecret)) ok++;
  }
  check(`20 random key exchanges round-trip (${ok}/20)`, ok === 20, `${ok}/20 agreement`);
}

// Tampered ciphertexts: 20 of 20 must fail implicit rejection (wrong secret).
{
  const kp = keypair();
  const enc = encapsulate(kp.publicKey);
  let ok = 0;
  for (let i = 0; i < 20; i++){
    const bad = Buffer.from(enc.ciphertext);
    const pos = crypto.randomInt(0, bad.length);
    bad[pos] ^= 0x01;
    const ss = decapsulate(kp.secretKey, bad);
    if (!ss.equals(enc.sharedSecret)) ok++;
  }
  check(`20 tampered ciphertexts rejected by implicit rejection (${ok}/20)`, ok === 20, `${ok}/20 rejected`);
}

const total = VECTORS.length * 5 + 3;
console.log(fail ? `FRODO1344-KAT-FAIL: ${fail} red / ${total - fail} green`
                 : `FRODO1344-KAT-OK: ${total}/${total} green · ISO salted FrodoKEM-1344-SHAKE KAT counts 0–${VECTORS.length - 1} + random/tamper`);
process.exit(fail ? 1 : 0);
