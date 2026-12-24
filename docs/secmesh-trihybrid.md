# SecMesh-TriHybrid-v2 — sealed-link key agreement design

Status: 2026-12-24 (link protocol v4). This document specifies the key-agreement,
combiner and identity proof used by `node-tests/mesh-link.mjs` (protocol v4).
It replaces the earlier X25519 ⊕ ML-KEM-768 / HKDF-SHA256 link and the v2/v3
handshakes. Parameters are fixed; there is no negotiation, no fallback lane and
no "flexible" parameter mode.

## 1. Why this is deliberately not X25519MLKEM768

X25519MLKEM768 is the current internet default (TLS hybrid group). SecMesh keeps
it only where the local OpenSSL TLS stack exposes it (`node-tests/tls-hybrid.mjs`
is the transport-floor gate). The fabric's own sealed links deliberately go
further:

| Property | X25519 ⊕ ML-KEM-768 | SecMesh-TriHybrid-v2 |
|---|---|---|
| Classical component | X25519 (~128-bit, Curve25519) | **X448** (Curve448, ~224-bit, rigid constants, constant-time) |
| PQ component | ML-KEM-768 (NIST Category 3) | **ML-KEM-1024** (NIST Category 5, highest FIPS 203 set) |
| Assumption families | 2 (one ECC, one structured module-LWE) | **3** (ECC + structured module-LWE + unstructured LWE) |
| Cyclotomic dependency | Key survives only if X25519 survives | Key survives if **any one** of the three survives; breaking structured module lattices alone leaves X448 and FrodoKEM-1344 |
| Combiner / KDF | `X25519MLKEM768` draft KDF (HKDF-SHA256) | **SHAKE256** over labelled, length-prefixed secrets + **HKDF-SHA3-512** with transcript salt and directional info |
| Downgrade behaviour | Group negotiation can fall back to X25519 alone | **Fail closed**: missing X448 or ML-KEM-1024 → `SUITE_UNAVAILABLE`; old suite/version → `SUITE_MISMATCH` / `BAD_HELLO` |

The stance is the same instinct as choosing secp256k1 over a committee curve:
prefer a rigid, transparently parameterized primitive with a high concrete
margin over the lowest common denominator, and do not let interoperability
defaults set the security floor.

## 2. Primitives (all mandatory, fixed parameters)

### 2.1 X448 — classical component

- Curve448 (RFC 7748), ephemeral per handshake, 56-byte shared secret.
- ~224-bit classical security; rigid curve constants (no unexplained seeds,
  no parameter committee); designed for constant-time implementation; native
  OpenSSL via `node:crypto` (`x448`).
- No X25519 and no NIST P-curve anywhere in the link suite.

### 2.2 ML-KEM-1024 — standardized post-quantum component

- FIPS 203, NIST Category 5; native OpenSSL via `node:crypto` (`ml-kem-1024`).
- 32-byte shared secret; 1568-byte ciphertext; 1568-byte raw public key
  (1590-byte SPKI DER on the wire).
- **ML-KEM-768 is not present in the suite and is not an allowed fallback.**
  After the November 2026 Anthropic lattice results on module lattices over
  power-of-two cyclotomic rings, the highest standardized parameter set is the
  only defensible choice. There is no `--allow-pq` / `--require-pq` switch and
  no classical-only lane.

### 2.3 FrodoKEM-1344-SHAKE — unstructured-lattice hedge (third family)

- ISO/IEC 18033-2:2006/Amd 2:2026 Clause 14, salted FrodoKEM-1344-SHAKE
  (implemented in `node-tests/frodo1344.mjs`).
- Plain unstructured LWE over `Z_q` with `q = 2^16`, `n = 1344`, `nbar = mbar = 8`,
  `B = 4`, `sigma = 2.8`: a fresh random `n × n` matrix `A` expanded from a
  public 16-byte seed via SHAKE128, **no cyclotomic ring, no NTT, no module
  structure**. Improvements aimed at structured module lattices over
  `Z_q[X]/(X^256+1)` do not carry over.
- Salted Fujisaki-Okamoto transform (64-byte salt, 64-byte `seedSE`) with
  implicit rejection. 32-byte shared secret; 21520-byte public key;
  21696-byte ciphertext; 43088-byte secret key (ephemeral, never leaves RAM).
- Pure JavaScript (Node has no native FrodoKEM). Verified byte-for-byte against
  the FrodoKEM team's reference KAT counts 0–4 (`node-tests/frodo1344-kat.mjs`).

