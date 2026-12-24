/* mesh-link.mjs — authenticated, encrypted link layer for the entanglement fabric.
 *
 * PROTOCOL v4 — one fixed suite, no negotiation, no classical fallback:
 *
 *   suite         SecMesh-TriHybrid-v2
 *   key agreement ephemeral X448  ⊕  ML-KEM-1024  ⊕  FrodoKEM-1344-SHAKE
 *                 (see hybrid-suite.mjs for the exact combiner and frodo1344.mjs
 *                 for the unstructured-LWE third component)
 *   combiner      SHAKE256 over length-prefixed labelled secrets + transcript,
 *                 then HKDF-SHA3-512 with the transcript as salt and distinct
 *                 "A->B" / "B->A" info strings (32-byte keys each)
 *   identity      hybrid Ed25519 + ML-DSA-87 + SLH-DSA-SHA2-256f identity per
 *                 node (all three mandatory), persisted 0600, peer pinned by a
 *                 fingerprint over all three public keys; the responder reveals
 *                 its identity first, the initiator reveals its own only after
 *                 the responder identity (and any pin) verifies; signatures
 *                 cover the role, BOTH fingerprints and the full transcript h2,
 *                 and a peer presenting this node's own fingerprint is refused
 *                 (SELF_LINK)
 *   transcript    SHAKE256, domain-separated ("hello" 32 bytes, "transcript" 64 bytes)
 *   transport     u32be length-prefixed frames, ChaCha20-Poly1305, 64-bit counter
 *                 nonce, seq + direction bound in the AAD, strict next-counter
 *                 (replay, reorder and tamper close the link)
 *   rigidity      v1 (X25519⊕ML-KEM-768), v2, v3 and any classical-only or
 *                 ML-KEM-768 lane are rejected (SUITE_MISMATCH / BAD_HELLO).
 *                 `allowPq` and `requirePq` no longer exist; passing old flags
 *                 changes nothing. If node:crypto lacks X448, ML-KEM-1024,
 *                 Ed25519, ML-DSA-87, SLH-DSA-SHA2-256f or the KDFs the
 *                 handshake fails closed with SUITE_UNAVAILABLE.
 *
 * Identity privacy is partial by design: flight 1/2 are unauthenticated key
 * agreement, the responder reveals its identity first, and an initiator reveals
 * its identity only after the responder's identity verifies against its pin.
 * An active attacker who completes the key exchange with a TOFU peer (no pin)
 * still learns identities; passive eavesdroppers never do.
 *
 * Security: the session key stays unpredictable if ANY ONE of X448,
 * ML-KEM-1024 or FrodoKEM-1344-SHAKE holds. An attacker must break all three
 * components to recover it. Breaking structured module lattices (ML-KEM-1024)
 * leaves X448 and unstructured-LWE FrodoKEM-1344-SHAKE; breaking X448 leaves
 * both post-quantum components; breaking unstructured LWE leaves ML-KEM-1024
 * and X448.
 *
 * Honest scope: this is an un-reviewed bespoke handshake inside a demo bundle,
 * not a standardized wire format. It stops the network attacker in the fabric's
 * threat model; it does not protect a host whose identity key files are stolen.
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
import {
  SUITE_ID, KEX_LABEL, SIZES,
  capabilities as suiteCapabilities, requireSuite,
  generateX448, x448Shared, generateMlKem1024, mlkemEncapsulate, mlkemDecapsulate,
  frodokem, labeledHash, combineSecrets, zeroize, ctEqual,
} from './hybrid-suite.mjs';

export { SUITE_ID, KEX_LABEL };
export const LINK_VERSION = 4;
export const CIPHER = 'chacha20-poly1305';
export const KEM_TYPE = 'ml-kem-1024';
export const IDENTITY_SCHEME = 'ed25519+ml-dsa-87+slh-dsa-sha2-256f';
export const HANDSHAKE_MAX = 64 * 1024;          // preamble frame cap
export const FRAME_MAX = 8 * 1024 * 1024;        // max sealed frame (bulk fabric payloads)
const AAD_PREFIX = 'SecMesh-TriHybrid-v2|frame|';
const HELLO_DOMAIN = 'SecMesh-TriHybrid-v2|hello';
const TRANSCRIPT_DOMAIN_STR = 'SecMesh-TriHybrid-v2|transcript';
const ID_PROOF_DOMAIN = 'SecMesh-TriHybrid-v2|identity-proof';
const ID_FP_LABEL = 'SecMesh-Identity-v4';
const SIZES_FIXED = Object.freeze({
  ed25519Spki: 44, mlDsa87Spki: 2614, slhDsa256fSpki: 82, nonce: 32,
  ed25519Sig: 64, mlDsa87Sig: 4627, slhDsa256fSig: 49856,
});

export function capabilities(){
  return suiteCapabilities();
}

/* Fingerprint over all three identity public keys (SPKI DER), length-framed
 * under a versioned label so the three keys can never be swapped or dropped. */
