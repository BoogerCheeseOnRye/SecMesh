# Crypto posture — what "post-quantum" means in this bundle

Status: 2026-12-24 (link protocol v3). Written after the fabric gained a sealed
link layer, after two Anthropic cryptanalysis results changed what a PQ claim is
allowed to say, after the link suite was upgraded to **SecMesh-TriHybrid-v2**
(X448 ⊕ ML-KEM-1024 ⊕ FrodoKEM-1344-SHAKE), and after an independent
measurement (Claude, 2026-12-23) recommended five upgrades. Protocol v3 applies
four of the five: hybrid **Ed25519 + ML-DSA-87** identity, both sides signing
the full transcript, identities exchanged only **encrypted inside the sealed
channel**, and FrodoKEM coverage expanded to reference KAT counts 0–4 plus
random/tamper round-trips. The fifth (a non-lattice backup) is queued, not
shipped. Full combiner specification:
[`docs/secmesh-trihybrid.md`](secmesh-trihybrid.md).

## 1. What each layer actually rests on

| Layer | Primitive | Assumption family | Survives if |
|---|---|---|---|
| Fabric link key agreement | ephemeral X448 **⊕** ML-KEM-1024 **⊕** FrodoKEM-1344-SHAKE, combined with **SHAKE256** then **HKDF-SHA3-512** | ECDH on Curve448 **and** module-LWE over the power-of-two cyclotomic ring `Z_q[X]/(X^256+1)` **and** unstructured LWE over `Z_65536` (FrodoKEM, random matrix `A`, no ring/NTT) | **any one** component holds; an attacker must break **all three** (at least two breaks are never enough) |
| Fabric link identity | hybrid **Ed25519 + ML-DSA-87** signatures over the full transcript hash `h2`; both mandatory; keys and signatures travel encrypted inside the sealed channel | discrete log on Edwards25519 **and** module-LWE/SIS over the power-of-two cyclotomic ring (FIPS 204 ML-DSA-87) | **both** must be broken (a quantum computer breaks Ed25519, not ML-DSA-87); a classical-only or ML-DSA-only identity is rejected |
| Fabric link transport | ChaCha20-Poly1305, 64-bit counter nonce, v2 domain + sequence in the AAD | symmetric AEAD | key recovery / nonce reuse |
| Entanglement gate | software E91 finite-key certification (CHSH + QBER lanes) | device-independent, but **simulated** on one machine | not a physical QKD claim — see `docs/secmesh-finite-key/` |
| PQ-hybrid TLS gate | `X25519MLKEM768` via the local OpenSSL build | module-lattice family **⊕** Curve25519 | the build lacks the group (reported, policy still enforced) |

Three things are therefore true and should be said together:

1. Every sealed link is **tri-hybrid**: X448 (~224-bit classical), ML-KEM-1024
   (NIST Category 5) and FrodoKEM-1344-SHAKE (unstructured LWE). It does **not**
   use X25519, any NIST P-curve, or the ML-KEM-768 parameter set.
2. There is **no fallback**: the old X25519 ⊕ ML-KEM-768 lane, link protocol v2
   and every classical-only lane are rejected; a runtime without X448,
   ML-KEM-1024, Ed25519 or ML-DSA-87 fails closed with `SUITE_UNAVAILABLE`.
   `--allow-pq` / `--require-pq` no longer exist as selectable modes.
3. The **post-quantum half is no longer a single assumption family**. ML-KEM
   rests on structured module lattices over power-of-two cyclotomic rings;
   FrodoKEM-1344 rests on plain unstructured LWE over `Z_65536` with a fresh
   random matrix. A structural improvement on module lattices does not transfer
   to Frodo.

## 2. What changed externally

**2026-07 — HAWK.** Anthropic reported an improved key-recovery attack on HAWK, a
third-round NIST additional-signature candidate: a lattice automorphism yields a
faster enumeration, cutting the effective key size in half (HAWK-256 moving from a
believed 2⁶⁴ to 2³⁸). It is specific to HAWK, not lattice cryptography in general.
This bundle ships no HAWK and the posture gate fails if it appears.

**2026-11-30 — the forthcoming lattice paper.** Anthropic has a paper in flight
whose title (pre-publication hash) is *"Quasi-polynomial quantum algorithms for
integral lattices and module lattices of small rank over power-of-two cyclotomic
rings."* That scope is exactly the structural assumption behind **ML-KEM and
ML-DSA** — not RSA, not the elliptic curves used by Bitcoin/Ethereum, and not
unstructured LWE as used by FrodoKEM.

What is known as of this writing, and what is not:

- It is a **theoretical** result. Government sources quoted in the press call it
  "a significant quantum theoretical result, that doesn't have any practical attack
  on the algorithms"; the cryptographer who obtained a copy says it is significant
  and does not concern RSA.
- It has **not been published or peer reviewed**. We are not treating a leaked title
  as a break, and neither should anyone reading this.
