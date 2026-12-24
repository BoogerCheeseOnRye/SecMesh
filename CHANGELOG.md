# Changelog

Releases are date-stamped (`STABLE YYYY-MM-DD`) and ship as a tarball in
[`releases/`](releases/). The repository is the source of truth; a release is a
verified snapshot of it, not a separate code line.

## Unreleased — 2026-12-24 (third review: expected-name pin binding; long-term roadmap)

Follow-up to Claude's review of the v4 commit (shared analysis, 2026-12-24).
It confirmed the first three v4 fixes from reading and found one remaining pin
issue. No wire-format change; `LINK_VERSION` stays 4.

### Changed

- **Pins resolve by the expected peer name, not by the name the responder
  claims.** `handshakeInitiator` accepts `expectedName`; the responder's clear
  `name` must equal it (`PEER_NAME_MISMATCH`) before the dialler derives keys or
  sends `link-id`. A caller can also pass `expectedName` to the responder.
  `confirm()` resolves `expectedFp` with the expected name. A rogue responder
  that calls itself an unpinned name can no longer turn a pinned dial into TOFU.
- **Sealed dial requires the expected name.** `entangle-peer` rejects a sealed
  control `dial` without `expect=<peer>` (`EXPECTED_NAME_REQUIRED`) and passes
  it into the handshake; `qkd-cluster` sends `expect: <target name>`.
- **Selftest and gate.** `mesh-link --selftest` 29/29 adds a case where a rogue
  responder claims another name and receives only the initiator's hello.
  `pq-posture` 55/55 adds checks for expected-name binding and for the roadmap.
- **Roadmap.** New [`docs/secmesh-roadmap.md`](docs/secmesh-roadmap.md): now
  (Node 24 test matrix, external review, hardening tests, release snapshot),
  next (HQC after its standard is final, FrodoKEM assurance, key storage and
  rotation, anti-DoS, pin distribution, second implementation), long term
  (formal verification, audit and reproducible builds, stable spec, transport
  profile, migration watch, release governance).
- **Docs.** Updated `docs/secmesh-pq-posture.md` (new section 8),
  `docs/secmesh-trihybrid.md`, `README.md`, `app/readme.html`, and the
  architecture paper source (PDF not rebuilt).

## 2026-12-24 (link protocol v4: bound proof, responder-first reveal, SLH-DSA, /e91 key leak closed)

Follow-up to the second Claude review (2026-12-24, of commit `051f6be`). It
found five new issues; all five are addressed here.

### Changed (breaking: link protocol v4)

- **Role and identity binding in the proof.** Both sides no longer sign the
  bare transcript hash. The signed message is
  `SHAKE256(64, "SecMesh-TriHybrid-v2|identity-proof" || lp(canon({v, suite,
  role, peerRole, ownFp, peerFp})) || h2)`, bound to the signer's role, the
  peer role and **both** fingerprints. A proof cannot be reflected back to its
  signer or moved between roles/peers. A peer presenting this node's own
  fingerprint is refused with `SELF_LINK`. `LINK_VERSION = 4`; v1–v3 hellos
  are rejected (`BAD_HELLO`).
- **Responder-first identity reveal.** The responder sends its `link-id`
  frame first. The initiator verifies the responder's fingerprint (and any
  pin) before sending its own `link-id`. A peer with a wrong pin sends only
  its clear hello and no identity. `expectedFp` now also accepts a resolver
  keyed by the peer's clear name, and `entangle-peer` passes one
  (`--peer-key` or the stored TOFU pin), so the shipped peer enforces pins
  before the initiator reveals its identity. TOFU first contact still reveals
  identity to an active attacker; this limit is documented.
- **Hash-based third identity signature.** Each node now also holds an
  **SLH-DSA-SHA2-256f** key (FIPS 205, `<name>.slhdsa256f.key`, mode 0600),
  mandatory alongside Ed25519 and ML-DSA-87. The fingerprint is SHA-256 over
  all three SPKI public keys (`SecMesh-Identity-v4`, lengths 44/2614/82). The
  handshake grows to ~211 KB and ~270 ms loopback because of the 49,856-byte
  SLH-DSA signatures.
- **`/e91` no longer publishes key material.** The `key` field is removed from
  the `/e91` status response and from `/bench` in `node-tests/entangle-peer.mjs`.
  `/e91` and the key-bearing control channel bind to `127.0.0.1` by default
  (`--status-host` / `--control-host` override on a trusted LAN). The control
  reply to the coordinator still carries the simulated E91 key so
  `qkd-cluster` can derive its conference key; the console no longer derives a
  remote conference key from `/e91`, and the in-browser simulator still shows
  its own local key.
