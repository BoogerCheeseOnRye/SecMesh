// Reproduce Table 2 of finite-key-e91.tex using the shipped gate.
//
// Means over 5 fixed seeds, exactly as the paper's caption states. Every random
// draw (bits, bases, attack outcomes) comes from a seeded LCG, so this prints the
// same numbers on every machine — the earlier version passed an `rng` that
// pickBits/pickBases silently ignored, which made the table irreproducible.
import {
  outcomeFromJoint, pickBits, pickBases, linkCert, siftKeys, deNoise, keyFromBits,
  chshLowerConfidence, minEntropyFromChsh,
} from '../../node-tests/entangle-qkd.mjs';

const SEEDS = [20260001, 20260002, 20260003, 20260004, 20260005];

function sim(n, eve, mode, seed, eps = 1e-6){
  let s = seed >>> 0;
  const rng = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
  const A = pickBits(n, rng), bA = pickBases(n, rng), bB = pickBases(n, rng);
  const items = [];
  for (let i = 0; i < n; i++){
    const it = outcomeFromJoint(A[i], bA[i], bB[i], eve, rng, mode);
    items.push({ bitA: A[i], bitB: it.bitB, basesA: bA[i], basesB: bB[i], agree: it.agree });
  }
  const c = linkCert(items, eps);
  const kA = keyFromBits(deNoise(siftKeys(items, 'A')));
  const kB = keyFromBits(deNoise(siftKeys(items, 'B')));
  const SLB = chshLowerConfidence(c.S, c.cnts, eps / 3);
  return {
    ...c,
    agree: kA === kB && !!kA,
    SLB,
    Hmin: minEntropyFromChsh(SLB),
  };
}

const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
const PARK = (1 - 2.5 / (2 * Math.SQRT2)) / 2;

console.log('class\tn\tsampleS\tS_LB\tHmin(S_LB)\tQBER%\tanalytic\tbootstrap');
for (const n of [4000, 6000, 20000, 50000]){
  for (const [lab, e, m] of [['honest', 0, 'flip'], ['classical', 0.4, 'flip'], ['aligned', 0.2, 'aligned'], ['parked', PARK, 'flip']]){
    const runs = SEEDS.map(seed => sim(n, e, m, seed));
    const r = (f) => mean(runs.map(f));
    console.log([
      lab,
      n,
      r(x => x.S).toFixed(3),
      r(x => x.SLB).toFixed(3),
      r(x => x.Hmin).toFixed(3),
      (r(x => x.QBER) * 100).toFixed(1),
      Math.round(r(x => x.finite)),
      Math.round(r(x => x.oracle?.bits ?? 0)),
    ].join('\t'));
  }
}
