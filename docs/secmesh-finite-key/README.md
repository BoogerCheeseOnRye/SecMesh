# Finite-Key Security — Whitepaper

`finite-key-e91.tex` — arXiv-style preprint: *Finite-Key Security for a
Discrete-Variable E91 Entanglement Fabric: Replacing the Asymptotic CHSH
Threshold with a Certified Stopping Rule*.

## Compile
```bash
pdflatex finite-key-e91.tex   # twice (refs)
```

## Reproduce Table 2 (main results)
```bash
node table.mjs
```
`table.mjs` drives the shipped gate in `../../node-tests/entangle-qkd.mjs` and
prints, per attacker class and block size: sample `S`, its Hoeffding lower bound
`S_LB`, per-round DI min-entropy `H_min(S_LB)`, `QBER%`, the analytic certified
bits, and the bootstrap-oracle bits. It averages **five fixed seeds**, so the
output is byte-identical on every run.

## Correction (2026-11-30)

Earlier revisions charged the collective conditional von Neumann bound
`1 − h((1+√(S²/4−1))/2)` where the formula requires the single-shot min-entropy
`1 − log₂(1 + √(2 − S²/4))`. The two agree at `S = 2` and `S = 2√2` but the
von Neumann bound is larger in between (gap up to ≈0.236 bit/round at
`S ≈ 2.699`), so certified bits were overstated. Measured at 50,000 rounds /
`ε = 1e-6`, an honest link now certifies **≈2,025 bits** (it was reported as
≈3,100). The `H_vN` bound remains available as `vonNeumannFromChsh` for
comparison; the gate uses the min-entropy.

The `.esk` module in `node-tests/eshkol/` implements the min-entropy form, and
`node-tests/eshkol-ad.mjs` now checks the two implementations against each other
(max |diff| ≈1e-16) — the disagreement that surfaced this was a real one.

## Companion implementation (shipped)
- `../../node-tests/entangle-qkd.mjs` — `minEntropyFromChsh`,
  `chshLowerConfidence`, `keyQBER`, `finiteKeyBits`, `numericalOracle`,
  `linkCert`, and the mesh `gate()`.
- `../../node-tests/qkd-selfcheck.mjs` — gate self-test (honest KEY, classical /
  aligned / parked Eve all ABORT). Part of `../../selfcheck.mjs` (23/23 suites).
- `../../node-tests/eshkol-ad.mjs` — cross-checks the vendored Eshkol AD modules
  against closed forms and against this gate's entropy bound.