- **`entangle-peer` status.** `/e91` adds `runtimeSlhDsa256f` and
  `identityScheme: "ed25519+ml-dsa-87+slh-dsa-sha2-256f"`.
- **Docs wording.** Identity privacy is described as partial with the
  responder-first behaviour; the runtime floor names the tested build (Node
  v24.22.1 / OpenSSL 3.5.9) and remains fail-closed; the module-lattice paper
  is described as reported/pre-publication, not "forthcoming".
- **Gates.** `hybrid-suite.mjs --selftest` 22/22, `mesh-link.mjs --selftest`
  28/28, `pq-posture.mjs` 53/53.
- **Docs.** Updated `docs/secmesh-trihybrid.md`, `docs/secmesh-pq-posture.md`
  (new section 7 for the second review), `README.md`, `app/readme.html`,
  `app/crosslab/security_defender.html`, and the architecture paper source
  (PDF not rebuilt).

## 2026-12-24 (link protocol v3: PQ identity, encrypted identities)

Follow-up to the independent Claude free-tier measurement (2026-12-23). That
measurement ranked SecMesh's key exchange ahead of the six compared projects on
key exchange alone, but named low assurance: classical authentication, the
initiator signing only its own hello, identities in the clear, and thin FrodoKEM
test coverage. It recommended, in order: external review; ML-DSA identity
(alone or alongside Ed25519); initiator signing the full transcript; a
non-lattice component such as HQC once standardized; encrypting identities and
expanding Frodo vectors.

### Changed (breaking: link protocol v3)

- **Hybrid post-quantum identity.** Each node now holds an **Ed25519** key
  (`<name>.key`, unchanged path) plus an **ML-DSA-87** key (FIPS 204,
  `<name>.mldsa87.key`), both mode 0600. Both are mandatory: a runtime without
  ML-DSA-87 fails closed (`SUITE_UNAVAILABLE`). The pinned fingerprint is
  SHA-256 over both SPKI public keys (`SecMesh-Identity-v3`), so old Ed25519-only
  pins no longer match and must be re-pinned.
- **Full-transcript signatures, both sides.** `LINK_VERSION = 3`. Both parties
  sign `SHAKE256(64, "SecMesh-TriHybrid-v2|identity-proof" || h2)` — the full
  transcript hash — and the receiver requires **both** signatures to verify
  (`BAD_SIGNATURE` otherwise).
- **Identities encrypted inside the handshake.** The clear `hello` / `b` flights
  carry only ephemeral key shares, name, role and nonce — no identity keys and
  no signatures. Identities and signatures are exchanged in the first AEAD
  frames of `link-confirm`; pin checks run there. An active attacker cannot
  impersonate a peer, and link data is never released before confirmation.
- **Legacy v2 rejected.** v1, v2 and X25519MLKEM768 hellos fail with `BAD_HELLO` /
  `SUITE_MISMATCH`.
- **`entangle-peer` status.** `/e91` adds `identityScheme: "ed25519+ml-dsa-87"`,
  `pqIdentity: true` and `runtimeMlDsa87`.
- **FrodoKEM vectors expanded.** `node-tests/frodo1344-kat.mjs` now checks
  reference KAT counts 0–4 byte-for-byte (25 checks), implicit rejection, 20
  random key exchanges and 20 tampered ciphertexts (28/28).
- **Gates.** `hybrid-suite.mjs --selftest` 21/21, `mesh-link.mjs --selftest`
  23/23, `frodo1344-kat.mjs` 28/28, `pq-posture.mjs` 47/47 (updated for v3 +
  PQ identity).

### Queued / not done

- **External review** of the handshake cannot be done in-repo; reviewer notes
  are in `docs/secmesh-pq-posture.md` §6.
- **HQC (non-lattice backup)** is queued until its standard is final; the
  combiner is already label-separated for a fourth component. No unstandardized
  KEM was added.
- **Docs.** Updated `docs/secmesh-trihybrid.md`, `docs/secmesh-pq-posture.md`,
  `README.md`, `app/readme.html`, and the architecture paper source (PDF not
  rebuilt).

## 2026-12-18 (SecMesh-TriHybrid-v2)

### Changed (breaking: link protocol v2)

