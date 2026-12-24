# SecMesh long-term roadmap

Status: 2026-12-24 · link protocol **v4** · every item below is tracked against
the gates in `node-tests/` and the threat notes in
[`docs/secmesh-pq-posture.md`](secmesh-pq-posture.md).

This roadmap is the single place for what comes next. It covers the sealed
link, the identity and pinning layer, the E91 simulator, testing, external
review, deployment and governance. It does **not** promise features that are
not in the repository yet.

## 0. Where the project stands (baseline, v4)

Done and tested on Node v24.22.1 / OpenSSL 3.5.9:

- One fixed key-agreement suite, no negotiation, no fallback:
  **X448 ⊕ ML-KEM-1024 ⊕ FrodoKEM-1344-SHAKE**, SHAKE256 combiner, HKDF-SHA3-512
  per-direction keys, ChaCha20-Poly1305 frames with strict counters.
- Three-family identity: **Ed25519 + ML-DSA-87 + SLH-DSA-SHA2-256f**, all
  mandatory; one fingerprint (`SecMesh-Identity-v4`) over all three keys.
- Identity proofs bound to role, peer role, both fingerprints and the full
  transcript; self-fingerprint reflection refused (`SELF_LINK`).
- Responder-first encrypted identity reveal. Pins resolve by the **expected**
  peer name (a sealed dial must say `expect=<peer>`); a responder that claims
  another name is refused (`PEER_NAME_MISMATCH`) before the initiator reveals
  its identity.
- `/e91` and `/bench` publish no key material; status and the key-bearing
  control channel bind to `127.0.0.1` by default.
- Gates: `hybrid-suite --selftest` 22/22, `mesh-link --selftest` 29/29,
  `pq-posture` 55/55, `frodo1344-kat` 28/28, `qkd-selfcheck` 6/6 links,
  `agent-pen` 54/54, Python 5/5.

Open gaps, in order of risk:

1. **No external review.** Self-tests are not a proof. This is the main thing
   missing before any production claim.
2. **TOFU first contact.** A peer with no pin still reveals its identity to an
   active attacker who completes the key exchange; the responder always
   reveals its identity. Out-of-band pins with an expected peer name close the
   name-substitution gap, not first-contact trust.
3. **HQC is not implemented.** It is queued until the NIST standard is final.
4. **Pure-JS FrodoKEM.** Correct on the reference KATs, but constant-time
   behaviour is not proven.
5. **Node floor is not pinned to a minor.** Tested on Node v24.22.1; the first
   24.x minor that ships ML-DSA-87 and SLH-DSA-SHA2-256f is unconfirmed. The
   code fails closed either way.
6. **Alpha packaging.** The Python package and release tarball are still alpha.

## 1. Now — next 0–3 months

| # | Item | Exit criterion |
|---|---|---|
| N1 | **Record the v4 handshake run for Claude** | Paste the real output of `mesh-link --selftest`, `hybrid-suite --selftest` and `pq-posture` from a Node 24 build into the review thread; ask Claude to confirm the counts and update the shared doc to v4. |
| N2 | **External review of the handshake** | One outside cryptographer (or a public review thread) reviews `docs/secmesh-trihybrid.md` and `node-tests/mesh-link.mjs`: proof domains, responder-first reveal, expected-name pin binding, combiner, Frodo implicit rejection. Find the reviewer, send the scope, publish the answers and every fix. |
| N3 | **Keep the gates green on every change** | `selfcheck.mjs` passes; `pq-posture` enforces the v4 claims, expected-name binding and the roadmap itself. |
| N4 | **Node 24 test matrix** | Run all gates on at least three builds: Linux Node 24.x, macOS Node 24.x, Termux/Android Node 24.x. Record versions and results in `docs/secmesh-trihybrid.md`. State the minimum confirmed minor. |
| N5 | **Link-layer hardening tests** | Add tests for: identity frame with keys that do not match its fingerprint (key substitution); handshake stall/timeout; oversized frame; malformed base64; wrong role in `link-confirm`; pin file permissions. |
| N6 | **Release snapshot** | Tag a STABLE snapshot of v4 with the built architecture PDF, updated `releases/README.md`, and refreshed probe counts. |
| N7 | **Refresh stale artefacts** | Rebuild `docs/secmesh-architecture/secmesh-architecture.pdf` with TeX and update the Claude shared doc to v4. |

