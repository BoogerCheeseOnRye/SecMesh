# Eshkol as a differentiable numerics layer — paper

`eshkol-ad.tex` — arXiv-style note: *Eshkol as a Differentiable Numerics Layer
for a Quantum-Secured Mesh — a reading of the cited language paper and its five
AD modules.*

## Build

```bash
tectonic eshkol-ad.tex        # → eshkol-ad.pdf
# or: pdflatex eshkol-ad.tex && pdflatex eshkol-ad.tex
```

The built `eshkol-ad.pdf` is committed alongside the source.

## What this is

The repository cites **Eshkol** (`tsotchke/eshkol`, MIT, pinned at `eb22426`),
so the citation gets a document instead of a name-drop. The paper records what
the cited material actually claims — R7RS Scheme through LLVM, three
compiler-integrated AD modes, arbitrary-order derivatives by Taylor towers at
O(n²) instead of nested duals at O(2ⁿ), arena/region memory with no collector —
and then explains why a mesh defense wants derivatives at all: the finite-key
certificate ℓ(S, Q), the bandwidth ceiling, the QGT geodesic, the Chern/Ising
barrier, and the CHSH monogamy deficit.

## Honest boundary

- **This repository does not ship the Eshkol toolchain.** It does vendor the
  five `.esk` modules and the portable JavaScript dual-number runtime from
  [SecMesh-PQSI](https://github.com/0thernes/secmesh-pqsi) (Apache-2.0, see
  `node-tests/eshkol/NOTICE.md`), and `node-tests/eshkol-ad.mjs` executes them —
  not through the native Eshkol compiler, which is not present.
- That execution is a **cross-check**, not an authority: every number the
  modules print is re-derived in JavaScript, and the probe fails if they
  disagree. It earned its keep immediately — the `.esk` min-entropy bound
  disagreed with the finite-key gate, which was charging the larger collective
  von Neumann bound; see the correction note in `docs/secmesh-finite-key/`.
- Every Eshkol *language* performance or conformance figure in the paper is the
  project's claim. None was reproduced here.
- The local finite-key gate (`node-tests/entangle-qkd.mjs`) remains the decision
  authority for every number in `docs/secmesh-finite-key/`; the `.esk` path must
  agree with it, not replace it.

## Sources

- <https://github.com/tsotchke/eshkol> — `docs/vision/TECHNICAL_WHITE_PAPER.md`,
  `docs/guide/AUTOMATIC_DIFFERENTIATION.md`
- <https://github.com/0thernes/secmesh-pqsi> — `eshkol/*.esk`,
  `node/src/eshkol-ad-runtime.mjs`, `docs/tsotchke-stack-map.md`