## 3. Handshake and transcript

Protocol v4 carries three ephemeral public components in each clear flight and
**no identity material or signatures in the clear**:

```
A -> B: hello = { v: 4, suite: "SecMesh-TriHybrid-v2", name, role: "A",
                  eph (X448 SPKI DER), mlkem (ML-KEM-1024 SPKI DER),
                  frodo (FrodoKEM-1344 pk), nonce }
B -> A: b     = { v: 4, suite: "SecMesh-TriHybrid-v2", name, role: "B",
                  eph (X448 SPKI DER), mlkemct (1568 B), frodoct (21696 B),
                  nonce }
```

- `h1 = SHAKE256(32, "SecMesh-TriHybrid-v2|hello" || canon(hello))`
- `h2 = SHAKE256(64, "SecMesh-TriHybrid-v2|transcript" || h1 || canon(b))`
- Both `h1` and `h2` are hashed with explicit domain labels and length-prefixed
  parts (`labeledHash` in `hybrid-suite.mjs`).
- Every field length is checked exactly (X448 SPKI 68 B, ML-KEM-1024 SPKI
  1590 B, Frodo pk 21520 B, ML-KEM ct 1568 B, Frodo ct 21696 B); non-canonical
  base64 and malformed JSON are rejected.
- A responder that strips any of the three components is rejected before any
  key is derived. A legacy v1, v2, v3 or X25519MLKEM768 hello is rejected.
- After the three secrets are combined, the identity exchange and key
  confirmation run **inside the sealed channel** (AEAD frames). Identities
  therefore travel only encrypted.

**Identity exchange (responder-first reveal):**

```
B -> A: link-id = { op: "link-id", v: 4, suite, role: "B", fp,
                    id: { ed25519, mlDsa87, slhDsa256f } }   // SPKI DER, base64
A       verifies B's key sizes, clear name, fingerprint, self-fingerprint and pin
A -> B: link-id = { ..., role: "A", fp, id: { ... } }
B       verifies A's key sizes, fingerprint, self-fingerprint and pin
```

- **Expected peer name.** A dialler passes `expectedName` (the peer it means to
  reach). The responder's clear `name` must equal it (`PEER_NAME_MISMATCH`
  otherwise) before the dialler derives keys or reveals any identity. The pin
  resolver is keyed by the **expected** name, never only by the name the peer
  claims, so a rogue responder cannot pick an unpinned name and get TOFU
  treatment. `entangle-peer` requires `expect=<peer>` on sealed dials
  (`EXPECTED_NAME_REQUIRED`); `qkd-cluster` sends the target node name.

- The responder reveals its identity first. The initiator sends nothing about
  its own identity until the responder's fingerprint matches its pin (and is
  not its own fingerprint). A peer with no pin (TOFU first contact) still
  reveals its identity to an active attacker who completes the key exchange;
  the responder always reveals its identity to whoever completes the key
  exchange. Passive eavesdroppers never see identities.
- A peer that presents the node's own fingerprint is refused with `SELF_LINK`
  before any proof is sent, so a reflected proof cannot impersonate a peer.

**Proof of identity (both directions, inside the sealed channel):**

- Both sides send `{ op: "link-confirm", v: 4, suite, role, fp, peerFp,
  sig: { ed25519, mlDsa87, slhDsa256f } }`.
- The signed message is domain-separated and bound to the context:
  `meta = canon({ v: 4, suite, role, peerRole, ownFp, peerFp })`, then
  `proof = SHAKE256(64, "SecMesh-TriHybrid-v2|identity-proof" || lp(meta) || h2)`
  via `labeledHash`. `role` is the signer's role, `peerRole` the other role,
  `ownFp` the signer's fingerprint and `peerFp` the expected peer fingerprint.
- All three signatures over `proof` are mandatory: **Ed25519**, **ML-DSA-87**
  (FIPS 204) and **SLH-DSA-SHA2-256f** (FIPS 205, hash-based). The fingerprint is
  `SHA256("SecMesh-Identity-v4|" || "ed25519" || u32be(44) || ed25519Der ||
  "ml-dsa-87" || u32be(2614) || mlDsa87Der || "slh-dsa-sha2-256f" ||
  u32be(82) || slhDsa256fDer)` (labels and lengths are hashed too).
