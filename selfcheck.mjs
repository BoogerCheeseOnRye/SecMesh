/* Aarkanum self-check: runs every headless probe against the bundled app copy.
   Usage:  node selfcheck.mjs          (from this folder or anywhere — it cd's itself)
           node selfcheck.mjs --strict  one failure is red; no retry
           node selfcheck.mjs --only qkd-selfcheck.mjs

   Flake policy: loopback probes (agent-pen, mesh-selfcheck, sweep-novel, the E91
   fabric) spawn servers on fixed ports and depend on tick timing, so a loaded
   machine can occasionally lose a race that is not a regression. A failed probe
   is therefore retried ONCE, and the retry is always printed with the assertion
   that failed on attempt 1 plus the path of a full log. The gate never turns a
   failure into silence: `--strict` removes the retry entirely for CI. */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const T = path.join(HERE, 'node-tests');

import { fileURLToPath } from 'node:url';

const STRICT = process.argv.includes('--strict');
const onlyIdx = process.argv.indexOf('--only');
const ONLY = onlyIdx >= 0 ? process.argv[onlyIdx + 1] : null;

const PROBES = [
  ['run.mjs', 'boot + 40 frames'],
  ['grid-test.mjs', 'menu / experiment picker / cross-wall'],
  ['parts-probe.mjs', 'part inspection + settings'],
  ['mods-probe.mjs', 'moveable modules'],
  ['overlay-probe.mjs', 'modals + shape switches'],
  ['rate-probe.mjs', 'speed stepper + HUD'],
  ['settings-probe.mjs', 'settings / overlay modes'],
  ['scanning-probe.mjs', 'MRI orbit + clip export'],
  ['geom-probe.mjs', 'shapes + dossier feeder + deploy sweep + beam bank'],
  ['inst-probe.mjs', 'instruments: chart · spec · recipe · stage · lab book · import'],
  ['gif-probe.mjs', 'GIF89a codec + NETSCAPE + alpha + clip export GIF'],
  ['laserwire-probe.mjs', 'beam wireframe 3D source geometry + settings toggle + cage-following particles'],
  ['custom-probe.mjs', 'custom experiments: save → command centre + picker + cross-wall tile + delete'],
  ['player-probe.mjs', 'clip player HTML infocard: frames + full run data embedded + SOM script syntax'],
  ['sync-seccore.mjs', 'secsim-core regeneration guard: --check stays in sync + --smoke boots engine primitives', ['--check', '--smoke']],
  ['mesh-selfcheck.mjs', 'defense suite A/B: system ON (guardian) repels measurably more than system OFF (baseline)', ['--count', '40', '--rate', '40']],
  ['qkd-selfcheck.mjs', '4-node entanglement fabric (E91): pairwise Bell-CHSH + conference key + Eve abort + stealth-Eve leak probe', []],
  ['agent-pen.mjs', 'agentic autonomy pen bench: rogue-port impostor + control-API abuse + /e91 fuzz + forged-telemetry rejection vs peer-supervisor', []],
  ['tls-hybrid.mjs', 'PQ-hybrid TLS gate: AEAD+PFS-only floor, TLSv1.2 downgrade rejection, X25519MLKEM768 hybrid loopback negotiable', []],
  ['frodo1344-kat.mjs', 'FrodoKEM-1344-SHAKE reference KAT counts 0–4 + random/tamper + implicit rejection', []],
  ['hybrid-suite.mjs', 'SecMesh-TriHybrid-v2 primitives + SHAKE256/HKDF-SHA3-512 combiner properties', ['--selftest']],
  ['mesh-link.mjs', 'sealed fabric link: fixed X448+ML-KEM-1024+FrodoKEM-1344-SHAKE suite, no fallback, hybrid Ed25519+ML-DSA-87+SLH-DSA identity (encrypted, responder-first, role/fingerprint-bound proof), AEAD frames (replay/tamper/MITM rejected)', ['--selftest']],
  ['pq-posture.mjs', 'crypto-posture gate: tri-hybrid suite reported, no legacy lanes, no HAWK in shipped code, claims tied to docs', []],
  ['eshkol-ad.mjs', 'Eshkol AD cross-check: 5 vendored .esk modules vs closed forms, and .esk entropy == gate entropy', []],
  ['sweep-novel.mjs', 'novel-vector sweep: 3 unseen attack shapes (jittered flood / overdrive / telegr) — behavior repels more than baseline', ['--scale', '0.3']],
];

