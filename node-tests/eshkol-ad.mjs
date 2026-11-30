/* eshkol-ad.mjs — runs the five vendored Eshkol v1.3.6 AD modules and checks them.
 *
 * These are the `.esk` programs from the SecMesh-PQSI refactor (Apache-2.0,
 * Copyright (c) 2026 Alexander S. Donahue), evaluated here by the portable
 * forward-mode dual-number runtime that project ships — not by the native Eshkol
 * compiler. See node-tests/eshkol/NOTICE.md for provenance.
 *
 * Why they are here: a second implementation is only worth running if it can
 * disagree. Every number below is produced twice — once by differentiating the
 * S-expression with the runtime's `derivative` primitive, once by closed-form or
 * by numerically differentiating this repository's own JavaScript — and the two
 * must agree to a stated tolerance. The last family of checks is the one that
 * matters most: the `.esk` min-entropy bound and `entangle-qkd.mjs`'s
 * `minEntropyFromChsh` must be the same function, because the gate's stopping
 * rule is only as good as that agreement.
 *
 *   node eshkol-ad.mjs        (exit 0 = all modules agree)
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { evaluateEshkolFile, evaluateEshkolSource } from './eshkol-ad-runtime.mjs';
import { minEntropyFromChsh, vonNeumannFromChsh, finiteKeyBits, chshLowerConfidence } from './entangle-qkd.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
let pass = 0, fail = 0;
const ok = (m) => { pass++; console.log('OK   ' + m); };
const bad = (m) => { fail++; console.log('FAIL ' + m); };
const near = (a, b, tol) => Math.abs(a - b) <= tol;

/* Pull the numbers a module printed, in order: "  label = value". */
function numbers(lines){
  return lines
    .map(l => { const i = l.lastIndexOf('='); return i < 0 ? null : Number(l.slice(i + 1).trim()); })
    .filter(v => v !== null && Number.isFinite(v));
}

function centralDiff(f, x, h = 1e-6){
  return (f(x + h) - f(x - h)) / (2 * h);
}

function check(label, got, want, tol){
  if (got === undefined || Number.isNaN(got)) return bad(label + ' — module printed no value');
  if (near(got, want, tol)) return ok(`${label} = ${got.toPrecision(10)} (ref ${want.toPrecision(10)})`);
  bad(`${label} — AD ${got} vs ref ${want} (tol ${tol})`);
}

const run = (file) => evaluateEshkolFile(path.join(HERE, 'eshkol', file));

console.log('eshkol-ad — 5 vendored .esk modules via the portable dual-number runtime');

/* ── 1. finite_key_ad: entropy sensitivities at S = 2.50 ──────────────────── */
{
  const out = numbers(run('finite_key_ad.esk').lines);
  const [dHmin, dHvn, dGap, dEps] = out;
  const s0 = 2.5;
  check('finite_key_ad dH_min/dS', dHmin, centralDiff(minEntropyFromChsh, s0), 1e-6);
  check('finite_key_ad dH_vN/dS', dHvn, centralDiff(vonNeumannFromChsh, s0), 1e-6);
  check('finite_key_ad dGap/dS', dGap, centralDiff(s => vonNeumannFromChsh(s) - minEntropyFromChsh(s), s0), 1e-6);

  // Independent JS transcription of the module's eps-split objective.
  const objective = (alpha, nCell, nRem, eps) => {
    const epsPe = alpha * eps, epsPa = (0.6 - alpha) * eps;
    const tErr = 4 * Math.sqrt(2 * Math.log(8 / epsPe) / nCell);
    const sLb = 2 * Math.SQRT2 - tErr;
    const paCost = 2 * Math.log2(1 / (2 * epsPa));
    return nRem * minEntropyFromChsh(sLb) - paCost;
  };
  const ref = centralDiff(a => objective(a, 50000, 40000, 1e-6), 0.2, 1e-5);
  check('finite_key_ad dEll/d(alpha_PE)', dEps, ref, Math.max(1e-3, Math.abs(ref) * 1e-4));
}

/* ── 2. qgt_geodesic: T4b identity + surplus sensitivities ────────────────── */
{
  const out = numbers(run('qgt_geodesic.esk').lines);
  const [resid, dTheta, dAlpha] = out;
  const theta0 = 1.0471975511965976, alphaSinglet = 0.7853981633974483, alpha8 = 0.39269908169872414;
  const closed = (t, a) => 0.25 * Math.sin(2 * a) ** 2 * Math.sin(t / 2) ** 2;
  // The .esk body prints surplus − closed form, so the identity residual must be 0.
  check('qgt surplus identity residual', resid, 0, 1e-12);
  check('qgt d(surplus)/d(theta)', dTheta, centralDiff(t => closed(t, alphaSinglet), theta0), 1e-6);
  check('qgt d(surplus)/d(alpha)', dAlpha, centralDiff(a => closed(theta0, a), alpha8), 1e-6);
}

