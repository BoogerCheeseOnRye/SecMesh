# SecMesh system architecture — paper

`secmesh-architecture.tex` — arXiv-style paper: *SecMesh: A Self-Stabilizing
Defense Field over Sealed Hybrid Links and a Finite-Key Entanglement Fabric.*

## Build

```bash
tectonic secmesh-architecture.tex        # → secmesh-architecture.pdf
# or: pdflatex secmesh-architecture.tex && pdflatex secmesh-architecture.tex
```

The built PDF is committed alongside the source. Note: the PDF is from
2026-11-30 and was **not rebuilt** after the 2026-12-18 SecMesh-TriHybrid-v2 or
2026-12-24 protocol-v3/v4 (hybrid Ed25519 + ML-DSA-87 + SLH-DSA identity,
role-bound proof, responder-first reveal) text updates (no TeX tool was
available in those workspaces); rebuild it with the command above.

## What it covers

The architecture **as implemented**, not as proposed:

- the four layers (console → server/watchdog → fabric peers + link layer → E91
  engine + defense agent) and the port families that keep host, phone and
  sandbox peers from colliding;
- the threat model, including the adversary the design now explicitly answers
  (lattice collapse) and the ones it still does not;
- the sealed link protocol in full: transcript hashes, the fixed
  SecMesh-TriHybrid-v2 key schedule (X448 ⊕ ML-KEM-1024 ⊕ FrodoKEM-1344-SHAKE
  via SHAKE256 + HKDF-SHA3-512), AEAD framing with a strict counter, pinning and
  the fail-closed no-fallback rule — with the security argument and its limits;
- the finite-key gate ℓ = n(H_min(S_LB) − h(Q)) − √(2n ln(1/ε_s))/ln 2 − log₂(3/ε)
  and why the QBER lane is load-bearing;
- the defense field's five-constant tuning surface (measurements live in
  `docs/secmesh-concept.md`);
- control, autonomy, battery-aware parking, and the console's "never fabricate
  an attacker" rule;
- an evaluation table taken from the repository's own gates, and a limitations
  section that names the unpublished status of the lattice result.

## Numbers in the paper

Every figure in §Evaluation comes from a probe in this repo and can be rerun:

```bash
node selfcheck.mjs
node node-tests/qkd-selfcheck.mjs
node node-tests/mesh-link.mjs --selftest
node node-tests/pq-posture.mjs
```

`selfcheck` runs 25 probes (including `frodo1344-kat` and `hybrid-suite`) and
`mesh-link --selftest` reports 29/29 in link protocol v4 (`pq-posture` 55/55). The one long-standing red was a fixture bug
in `agent-pen`: the bench ran a single peer while `seedRound` correctly refuses
to pair fewer than two. The assertion now requires that documented 409 refusal
and adds separate unsigned/forged seed checks, so the signed-control path is
tested for the right property (54/54 invariants).