function runProbe(file, args){
  const t0 = Date.now();
  const r = spawnSync(process.execPath, [file, ...(args || [])], { cwd: T, encoding: 'utf8', timeout: 300000 });
  return {
    ok: r.status === 0,
    ms: Date.now() - t0,
    status: r.status,
    signal: r.signal || '',
    stdout: String(r.stdout || ''),
    stderr: String(r.stderr || ''),
  };
}

/* The assertion that failed, not just "it failed": probe output marks failures
 * with ✗ / FAIL / Error / a thrown stack. Fall back to the last useful line. */
function failureLine(r){
  const lines = (r.stdout + '\n' + r.stderr).split('\n').map(l => l.trim()).filter(Boolean);
  const named = lines.filter(l => /✗|^FAIL|SELFCHECK-[A-Z-]*FAIL|Error|throw|missing|wrong/.test(l));
  const pick = named.slice(-2).join(' | ') || lines.slice(-1)[0] || '(no output)';
  return pick.slice(0, 300);
}

function dumpLog(file, attempt, r){
  const log = path.join(T, '.selfcheck-fail-' + file.replace(/\.mjs$/, '') + '.log');
  const body = [
    '# ' + file + ' — attempt ' + attempt + ' @ ' + new Date().toISOString(),
    '# exit=' + r.status + ' signal=' + r.signal + ' ms=' + r.ms + ' strict=' + STRICT,
    '', '--- stdout ---', r.stdout, '', '--- stderr ---', r.stderr, '',
  ].join('\n');
  try{ fs.writeFileSync(log, body); return path.relative(HERE, log); }catch(e){ return null; }
}

const list = ONLY ? PROBES.filter(p => p[0] === ONLY) : PROBES;
if (!list.length){
  console.error('--only ' + ONLY + ' matched no probe');
  process.exit(2);
}

let fail = 0, retried = 0;
const t0 = Date.now();

for (const [file, label, args] of list){
  let r = runProbe(file, args);
  let note = '';

  if (!r.ok && !STRICT){
    const firstLine = failureLine(r);
    const log = dumpLog(file, 1, r);
    const firstMs = r.ms;
    r = runProbe(file, args);
    if (r.ok){
      retried++;
      note = ' ↻ attempt 1 failed after ' + (firstMs / 1000).toFixed(1) + 's: ' + firstLine
           + (log ? ' — full log: ' + log : '');
    } else {
      const log2 = dumpLog(file, 2, r);
      note = ' ↻ attempt 1 failed (' + firstLine + ')' + (log ? ' — log: ' + log : '')
           + (log2 ? ' · attempt 2 log: ' + log2 : '');
    }
  } else if (!r.ok){
    const log = dumpLog(file, 1, r);
    note = ' — ' + failureLine(r) + (log ? ' — full log: ' + log : '');
  }

  const okNow = r.ok;
  if (!okNow) fail++;
  const tail = String(r.stdout || '').split('\n').filter(l => /OK/.test(l)).slice(-1)[0] || '';
  console.log((okNow ? (note ? 'PASS*' : 'PASS ') : 'FAIL ') + file.padEnd(22)
    + ' — ' + label + (tail ? ' · ' + tail.replace(/^.*OK/, 'OK') : '')
    + ' (' + (r.ms / 1000).toFixed(1) + 's)');
  if (note) console.log('  ' + note.trim());
}

const total = ((Date.now() - t0) / 1000).toFixed(1);
console.log(fail === 0
  ? 'SELFCHECK-OK: ' + list.length + '/' + list.length + ' green'
    + (retried ? ' (' + retried + ' needed one retry — see PASS* above)' : '')
    + ' · ' + total + 's'
  : 'SELFCHECK-FAIL: ' + fail + '/' + list.length + ' red' + (retried ? ' (' + retried + ' retried)' : ''));
process.exit(fail ? 1 : 0);