- The receiver accepts a link only if (a) all key and signature sizes are
  exact and canonical, (b) `fp` equals the computed fingerprint **and** any
  pinned fingerprint, (c) `role` / `peerRole` and both fingerprints match the
  proof context, and (d) **all three** signatures verify. A forged signature
  on any half fails the handshake with `BAD_SIGNATURE`; a role or fingerprint
  swap fails verification.
- Because the identity keys are revealed inside the channel, the first two
  flights are unauthenticated key agreement and authentication completes
  before a link object is returned. An active attacker who replaces both
  flights still cannot produce the peer's signatures over the bound proof, so
  the link fails at confirmation; no data can be sent on it first.

## 4. The combiner — exact specification

Let `lp(label, value) = u8(len(label)) || label || u32be(len(value)) || value`.
String literals are ASCII/UTF-8 bytes.

```
COMBINER_IKM_LABEL = "SecMesh-TriHybrid-v2|combiner-ikm|"

IKM = SHAKE256(
    COMBINER_IKM_LABEL                     ||
    lp("X448",           ss_x448)          ||   // 56 bytes
    lp("MLKEM1024",      ss_mlkem)         ||   // 32 bytes
    lp("FRODO1344SHAKE", ss_frodo)         ||   // 32 bytes
    lp("TRANSCRIPT",     h2),                     // 64 bytes
    64 bytes)

key_A2B = HKDF-SHA3-512(ikm = IKM, salt = h2,
            info = "SecMesh-TriHybrid-v2|traffic|A->B", L = 32)
key_B2A = HKDF-SHA3-512(ikm = IKM, salt = h2,
            info = "SecMesh-TriHybrid-v2|traffic|B->A", L = 32)
```

- **Shared-secret inputs:** `ss_x448` is the X448 output; `ss_mlkem` is the
  ML-KEM-1024 shared secret (32 B); `ss_frodo` is the FrodoKEM-1344-SHAKE shared
  secret (32 B). Each is length-prefixed and labelled, so equal-length secrets
  cannot be swapped or concatenated ambiguously.
- **Transcript binding:** `h2` is included in the SHAKE256 input *and* used as the
  HKDF salt, so a handshake transcript cannot be spliced or replayed into another
  session.
- **Domain separation:** a suite-specific prefix separates this combiner from
  every other protocol that might hash the same secrets; distinct HKDF `info`
  strings separate A→B from B→A traffic keys.
- **Key schedule:** SHAKE256 is the robust extraction step (random-oracle /
  dual-PRF); HKDF-SHA3-512 expands with the transcript as salt. Both are
  standardized, non-NIST-curve / post-quantum-friendly symmetric constructions.
- **Zeroization:** the three shared secrets and the 64-byte IKM are zeroed after
  derivation; the ephemeral FrodoKEM secret key is zeroed after decapsulation.

## 5. Security claims

- **Classical floor:** X448, ~224-bit classical security. (X25519's ~128-bit
  floor is not accepted.)
- **Post-quantum:** ML-KEM-1024, NIST Category 5 (highest standardized set), plus
  an independent Category-5-unstructured-LWE hedge (FrodoKEM-1344-SHAKE).
- **Hybrid / multi-hybrid guarantee:** the traffic keys remain secure if **any
  one** of X448, ML-KEM-1024, or FrodoKEM-1344-SHAKE holds. Equivalently, an
  attacker must break **all three** components (in particular, breaking at least
  two of the three is never sufficient) to recover the session key. A break of
  structured module lattices alone leaves X448 and FrodoKEM; a break of X448
  alone leaves two independent post-quantum assumptions; a break of unstructured
  LWE alone leaves ML-KEM-1024 and X448.
- **Forward secrecy:** all three key-agreement secrets are ephemeral per link.
- **Downgrade resistance:** fixed suite/version check; no negotiation; no
  classical-only or ML-KEM-768 lane exists. Missing primitives fail closed.
- **Identity:** hybrid Ed25519 + ML-DSA-87 + SLH-DSA-SHA2-256f over the role,
  both fingerprints and the full transcript hash `h2`, inside the sealed
  channel; all three signatures are mandatory. Fingerprint is SHA-256 over all
  three public keys, pinned by TOFU or out-of-band. A quantum attacker must
  break Ed25519 (Shor) **and** ML-DSA-87 (module-lattice assumption) **and**
  SLH-DSA (hash-based) to impersonate a peer. A proof bound to one role, peer
  fingerprint or transcript cannot be reflected or replayed.
- **Transport:** ChaCha20-Poly1305, 64-bit counter nonce, `v2|frame|seq` AAD,
  strict next-counter (replay/reorder/tamper close the link).

