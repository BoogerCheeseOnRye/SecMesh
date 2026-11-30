# Errata — finite-key-e91.tex (2026-11-30)

**What was wrong.** The one-shot extraction formula in `finiteKeyBits`
(`node-tests/entangle-qkd.mjs`) requires the device-independent *min-entropy*
certified by CHSH,

    H_min(S) ≥ 1 − log₂(1 + √(2 − S²/4))          (Pironio et al., Nature 464, 2010)

but the code charged the *collective conditional von Neumann* bound instead,

    1 − h((1 + √(S²/4 − 1))/2)                    (Acín–Pironio–Masanes)

The two agree only at `S = 2` and `S = 2√2`. In between the von Neumann bound is
larger — by 0.19 bit at `S = 2.5` and by up to ≈0.236 bit at `S ≈ 2.699` — so
every certified-bit count at a realistic `S_LB` was overstated. At the measured
honest `S_LB = 2.687` the per-round entropy fell from 0.706 to 0.473.

**What changed.**

- `minEntropyFromChsh` now implements the min-entropy bound; the old formula is
  kept as `vonNeumannFromChsh` for comparison and is not used by the gate.
- `table.mjs` averages five fixed seeds and actually threads its RNG through
  `pickBits`/`pickBases` (previously it passed an `rng` they ignored, so the
  table was irreproducible). Table 2 in the paper is regenerated from it.
- `node-tests/eshkol-ad.mjs` checks the vendored `.esk` implementation of
  `h-min-di` against the gate's on five points and against its own derivative.

**Corrected figures.**

| Quantity | Was | Now |
|---|---|---|
| honest ℓ, N = 50 000, ε = 1e-6 | 3 149 bits | **2 025 bits** |
| honest ℓ, N = 20 000 | 939 bits | **376 bits** |
| bootstrap oracle, honest N = 50 000 | 4 446 bits | **2 901 bits** |
| bootstrap oracle, aligned Eve N = 50 000 | ≈148 bits | **≈235 bits** |
| fabric Σ over 6 links (`qkd-selfcheck`) | 9 807 bits | **5 193 bits** |
| steering probe, honest single link | 1 991 bits | **1 991 bits** (unchanged run, S = 2.838) |

**What did not change.** The qualitative results: honest links certify keys,
classical Eve, Bell-blind aligned Eve (QBER ≈ 20%) and noise-parked Eve all
certify zero and ABORT. The threshold moved from ≈6 000 to ≈20 000 rounds, which
is where the paper already put it.