- It does **not** mean ML-KEM is broken. There is **no practical attack** on deployed
  ML-KEM/ML-DSA today, and this repository makes no claim that there is.

Why it still changes the engineering: a mesh that brands itself post-quantum owes
its users four things — a stated assumption, no lower parameter set chosen for
interop convenience, an independent assumption family that survives if the
structured one falls, and no silent downgrade. SecMesh-TriHybrid-v2 provides all
four.

## 3. What this repository now does about it

- **One fixed suite, no negotiation.** `node-tests/hybrid-suite.mjs` defines
  `SecMesh-TriHybrid-v2`: ephemeral X448 (~224-bit classical) **⊕** ML-KEM-1024
  (NIST Category 5) **⊕** FrodoKEM-1344-SHAKE (unstructured LWE). Every sealed
  link must use all three. Old flags (`allowPq`, `requirePq`) are inert.
- **Explicit robust combiner.** `ss_x448`, `ss_mlkem`, `ss_frodo` and the
  handshake transcript are length-prefixed with distinct labels and hashed with
  **SHAKE256** (`"SecMesh-TriHybrid-v2|combiner-ikm|"`), then expanded with
  **HKDF-SHA3-512** using the transcript as salt and distinct
  `"SecMesh-TriHybrid-v2|traffic|A->B"` / `"...|B->A"` info strings into
  32-byte direction keys. Exact byte layout is in
  [`docs/secmesh-trihybrid.md`](secmesh-trihybrid.md).
- **No fallback, fail closed.** `mesh-link.mjs` rejects v1, v2 or old-suite
  peers (`BAD_HELLO` / `SUITE_MISMATCH`), requires exact component sizes, and
  throws `SUITE_UNAVAILABLE` if node:crypto lacks X448, ML-KEM-1024, Ed25519 or
  ML-DSA-87. There is no classical-only or ML-KEM-768 lane.
- **Unstructured-lattice third component.** `node-tests/frodo1344.mjs` is a
  pure-JS salted ISO FrodoKEM-1344-SHAKE, checked byte-for-byte against the
  reference KAT counts 0–4 (`node-tests/frodo1344-kat.mjs`), plus 20 random
  round-trips and 20 tampered-ciphertext rejections.
- **Post-quantum hybrid identity.** Each node holds an Ed25519 key and an
  **ML-DSA-87** key (FIPS 204, both persisted 0600). Handshake flights carry no
  identity key or signature in the clear: both are exchanged only **encrypted
  inside the sealed channel** during key confirmation. Both sides sign the full
  transcript hash `h2` under a dedicated domain label, and the receiver accepts
  the link only if **both** signatures verify. The pinned fingerprint is
  SHA-256 over both SPKI public keys (`SecMesh-Identity-v3`), so a classical
  or ML-DSA-only identity cannot match a pin. A changed key is refused.
- **The lane is published, not assumed.** `entangle-peer`'s `/e91` reports
  `link.suite`, `link.kex`, `link.identityScheme`, `link.pqIdentity`,
  `link.runtimeX448`, `link.runtimeMlKem1024`, `link.runtimeMlDsa87`,
  `link.runtimeFrodoKem`, per-link `kex` / `peerFp`, and `mode`
  (`tri-hybrid-pq` / `idle` / `cleartext`).
- **Gates.** `node-tests/hybrid-suite.mjs --selftest` checks primitives
  (including Ed25519 and ML-DSA-87 availability) and combiner sensitivity;
  `frodo1344-kat.mjs` checks KAT counts 0–4 and random/tamper cases;
  `mesh-link.mjs --selftest` proves pins, replay/tamper rejection, downgrade
  rejection, forged Ed25519/ML-DSA-87 signature rejection, encrypted
  identities and inert legacy options; `pq-posture.mjs` bans HAWK and legacy
  lanes, checks the live suite and identity metadata, and fails if docs drift
  back to an unqualified claim or drop ML-DSA-87.
- **Honest claims.** `app/pitchdeck.html` states the triple-hybrid suite and
  the assumption explicitly instead of "post-quantum by default".

## 4. Limits — read before citing

- **Software E91 is a simulator.** It is a finite-key *protocol and arithmetic*
  model; it is not photonic QKD and carries no device-independent physical claim.
- **The link layer is not a reviewed protocol.** It is modelled on Noise/SIGMA
  patterns, uses vetted primitives, and is tested, but it has had no external
  cryptographic review. Prefer WireGuard or Noise underneath for anything real.
- **The FrodoKEM lane is pure JavaScript.** It avoids secret-dependent branches
  and table indices, but JIT/GC prevent hard constant-time guarantees; FrodoKEM
  is also ~42–48 ms per operation (handshake only, ~63 KB total wire). It is a
  deliberate size/CPU cost for assumption diversity.
- **TOFU is weak on first contact** — an attacker present before the first pin is
  the peer you pin. Use `--peer-key` for out-of-band pinning.
