# Crypto posture — what "post-quantum" means in this bundle

Status: 2026-12-24 (link protocol v4). Written after the fabric gained a sealed
link layer, after two Anthropic cryptanalysis results changed what a PQ claim is
allowed to say, after the link suite was upgraded to **SecMesh-TriHybrid-v2**
(X448 ⊕ ML-KEM-1024 ⊕ FrodoKEM-1344-SHAKE), and after two independent reviews
(Claude, 2026-12-23 and 2026-12-24). Protocol v3 applied four of the first five
recommendations (hybrid identity, full-transcript signatures, encrypted
identities, wider FrodoKEM coverage). Protocol v4 fixes what the second review
found: identity proofs are now bound to role and **both** fingerprints, a peer
presenting this node's own fingerprint is refused, the responder reveals its
identity first, a third hash-based signature (**SLH-DSA-SHA2-256f**) is
mandatory, and the `/e91` status endpoint no longer publishes key material and
binds to loopback by default. The third review (same day, of v4) added
expected-name pin binding so a rogue responder cannot pick an unpinned name.
The non-lattice KEM (HQC) is still queued; the long-term plan is
[`docs/secmesh-roadmap.md`](secmesh-roadmap.md).
Full combiner specification:
[`docs/secmesh-trihybrid.md`](secmesh-trihybrid.md).

## 1. What each layer actually rests on

| Layer | Primitive | Assumption family | Survives if |
|---|---|---|---|
| Fabric link key agreement | ephemeral X448 **⊕** ML-KEM-1024 **⊕** FrodoKEM-1344-SHAKE, combined with **SHAKE256** then **HKDF-SHA3-512** | ECDH on Curve448 **and** module-LWE over the power-of-two cyclotomic ring `Z_q[X]/(X^256+1)` **and** unstructured LWE over `Z_65536` (FrodoKEM, random matrix `A`, no ring/NTT) | **any one** component holds; an attacker must break **all three** (at least two breaks are never enough) |
| Fabric link identity | hybrid **Ed25519 + ML-DSA-87 + SLH-DSA-SHA2-256f** signatures over the role, both fingerprints and the full transcript hash `h2`; all three mandatory; keys and signatures travel encrypted **inside the sealed channel** | discrete log on Edwards25519 **and** module-LWE/SIS over the power-of-two cyclotomic ring (FIPS 204 ML-DSA-87) **and** hash-based security (FIPS 205 SLH-DSA) | **all three** must be broken; a classical-only, ML-DSA-only or ML-DSA + Ed25519-only identity is rejected |
| Fabric link transport | ChaCha20-Poly1305, 64-bit counter nonce, v2 domain + sequence in the AAD | symmetric AEAD | key recovery / nonce reuse |
| Entanglement gate | software E91 finite-key certification (CHSH + QBER lanes) | device-independent, but **simulated** on one machine | not a physical QKD claim — see `docs/secmesh-finite-key/` |
| PQ-hybrid TLS gate | `X25519MLKEM768` via the local OpenSSL build | module-lattice family **⊕** Curve25519 | the build lacks the group (reported, policy still enforced) |

Three things are therefore true and should be said together:

1. Every sealed link is **tri-hybrid**: X448 (~224-bit classical), ML-KEM-1024
   (NIST Category 5) and FrodoKEM-1344-SHAKE (unstructured LWE). It does **not**
   use X25519, any NIST P-curve, or the ML-KEM-768 parameter set.
2. There is **no fallback**: the old X25519 ⊕ ML-KEM-768 lane, link protocol
   v1–v3 and every classical-only lane are rejected; a runtime without X448,
   ML-KEM-1024, Ed25519, ML-DSA-87 or SLH-DSA-SHA2-256f fails closed with
   `SUITE_UNAVAILABLE`. `--allow-pq` / `--require-pq` no longer exist as
   selectable modes.
3. The **post-quantum half is no longer a single assumption family**. ML-KEM and
   ML-DSA rest on structured module lattices over power-of-two cyclotomic rings;
   FrodoKEM-1344 rests on plain unstructured LWE over `Z_65536` with a fresh
   random matrix; SLH-DSA rests only on hash-function properties. A structural
   improvement on module lattices does not transfer to Frodo or SLH-DSA.

## 2. What changed externally

**2026-07 — HAWK.** Anthropic reported an improved key-recovery attack on HAWK, a
third-round NIST additional-signature candidate: a lattice automorphism yields a
faster enumeration, cutting the effective key size in half (HAWK-256 moving from a
believed 2⁶⁴ to 2³⁸). It is specific to HAWK, not lattice cryptography in general.
This bundle ships no HAWK and the posture gate fails if it appears.

