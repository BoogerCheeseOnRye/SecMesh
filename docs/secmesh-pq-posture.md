# Crypto posture — what "post-quantum" means in this bundle

Status: 2026-12-18. Written after the fabric gained a sealed link layer, after two
Anthropic cryptanalysis results changed what a PQ claim is allowed to say, and
after the link suite was upgraded to **SecMesh-TriHybrid-v2** (X448 ⊕ ML-KEM-1024
⊕ FrodoKEM-1344-SHAKE). Full combiner specification:
[`docs/secmesh-trihybrid.md`](secmesh-trihybrid.md).

## 1. What each layer actually rests on

| Layer | Primitive | Assumption family | Survives if |
|---|---|---|---|
| Fabric link key agreement | ephemeral X448 **⊕** ML-KEM-1024 **⊕** FrodoKEM-1344-SHAKE, combined with **SHAKE256** then **HKDF-SHA3-512** | ECDH on Curve448 **and** module-LWE over the power-of-two cyclotomic ring `Z_q[X]/(X^256+1)` **and** unstructured LWE over `Z_65536` (FrodoKEM, random matrix `A`, no ring/NTT) | **any one** component holds; an attacker must break **all three** (at least two breaks are never enough) |
| Fabric link identity | Ed25519 signature over the transcript hash | discrete log on Edwards25519 | a quantum computer runs Shor (identity is *not* PQ yet) |
| Fabric link transport | ChaCha20-Poly1305, 64-bit counter nonce, v2 domain + sequence in the AAD | symmetric AEAD | key recovery / nonce reuse |
| Entanglement gate | software E91 finite-key certification (CHSH + QBER lanes) | device-independent, but **simulated** on one machine | not a physical QKD claim — see `docs/secmesh-finite-key/` |
| PQ-hybrid TLS gate | `X25519MLKEM768` via the local OpenSSL build | module-lattice family **⊕** Curve25519 | the build lacks the group (reported, policy still enforced) |

Three things are therefore true and should be said together:

1. Every sealed link is **tri-hybrid**: X448 (~224-bit classical), ML-KEM-1024
   (NIST Category 5) and FrodoKEM-1344-SHAKE (unstructured LWE). It does **not**
   use X25519, any NIST P-curve, or the ML-KEM-768 parameter set.
2. There is **no fallback**: the old X25519 ⊕ ML-KEM-768 lane and every
   classical-only lane are rejected; a runtime without X448 or ML-KEM-1024
   fails closed with `SUITE_UNAVAILABLE`. `--allow-pq` / `--require-pq` no
   longer exist as selectable modes.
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
- **No fallback, fail closed.** `mesh-link.mjs` rejects v1 or old-suite peers
  (`BAD_HELLO` / `SUITE_MISMATCH`), requires exact component sizes, and throws
  `SUITE_UNAVAILABLE` if node:crypto lacks X448 or ML-KEM-1024. There is no
  classical-only or ML-KEM-768 lane.
- **Unstructured-lattice third component.** `node-tests/frodo1344.mjs` is a
  pure-JS salted ISO FrodoKEM-1344-SHAKE, checked byte-for-byte against the
  reference KAT count 0 (`node-tests/frodo1344-kat.mjs`).
- **Pinned identity and transcript binding.** Ed25519 signs the SHAKE256 hash
  of each flight; peers pin the authenticated fingerprint out of band or by
  TOFU; a changed key is refused. Key confirmation runs inside the sealed
  channel.
- **The lane is published, not assumed.** `entangle-peer`'s `/e91` reports
  `link.suite`, `link.kex`, `runtimeX448`, `runtimeMlKem1024`,
  `runtimeFrodoKem`, per-link `kex` / `peerFp`, and `mode`
  (`tri-hybrid-pq` / `idle` / `cleartext`).
- **Gates.** `node-tests/hybrid-suite.mjs --selftest` checks primitives and
  combiner sensitivity; `frodo1344-kat.mjs` checks the KAT; `mesh-link.mjs
  --selftest` proves pins, replay/tamper rejection, downgrade rejection and
  inert legacy options; `pq-posture.mjs` bans HAWK and legacy lanes, checks the
  live suite metadata, and fails if docs drift back to an unqualified claim.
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
- **Identity is classical.** Ed25519 authenticates the handshake; ML-DSA-87
  exists on this runtime but is not yet wired into the fabric identity.
- **Runtime floor: Node ≥ 24 (OpenSSL 3.5) for X448 + ML-KEM-1024 + SHAKE/SHA3.**
  Older runtimes fail closed; they do not silently downgrade.
- **No formal verification** of the link layer or the JS FrodoKEM code. The Lean
  work in the PQSI refactor covers arithmetic/Boolean statements, not this
  protocol.

## 5. Verify

```bash
node node-tests/frodo1344-kat.mjs            # KAT count 0 byte-for-byte + implicit rejection
node node-tests/hybrid-suite.mjs --selftest  # primitives + combiner properties (19/19)
node node-tests/mesh-link.mjs --selftest     # fixed suite, pins, replay, tamper, downgrade (17/17)
node node-tests/pq-posture.mjs               # suite + claims + no-HAWK + no-fallback gate
SECMESH_LINK_DIR=/tmp/links node node-tests/qkd-selfcheck.mjs   # whole fabric over sealed links
node node-tests/tls-hybrid.mjs               # PQ-hybrid TLS floor (external OpenSSL group)
```

## 6. References

- Anthropic, *Discovering cryptographic weaknesses with Claude* (2026-07-28) — HAWK
  key recovery; Möbius Bridge reduced-round AES attack.
- Anthropic, forthcoming: *Quasi-polynomial quantum algorithms for integral lattices
  and module lattices of small rank over power-of-two cyclotomic rings* — pending
  publication; title known via pre-publication hash; theoretical, no practical attack
  reported on deployed algorithms.
- NIST FIPS 203 (ML-KEM), FIPS 204 (ML-DSA), FIPS 205 (SLH-DSA).
- RFC 7748 (X448 / Curve448).
- FrodoKEM: ISO/IEC 18033-2:2006/Amd 2:2026 Clause 14; FrodoKEM team reference
  KATs (`bc-test-data pqc/crypto/frodo/frodokem1344shake.rsp`, count 0).
- `docs/secmesh-finite-key/` — the E91 finite-key gate and its error budget.
