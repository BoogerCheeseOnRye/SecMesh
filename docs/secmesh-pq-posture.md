# Crypto posture — what "post-quantum" means in this bundle

Status: 2026-11-30. Written after the fabric gained a real link layer and after two
Anthropic cryptanalysis results changed what a PQ claim is allowed to say.

## 1. What each layer actually rests on

| Layer | Primitive | Assumption family | Breaks if |
|---|---|---|---|
| Fabric link key agreement | ephemeral X25519 **⊕** ML-KEM-768 (HKDF-SHA256) | ECDH on Curve25519 **and** module-LWE over the power-of-two cyclotomic ring `Z_q[X]/(X^256+1)` | **both** fall — the hybrid is there so one family falling is survivable |
| Fabric link identity | Ed25519 signature over the handshake transcript | discrete log on Edwards25519 | a quantum computer runs Shor (identity is *not* PQ yet) |
| Fabric link transport | ChaCha20-Poly1305, 64-bit counter nonce, sequence in the AAD | symmetric AEAD | key recovery / nonce reuse |
| Entanglement gate | software E91 finite-key certification (CHSH + QBER lanes) | device-independent, but **simulated** on one machine | not a physical QKD claim — see `docs/secmesh-finite-key/` |
| PQ-hybrid TLS gate | `X25519MLKEM768` via the local OpenSSL build | same module-lattice family **⊕** Curve25519 | the build lacks the group (reported, policy still enforced) |

Two things are therefore true and should be said together: every link is **hybrid**
(so a break of the lattice family alone does not expose a recorded session whose
X25519 half still holds), and the **post-quantum half is a single assumption family**
shared by ML-KEM, ML-DSA, Falcon and NTRU.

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
ML-DSA** — not RSA, not the elliptic curves used by Bitcoin/Ethereum.

What is known as of this writing, and what is not:

- It is a **theoretical** result. Government sources quoted in the press call it
  "a significant quantum theoretical result, that doesn't have any practical attack
  on the algorithms"; the cryptographer who obtained a copy says it is significant
  and does not concern RSA.
- It has **not** been published or peer reviewed. We are not treating a leaked title
  as a break, and neither should anyone reading this.
- It does **not** mean ML-KEM is broken. There is **no practical attack** on deployed
  ML-KEM/ML-DSA today, and this repository makes no claim that there is.

Why it still changes the engineering: a mesh that brands itself post-quantum owes
its users three things the old fabric did not provide — a stated assumption, the
ability to run without that assumption, and no silent downgrade. Those are now
enforced in code.

## 3. What this repository now does about it

- **Sealed links by default.** `node-tests/mesh-link.mjs` gives every fabric link an
  Ed25519-authenticated handshake with an ephemeral X25519 **⊕** ML-KEM-768 shared
  secret, HKDF-SHA256 with the transcript as salt, separate per-direction keys, and
  ChaCha20-Poly1305 frames with a strict next-counter (replay, reorder and tamper all
  close the link). The old wire was cleartext newline JSON on an open port; it is
  still reachable with `--sealed 0` for debugging and is reported as `cleartext`.
- **Pinned identity.** Peers pin the authenticated fingerprint — out of band with
  `--peer-key name=fp`, otherwise trust-on-first-use recorded in
  `~/.secmesh/known_links.json`. A changed key is refused, not re-pinned.
- **The lane is published, not assumed.** `entangle-peer`'s `/e91` reports
  `link.mode` (`hybrid-pq` / `mixed` / `classical-only` / `cleartext`), the runtime's
  ML-KEM capability, and each link's `pq` / `kex` / `peerFp`.
- **Fail-closed switch.** `--require-pq 1` (the handshake option is `requirePq`)
  refuses to run any link that is not hybrid, and the initiator refuses a responder
  that silently drops the ML-KEM half (`PQ_DOWNGRADE`).
- **Gate.** `node node-tests/pq-posture.mjs` runs a real handshake, checks the
  classical lane is visible, checks the fabric defaults, bans HAWK in shipped code,
  and fails if user-facing docs drift back to an unqualified "PQ capable" claim.
- **Honest claims.** `app/pitchdeck.html` now says hybrid with the assumption
  stated, instead of "post-quantum by default".

## 4. Limits — read before citing

- **Software E91 is a simulator.** It is a finite-key *protocol and arithmetic*
  model; it is not photonic QKD and carries no device-independent physical claim.
- **The link layer is not a reviewed protocol.** It is modelled on Noise/SIGMA
  patterns, uses vetted primitives, and is tested (`node-tests/mesh-link.mjs
  --selftest`: 13/13), but it has had no external cryptographic review. Prefer
  WireGuard or Noise underneath for anything real.
- **TOFU is weak on first contact** — an attacker present before the first pin is
  the peer you pin. Use `--peer-key` for out-of-band pinning.
- **Traffic analysis survives.** Frames are padded only by the AEAD; sizes and
  timings are visible. `entangle-qkd` still exchanges the sacrificed outcome lists
  for the Bell test, size-padded only at the frame level.
- **The status surface still publishes link key material.** `/e91` includes each
  link's derived key (the console renders it). Closing that requires changing
  `app/serve.js` and the console together; it is a known gap, not a fixed one.
- **Identity is classical.** Ed25519 authenticates the handshake; ML-DSA-65 exists
  on this runtime but is not yet wired into the fabric identity.
- **ML-KEM needs Node ≥ 24** (OpenSSL 3.5). On older runtimes links run
  classical-only and say so; nothing claims otherwise.
- **Mixed runtimes need an explicit opt-out.** A node without ML-KEM cannot complete
  a hybrid link: the initiator refuses it (`PQ_DOWNGRADE`) rather than accepting a
  stripped handshake. To join an old node, run both sides with `--allow-pq 0`; the
  link is then reported `classical-only`.
- **No formal verification** of the link layer. The Lean work in the PQSI refactor
  covers arithmetic/Boolean statements, not this protocol.

## 5. Verify

```bash
node node-tests/mesh-link.mjs --selftest    # 13/13: hybrid, pins, replay, tamper, no plaintext
node node-tests/pq-posture.mjs              # lane + claims + no-HAWK gate
SECMESH_LINK_DIR=/tmp/links node node-tests/qkd-selfcheck.mjs   # whole fabric over sealed links
node node-tests/tls-hybrid.mjs              # PQ-hybrid TLS floor
```

## 6. References

- Anthropic, *Discovering cryptographic weaknesses with Claude* (2026-07-28) — HAWK
  key recovery; Möbius Bridge reduced-round AES attack.
- Anthropic, forthcoming: *Quasi-polynomial quantum algorithms for integral lattices
  and module lattices of small rank over power-of-two cyclotomic rings* — pending
  publication; title known via pre-publication hash; theoretical, no practical attack
  reported on deployed algorithms.
- NIST FIPS 203 (ML-KEM), FIPS 204 (ML-DSA), FIPS 205 (SLH-DSA).
- `docs/secmesh-finite-key/` — the E91 finite-key gate and its error budget.