**2026-11-30 — the module-lattice paper (reported).** A paper attributed to
Anthropic was reported with the title (via pre-publication hash) *"Quasi-polynomial
quantum algorithms for integral lattices and module lattices of small rank over
power-of-two cyclotomic rings."* That scope is exactly the structural assumption
behind **ML-KEM and ML-DSA** — not RSA, not the elliptic curves used by
Bitcoin/Ethereum, not unstructured LWE as used by FrodoKEM, and not hash-based
SLH-DSA.

What is known as of this writing, and what is not:

- It is a **theoretical** result. Government sources quoted in the press call it
  "a significant quantum theoretical result, that doesn't have any practical attack
  on the algorithms"; the cryptographer who obtained a copy says it is significant
  and does not concern RSA.
- It had **not been published or peer reviewed** when reported. We are not
  treating a leaked title as a break, and neither should anyone reading this.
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
- **No fallback, fail closed.** `mesh-link.mjs` rejects v1, v2, v3 or old-suite
  peers (`BAD_HELLO` / `SUITE_MISMATCH`), requires exact component sizes, and
  throws `SUITE_UNAVAILABLE` if node:crypto lacks X448, ML-KEM-1024, Ed25519,
  ML-DSA-87 or SLH-DSA-SHA2-256f. There is no classical-only or ML-KEM-768 lane.
- **Unstructured-lattice third key-agreement component.** `node-tests/frodo1344.mjs`
  is a pure-JS salted ISO FrodoKEM-1344-SHAKE, checked byte-for-byte against the
  reference KAT counts 0–4 (`node-tests/frodo1344-kat.mjs`), plus 20 random
  round-trips and 20 tampered-ciphertext rejections.
- **Three-family hybrid identity.** Each node holds an Ed25519 key
  (`<name>.key`), an **ML-DSA-87** key (`<name>.mldsa87.key`, FIPS 204) and a
  hash-based **SLH-DSA-SHA2-256f** key (`<name>.slhdsa256f.key`, FIPS 205), all
  persisted 0600. Handshake flights carry no identity key or signature in the
  clear: identities are exchanged only **encrypted inside the sealed channel**.
  The responder reveals its identity first (**responder-first** reveal); the
  initiator sends its identity only after the responder's fingerprint matches
  its pin. The dialler names the peer it expects; a sealed dial must send
  `expect=<peer>` and a responder claiming another clear name is refused
  (`PEER_NAME_MISMATCH`) before the initiator reveals anything. Pins resolve
  by the **expected** name, never only by the name the responder claims, so a
  rogue responder cannot pick an unpinned name and get TOFU treatment. Both
  sides then sign the full transcript hash `h2` together with
  their role, the peer's role and **both** fingerprints; the receiver accepts
  the link only if **all three** signatures verify. A peer that presents this
  node's own fingerprint is refused (`SELF_LINK`), so a reflected proof cannot
  impersonate the peer. The pinned fingerprint is SHA-256 over all three SPKI
  public keys (`SecMesh-Identity-v4`). A changed key is refused.
- **Status surface without keys.** `entangle-peer`'s `/e91` and `/bench` HTTP
  endpoints no longer include per-link key material; both `/e91` and the
  key-bearing control channel bind to `127.0.0.1` by default (`--status-host` /
  `--control-host` override on a trusted LAN). The control reply to the
  coordinator still carries the simulated E91 key for the conference key. The
  endpoint reports
  `link.suite`, `link.kex`, `link.identityScheme`, `link.pqIdentity`,
  `link.runtimeX448`, `link.runtimeMlKem1024`, `link.runtimeMlDsa87`,
  `link.runtimeSlhDsa256f`, `link.runtimeFrodoKem`, per-link `kex` / `peerFp`,
  and `mode` (`tri-hybrid-pq` / `idle` / `cleartext`).
