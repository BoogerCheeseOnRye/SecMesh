# Changelog

Releases are date-stamped (`STABLE YYYY-MM-DD`) and ship as a tarball in
[`releases/`](releases/). The repository is the source of truth; a release is a
verified snapshot of it, not a separate code line.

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