export function fingerprint(pub){
  const ed = pub && pub.ed25519, ml = pub && pub.mlDsa87, slh = pub && pub.slhDsa256f;
  if (!Buffer.isBuffer(ed) || !Buffer.isBuffer(ml) || !Buffer.isBuffer(slh))
    throw new LinkError('BAD_IDENTITY', 'fingerprint requires Ed25519, ML-DSA-87 and SLH-DSA-SHA2-256f public keys');
  const h = crypto.createHash('sha256');
  const part = (label, buf) => {
    const l = Buffer.alloc(4); l.writeUInt32BE(buf.length, 0);
    h.update(label); h.update(l); h.update(buf);
  };
  h.update(ID_FP_LABEL + '|');
  part('ed25519', ed);
  part('ml-dsa-87', ml);
  part('slh-dsa-sha2-256f', slh);
  return h.digest('hex');
}
export function shortFp(fp){ return fp ? fp.slice(0, 16) : '—'; }

/* Proof input is bound to the signer's role, the peer's role, BOTH fingerprints
 * and the full transcript hash h2. A proof cannot be reflected back to the
 * signer, replayed for another peer, or moved between initiator and responder. */
function identityProofMessage(ctx){
  const meta = Buffer.from(canon({
    v: LINK_VERSION, suite: SUITE_ID,
    role: ctx.role, peerRole: ctx.peerRole,
    ownFp: ctx.ownFp, peerFp: ctx.peerFp,
  }), 'utf8');
  return labeledHash(64, ID_PROOF_DOMAIN, meta, ctx.transcriptHash);
}

/* All three identity signatures are mandatory: a valid Ed25519 signature alone,
 * or Ed25519 + ML-DSA-87 without the hash-based SLH-DSA signature, is rejected. */
export function signIdentityProof(identity, ctx){
  const msg = identityProofMessage(ctx);
  return {
    ed25519: crypto.sign(null, msg, identity.ed25519Priv),
    mlDsa87: crypto.sign(null, msg, identity.mlDsaPriv),
    slhDsa256f: crypto.sign(null, msg, identity.slhDsaPriv),
  };
}
export function verifyIdentityProof(pub, ctx, sig){
  const msg = identityProofMessage(ctx);
  const check = (der, s) => {
    try {
      if (!Buffer.isBuffer(der) || !Buffer.isBuffer(s)) return false;
      const key = crypto.createPublicKey({ key: der, format: 'der', type: 'spki' });
      return crypto.verify(null, msg, key, s) === true;
    } catch (e) { return false; }
  };
  const ed25519 = check(pub && pub.ed25519, sig && sig.ed25519);
  const mlDsa87 = check(pub && pub.mlDsa87, sig && sig.mlDsa87);
  const slhDsa256f = check(pub && pub.slhDsa256f, sig && sig.slhDsa256f);
  return { ed25519, mlDsa87, slhDsa256f, ok: ed25519 && mlDsa87 && slhDsa256f };
}

export function linkDir(dir){
  const d = dir || process.env.SECMESH_LINK_DIR || path.join(os.homedir(), '.secmesh');
  fs.mkdirSync(d, { recursive: true, mode: 0o700 });
  return d;
}

/* Generate-or-load this node's hybrid identity: an Ed25519 key (legacy file
 * `<name>.key`), an ML-DSA-87 key (`<name>.mldsa87.key`) and a hash-based
 * SLH-DSA-SHA2-256f key (`<name>.slhdsa256f.key`). The private keys never leave
 * their files (mode 0600). All three keys are mandatory; there is no
 * classical-only or ML-DSA-only identity lane. */