- **Gates.** `node-tests/hybrid-suite.mjs --selftest` checks primitives
  (including Ed25519, ML-DSA-87 and SLH-DSA availability) and combiner
  sensitivity; `frodo1344-kat.mjs` checks KAT counts 0–4 and random/tamper
  cases; `mesh-link.mjs --selftest` proves pins, replay/tamper rejection,
  downgrade rejection, forged Ed25519/ML-DSA-87/SLH-DSA signature rejection,
  expected-name pin binding (`PEER_NAME_MISMATCH`), self-fingerprint refusal,
  responder-first identity reveal, encrypted identities and inert legacy
  options; `pq-posture.mjs` bans HAWK and legacy
  lanes, checks the live suite and identity metadata, checks `/e91` has no key
  material and loopback binding, and fails if docs drift back to an unqualified
  claim or drop a mandatory primitive.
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
  is also ~42–48 ms per operation (handshake only). It is a deliberate size/CPU
  cost for assumption diversity.
- **TOFU is weak on first contact** — an attacker present before the first pin is
  the peer you pin. Use `--peer-key` for out-of-band pinning.
- **Identity privacy is partial.** Passive eavesdroppers never see identities,
  because identities travel only encrypted inside the sealed channel. The
  responder-first reveal protects an initiator that has a pinned responder: it
  reveals nothing until the responder's fingerprint matches. A peer with no pin
  (TOFU first contact) still reveals its identity to an active attacker who
  completes the key exchange, and the responder always reveals its identity to
  whoever completes the key exchange. No identity-hiding protocol can avoid
  both sides learning each other's identity once they authenticate.
- **Traffic analysis survives.** Frames are padded only by the AEAD; sizes and
  timings are visible. The handshake is now larger because of the SLH-DSA
  signature (~50 KB each direction); see `docs/secmesh-trihybrid.md` §6.
- **Identity keys changed in v4.** Existing `.key` and `.mldsa87.key` files are
  reused and a new `<name>.slhdsa256f.key` is generated beside them. Because
  the fingerprint now covers all three keys, previously pinned fingerprints no
  longer match and must be re-pinned (TOFU first contact or `--peer-key`).
- **Pins need the expected name.** A sealed dial now requires `expect=<peer>`
  (the coordinator sends it; `qkd-cluster` does this automatically). Without
  it the dial fails closed (`EXPECTED_NAME_REQUIRED`). Pins resolve by that
  expected name, and a responder whose clear name differs is refused
  (`PEER_NAME_MISMATCH`). A TOFU peer with no pin still reveals identity on
  first contact; the responder always reveals its identity.
- **Runtime floor: a Node 24 build whose OpenSSL provides X448, ML-KEM-1024,
  ML-DSA-87 and SLH-DSA-SHA2-256f.** Tested on Node v24.22.1 (OpenSSL 3.5.9);
  earlier 24.x builds or other runtimes may lack these and fail closed with
  `SUITE_UNAVAILABLE`; they do not silently downgrade.
- **No formal verification** of the link layer or the JS FrodoKEM code. The Lean
  work in the PQSI refactor covers arithmetic/Boolean statements, not this
  protocol.

## 5. Verify

```bash
node node-tests/frodo1344-kat.mjs            # KAT counts 0–4 + random/tamper + implicit rejection (28/28)
node node-tests/hybrid-suite.mjs --selftest  # primitives + combiner properties (22/22)
node node-tests/mesh-link.mjs --selftest     # fixed suite, 3-family identity, expected-name pins, replay, tamper, downgrade (29/29)
node node-tests/pq-posture.mjs               # suite + identity + claims + /e91 + no-HAWK + no-fallback gate
SECMESH_LINK_DIR=/tmp/links node node-tests/qkd-selfcheck.mjs   # whole fabric over sealed links
node node-tests/tls-hybrid.mjs               # PQ-hybrid TLS floor (external OpenSSL group)
```

## 6. Review and roadmap (after the 2026-12-23 measurement)

The first measurement recommended, in order: (1) an external review of the
handshake; (2) ML-DSA identity alongside Ed25519; (3) the initiator signing the
full transcript; (4) a non-lattice component such as HQC once its standard is
final; (5) encrypting identities and expanding the Frodo test vectors. Status:

- **(2), (3), (5) done in protocol v3** — both sides sign the full transcript
  hash `h2`; identities and signatures are encrypted inside the sealed channel;
  FrodoKEM KAT counts 0–4 plus random/tamper cases pass.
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

## 7. Second external review (2026-12-24) — protocol v4 fixes

The second review (Claude, 2026-12-24, of commit `051f6be`) found five new
issues. Status:

1. **No role or identity binding in the signed proof** — fixed. Both roles,
   both fingerprints and the transcript are hashed into the proof input; a peer
   with this node's own fingerprint is refused (`SELF_LINK`); legacy v3 is
   rejected. Selftest covers role/fingerprint swap, transcript change and
   self-fingerprint reflection.