- **Triple-hybrid key agreement.** The sealed fabric link (`node-tests/mesh-link.mjs`,
  `LINK_VERSION = 2`) now uses one fixed suite, `SecMesh-TriHybrid-v2`:
  ephemeral **X448** (~224-bit classical) **⊕** **ML-KEM-1024** (NIST Category 5)
  **⊕** **FrodoKEM-1344-SHAKE** (unstructured LWE). X25519, NIST P-curves and
  ML-KEM-768 are gone from the suite; there is no classical-only lane and no
  `allowPq` / `requirePq` switch. Missing native X448 or ML-KEM-1024 fails closed
  (`SUITE_UNAVAILABLE`); old v1 / X25519MLKEM768 hellos and 2-of-3 hellos are
  rejected (`BAD_HELLO` / `SUITE_MISMATCH`).
- **Explicit combiner.** `node-tests/hybrid-suite.mjs` combines the three shared
  secrets and the 64-byte SHAKE256 transcript with **SHAKE256** over
  length-prefixed labelled fields (`SecMesh-TriHybrid-v2|combiner-ikm|`), then
  expands with **HKDF-SHA3-512** (salt = transcript) and distinct `A->B` / `B->A`
  info strings into 32-byte direction keys. The session key holds if **any one**
  component holds (an attacker must break all three). Secrets are zeroed after
  delivery. Full spec: `docs/secmesh-trihybrid.md`.
- **Unstructured-lattice hedge added.** `node-tests/frodo1344.mjs` is a pure-JS
  salted ISO/IEC 18033-2:2006/Amd 2:2026 Clause 14 FrodoKEM-1344-SHAKE
  (pk 21520 B, ct 21696 B, sk 43088 B, ss 32 B; branchless CDF sampling, full
  re-encryption, constant-time implicit rejection).
- **Transcripts and AAD re-domain-separated.** SHAKE256 domain labels for hello
  (32 B) and transcript (64 B); AEAD AAD is `SecMesh-TriHybrid-v2|frame|seq`.
- **`entangle-peer` status.** `/e91` publishes `suite`, `kex`, `runtimeX448`,
  `runtimeMlKem1024`, `runtimeFrodoKem`, `requirePq: true`, and `mode:
  tri-hybrid-pq`. `--allow-pq` / `--require-pq` are removed.
- **New gates.** `node-tests/frodo1344-kat.mjs` (reference KAT count 0 +
  implicit rejection, 6/6), `node-tests/hybrid-suite.mjs --selftest`
  (19/19), `mesh-link.mjs --selftest` (17/17), `pq-posture.mjs` (42/42).
- **Docs.** New `docs/secmesh-trihybrid.md` (exact combiner, parameters, security
  rationale vs X25519MLKEM768, sizes, measured timings); updated
  `docs/secmesh-pq-posture.md`, `README.md`, `app/pitchdeck.html`,
  `app/readme.html`, and the architecture paper source (PDF not rebuilt).

### Performance / UI

- **120 fps pass.** Main UI loops (`app/index.html`, `app/exp-app.mjs` and the
  served `app/exp-app.js`, `app/crosslab/physics_simulator.html`,
  `app/crosslab/security_defender.html`) use rAF delta-time motion, cached DOM
  nodes and viewport reads, fewer per-frame allocations, and an adaptive pixel
  ratio that steps down when frames run past the ~8.3 ms 120 Hz budget.
  `node-tests/exp-app.mjs` mirror synced.

### Measured

- Loopback handshake + key confirmation: **78–136 ms** (avg ~100 ms) for ~63.0 KB
  total wire traffic (JSON+base64 framing). FrodoKEM-1344-SHAKE: ~48 ms keygen,
  ~42 ms encaps, ~46 ms decaps on Node v24.22.1.

### Python package (published 2026-12-18)

- **PyPI metadata** — `pyproject.toml` with setuptools, `secmesh` 0.1.1
  (distribution name confirmed; PyPI name was free), Python ≥ 3.10, no runtime
  dependencies, MIT license (`LICENSE`, SPDX metadata), and the `secmesh`
  console script. The wheel and sdist bundle the offline `app/` tree under
  `secmesh/app` without a second copy in the repo.
- **Python launcher** — `secmesh/cli.py` provides `secmesh serve` (stdlib
  threaded static server for the bundled app) and `secmesh selftest` (bundle
  files and TriHybrid-v2 markers). No Node dependency for viewing the app.
- **Build check and workflows** — `tests/test_secmesh.py` (stdlib unittest),
  `.github/workflows/checks.yml` (Python 3.10/3.12 build + `twine check` +
  wheel install/CLI check, plus Node 24 `selfcheck.mjs`), and
  `.github/workflows/publish.yml` (manual build, `PYPI_API_TOKEN` or trusted
  publishing). Published `secmesh 0.1.0` and then `0.1.1` on 2026-12-18 through
  the manual workflow and the PyPI trusted publisher; 0.1.1 refreshes the PyPI
  page description with the updated README.

