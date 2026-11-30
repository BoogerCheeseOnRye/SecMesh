# Third-party notice — vendored Eshkol AD modules

The five `.esk` files in this directory are **not** original to this repository.
They are vendored verbatim from:

- **Project:** SecMesh-PQSI v3.0.1 (`0thernes/secmesh-pqsi`), directory `eshkol/`
- **License:** Apache-2.0, `SPDX-License-Identifier: Apache-2.0`
- **Copyright:** (c) 2026 Alexander S. Donahue
- **Files:** `finite_key_ad.esk`, `qgt_geodesic.esk`, `bandwidth_opt.esk`,
  `chern_ising_ad.esk`, `monogamy_commitment_ad.esk`

`node-tests/eshkol-ad-runtime.mjs` is likewise vendored from that project
(`node/src/eshkol-ad-runtime.mjs`), same license and copyright. It is a portable
forward-mode dual-number evaluator with parse/eval depth caps, written in
JavaScript; it is **not** the native Eshkol compiler.

The Eshkol language itself (MIT, `tsotchke/eshkol`, pinned `eb22426`) is **not**
vendored here and is not executed by this repository. The modules are
S-expression programs written in Eshkol's syntax and evaluated by the portable
runtime above.

`node-tests/eshkol-ad.mjs` is original to this repository. It re-derives every
number these modules print from independently written JavaScript and from the
fabric's own `entangle-qkd.mjs`, so the vendored code is a cross-check rather
than a second authority.

If you redistribute this bundle, keep this notice with the vendored files.