## 2. Next — 3–12 months

| # | Item | Exit criterion |
|---|---|---|
| M1 | **HQC lane (non-lattice KEM)** | Wait for the final NIST HQC standard. Add one HQC component to the combiner (`lp("HQC", ss_hqc)`), make it mandatory in a new suite id, add KATs and a posture update. Exit: no fallback; gate passes; docs name the new assumption family. |
| M2 | **FrodoKEM assurance** | Replace or wrap pure-JS FrodoKEM with a vetted constant-time implementation (WASM/native with reproducible build), or publish a side-channel analysis and keep the JS version only for portability. Exit: same KATs pass; constant-time status is documented. |
| M3 | **Key storage and rotation** | Encrypt identity keys at rest (OS keystore where available); add key rotation and revocation; keep TOFU pins and explicit pins writable only by the owner. Exit: tests show old keys are refused after rotation; pin file mode checked. |
| M4 | **Anti-DoS and timeouts** | Stateless retry cookie or rate limit before the responder spends a signature verification; bounded handshake timers on every read. Exit: stall and flood tests fail closed without leaking memory. |
| M5 | **Pin distribution** | A simple, documented way to exchange `name=fp` pins out of band (QR file, printed card), with a signed pin bundle. Exit: two peers can pin each other with an expected name and no TOFU. |
| M6 | **E91 simulator honesty** | Keep the finite-key gate tested against published bounds; add a validation script that reproduces Table 2; label every output as simulated. Exit: validation prints PASS/FAIL; docs do not imply physical QKD. |
| M7 | **Second implementation** | A small independent implementation (for example Python or Rust) of the handshake and combiner, checked byte-for-byte against the Node test vectors. Exit: cross-implementation vectors match. |

## 3. Long term — 1–3 years

| # | Item | Exit criterion |
|---|---|---|
| L1 | **Formal verification** | Symbolic model (ProVerif/Tamarin) of the handshake and identity exchange: agreement, injective agreement, key secrecy under each hybrid component, no reflection. Exit: models and results published; any counterexample fixed. |
| L2 | **Independent audit and reproducible builds** | A paid or community security audit of the link layer and key handling; deterministic release tarballs. Exit: audit report linked from the README; build hashes reproducible by a second machine. |
| L3 | **Stable protocol specification** | A versioned RFC-style specification with test vectors, wire formats and error codes, matching the code and the posture doc. Exit: an independent implementer can interoperate from the spec alone. |
| L4 | **Production transport** | Until L1/L2 finish, production guidance stays: put WireGuard or Noise underneath, or use TLS 1.3 with hybrid groups. After L1/L2, publish a hardened transport profile. Exit: guidance updated only after review. |
| L5 | **PQC migration watch** | Track NIST additional signatures, the HQC standard, and published cryptanalysis. Review the suite once per year or on any major result; bump the suite id on every primitive change and refuse old versions. Exit: yearly posture review recorded in `docs/secmesh-pq-posture.md`. |
| L6 | **Release governance** | Signed releases, a deprecation policy for old link versions, and an incident-response note with a contact. Exit: release checklist and signing key documented. |

## 4. Non-goals

- No custom cipher design and no new security claim without tests and a gate.
- No silent downgrade or optional PQ switch.
- No physical quantum key distribution claim: the E91 fabric is a simulator.
- No production security claim before external review and formal analysis.
- No roadmap item replaces the gates; each item must add or keep a gate.

## 5. Review history

- 2026-12-23 — first Claude review: hybrid PQ identity, full-transcript
  signatures, encrypted identities, wider FrodoKEM KATs → protocol v3.
- 2026-12-24 — second Claude review: role/fingerprint-bound proof,
  responder-first reveal, `/e91` key removal and loopback bind, SLH-DSA
  third signature, wording fixes → protocol v4.
- 2026-12-24 — third Claude review: pins looked up by the claimed name could
  be bypassed by a rogue responder; expected-name binding added, sealed dials
  require `expect=<peer>`; this roadmap added.
- Next review: after N1/N2 (Node 24 output + external review).