export function loadIdentity({ dir, name = 'node' } = {}){
  const d = linkDir(dir);
  const base = String(name).replace(/[^A-Za-z0-9_.-]/g, '_');
  const edFile = path.join(d, base + '.key');
  const mlFile = path.join(d, base + '.mldsa87.key');
  const slhFile = path.join(d, base + '.slhdsa256f.key');
  const loadOrCreate = (file, type) => {
    if (fs.existsSync(file))
      return crypto.createPrivateKey({ key: fs.readFileSync(file, 'utf8'), format: 'pem', type: 'pkcs8' });
    const priv = crypto.generateKeyPairSync(type).privateKey;
    fs.writeFileSync(file, priv.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
    return priv;
  };
  const ed25519Priv = loadOrCreate(edFile, 'ed25519');
  const mlDsaPriv = loadOrCreate(mlFile, 'ml-dsa-87');
  const slhDsaPriv = loadOrCreate(slhFile, 'slh-dsa-sha2-256f');
  const edDer = crypto.createPublicKey(ed25519Priv).export({ type: 'spki', format: 'der' });
  const mlDer = crypto.createPublicKey(mlDsaPriv).export({ type: 'spki', format: 'der' });
  const slhDer = crypto.createPublicKey(slhDsaPriv).export({ type: 'spki', format: 'der' });
  if (edDer.length !== SIZES_FIXED.ed25519Spki || mlDer.length !== SIZES_FIXED.mlDsa87Spki ||
      slhDer.length !== SIZES_FIXED.slhDsa256fSpki)
    throw new LinkError('BAD_IDENTITY', 'identity key sizes are wrong');
  const pub = { ed25519: edDer, mlDsa87: mlDer, slhDsa256f: slhDer };
  return { ed25519Priv, mlDsaPriv, slhDsaPriv, pub, fp: fingerprint(pub), file: edFile, mlFile, slhFile };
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
function b64(buf){ return Buffer.isBuffer(buf) ? buf.toString('base64') : buf; }
function unb64(s){ return Buffer.from(String(s || ''), 'base64'); }

function requireBuf(b64field, expected, label, code = 'BAD_HELLO'){
  if (typeof b64field !== 'string' || !b64field.length)
    throw new LinkError(code, label + ' missing');
  const b = unb64(b64field);
  if (b.length !== expected)
    throw new LinkError(code, `${label} must be ${expected} bytes, got ${b.length}`);
  // Reject non-canonical base64 so two encodings cannot hash differently.
  if (b.toString('base64') !== b64field)
    throw new LinkError(code, label + ' is not canonical base64');
  return b;
}

function suiteCheck(obj){
  if (!obj || obj.v !== LINK_VERSION)
    throw new LinkError('BAD_HELLO', `unsupported link version ${obj && obj.v} (this node speaks v${LINK_VERSION} only)`);
  if (obj.suite !== SUITE_ID)
    throw new LinkError('SUITE_MISMATCH', `peer suite ${JSON.stringify(obj.suite)} != ${SUITE_ID}`);
}

function parseFrame(frame, label){
  let msg;
  try { msg = JSON.parse(frame.toString('utf8')); }
  catch (e) { throw new LinkError('BAD_HELLO', label + ' is not valid JSON'); }
  if (!msg || typeof msg !== 'object' || Array.isArray(msg))
    throw new LinkError('BAD_HELLO', label + ' must be a JSON object');
  return msg;
}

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
    this.meta = meta;                     // { role, peerFp, peerName, suite, kex, pq, cipher }
    this.closed = false;
  }
  _nonce(seq){
    const n = Buffer.alloc(12);
    n.writeBigUInt64BE(BigInt(seq), 4);
    return n;
  }
  _aad(seq){ return Buffer.from(AAD_PREFIX + seq); }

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

function deriveMeta(role, peerFp, peerName){
  return {
    role, peerFp, peerName,
    suite: SUITE_ID,
    kex: KEX_LABEL,
    pq: true,
    classicalBits: 224,
    pqCategory: 5,
    hedge: frodokem.params.name,
    identity: IDENTITY_SCHEME,
    pqIdentity: true,
    cipher: CIPHER,
  };
}

/* Combine the three secrets, wipe them, and split traffic keys by role. */
function finishKeys(role, { x448Secret, mlkemSecret, frodoSecret, transcript }){
  const { keyAB, keyBA } = combineSecrets({ x448Secret, mlkemSecret, frodoSecret, transcript });
  zeroize(x448Secret, mlkemSecret, frodoSecret);
  return role === 'A' ? { txKey: keyAB, rxKey: keyBA } : { txKey: keyBA, rxKey: keyAB };
}

/* Parse and validate a sealed identity frame: exact key sizes, canonical base64,
 * expected role, and a fingerprint that matches the presented keys. */
function parseIdentityFrame(msg, expectRole){
  if (!msg || msg.op !== 'link-id') throw new LinkError('BAD_CONFIRM', 'missing identity exchange');
  if (msg.v !== LINK_VERSION || msg.suite !== SUITE_ID) throw new LinkError('BAD_CONFIRM', 'identity exchange suite mismatch');
  if (msg.role !== expectRole)
    throw new LinkError('BAD_CONFIRM', `identity role ${JSON.stringify(msg.role)} != ${expectRole}`);
  if (!msg.id || typeof msg.id !== 'object') throw new LinkError('BAD_CONFIRM', 'missing identity');
  const ed = requireBuf(msg.id.ed25519, SIZES_FIXED.ed25519Spki, 'identity Ed25519 key', 'BAD_CONFIRM');
  const ml = requireBuf(msg.id.mlDsa87, SIZES_FIXED.mlDsa87Spki, 'identity ML-DSA-87 key', 'BAD_CONFIRM');
  const slh = requireBuf(msg.id.slhDsa256f, SIZES_FIXED.slhDsa256fSpki, 'identity SLH-DSA-SHA2-256f key', 'BAD_CONFIRM');
  const pub = { ed25519: ed, mlDsa87: ml, slhDsa256f: slh };
  const fp = fingerprint(pub);
  if (msg.fp !== fp) throw new LinkError('BAD_CONFIRM', 'identity fingerprint mismatch');
  return { pub, fp };
}

/* Resolve an expected fingerprint: a literal string, or a resolver function
 * that maps the peer's clear name to a stored/out-of-band pin. The resolver
 * runs before the initiator sends its own link-id. */
function resolveExpectedFp(expectedFp, peerName){
  return typeof expectedFp === 'function' ? expectedFp(peerName) : expectedFp;
}

/* Refuse a peer that claims this node's own fingerprint, and enforce any pin. */
function acceptPeerFp(peerFp, ownFp, expectedFp){
  if (peerFp === ownFp) throw new LinkError('SELF_LINK', 'peer presented this node\'s own identity');
  if (expectedFp && expectedFp !== peerFp)
    throw new LinkError('PIN_MISMATCH', `peer fingerprint ${shortFp(peerFp)} != pinned ${shortFp(expectedFp)}`);
}

/* Key confirmation + identity exchange, all inside the sealed channel.
 *
 * Order (responder-first identity reveal):
 *   B -> A  link-id     (B's three public keys + fingerprint)
 *   A       verifies B's fingerprint/self/pin BEFORE sending anything of its own
 *   A -> B  link-id     (A's three public keys + fingerprint)
 *   B       verifies A's fingerprint/self/pin
 *   A <-> B link-confirm (role + both fingerprints + h2 signed by Ed25519,
 *                         ML-DSA-87 and SLH-DSA-SHA2-256f)
 * No identity material or signature appears in the clear handshake flights. */
async function confirm(link, identity, expectedFp, transcriptHash, expectedName){
  const role = link.meta.role;
  // Pins are looked up by the name the dialler EXPECTED, never only by the
  // name the peer claims in its clear hello: a rogue responder that calls
  // itself something unpinned must not turn a pinned dial into TOFU.
  const pinName = expectedName || link.meta.peerName;
  const peerRole = role === 'A' ? 'B' : 'A';
  const ownIdFrame = () => ({
    op: 'link-id', v: LINK_VERSION, suite: SUITE_ID, role,
    fp: identity.fp,
    id: {
      ed25519: b64(identity.pub.ed25519),
      mlDsa87: b64(identity.pub.mlDsa87),
      slhDsa256f: b64(identity.pub.slhDsa256f),
    },
  });
  let peer;
  if (role === 'B'){
    await link.send(ownIdFrame());
    peer = parseIdentityFrame(await link.recv(), 'A');
    acceptPeerFp(peer.fp, identity.fp, resolveExpectedFp(expectedFp, pinName));
  } else {
    peer = parseIdentityFrame(await link.recv(), 'B');
    acceptPeerFp(peer.fp, identity.fp, resolveExpectedFp(expectedFp, pinName));
    await link.send(ownIdFrame());
  }
  const ctx = { role, peerRole, transcriptHash, ownFp: identity.fp, peerFp: peer.fp };
  const proof = signIdentityProof(identity, ctx);
  await link.send({
    op: 'link-confirm', v: LINK_VERSION, suite: SUITE_ID, role,
    fp: identity.fp, peerFp: peer.fp,
    sig: {
      ed25519: b64(proof.ed25519),
      mlDsa87: b64(proof.mlDsa87),
      slhDsa256f: b64(proof.slhDsa256f),
    },
  });
  const got = await link.recv();
  if (!got || got.op !== 'link-confirm') throw new LinkError('BAD_CONFIRM', 'missing key confirmation');
  if (got.v !== LINK_VERSION || got.suite !== SUITE_ID) throw new LinkError('BAD_CONFIRM', 'key confirmation suite mismatch');
  if (got.role !== peerRole) throw new LinkError('BAD_CONFIRM', 'key confirmation role mismatch');
  if (got.fp !== peer.fp || got.peerFp !== identity.fp)
    throw new LinkError('BAD_CONFIRM', 'key confirmation identity binding mismatch');
  if (!got.sig || typeof got.sig !== 'object') throw new LinkError('BAD_CONFIRM', 'missing identity signature');
  const sigEd = requireBuf(got.sig.ed25519, SIZES_FIXED.ed25519Sig, 'identity Ed25519 signature', 'BAD_CONFIRM');
  const sigMl = requireBuf(got.sig.mlDsa87, SIZES_FIXED.mlDsa87Sig, 'identity ML-DSA-87 signature', 'BAD_CONFIRM');
  const sigSlh = requireBuf(got.sig.slhDsa256f, SIZES_FIXED.slhDsa256fSig, 'identity SLH-DSA-SHA2-256f signature', 'BAD_CONFIRM');
  /* The peer signed from its own perspective: its role, our role, its
   * fingerprint as ownFp and ours as peerFp. */
  const verifyCtx = { role: peerRole, peerRole: role, transcriptHash, ownFp: peer.fp, peerFp: identity.fp };
  const v = verifyIdentityProof(peer.pub, verifyCtx, { ed25519: sigEd, mlDsa87: sigMl, slhDsa256f: sigSlh });
  if (!v.ed25519) throw new LinkError('BAD_SIGNATURE', 'Ed25519 identity signature invalid');
  if (!v.mlDsa87) throw new LinkError('BAD_SIGNATURE', 'ML-DSA-87 identity signature invalid');
  if (!v.slhDsa256f) throw new LinkError('BAD_SIGNATURE', 'SLH-DSA-SHA2-256f identity signature invalid');
  link.meta.peerFp = peer.fp;
  return link;
}

const HANDSHAKE_TIMEOUT = 20000;

/* Initiator (fabric role 'A'): offer ephemeral X448 + ML-KEM-1024 + FrodoKEM-1344
 * public keys, prove identity. No allowPq / requirePq options exist. */
async function _handshakeInitiator(sock, { identity, name = 'node', expectedFp, expectedName } = {}){
  if (!identity || !identity.ed25519Priv || !identity.mlDsaPriv || !identity.slhDsaPriv)
    throw new LinkError('NO_IDENTITY', 'handshake requires a hybrid Ed25519 + ML-DSA-87 + SLH-DSA-SHA2-256f identity');
  requireSuite();
  const reader = new FrameReader(sock, { max: HANDSHAKE_MAX });
  const caps = requireSuite();

  const eph = generateX448();
  const mlkem = generateMlKem1024();
  const frodoKp = frodokem.keypair();
  const hello = {
    v: LINK_VERSION, suite: SUITE_ID, name, role: 'A',
    eph: b64(eph.publicDer),
    mlkem: b64(mlkem.publicDer),
    frodo: b64(frodoKp.publicKey),
    nonce: b64(crypto.randomBytes(SIZES_FIXED.nonce)),
  };
  const h1 = labeledHash(32, HELLO_DOMAIN, Buffer.from(canon(hello), 'utf8'));
  await reader.write(Buffer.from(JSON.stringify({ hello })));

  const f2 = await reader.read(HANDSHAKE_TIMEOUT);
  const msg2 = parseFrame(f2, 'responder preamble');
  const b = msg2.b;
  suiteCheck(b);
  if (b.role !== undefined && b.role !== 'B') throw new LinkError('BAD_HELLO', 'responder role malformed');
  if (expectedName !== undefined && b.name !== expectedName)
    throw new LinkError('PEER_NAME_MISMATCH', `responder name ${JSON.stringify(b.name)} != expected ${JSON.stringify(expectedName)}`);

  const h2 = labeledHash(64, TRANSCRIPT_DOMAIN_STR, h1, Buffer.from(canon(b), 'utf8'));

  const peerEph = requireBuf(b.eph, SIZES.x448PublicDer, 'X448 public key');
  const mlkemCt = requireBuf(b.mlkemct, SIZES.mlkemCiphertext, 'ML-KEM-1024 ciphertext');
  const frodoCt = requireBuf(b.frodoct, SIZES.frodoCiphertext, 'FrodoKEM-1344 ciphertext');

  const x448Secret = x448Shared(eph.privateKey, peerEph);
  const mlkemSecret = mlkemDecapsulate(mlkem.privateKey, mlkemCt);
  const frodoSecret = frodokem.decapsulate(frodoKp.secretKey, frodoCt);
  frodoKp.secretKey.fill(0);

  const keys = finishKeys('A', { x448Secret, mlkemSecret, frodoSecret, transcript: h2 });
  const meta = deriveMeta('A', null, b.name || 'peer');
  const link = new SealedLink(sock, reader, { ...keys, meta });
  return confirm(link, identity, expectedFp, h2, expectedName);
}

/* Responder (fabric role 'B'): verify the offer, encapsulate to both KEM public
 * keys, prove identity. */
async function _handshakeResponder(sock, { identity, name = 'peer', expectedFp, expectedName } = {}){
  if (!identity || !identity.ed25519Priv || !identity.mlDsaPriv || !identity.slhDsaPriv)
    throw new LinkError('NO_IDENTITY', 'handshake requires a hybrid Ed25519 + ML-DSA-87 + SLH-DSA-SHA2-256f identity');
  requireSuite();
  const reader = new FrameReader(sock, { max: HANDSHAKE_MAX });
  const f1 = await reader.read(HANDSHAKE_TIMEOUT);
  const msg1 = parseFrame(f1, 'initiator preamble');
  const hello = msg1.hello;
  suiteCheck(hello);
  if (hello.role !== 'A') throw new LinkError('BAD_HELLO', 'initiator role malformed');
  if (expectedName !== undefined && hello.name !== expectedName)
    throw new LinkError('PEER_NAME_MISMATCH', `initiator name ${JSON.stringify(hello.name)} != expected ${JSON.stringify(expectedName)}`);

  const h1 = labeledHash(32, HELLO_DOMAIN, Buffer.from(canon(hello), 'utf8'));

  const peerEph = requireBuf(hello.eph, SIZES.x448PublicDer, 'X448 public key');
  const peerMlkem = requireBuf(hello.mlkem, SIZES.mlkemPublicDer, 'ML-KEM-1024 public key');
  const peerFrodo = requireBuf(hello.frodo, SIZES.frodoPublicKey, 'FrodoKEM-1344 public key');

  const eph = generateX448();
  const mlkemEnc = mlkemEncapsulate(peerMlkem);
  const frodoEnc = frodokem.encapsulate(peerFrodo);
  const b = {
    v: LINK_VERSION, suite: SUITE_ID, name, role: 'B',
    eph: b64(eph.publicDer),
    mlkemct: b64(mlkemEnc.ciphertext),
    frodoct: b64(frodoEnc.ciphertext),
    nonce: b64(crypto.randomBytes(SIZES_FIXED.nonce)),
  };
  const h2 = labeledHash(64, TRANSCRIPT_DOMAIN_STR, h1, Buffer.from(canon(b), 'utf8'));
  await reader.write(Buffer.from(JSON.stringify({ b })));

  const x448Secret = x448Shared(eph.privateKey, peerEph);
  const keys = finishKeys('B', {
    x448Secret, mlkemSecret: mlkemEnc.sharedSecret, frodoSecret: frodoEnc.sharedSecret, transcript: h2,
  });
  const meta = deriveMeta('B', null, hello.name || 'peer');
  const link = new SealedLink(sock, reader, { ...keys, meta });
  return confirm(link, identity, expectedFp, h2, expectedName);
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

async function rawPair(){
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'secmesh-link-'));
  const ida = loadIdentity({ dir, name: 'a' }), idb = loadIdentity({ dir, name: 'b' });
  const srv = net.createServer(); await new Promise(r => srv.listen(0, '127.0.0.1', r));
  const port = srv.address().port, acc = new Promise(r => srv.once('connection', r));
  const cA = net.connect(port, '127.0.0.1'); const sockB = await acc;
  return { dir, ida, idb, cA, sockB, srv };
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
  console.log(`mesh-link selftest — node ${process.version} · x448=${caps.x448} mlkem1024=${caps.mlkem1024} mlDsa87=${caps.mlDsa87} slhDsa256f=${caps.slhDsa256f} frodo=js chaCha=${caps.chacha20Poly1305}`);
  if (!caps.available){
    bad('runtime lacks required primitives — fail-closed; cannot run selftest');
    console.log(`MESH-LINK-FAIL: ${fail} red / ${pass} green`);
    return 1;
  }

  // 1. honest link: fixed tri-hybrid suite, sealed both ways
  const t0 = performance.now();
  const { la, lb, idA, idB } = await loopbackPair();
  const hsMs = performance.now() - t0;
  const wantKex = 'x448+ml-kem-1024+frodokem-1344-shake';
  (la.meta.suite === SUITE_ID && lb.meta.suite === SUITE_ID &&
   la.meta.kex === wantKex && lb.meta.kex === wantKex &&
   la.meta.pq === true && lb.meta.pq === true)
    ? ok(`handshake suite=${la.meta.suite} kex=${la.meta.kex} (${hsMs.toFixed(0)} ms loopback)`)
    : bad('suite/lane metadata wrong: ' + JSON.stringify([la.meta, lb.meta]));
  (la.meta.peerFp === idB.fp && lb.meta.peerFp === idA.fp) ? ok('both sides authenticated the pinned identity') : bad('peer fingerprints wrong');
  (la.meta.identity === IDENTITY_SCHEME && lb.meta.identity === IDENTITY_SCHEME &&
   la.meta.pqIdentity === true && lb.meta.pqIdentity === true)
    ? ok(`identity is hybrid Ed25519 + ML-DSA-87 + SLH-DSA-SHA2-256f (${IDENTITY_SCHEME}) — PQ + hash-based authentication`)
    : bad('identity metadata wrong: ' + JSON.stringify([la.meta.identity, lb.meta.identity]));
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

  // 3. replay: inject an already-consumed frame back at B
  {
    const { cA, sockB, ida, idb, srv } = await rawPair();
    const [a, b] = await Promise.all([
      handshakeInitiator(cA, { identity: ida, name: 'a' }),
      handshakeResponder(sockB, { identity: idb }),
    ]);
    const origWrite = a.reader.write.bind(a.reader);
    const captured = [];
    a.reader.write = async (buf) => { captured.push(Buffer.from(buf)); return origWrite(buf); };
    await a.send({ op: 'replay-me' });
    await b.recv();
    a.reader.write = origWrite;
    const hdr = Buffer.alloc(4); hdr.writeUInt32BE(captured[0].length, 0);
    cA.write(Buffer.concat([hdr, captured[0]]));
    await expectThrow('replayed frame rejected', 'FRAME_REJECTED', () => b.recv());
    a.close(); b.close(); srv.close();
  }

  // 4. tamper: flip a bit inside a sealed frame
  {
    const { cA, sockB, ida, idb, srv } = await rawPair();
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
    const { cA, sockB, ida, idb, srv } = await rawPair();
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
    const edB64 = ida.pub.ed25519.toString('base64'), mlB64 = ida.pub.mlDsa87.toString('base64'),
          slhB64 = ida.pub.slhDsa256f.toString('base64');
    const idLeak = wire.includes(ida.fp) || wire.includes(edB64) || wire.includes(mlB64) ||
                   wire.includes(slhB64) || wire.includes(mlB64.slice(0, 40)) ||
                   wire.includes(edB64.slice(0, 32)) || wire.includes(slhB64.slice(0, 32));
    !idLeak ? ok('identities and signatures never appear in the clear (encrypted inside the handshake)')
            : bad('identity material visible on the wire before encryption');
    a.close(); b.close(); srv.close();
  }

  // 6. rigidity: no classical opt-out, legacy version/suite rejected, no downgrade
  {
    const { la: opt } = await loopbackPair({ allowPq: false, requirePq: false }, { allowPq: false, requirePq: false });
    (opt.meta.kex === wantKex && opt.meta.pq === true)
      ? ok('legacy allowPq/requirePq options are inert — suite stays tri-hybrid')
      : bad('legacy options changed the suite: ' + JSON.stringify(opt.meta));
    opt.close();

    // send a crafted hello to a fresh responder and collect its error code
    const probeResponder = async (hello) => {
      const { cA, sockB, srv } = await rawPair();
      const resp = handshakeResponder(sockB, { identity: loadIdentity({ dir: fs.mkdtempSync(path.join(os.tmpdir(), 'secmesh-link-')), name: 'b' }) })
        .then(() => ({ ok: true })).catch(e => ({ ok: false, code: e.code, msg: e.message }));
      const payload = Buffer.from(JSON.stringify({ hello }));
      const hdr = Buffer.alloc(4); hdr.writeUInt32BE(payload.length, 0);
      cA.write(Buffer.concat([hdr, payload]));
      const r = await resp;
      cA.destroy(); srv.close();
      return r;
    };
    const eA = generateX448(), mA = generateMlKem1024(), fA = frodokem.keypair();
    const baseHello = {
      v: LINK_VERSION, suite: SUITE_ID, name: 'probe', role: 'A',
      eph: eA.publicDer.toString('base64'), mlkem: mA.publicDer.toString('base64'),
      frodo: fA.publicKey.toString('base64'), nonce: crypto.randomBytes(32).toString('base64'),
    };
    const legacyHello = { ...baseHello, v: 1, suite: 'X25519MLKEM768' };
    let r = await probeResponder(legacyHello);
    (!r.ok && r.code === 'BAD_HELLO') ? ok('legacy v1 hello rejected (' + r.code + ')') : bad('legacy hello accepted: ' + JSON.stringify(r));
    const v2Hello = { ...baseHello, v: 2 };
    r = await probeResponder(v2Hello);
    (!r.ok && r.code === 'BAD_HELLO') ? ok('legacy v2 (cleartext Ed25519 identity) hello rejected (' + r.code + ')')
                                       : bad('legacy v2 hello accepted: ' + JSON.stringify(r));
    const v3Hello = { ...baseHello, v: 3 };
    r = await probeResponder(v3Hello);
    (!r.ok && r.code === 'BAD_HELLO') ? ok('legacy v3 (unbound identity proof) hello rejected (' + r.code + ')')
                                       : bad('legacy v3 hello accepted: ' + JSON.stringify(r));
    const oldSuiteHello = { ...baseHello, suite: 'X25519MLKEM768' };
    r = await probeResponder(oldSuiteHello);
    (!r.ok && r.code === 'SUITE_MISMATCH') ? ok('old X25519MLKEM768 suite rejected (' + r.code + ')') : bad('old suite accepted: ' + JSON.stringify(r));
    const noFrodo = { ...baseHello, frodo: null };
    r = await probeResponder(noFrodo);
    (!r.ok && r.code === 'BAD_HELLO') ? ok('hello without FrodoKEM-1344 component rejected (' + r.code + ')') : bad('2-of-3 hello accepted: ' + JSON.stringify(r));
    const noMlkem = { ...baseHello, mlkem: '' };
    r = await probeResponder(noMlkem);
    (!r.ok && r.code === 'BAD_HELLO') ? ok('hello without ML-KEM-1024 component rejected (' + r.code + ')') : bad('hello without ML-KEM accepted: ' + JSON.stringify(r));
    const badFrodoLen = { ...baseHello, frodo: Buffer.alloc(100).toString('base64') };
    r = await probeResponder(badFrodoLen);
    (!r.ok && r.code === 'BAD_HELLO') ? ok('hello with truncated FrodoKEM key rejected (' + r.code + ')') : bad('truncated Frodo key accepted: ' + JSON.stringify(r));
    eA.privateKey = null; fA.secretKey.fill(0);
  }

  // 7. identity proof: role + both fingerprints + transcript; three signatures
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'secmesh-link-'));
    const idX = loadIdentity({ dir, name: 'x' });
    const idY = loadIdentity({ dir, name: 'y' });
    const other = loadIdentity({ dir, name: 'attacker' });
    const h = labeledHash(64, 'SecMesh-TriHybrid-v2|selftest-transcript', Buffer.from('t'));
    const ctx = { role: 'A', peerRole: 'B', transcriptHash: h, ownFp: idX.fp, peerFp: idY.fp };
    const sig = signIdentityProof(idX, ctx);
    const good = verifyIdentityProof(idX.pub, ctx, sig);
    const badEd = Buffer.from(sig.ed25519); badEd[0] ^= 1;
    const badMl = Buffer.from(sig.mlDsa87); badMl[10] ^= 1;
    const badSlh = Buffer.from(sig.slhDsa256f); badSlh[100] ^= 1;
    const otherH = Buffer.from(h); otherH[0] ^= 1;
    const vEd = verifyIdentityProof(idX.pub, ctx, { ...sig, ed25519: badEd });
    const vMl = verifyIdentityProof(idX.pub, ctx, { ...sig, mlDsa87: badMl });
    const vSlh = verifyIdentityProof(idX.pub, ctx, { ...sig, slhDsa256f: badSlh });
    const swappedRole = verifyIdentityProof(idX.pub, { ...ctx, role: 'B', peerRole: 'A' }, sig);
    const swappedFp = verifyIdentityProof(idX.pub, { ...ctx, ownFp: idY.fp, peerFp: idX.fp }, sig);
    const vH = verifyIdentityProof(idX.pub, { ...ctx, transcriptHash: otherH }, sig);
    (good.ok && good.ed25519 && good.mlDsa87 && good.slhDsa256f &&
     !vEd.ok && !vEd.ed25519 && vEd.mlDsa87 && vEd.slhDsa256f &&
     !vMl.ok && vMl.ed25519 && !vMl.mlDsa87 && vMl.slhDsa256f &&
     !vSlh.ok && vSlh.ed25519 && vSlh.mlDsa87 && !vSlh.slhDsa256f &&
     !swappedRole.ok && !swappedFp.ok && !vH.ok)
      ? ok('identity proof needs all three signatures and is bound to role, both fingerprints and transcript')
      : bad('identity proof binding wrong: ' + JSON.stringify({ good, vEd, vMl, vSlh, swappedRole, swappedFp, vH }));

    // rogue peers: advertise the real public keys but sign with another key
    const rogueSlh = { ...idX, slhDsaPriv: other.slhDsaPriv };
    await expectThrow('peer with forged SLH-DSA identity signature rejected', 'BAD_SIGNATURE',
      () => loopbackPair({ identity: rogueSlh }));
    const rogueMl = { ...idX, mlDsaPriv: other.mlDsaPriv };
    await expectThrow('peer with forged ML-DSA-87 identity signature rejected', 'BAD_SIGNATURE',
      () => loopbackPair({ identity: rogueMl }));
    const rogueEd = { ...idX, ed25519Priv: other.ed25519Priv };
    await expectThrow('peer with forged Ed25519 identity signature rejected', 'BAD_SIGNATURE',
      () => loopbackPair({ identity: rogueEd }));

    // reflection / self-identity: a peer holding this node's own identity is refused
    await expectThrow('peer presenting this node\'s own fingerprint rejected', 'SELF_LINK',
      () => loopbackPair({ identity: idX }, { identity: idX }));
  }

  // 8. responder-first identity reveal: a wrong pin reveals nothing about the initiator
  {
    const { cA, sockB, ida, idb, srv } = await rawPair();
    let aWrites = 0;
    const ow = cA.write.bind(cA);
    cA.write = (...args) => { aWrites++; return ow(...args); };
    const pA = handshakeInitiator(cA, { identity: ida, name: 'a', expectedFp: '00'.repeat(32) })
      .then(() => ({ ok: true })).catch(e => ({ ok: false, code: e.code }));
    const pB = handshakeResponder(sockB, { identity: idb })
      .then(() => ({ ok: true })).catch(e => ({ ok: false, code: e.code }));
    const [ra, rb] = await Promise.all([pA, pB]);
    (!ra.ok && ra.code === 'PIN_MISMATCH' && aWrites === 1)
      ? ok('responder-first reveal: initiator with a wrong pin sends only its hello (no identity)')
      : bad('initiator revealed identity despite pin failure: ' + JSON.stringify({ ra, rb, aWrites }));
    srv.close();
  }

  // 8b. a pin resolver is keyed by the responder's clear name and blocks reveal
  {
    const ida = loadIdentity({ dir: fs.mkdtempSync(path.join(os.tmpdir(), 'secmesh-link-')), name: 'a' });
    const idb = loadIdentity({ dir: fs.mkdtempSync(path.join(os.tmpdir(), 'secmesh-link-')), name: 'b' });
    const srv = net.createServer(); await new Promise(r => srv.listen(0, '127.0.0.1', r));
    const cA = net.connect(srv.address().port, '127.0.0.1');
    const sockB = await new Promise(r => srv.once('connection', r));
    let seenName = null, aWrites = 0;
    const ow = cA.write.bind(cA);
    cA.write = (...args) => { aWrites++; return ow(...args); };
    const pinFor = (name) => { seenName = name; return '00'.repeat(32); };
    const pA = handshakeInitiator(cA, { identity: ida, name: 'a', expectedFp: pinFor })
      .then(() => ({ ok: true })).catch(e => ({ ok: false, code: e.code }));
    const pB = handshakeResponder(sockB, { identity: idb })
      .then(() => ({ ok: true })).catch(e => ({ ok: false, code: e.code }));
    const [ra] = await Promise.all([pA, pB]);
    srv.close();
    (seenName === 'peer' && !ra.ok && ra.code === 'PIN_MISMATCH' && aWrites === 1)
      ? ok('pin resolver keyed by responder name: wrong resolved pin sends only the hello')
      : bad('pin resolver failed: ' + JSON.stringify({ seenName, ra, aWrites }));
  }

  // 8c. expected peer name: a rogue responder that claims another name is refused
  // before the initiator reveals identity, and pins resolve by the EXPECTED name
  {
    const ida = loadIdentity({ dir: fs.mkdtempSync(path.join(os.tmpdir(), 'secmesh-link-')), name: 'a' });
    const idb = loadIdentity({ dir: fs.mkdtempSync(path.join(os.tmpdir(), 'secmesh-link-')), name: 'b' });
    const srv = net.createServer(); await new Promise(r => srv.listen(0, '127.0.0.1', r));
    const cA = net.connect(srv.address().port, '127.0.0.1');
    const sockB = await new Promise(r => srv.once('connection', r));
    let aWrites = 0, resolvedFor = null;
    const ow = cA.write.bind(cA);
    cA.write = (...args) => { aWrites++; return ow(...args); };
    const pA = handshakeInitiator(cA, { identity: ida, name: 'a', expectedName: 'b', expectedFp: (n) => { resolvedFor = n; return '00'.repeat(32); } })
      .then(() => ({ ok: true })).catch(e => ({ ok: false, code: e.code }));
    const pB = handshakeResponder(sockB, { identity: idb }) // claims the default name 'peer', not 'b'
      .then(() => ({ ok: true })).catch(e => ({ ok: false, code: e.code }));
    const [ra] = await Promise.all([pA, pB]);
    srv.close();
    (resolvedFor === null && !ra.ok && ra.code === 'PEER_NAME_MISMATCH' && aWrites === 1)
      ? ok('expected peer name: responder claiming another name rejected before identity reveal')
      : bad('expected peer name test failed: ' + JSON.stringify({ resolvedFor, ra, aWrites }));
  }

  // 9. TOFU pins once, then refuses a changed key
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'secmesh-link-'));
    const first = pinPeer({ dir, name: 'box', fp: 'aa'.repeat(32) });
    (first.first === true) ? ok('TOFU records the first fingerprint') : bad('TOFU did not record');
    try { pinPeer({ dir, name: 'box', fp: 'bb'.repeat(32) }); bad('TOFU accepted a changed key'); }
    catch (e) { (e.code === 'PIN_MISMATCH' ? ok : bad)('TOFU refuses a changed key — ' + e.code); }
  }

  console.log(fail ? `MESH-LINK-FAIL: ${fail} red / ${pass} green`
                   : `MESH-LINK-OK: ${pass}/${pass} green (suite=${SUITE_ID}, kex=${wantKex}, combiner=SHAKE256+HKDF-SHA3-512)`);
  return fail ? 1 : 0;
}

if (process.argv.includes('--selftest')) process.exit(await selftest());