- **Traffic analysis survives.** Frames are padded only by the AEAD; sizes and
  timings are visible.
- **The status surface still publishes link key material.** `/e91` includes each
  link's derived key (the console renders it). Closing that requires changing
  `app/serve.js` and the console together; it is a known gap, not a fixed one.
- **Identity keys changed in v3.** An existing `.key` file still supplies the
  Ed25519 half, and a new `<name>.mldsa87.key` is generated beside it. Because
  the fingerprint now covers both keys, previously pinned fingerprints no
  longer match and must be re-pinned (TOFU first contact or `--peer-key`).
- **One ML-DSA-87 key is not a hedge against the forthcoming module-lattice
  paper.** The ~224-bit classical Ed25519 half still protects authentication
  against a quantum attacker; if the theoretical module-lattice result ever
  became practical, ML-DSA-87 would fall, leaving Ed25519 (which Shor breaks).
  Two independent post-quantum signature families (e.g. a hash-based SLH-DSA
  half) are a sensible future upgrade, not yet shipped.
- **Runtime floor: Node ≥ 24 (OpenSSL 3.5) for X448 + ML-KEM-1024 + ML-DSA-87
  + SHAKE/SHA3.** Older runtimes fail closed; they do not silently downgrade.
- **No formal verification** of the link layer or the JS FrodoKEM code. The Lean
  work in the PQSI refactor covers arithmetic/Boolean statements, not this
  protocol.

## 5. Verify

```bash
node node-tests/frodo1344-kat.mjs            # KAT counts 0–4 + random/tamper + implicit rejection (28/28)
node node-tests/hybrid-suite.mjs --selftest  # primitives + combiner properties (21/21)
node node-tests/mesh-link.mjs --selftest     # fixed suite, PQ identity, pins, replay, tamper, downgrade (23/23)
node node-tests/pq-posture.mjs               # suite + identity + claims + no-HAWK + no-fallback gate
SECMESH_LINK_DIR=/tmp/links node node-tests/qkd-selfcheck.mjs   # whole fabric over sealed links
node node-tests/tls-hybrid.mjs               # PQ-hybrid TLS floor (external OpenSSL group)
```

## 6. Review and roadmap (after the 2026-12-23 external measurement)

The measurement recommended, in order: (1) an external review of the handshake;
(2) ML-DSA identity alongside Ed25519; (3) the initiator signing the full
transcript; (4) a non-lattice component such as HQC once its standard is final;
(5) encrypting identities and expanding the Frodo test vectors. Status:

- **(2), (3), (5) done in protocol v3** — see section 3. Both sides sign the full
  transcript hash `h2`; identities and signatures are encrypted inside the
  sealed channel; FrodoKEM KAT counts 0–4 plus random/tamper cases pass.
- **(1) cannot be done in this repository.** No amount of self-testing is an
  external review. A reviewer should start with `docs/secmesh-trihybrid.md`
  (handshake, combiner, proof domains) and `node-tests/mesh-link.mjs`; the
  questions to press on are the unauthenticated-first KEX followed by encrypted
  identity exchange, the implicit-rejection code in `frodo1344.mjs`, and the
  pure-JS constant-time limits. Do not cite this link layer as production-grade
  until such a review exists.
- **(4) queued, not implemented.** HQC was selected by NIST in March 2025, but
  its standard is not final and this runtime has no native implementation.
  Adding an unstandardized pure-JS KEM now would trade one new assumption for a
  larger unaudited code surface. When the HQC standard is final, add it as a
  fourth mandatory component in the combiner (`lp("HQC", ss_hqc)`) and bump the
  suite; the combiner is already label-separated for this.

Two further tracked gaps remain outside this change: the `/e91` status surface
still publishes each link's derived key, and the package is marked alpha.

## 7. References

- Anthropic, *Discovering cryptographic weaknesses with Claude* (2026-07-28) — HAWK
  key recovery; Möbius Bridge reduced-round AES attack.
- Anthropic, forthcoming: *Quasi-polynomial quantum algorithms for integral lattices
  and module lattices of small rank over power-of-two cyclotomic rings* — pending
  publication; title known via pre-publication hash; theoretical, no practical attack
  reported on deployed algorithms.
- NIST FIPS 203 (ML-KEM), FIPS 204 (ML-DSA), FIPS 205 (SLH-DSA).
- RFC 7748 (X448 / Curve448).
- FrodoKEM: ISO/IEC 18033-2:2006/Amd 2:2026 Clause 14; FrodoKEM team reference
  KATs (`bc-test-data pqc/crypto/frodo/frodokem1344shake.rsp`, counts 0–4).
- Claude (free tier), *SecMesh post-quantum measurement (Dec 2026)*, 2026-12-23 —
  independent comparison and the five recommended upgrades above.
- `docs/secmesh-finite-key/` — the E91 finite-key gate and its error budget.