2. **Identity privacy was passive-only** — improved. The responder now reveals
   its identity first; the initiator reveals its own only after the responder's
   fingerprint matches its pin. The third review then noted that pins were
   looked up by the name the responder claims; sealed dials now require the
   expected name (`expect`), resolve pins by it, and refuse a different name
   (`PEER_NAME_MISMATCH`). A TOFU peer with no pin still reveals its identity
   to an active attacker; this is stated in section 4.
3. **`/e91` published per-link key material on `0.0.0.0`** — fixed. The `key`
   field is gone from `/e91` and `/bench`; `/e91` and the key-bearing control
   channel bind to `127.0.0.1` by default (`--status-host` / `--control-host`
   can override on a trusted LAN). The console no longer derives a remote
   conference key from `/e91`; `qkd-cluster` still gets the E91 key on the
   loopback control reply for the local conference key.
4. **Only module-lattice and classical signatures** — fixed. SLH-DSA-SHA2-256f
   (FIPS 205, hash-based) is now a third mandatory identity signature; the
   fingerprint covers all three keys. Signatures are ~50 KB, a deliberate
   handshake-size cost for assumption diversity.
5. **Smaller items** — the runtime floor now names the tested build (Node
   v24.22.1 / OpenSSL 3.5.9) and remains fail-closed; the module-lattice paper
   is described as reported/pre-publication instead of "forthcoming".

The one remaining tracked non-crypto gap is that the Python package is still
marked alpha.

## 8. Third review (2026-12-24) — expected-name pin binding

Claude reviewed the v4 commit and confirmed the first three findings fixed from
reading the code (it still could not run the handshake on Node 22). It found
one remaining issue:

- **Pins were looked up by the name the other side claims** (`pinFor(peerName)`).
  A rogue responder could call itself a name with no pin, skip the pin check and
  get TOFU treatment even when the dialler had an explicit `--peer-key` for the
  intended peer. Fixed without a wire-format change: `handshakeInitiator` now
  takes `expectedName`, checks the responder's clear name against it
  (`PEER_NAME_MISMATCH`) before deriving keys or revealing identity, and passes
  the expected name to the pin resolver. `entangle-peer` requires `expect=<peer>`
  on sealed dials (`EXPECTED_NAME_REQUIRED` otherwise); `qkd-cluster` sends the
  target node name. `mesh-link --selftest` now has 29 checks, including a rogue
  responder that claims another name and receives only the initiator's hello.
- Claude also noted the responder always shows its identity even when pinned;
  this is documented as the server-like role. The minimum Node 24 minor that
  ships ML-DSA-87 and SLH-DSA-SHA2-256f is still unconfirmed; the code fails
  closed (`SUITE_UNAVAILABLE`). External review remains the main missing item.
- The long-term plan (Node 24 test matrix, external review, HQC after its
  standard is final, key storage/rotation, formal verification, audit) is in
  [`docs/secmesh-roadmap.md`](secmesh-roadmap.md).

## 9. References

- Anthropic, *Discovering cryptographic weaknesses with Claude* (2026-07-28) — HAWK
  key recovery; Möbius Bridge reduced-round AES attack.
- Anthropic, reported 2026-11-30 (pre-publication): *Quasi-polynomial quantum
  algorithms for integral lattices and module lattices of small rank over
  power-of-two cyclotomic rings* — title known via pre-publication hash;
  theoretical, no practical attack reported on deployed algorithms.
- NIST FIPS 203 (ML-KEM), FIPS 204 (ML-DSA), FIPS 205 (SLH-DSA).
- RFC 7748 (X448 / Curve448).
- FrodoKEM: ISO/IEC 18033-2:2006/Amd 2:2026 Clause 14; FrodoKEM team reference
  KATs (`bc-test-data pqc/crypto/frodo/frodokem1344shake.rsp`, counts 0–4).
- Claude (free tier), *SecMesh post-quantum measurement (Dec 2026)*, 2026-12-23 —
  independent comparison and the five recommended upgrades above.
- Claude (free tier), re-review of commit `051f6be`, 2026-12-24 — the five new
  issues fixed in protocol v4 (section 7).
- Claude (free tier), review of the v4 commit, 2026-12-24 — expected-name pin
  binding (section 8); shared analysis
  <https://claude.ai/share/b702aaab-a0b9-4f08-a1af-459760aa16bb>.
- `docs/secmesh-finite-key/` — the E91 finite-key gate and its error budget.