/* ── 3. bandwidth_opt: K_N wire model at N = 32 ───────────────────────────── */
{
  const out = numbers(run('bandwidth_opt.esk').lines);
  const [total, dTotal, ceiling, dCeil] = out;
  const N = 32, rt = 13274, sPqsi = 6685, linkBps = 100e6;
  const edges = (n) => 0.5 * n * (n - 1);
  const ceilFn = (s) => 1 + (linkBps / 8) / s;
  check('bandwidth K_32 total bytes', total, edges(N) * rt, 1e-6);
  check('bandwidth d(total)/dN', dTotal, centralDiff(n => edges(n) * rt, N), 1e-3);
  check('bandwidth ceiling at 100 Mbps', ceiling, ceilFn(sPqsi), 1e-9);
  // Exact derivative: d/dS [1 + (B/8)/S] = -(B/8)/S². (A central difference here loses ~2e-7 to cancellation.)
  check('bandwidth d(ceiling)/dS', dCeil, -(linkBps / 8) / (sPqsi * sPqsi), 1e-9);
}

/* ── 4. chern_ising_ad: T4d conservation + T4e/T6a sensitivities ──────────── */
{
  const out = numbers(run('chern_ising_ad.esk').lines);
  const [consErr, dH, dQfi, dBar] = out;
  const a0 = 0.39269908169872414, N = 8, k = 10, J = 1;
  const hMinChern = (a) => 1 - Math.log2(1 + Math.cos(2 * a));
  const qfi = (n, a) => n * n * Math.sin(2 * a) ** 2;
  const barrier = (kk, j, p, h) => 2 * kk * (j * p + h);
  check('chern conservation error', consErr, 0, 1e-12);
  check('chern dH_min/d(alpha)', dH, centralDiff(hMinChern, a0), 1e-6);
  check('chern d(QFI, N=8)/d(alpha)', dQfi, centralDiff(a => qfi(N, a), a0), 1e-6);
  check('chern d(Ising barrier)/d(phi0)', dBar, 2 * k * J, 1e-9);
}

/* ── 5. monogamy_commitment_ad: T7a/b/c ───────────────────────────────────── */
{
  const out = numbers(run('monogamy_commitment_ad.esk').lines);
  const [sae, dSae, dCkw, consErr, dOverlap, bmax, dBmax] = out;
  const s0 = 2.4, c0 = 0.6, tv0 = 0.1, tvEfi = 0.8;
  const toner = (s) => Math.sqrt(8 - s * s);
  const ckw = (c) => Math.sqrt(1 - c * c);
  const bCeil = (tv) => Math.sqrt(1 - tv * tv);
  check('monogamy max S_AE at S_AB=2.4', sae, toner(s0), 1e-12);
  check('monogamy d(S_AE)/d(S_AB)', dSae, centralDiff(toner, s0), 1e-6);
  check('monogamy CKW d(r_A)/d(C_AB)', dCkw, centralDiff(ckw, c0), 1e-6);
  check('monogamy commitment conservation error', consErr, 0, 1e-12);
  check('monogamy d(Overlap)/d(TV)', dOverlap, -1, 1e-12);
  check('monogamy B_max(0.8)', bmax, bCeil(tvEfi), 1e-12);
  check('monogamy d(B_max)/d(TV)', dBmax, centralDiff(bCeil, tvEfi), 1e-6);
}

/* ── 6. the cross-check that matters: one entropy bound, two implementations ─ */
{
  let worst = 0;
  for (const S of [2.2, 2.35, 2.5, 2.7, 2.8]){
    const src = `
      (define (log2 x) (/ (log x) (log 2.0)))
      (define (h-min-di s) (- 1.0 (log2 (+ 1.0 (sqrt (- 2.0 (* 0.25 (* s s))))))))
      (display (h-min-di ${S})) (newline)`;
    const printed = evaluateEshkolSource(src).lines;
    const esk = Number(printed[printed.length - 1]);
    const gate = minEntropyFromChsh(S);
    worst = Math.max(worst, Math.abs(esk - gate));
  }
  near(worst, 0, 1e-12)
    ? ok(`.esk h-min-di == entangle-qkd minEntropyFromChsh on 5 points (max |diff| ${worst.toExponential(2)})`)
    : bad(`entropy bounds disagree — max |diff| ${worst}`);

  // And the gate must charge the MIN-entropy, not the larger collective bound.
  // Same measured block, same SLB, same finite-block and hashing penalties — only
  // the entropy term differs, so the comparison isolates the quantity itself.
  const S = 2.5, sift = 5000, cnts = [1250, 1250, 1250, 1250], eps = 1e-6;
  const SLB = chshLowerConfidence(S, cnts, eps / 3);
  const asMin = finiteKeyBits({ S, sift, QBER: 0, cnts, eps });
  const aep = Math.sqrt(2 * sift * Math.log(3 / eps)) / Math.LN2;
  const hashCost = Math.log2(3 / eps) + 3;
  const asVn = Math.max(0, Math.floor(sift * Math.max(0, vonNeumannFromChsh(SLB)) - aep - hashCost));
  (asMin < asVn)
    ? ok(`gate charges min-entropy: ${asMin} bits < ${asVn} bits the von Neumann bound would allow at SLB=${SLB.toFixed(3)}`)
    : bad(`gate does not distinguish min-entropy from von Neumann (${asMin} vs ${asVn})`);
}


console.log(fail
  ? `ESHKOL-AD-FAIL: ${fail} red / ${pass} green`
  : `ESHKOL-AD-OK: ${pass}/${pass} green · 5 modules · AD == closed form · .esk entropy == gate entropy`);
process.exit(fail ? 1 : 0);