## STABLE 2026-11-30

`releases/aarkanum-STABLE-20261130.tar.gz` — 787 entries, ~8.5 MB. Self-check
green: **23/23 probes**, `agent-pen` **54/54 invariants**.

### Added

- **Sealed fabric links** — `node-tests/mesh-link.mjs`. Ephemeral
  X25519 ⊕ ML-KEM-768 agreement, Ed25519 identity pinned by fingerprint,
  HKDF-SHA256 per-direction keys salted with the handshake transcript,
  ChaCha20-Poly1305 frames with a strict monotone counter, 8 MiB frame cap,
  TOFU pin store (`~/.secmesh/known_links.json`), and a hard `PQ_DOWNGRADE`
  refusal (`--require-pq`). 13/13 selftest.
- **Fabric integration** — `entangle-peer.mjs` is sealed on both dial and accept
  sides and publishes the lane it actually negotiated (`link.mode`,
  `identityFp`, per-link `pq`/`kex`/`peerFp`) on `/e91`. Flags: `--sealed`,
  `--require-pq`, `--allow-pq`, `--peer-key`, `--link-dir`.
- **Crypto-posture gate** — `node-tests/pq-posture.mjs` (25/25) and
  [`docs/secmesh-pq-posture.md`](docs/secmesh-pq-posture.md). Enforces that a
  real handshake reports the lane the runtime supports, that shipped code
  contains no HAWK, and that user-facing text cannot drift back to an
  unqualified "PQ capable".
- **Eshkol AD cross-check** — the five `.esk` modules and the portable
  dual-number runtime are vendored under Apache-2.0
  ([`node-tests/eshkol/NOTICE.md`](node-tests/eshkol/NOTICE.md)).
  `node-tests/eshkol-ad.mjs` re-derives every printed derivative from
  independent JavaScript (24/24).
- **Two papers** — [`docs/eshkol/`](docs/eshkol/) (5 pp) and
  [`docs/secmesh-architecture/`](docs/secmesh-architecture/) (7 pp), each with
  `.tex`, built PDF and a README.
- **`.mailmap`** — commit authors display as a username alias, not a personal
  address.

### Fixed

- **Finite-key gate charged the wrong entropy bound.** The one-shot formula
  requires the device-independent min-entropy
  `1 − log₂(1 + √(2 − S²/4))`; the code charged the larger collective von
  Neumann bound. Honest 50,000-round certificates were overstated by about a
  third: **3,149 → 2,025 bits**. See
  [`docs/secmesh-finite-key/ERRATA.md`](docs/secmesh-finite-key/ERRATA.md).
- **`table.mjs` was not reproducible.** It passed an `rng` that
  `pickBits`/`pickBases` ignored. Both now accept it; the table averages five
  fixed seeds and is byte-identical across runs.
- **`agent-pen` demanded an impossible pairing.** The bench ran one peer while
  `seedRound` correctly refuses fewer than two; the assertion now requires the
  documented 409 refusal and separately proves unsigned and forged seed
  requests are 401.

### Changed

- Paper bylines now carry the author ORCID 0009-0003-2158-8376 (all three papers).
- The finite-key paper compiles for the first time (wrong `authblk`/`natbib` options, an undefined `\Sleftover`) and ships a built PDF.
- `selfcheck.mjs` is now self-diagnosing: per-probe timing, a full log written on
  failure (`node-tests/.selfcheck-fail-*.log`), a single disclosed retry for the
  timing-sensitive loopback probes (`PASS*` names the failed assertion), and
  `--strict` / `--only <probe>` for CI and debugging.
- The Eshkol paper's "this repository does not ship or execute Eshkol" boundary
  was rewritten to match reality: modules vendored and executed as a
  cross-check, native toolchain still absent.
- Corrected figures propagated to the whitepaper (Table 2 + a correction
  paragraph), concept doc, root README and the web console pages.
- Self-check count 21 → 23 probes; pen invariants 49/50 → 54/54; the UI's
  long-standing 23/23 claim is now true.

### Notes

- Nothing here is a statement that a deployed primitive is broken. The lattice
  paper referenced in `docs/secmesh-pq-posture.md` is unpublished and
  theoretical; the response is a *reported* lane and a refusal of silent
  downgrade, not a replacement of ML-KEM.

## STABLE 2026-09-15

`releases/aarkanum-STABLE-20260915.tar.gz` — the previous cut, made before this
changelog existed. It shipped cleartext newline-JSON between fabric peers and
gated links on a raw CHSH threshold.