## 6. Sizes

| Item | Bytes |
|---|---:|
| X448 public SPKI DER / shared secret | 68 / 56 |
| ML-KEM-1024 public SPKI DER / ciphertext / shared secret | 1590 / 1568 / 32 |
| FrodoKEM-1344-SHAKE public key / ciphertext / secret key / shared secret | 21520 / 21696 / 43088 / 32 |
| Key-agreement flights (measured, v3 baseline) | ~63.0 KB total |
| Identity frames `link-id` (2 × ~3.7 KB, encrypted) | ~7.4 KB |
| Proof frames `link-confirm` (2 × ~73 KB, encrypted) | ~146 KB |
| Total handshake wire traffic with v4 identity (measured) | ~211 KB |
| Identity Ed25519 SPKI DER / signature | 44 / 64 |
| Identity ML-DSA-87 SPKI DER / signature | 2614 / 4627 |
| Identity SLH-DSA-SHA2-256f SPKI DER / signature | 82 / 49856 |
| Traffic key / AEAD key | 32 bytes each direction |
| Per-frame overhead | 4-byte length + 16-byte Poly1305 tag |

FrodoKEM (~60 KB) and the two SLH-DSA signatures (~97 KB) dominate the
handshake size. They are paid once per link; data frames are not enlarged.
`HANDSHAKE_MAX` (64 KiB) caps only the clear preamble frames; sealed identity
and confirmation frames use `FRAME_MAX` (8 MiB).

## 7. Performance (measured in this workspace)

Node v24.22.1 (OpenSSL 3.5.9), native X448/ML-KEM-1024/Ed25519/ML-DSA-87/SLH-DSA,
pure-JS FrodoKEM-1344-SHAKE:

| Operation | Measured |
|---|---:|
| FrodoKEM-1344-SHAKE keypair | ~48 ms |
| FrodoKEM-1344-SHAKE encapsulate | ~42 ms |
| FrodoKEM-1344-SHAKE decapsulate | ~46 ms |
| SLH-DSA-SHA2-256f sign / verify | ~70 ms / ~2 ms |
| Full loopback handshake + identity proof (selftest) | ~270 ms |

The JS matrix multiplications are schoolbook mod-2^16 loops (~14.4 M multiply-
adds per Frodo operation). This is acceptable for link setup but not for a
per-packet KEM; session keys are reused per frame counter as with any AEAD
channel. If needed later, Frodo's matrix arithmetic is straightforward to
WebAssembly-accelerate without changing the wire format or combiner.

## 8. Constant-time and side-channel notes

- X448 and ML-KEM-1024 run in OpenSSL's constant-time native implementations.
- FrodoKEM code avoids secret-dependent branches and table indices:
  - noise sampling is a branchless linear scan over the fixed 7-entry CDF;
  - matrix multiplication always runs the full loop (no skipping secret zeros);
  - decapsulation always re-encrypts and compares every byte, then selects
    `k'` vs `s` with a branchless byte mask (implicit rejection, no early exit).
- JavaScript JIT/GC cannot give hard constant-time guarantees. The pure-JS
  FrodoKEM lane should be treated as side-channel-hardened by construction, not
  formally verified. For a hostile local co-resident attacker, use a native
  Frodo implementation or compile the same algorithm to Wasm with a
  constant-time discipline.
- The handshake is a bespoke protocol inside a demo bundle and has not had
  external cryptographic review. Prefer WireGuard/Noise with the same primitive
  suite for production; this repo documents the construction so it can be
  reviewed. A reviewer should focus on the unauthenticated-first KEX followed
  by responder-first encrypted identity exchange and the role/fingerprint-bound
  proof, the implicit-rejection code in `frodo1344.mjs`, and the pure-JS
  constant-time limits. A non-lattice key-agreement backup (HQC) is queued
  until its standard is final — see `docs/secmesh-pq-posture.md` §6.

## 9. Verification commands

```bash
node node-tests/frodo1344-kat.mjs        # reference KAT counts 0–4 + random/tamper + implicit rejection
node node-tests/hybrid-suite.mjs --selftest  # primitives + combiner properties (22/22)
node node-tests/mesh-link.mjs --selftest     # 29/29: fixed suite, 3-family identity, bound proof, expected-name pins, replay/tamper, downgrade rejection
node node-tests/pq-posture.mjs               # posture gate (no fallback, no HAWK, /e91 no keys, docs in sync)
```
