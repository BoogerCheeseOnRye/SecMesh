# ⬡ Aarkanum Laboratories — portable test bundle

Everything you need to run the lab **and** verify it on any device with Node.js ≥ 18 (a Node 24 build whose OpenSSL provides X448, ML-KEM-1024, ML-DSA-87 and SLH-DSA-SHA2-256f is required for the SecMesh-TriHybrid-v2 sealed link suite; tested on Node v24.22.1 / OpenSSL 3.5.9)
(Termux, Linux, macOS, Windows). No build step, no installs.

## The defense console

![Mesh Defense Console](docs/screenshots/security-defender-console.jpg)

`app/crosslab/security_defender.html` — live ops view of a real mesh-defense run:
the streamdeck deck drives operations directly from the browser.

```
aarkanum-test/
├── app/          → the web app. Serve this folder, open in a browser.
│   ├── serve.js  → tiny static server (node serve.js) → http://localhost:8080
│   ├── experiments.html / index.html / landing.html / guide.html / readme.html
│   ├── exp-app.js · exp-core.mjs · gif-enc.mjs · elements.data.js
│   ├── crosslab/
│   │   ├── physics_simulator.html   → research tool (physics engine + security demo)
│   │   ├── security_defender.html   → defense console: live ops view + streamdeck deck + tap-inspect (nodes & real probes)
│   │   ├── secsim-core.mjs          → auto-generated shared engine (CFG + SpatialMap + Sim)
│   │   └── preview.html / README.md
│   └── lib/      → three.js r160 (vendored, includes OrbitControls etc.)
├── node-tests/   → headless self-check: DOM+WebGL fakes, no browser needed
│   ├── ui-harness.mjs   → fake document/canvas/WebGL harness
│   ├── exp-app.mjs · exp-core.mjs · gif-enc.mjs · elements.data.js (same code as app/)
│   ├── sync-seccore.mjs → regenerates app/crosslab/secsim-core.mjs from physics_simulator.html
│   ├── defense-tool.mjs → CLI security-playbook runner against the shared engine
│   ├── mesh-guardian.mjs → defense agent (the system): rate-limits & repels flood vectors, HTTP /status for the console
│   ├── mesh-tester.mjs   → offense suite for your own devices (syn-slew/snaplag/udp-amp/pscan), A/B verdict
│   ├── mesh-control.mjs  → raw baseline: same listening surface, no defense ("system NOT running")
│   ├── hybrid-suite.mjs → SecMesh-TriHybrid-v2: X448⊕ML-KEM-1024⊕FrodoKEM-1344-SHAKE + SHAKE256/HKDF-SHA3-512 combiner
│   ├── frodo1344.mjs    → pure-JS salted ISO FrodoKEM-1344-SHAKE (unstructured-LWE hedge)
│   ├── frodo1344-kat.mjs→ FrodoKEM-1344-SHAKE reference KAT counts 0–4 + random/tamper + implicit rejection
│   ├── mesh-link.mjs    → sealed fabric link (v4): hybrid Ed25519+ML-DSA-87+SLH-DSA identity (encrypted, responder-first, bound proof) + fixed tri-hybrid suite, AEAD frames, pinning
│   ├── pq-posture.mjs   → crypto-posture gate: tri-hybrid suite, PQ identity, no fallback, no HAWK, claims tied to code
│   ├── eshkol/          → 5 vendored Eshkol v1.3.6 AD modules (.esk) + NOTICE (Apache-2.0, PQSI)
│   ├── eshkol-ad-runtime.mjs → portable forward-mode dual-number evaluator for those modules
│   ├── eshkol-ad.mjs    → AD cross-check: .esk derivatives vs closed forms vs the gate's entropy bound
│   ├── mesh-selfcheck.mjs→ one-device A/B: system ON vs OFF, real loopback probes
│   ├── node_modules/    → three r160 for Node resolution
│   └── *.mjs            → the probes below
└── selfcheck.mjs → runs every probe, prints PASS/FAIL per suite
```

## Taskbar control & resource-aware monitoring

`app/serve.js` (the static server) is also the **service manager for the mesh**. On
boot it brings up the self-healing `node-tests/peer-supervisor.mjs` fabric and a
**taskbar icon** for the IceWM SystemTray:

- **Left-click** → open the defense console.
- **Right-click** → menu: `Status…`, `Reboot SecMesh`, `Turn Off SecMesh`,
  `Start SecMesh`, `Quit Tray Icon`.
- The icon is **live**: green `on` = fabric up, gray `off` = stopped,
  orange `warn` = supervisor down/unreachable. It re-polls every ~2 s and swaps
  on state changes (an older-version quirk — orphaned duplicate icons — is
  handled by reaping every yad carrying the icon path before each redraw).

Control is a tiny HTTP API on the same server (also what the tray menu calls):

```
POST/GET  /peerctl?action=status     → {up, pairs, devices, chassis (with battery), stats}
          /peerctl?action=stop       → kills phone+host peers + supervisor; serve.js+icon stay
          /peerctl?action=restart    → full stop, then a fresh self-healing fabric
          /peerctl?action=launch     → (re)start the fabric (idempotent)
```

While `stopped`, `status` returns `503 {"ok":false,"stopped":true,...}` and will
**not** auto-revive (no surprise network activity); the tray Start button or
`?action=launch` resumes it.

### Battery-aware throttle (phones)

The supervisor polls each attached device's battery (30 s cache TTL) and **parks**
a chassis when its level drops to `BAT_PARK` (default **20 %**) while unplugged —
its needle/executor peers are killed and respawned only after charging returns to
`BAT_RESUME` (default **35 %**). Parked chassis report `parked:true` plus
`battery:{level,charging}` in `/peerctl` status (shown in the tray Status dialog),
so planning spreads load across the still-healthy devices instead of draining the
weakest.

### Wiring

- `app/secmesh-tray.sh <port>` — the tray daemon (heartbeat pidfile, single
  instance, no orphans).
- `app/secmesh-status.sh <port>` — Status dialog (Pango-formatted live summary).
- `app/secmesh-ctl.sh <start|stop|reboot> <port>` — tray menu action → toast.
- `app/assets/secmesh-{on,off,warn}.png` — 24×24 icons, generated by
  `app/make-icons.py` (stdlib-only PNG writer; no ImageMagick on this box).
- **Autostart** (optional, mirrors the cluster-flag pattern): guarded by a flag
  file so a login never surprises you —
  `touch ~/.secmesh-enabled` (enable) · `rm -f ~/.secmesh-enabled` (disable).

## Quick start — visual (needs a browser)

```bash
cd app
node serve.js          # → http://localhost:8080
```
Then open `http://localhost:8080` (or `http://<this-device-IP>:8080` from
any phone/tablet on the same Wi-Fi) and tap **⚡ Experiments** → the lab.

**Entanglement fabric across devices (the console's live fabric row):** the same
`serve.js` auto-boots `peer-supervisor.mjs` (tier-1 watchdog on :22100), which by
default also adopts every physically-attached adb phone (`--devices all`) as
`dev-<i>` and meshes them with the host census — full K-mesh, every link KEY.
**⟑ Launch deploys the field count on EVERY phone**: with `N` in the deck, the
supervisor ensures `N` census peers (`node-0..N-1`) AND spawns `N` entangled
peers per attached device (`dev-<i>-0 .. dev-<i>-<N-1>`), so an `N=6` with four
phones up = 6 host + 24 device peers. Each device peer is a plain `entangle-peer.mjs`
instance run through the phone's `launch.sh`; kills are scoped per `--name` (the
phone may run many peers — a blanket `pkill -f entangle-peer` would drop them all).
Two gotchas (both fixed inside the supervisor): every phone needs **`adb reverse`**
routes for the host ent ports or its outbound dials ECONNREFUSED (the seed exits 1,
phones sit at 0 links), and the seed must pass **explicit `ent:ctl`** pairs (the
parsePeers `ctl = ent + 1000` default is wrong for the 2000x/2200x families, where
control = ent + 1).

**Port families** (each peer = 3 consecutive ports; device peers share a running
global host index `g` across all phones):

| slot | family | ent · ctl · sta | device-side |
|---:|:---|:---|---:|
| host node-*i* | `2000x` | `20001+3i` · `+1` · `+2` | — |
| adb dev-*i*-*k* | `2200x` (host) | `22001+3g` · `+1` · `+2` | ent `7200+10i+k` · ctl `8200+10i+k` · sta `9200+10i+k` |
| qkd-selfcheck sandbox | `2600x` | `26001+3i` · `+1` · `+2` | — |

ES modules + an import map require HTTP — do **not** open `experiments.html` via `file://`.

A second serve instance can mirror the GitHub-Pages layout (`/app/crosslab/...`) while
sharing the same supervisor — useful as a LAN console with the live `/peerctl` proxy:

```bash
PORT=8099 SERVE_ROOT=$PWD node app/serve.js   # http://this-host:8099/app/crosslab/security_defender.html
```

The console also reconciles its mesh poll list from supervisor status, so census st
ports (e.g. `20012/20015` when auto-scale retires to 3 peers) stop being polled and
throwing connection-refused noise.

## Defense console on a static host (no Node reachable)

`security_defender.html` detects whether it is being served from a **static host**
(`https:` GitHub Pages, any non-localhost LAN origin, or `file://`) and degrades to
an honest, self-contained **in-browser E91 fabric** — it no longer fakes a phantom
mesh. When it cannot reach the node supervisor or the `2000x`/`2200x` ent peers:

- **Readouts stay truthful** — `0/0`-style claims are gone; the fabric row shows
  `fabric idle — press ⟠ Entangle` until you act, and the mesh-url input is cleared
  with a "no node hosts reachable" hint instead of seeded localhost URLs.
- **The fabric buttons genuinely compute** — ⟠ Entangle, ⇆ Rotate, ⚑ Eve,
  ⚥ Deploy, the supervisor Start/Stop/Watchdog row, and Bench run the same E91
  math (Bell-CHSH S, noise-free aligned-bit sifting → SHA-256 shared secret) entirely
  in-page via `secsim-e91.mjs`. No server, no data collection, TOS-safe on Pages.
  Every button does exactly what it does in the live dev build — nothing is
  fabricated until you press it.
- **Mobile gets a start menu** — on screens ≤ 760px the top-bar pills/links collapse
  into a ☰ **⬡ START** drawer holding the live readouts and nav links plus a
  expand/collapse-streamdeck control (no more duplicate button grids — the always-
  visible streamdeck is the single source of truth). The deck also gets a ▾ collapse
  toggle (persisted; default collapsed on mobile).
- **Opt out/force** for testing: `?static=1` forces the in-browser fabric,
  `?static=0` forces the live-backend path.

### Physical devices vs entangled peers (3D)

The fabric view draws **two concentric bands** around the operator's host globe:

- inner (teal wireframe spheres, radius 1.62×globe) — **entangled peers** `node-*`
  (host/simulated, running the E91 emitter) cluster around the operator's globe;
- outer (solid warm-gold **spheres** + thin cage, radius 2.30×globe) — **one chassis per
  physical phone** `dev-<i>`. Each chassis is a globe just like the host but at
  reduced presence (`DEV_R` ≈ radius 1.07 — 10% smaller than the surrounding field
  so it reads as a slave device, not a rival globe): it wears its own tiny crawling
  surface dash and a satellite bead of its own entangled peers `dev-<i>-<k>` (small
  pale-teal spheres) wheeling around it at radius ~0.42×globe — a phone reads as a
  miniature host, not a diamond.

**Static wireframe grid spheres mark every ring.** Each ring radius gets a faint,
transparent grid cage that never rotates — radius 1.62× around the host, radius 2.30×
around the band, and a mini cage around every chassis — so the moving nodes visibly
roll *across* them. Because a tilted circle of radius `r` lies entirely on the sphere
of radius `r`, the cages stay exact even while the rings precess.

**The bands roll against each other on OPPOSING fixed tilts.** The host entangled ring
 leans +X (`HOST_TILT`), the physical band leans −X (`CH_TILT`), and each phone's
 satellite rings lean ±0.44 alternating by chassis. Steady carousel spins drive the
 coverage — no random axis-swinging — so each ring reads as stable geometry in motion
 instead of a drifting cloud. (Ring roll rates and precession rates were boosted
 ~55–90% on 2026-09 so a ring sweeps full node coverage around its band faster:
 `HOST_RING_SPIN`/`CH_RING_SPIN` 0.0022→0.0034, `MINI_RING_SPIN` 0.0034→0.0054,
 `HOST_PREC_A`/`HOST_PREC_B` 0.0052/0.0048, `MINI_PREC_A`/`MINI_PREC_B` 0.0062/0.0052.)

**Every ring precesses CONTINUOUSLY in the same direction (no back-and-forth).**
Each leaned ring is built by `_mkRing` as two nested groups: an outer **pylon** that
keeps a FIXED lean axis and rotates steadily every frame (`prec.rate`), and an inner
**wheel** child (the actual node ring) that rolls in-plane (`prec.roll`). Because the
pylon turns the leaned wheel around the up-axis at a constant rate, the ring's normal
traces a full great-circle cone — the field SWEEPS in one direction at every altitude
(never the old `sin(tie·freq)·amp` wobble that rocked back and forth), so nodes get
full 3-D coverage while the geometry reads as continuously flowing. Nodes are always
parented to the inner **wheel** (`ringOf(...)`) so they keep the ring lean; parenting
to the pylon instead would flatten the tilt to zero. The main host ring subdivides
into two wheels (A +B) with different rates so they lap each other lazily.

**The MAIN ring subdivides at max nodes too.** The host's `node-*` peers split the
same way the device satellites do: at ≥ `SAT_SPLIT_AT` (6) they interleave across
**two co-orbiting rings on the same host cage**, leaning opposite ways (+`HOST_TILT`
vs −0.82×) with their own same-direction precession (`HOST_PREC_A`/`HOST_PREC_B`) and
slightly different roll rates — so the two leaning wheels sweep two great circles at
their own speeds, covering the whole globe instead of bunching on one small circle.

**Satellite rings subdivide and step away from the device.** A phone's `dev-<i>-<k>`
peers never bunch on one circle: when a device carries ≥ `SAT_SPLIT_AT` satellites,
they split by interleave across **two co-orbiting bands** — an inner ring (radius 0.84×)
and an outer ring (radius 1.113×, both 5% further out than before) — each building
its own leaned wheel with a same-direction precession (`MINI_PREC_A`/`MINI_PREC_B`),
while the device sphere itself is
10% smaller (`DEV_R`) and the mini grid cage (now `EFC_CAGE` = 1.33×) still contains
the whole outer band, so the rings roll *outside* the compacted body with visible air
between the solid globe and the moving wheels.

**The draw is a ring lattice, not a chord graph.** The fabric's real mesh is
*complete* (every peer pairs with every other — see `simulateMesh`), but drawing
all chords with 50 peers on two radii turns into a spiderweb of lines stretched
across the whole system. So the console draws **nearest-neighbour coils**: ring 1
connects `node-*` to its ring neighbours (±1, ±2) around the host; ring 2 does
the same for the phone chassis; each phone additionally wears a mini-coil per
orbital band (inner and outer coiled separately) plus a short spoke from every
`dev-<i>-<k>` to its own chassis.

**Main-ring monitor lines.** Every `node-*` in the tilted host ring additionally
drops a pale-blue **descend** line straight down to the *nearest* node crawling
the host globe's surface (re-solved every frame against the live surface cloud),
so the view shows, in real time, which entangled peer is linked to / monitoring
which surface node.

**Device monitor lines.** The adb devices don't just link to each other — each
`dev-<i>-<k>` satellite descends a pale-teal line to the *nearest point of its
own device's surface dash*, and every device chassis drops an amber line to the
nearest host-globe node. Both are re-solved every frame, so as the double ring
co-orbits (and the chassis band circles) the monitored targets visibly *rotate* —
the link lines are the device's live "what am I watching" readout. Every monitor
target is painted each frame as a bright pale-blue **glow dot** (`efTrackMesh`), so
no line ever terminates on an invisible node in open space — and tapping a glow dot
opens that service node's card.

**Live re-discovery + reset.** The console re-polls the supervisor every 4s and the
fabric every 3s, and the *instant* the device roster changes (a phone just plugged
in, USB re-adopted, a device released) the fabric re-renders right away — no button
needed; `/e91` answers also name their own node for the discovered set. The **↺ Reset
System** button (entanglement deck) tears down every drawn node/chassis/satellite/
line/glow target, zeroes the round/armed state and re-derives the initial setup from
the live supervisor — the cure for any stale "count=2 while the fabric is full" or
lingering ghost geometry after a hard refresh.

**Hot-plug adoption lives in the supervisor, not just the console.** `peer-supervisor`
now re-scans `adb devices -l` every ~8s: a phone plugged *after* launch is appended as
a NEW bare chassis (`dev-<i>`, stable name/ports for existing devices — no re-slot
renumbering) and its entangled peers are brought up without touching the live ones.
Bare chassis are exported in `/peerctl` status (`chassis` array), so a backend-less
phone (e.g. the user's 6x Pro) shows up as an **offline/dim marker** on the device
band even though it runs no launch.sh backend. A chassis that never comes up stops
relaunching over adb after a few strikes and is held as offline-only, so there's no
relaunch spam on a plain phone.

**The control API never blocks on adb.** Every `adb` call inside the supervisor's
tick/roster/device paths (spawn, forward, reverse, pkill, `devices -l`) is async
(`execFile`), so a slow or wedged `adb` can't freeze the `:22100` control HTTP — the
failure mode was empty/suspended status replies that made serve.js and the console
read the supervisor as "down" (needless relaunch loops, "supervisor launch failed", a
Dead reset). Verified: the status API answers in ~75-100ms even while the watchdog is
mid-relaunch of a killed phone backend. The console's **↺ Reset System** now also
auto-starts the supervisor when it isn't answering, and the Start Supervisor button
retries once on the first-boot race, so a total shutdown + hard refresh self-heals
in one press.

**Down peers shed their live lines (no more ghost links).** The status log's
"device down" state is now reflected honestly in the fabric: a host/chassis/satellite
polling as DOWN stays visible on its ring as **dim, pinched, halo-less topology**, but
it owns **no drawn lines** — no coil edge, no spokes, no descend line, no monitor
line, no glow dot. Only peers the supervisor reports as *up* carry live lines, so a
dead node never has a "ghost link" floating off it into open space and the coil
collapses to the live subset exactly as the health loop sees it.
The real telemetry stays honest — the summary line and hub card still report the
true link / CHSH / bits counts from the fabric, and a drawn edge picks up its
real KEY/ABORT verdict when that pair exists in the actual mesh. Because the
rings are in motion, the spokes are re-solved every frame: each drawn edge's
endpoints are taken from the meshes' true world positions and folded back into
the fabric group via `worldToLocal`, so the coils chase the sweeping, tilting
ring rather than tearing away from it.

**Resource-management sweep — orphans are dim, never live.** The `/peerctl` status
is the sole **authority** for what the fabric draws as governed. Any peer that still
answers `/e91` but is NOT listed in the supervisor authority (a chassis auto-scale
retired, a device was detached, or a **zombie peer** from an old deployment still
answers through a stale `adb forward` wearing a foreign name) is marked **orphan**:
it stays drawn as dim physical topology but sheds every live line (coil edge, descend,
monitor) the instant `upMap` is rebuilt in `pollQkd` — a node nobody manages must not
render as an entangled, governed node. The sweep only applies once the authority has
atoms (a fresh boot never blanks the fabric). The keep-last fabric window now re-solves
with the fresh `upMap` too, so a peer that just went down sheds immediately instead of
glowing as a ghost for up to 20 s.

**Slot identity guard stops foreign-name adoption.** The supervisor pairs physical
phones to device slots and refuses to adopt a peer that answers `/e91` under a
*different* name: on a mismatch it re-seats the `adb forward`s once, and if the phone
still self-identifies wrongly it holds the slot DOWN rather than draw an impostor as
live. Combined with an **coverage test** (`node-tests/cluster-coverage-test.mjs`,
read-only) that asserts the invariant *every live `/e91` name ∈ authority (pairs ∪
devices ∪ chassis)*, this is what closed the ghost-line incident: five zombie
`dev-0-1..4` peers from an old `devPer=5` deployment on V+ 5G were answering retired
slots through stale forwards; re-seating + the identity guard dropped them, the
end-anchored `pkill` (` --name dev-3-10$`, NOT a trailing space which never matched an
end-of-cmdline name) cleared the remaining S6 Lite zombie, the supervisor respawned
honest peers on the freed slots, and the test now reports **0 orphans, 5/5 device
slots honest, ALL PASS in ~600 ms**.

**The topology is always visible, even keyless.** `updateEntFabric` unions the
supervisor's *discovered* peer list (census pairs + enumerated device peers from
`/peerctl` status) with any links the E91 peers report — so the full 10-node
coil, all chassis, and every phone's satellite ring render the moment the
operator presses ⟑ Launch, whether or not a seed has produced links yet. This
directly fixes the old "pressed Entangle, nothing popped up" failure, which was
caused by a *keyless* mesh: the supervisor seeded every known peer in one shot
(host + device), and `qkd-cluster` treats a single refused connect as fatal — one
stale adb forward (a rebooted phone) therefore nuked the *entire* fabric and the
console had zero links to draw. The supervisor now **seeds only currently-live
peers** (`p.up && !quarantined`, bails logging "fewer than 2 live peers"), so a
single downed peer can no longer key the mesh; that peer simply joins on a later
round once its forward is healthy.

Clicking either type opens an **honest** card: `◆ PHYSICAL DEVICE` vs
`◆ ENTANGLED PEER`, and it reports real telemetry from the current fabric (its `KEY`
verdicts, Bell-CHSH S, round count, bits) read straight from the mesh state — the old
"status unreachable — peer may be down" hover result on a peer with no live URL is
gone (a quick, bounded server probe still adds uptime when a node host is reachable).

The default camera orbit now zooms out to `maxDistance = 70` (was 30) and the first
launch/entangle eases the view out to frame both bands.

### Streamdeck launch + bench

- **Min / Med / Max** quick-launch buttons set the peer-count field (2, the
  hardware-recommended count, or 24) and run an immediate deploy; **⟑ Launch in
  the live build deploys that count on the host AND per attached phone** (the
  honest log line says so: *"N entangled peers on EACH of M phone hosts (the
  angel outer ring)"*); the **⚙** hardware
  scan now does something visible too — it writes the recommended count into the
  field (amber flash) instead of only logging.
- The fabric **bench has its own field in the deck** (`rounds` input + ⟳ Bench).
  It stays in lockstep with the test-suite field (`b` hotkey lands here now), so
  launching, entangling, and benching all use the one value you typed.
- The ☰ start menu no longer duplicates the streamdeck (see above).

The full live path (supervisor + adb device mesh) is unchanged when `security_defender.html`
served locally next to `serve.js` — see "Entanglement fabric across devices" above.

## Quick start — headless self-check (needs only Node)

```bash
node selfcheck.mjs
```
Expected: `PASS` on all 25 suites, ending with `SELFCHECK-OK: 25/25 green`.
Each line carries its duration. The loopback probes (`agent-pen`, `mesh-selfcheck`,
`sweep-novel`, the E91 fabric) spawn servers on fixed ports and depend on tick
timing, so a loaded machine can lose a race that is not a regression: a failed
probe is retried **once**, and the retry is never silent — it prints `PASS*` with
the assertion that failed on attempt 1 and the path of a full log under
`node-tests/.selfcheck-fail-*.log`. For CI, `node selfcheck.mjs --strict` removes
the retry and makes any failure red; `--only <probe>.mjs` runs a single probe.

> The entanglement gate (`qkd-selfcheck.mjs`) runs on its own sandbox port base
> (2600x) so it never collides with a live fabric — it is safe to run while the
> supervisor + phones are up.

Or run one suite directly:
```bash
cd node-tests
node run.mjs            # boot + 40 physics frames of the salt experiment
node scanning-probe.mjs # MRI orbit + clip export (16-frame filmstrip + anim player + GIF)
node gif-probe.mjs      # GIF89a codec round-trip + app clip export writes .gif
node player-probe.mjs   # clip player infocard: frames + full run data + print syntax check
node laserwire-probe.mjs # beam wireframe source geometry + settings toggle + cage-following particles
node geom-probe.mjs     # 20-experiment deploy sweep + dossier feeder + 26-mount beam bank
node inst-probe.mjs     # instruments: chart · spec · recipe · stage · lab book · import
node custom-probe.mjs   # custom experiments: save → command centre + picker + cross-wall tile + delete
node player-probe.mjs   # clip player infocard: frames + full run data embedded + SOM script syntax
node mesh-selfcheck.mjs # defense A/B: system ON vs OFF on 127.0.0.1, real probes
node qkd-selfcheck.mjs  # 4-node entanglement fabric (E91): pairwise Bell-CHSH + conference key + Eve abort + stealth-Eve leak probe
node cluster-coverage-test.mjs # LIVE cluster sweep (read-only): supervisor + every peer /e91 — ghost/orphan + identity invariant (needs the supervisor up)
node agent-pen.mjs      # agentic autonomy pen bench: rogue impostor + control-API abuse + /e91 fuzz + forged-telemetry rejection
node tls-hybrid.mjs     # PQ-hybrid TLS gate: AEAD+PFS-only floor, TLSv1.2 downgrade rejection, X25519MLKEM768 negotiable
node frodo1344-kat.mjs  # FrodoKEM-1344-SHAKE reference KAT counts 0–4 + random/tamper + implicit rejection
node hybrid-suite.mjs --selftest  # TriHybrid primitives + combiner properties
node mesh-link.mjs --selftest  # sealed link v4: three-family identity, bound proof, tri-hybrid handshake, pins, replay/tamper/downgrade rejected, no plaintext
node pq-posture.mjs     # crypto posture: fixed tri-hybrid suite, PQ identity, no fallback, no HAWK, claims/docs in sync
node eshkol-ad.mjs      # Eshkol AD cross-check: 5 vendored .esk modules vs closed forms + gate entropy
node sweep-novel.mjs    # novel-vector sweep: 3 unseen attack shapes (jittered flood / overdrive / telegr) — behavior repels more than baseline
```
`ui-harness.mjs` fakes DOM/canvas/WebGL, so the lab boots and runs its full
wiring (handlers, MRI maps, beam physics, feeder, deploy pipeline) with zero GUI.

## What the probes cover

| probe | proves |
| --- | --- |
| `run.mjs` | page boots, tap + input events process, frames render, no exceptions |
| `grid-test.mjs` | experiment menu lists 20, picking works, cross-wall A/B tiles lock rates & seed |
| `parts-probe.mjs` | tap-inspect, settings handlers, overlay modes, HUD scale, part modal |
| `mods-probe.mjs` | 7 moveable UI modules, drag + edge snap; the MRI scanner spawns docked under the top bar (flush left, gap) and stale positions that land on/above the bar are re-docked; the chamber-scan minimap spawns mid screen (~80px below centre), honours real drag spots, discards stale corner saves, and hidden modules never persist zero rects |
| `overlay-probe.mjs` | modals clamp/fold/Esc chain, shape switches keep atoms in-bounds |
| `rate-probe.mjs` | speed stepper 0.01 fs → 3.2 T y, HUD time truth |
| `settings-probe.mjs` | settings buttons, agents round-trip |
| `scanning-probe.mjs` | MRI orbit 0/90°, all-axis map, clip record→16 frames→save reset |
| `geom-probe.mjs` | 6 tube shapes, TIME_BANDS, dossier feeder presets, 20-experiment deploy sweep (0 escaped atoms), 26-mount beam bank + traverse offsets + rig spinner counts |
| `inst-probe.mjs` | instruments: chart · spec · recipe · stage · lab book · import |
| `gif-probe.mjs` | hand-rolled GIF89a codec (NETSCAPE loop, GCE alpha, 9→11-bit LZW) round-trips idempotently; `exportClipFilm` writes `.png` + `.gif` |
| `laserwire-probe.mjs` | 3D wireframe laser-head at each firing beam (settings toggle flips it, 12-box pool), and spawned particles are pinned inside the internal geometry cage |
| `custom-probe.mjs` | custom experiments: save → command centre + picker + cross-wall tile + delete |
| `player-probe.mjs` | clip player infocard: frames + full run data embedded + SOM script syntax |
| `sync-seccore.mjs` | **shared-engine guard**: `--check` proves `app/crosslab/secsim-core.mjs` is in sync with `physics_simulator.html`, and `--smoke` boots the generated engine to verify attacker-source telemetry, node quarantine/release and manual defender deployment all work end-to-end |
| `mesh-selfcheck.mjs` | **real defense A/B**: raises a guardian (system ON) and a raw baseline (system OFF) on loopback, drives identical probes from `mesh-tester.mjs`, and proves `repel(guardian) > repel(baseline)` (6384 events: 20.3% blocked with system ON, 0% without) |
| `qkd-selfcheck.mjs` | 4-node entanglement fabric (E91): pairwise Bell-CHSH + conference key + Eve abort + stealth-Eve leak probe |
| `agent-pen.mjs` | agentic autonomy pen bench: rogue-port impostor + control-API abuse + /e91 fuzz + forged-telemetry rejection vs peer-supervisor (54/54 invariants held) |
| `tls-hybrid.mjs` | PQ-hybrid TLS gate: AEAD+PFS-only floor, TLSv1.2 downgrade rejection, X25519MLKEM768 hybrid loopback negotiable |
| `frodo1344-kat.mjs` | **FrodoKEM-1344-SHAKE KAT**: official NIST AES-256 CTR_DRBG seeds → reference KAT counts 0–4 (pk/sk/ct/ss SHA-256 digests), 20 random key exchanges, 20 tampered ciphertexts, and implicit rejection equals SHAKE256(ct ‖ s) (28/28) |
| `hybrid-suite.mjs` | **SecMesh-TriHybrid-v2**: X448 + ML-KEM-1024 + Ed25519 + ML-DSA-87 + SLH-DSA-SHA2-256f + FrodoKEM-1344-SHAKE wrappers, SHAKE256 + HKDF-SHA3-512 combiner, domain separation, component sensitivity and size checks (22/22) |
| `mesh-link.mjs` | **sealed fabric link (v4)**: ephemeral X448 ⊕ ML-KEM-1024 ⊕ FrodoKEM-1344-SHAKE key agreement (fixed suite, no fallback), hybrid **Ed25519 + ML-DSA-87 + SLH-DSA-SHA2-256f** identity exchanged only inside the sealed channel (responder reveals first), proof bound to role + both fingerprints + full transcript `h2`, SHAKE256 + HKDF-SHA3-512 per-direction keys, ChaCha20-Poly1305 frames with a strict counter. 29/29: three-family identity, proof role/fingerprint/transcript binding, self-fingerprint reflection rejected (`SELF_LINK`), wrong pin (both sides), expected peer name binding (`PEER_NAME_MISMATCH`; `entangle-peer` requires `expect=<peer>` on sealed dials and resolves pins by that name, so a pinned initiator checks before revealing and a rogue responder cannot pick an unpinned name), replayed frame, tampered frame, plaintext-on-wire, identities/signatures never in the clear, forged Ed25519/ML-DSA-87/SLH-DSA signatures rejected, initiator sends no identity after a failed pin, inert legacy `allowPq`/`requirePq`, legacy v1/v2/v3 / X25519MLKEM768 suite rejected, 2-of-3 hello rejected, TOFU refuses a changed key |
| `pq-posture.mjs` | **crypto-posture gate**: a live handshake reports `SecMesh-TriHybrid-v2`, ~224-bit classical floor, Category 5, the FrodoKEM hedge and a three-family Ed25519 + ML-DSA-87 + SLH-DSA-SHA2-256f identity; legacy lanes are banned from link code; `entangle-peer` defaults to sealed links and publishes the suite/identity/capabilities, `/e91` carries no key material and binds to loopback; shipped code contains no HAWK; docs and pitchdeck name the triple hybrid and never drift back to an unqualified "PQ capable" |
| `eshkol-ad.mjs` | **AD cross-check**: the five vendored Eshkol `.esk` modules are evaluated and every printed derivative must match an independently written closed form (or a finite difference of the same function) within a stated tolerance — and the `.esk` min-entropy bound must equal the finite-key gate's, because a second implementation is only worth running if it can disagree |
| `sweep-novel.mjs` | novel-vector sweep: 3 unseen attack shapes (jittered flood / overdrive / telegr) — behavior repels more than baseline |

## Stable release

The latest packaged cut is [`releases/aarkanum-STABLE-20261130.tar.gz`](releases/aarkanum-STABLE-20261130.tar.gz)
(787 entries, the pre-TriHybrid tree). The current source tree is the source of
truth and carries the **SecMesh-TriHybrid-v2** link suite; [`CHANGELOG.md`](CHANGELOG.md)
records what changed, and [`releases/README.md`](releases/README.md) has the build
rules. Run `node selfcheck.mjs` on this tree for the current probe count.

## Crypto posture (2026-12-24, link protocol v4)

The fabric used to speak cleartext newline JSON on an open port. Every link is now
a sealed channel (`node-tests/mesh-link.mjs`, protocol v4) with **one fixed suite,
no negotiation and no fallback**: a hybrid **Ed25519 + ML-DSA-87 + SLH-DSA-SHA2-256f**
identity pinned by a fingerprint over all three keys, with all keys and all
signatures sent only inside the sealed channel (no identity material in the
clear). The responder reveals its identity first; the initiator reveals its own
only after the responder's fingerprint matches its pin. Each side signs a proof
bound to its role, the peer role, **both** fingerprints and the full transcript
hash `h2`; **all three** signatures must verify, and a peer presenting this
node's own fingerprint is refused (`SELF_LINK`). Key agreement is
ephemeral **X448 (~224-bit) ⊕ ML-KEM-1024 (NIST Category 5) ⊕
FrodoKEM-1344-SHAKE (unstructured LWE)**; a **SHAKE256** combiner
over length-prefixed labelled secrets and the transcript, then **HKDF-SHA3-512**
with directional info strings into separate per-direction 32-byte keys; and
ChaCha20-Poly1305 frames whose sequence number is in the AAD — replay, reorder
and tamper close the link. The final key stays secure if **any one** of the three
key-agreement components holds: an attacker must break all three (at least two
breaks are never enough). Missing X448, ML-KEM-1024, Ed25519, ML-DSA-87 or
SLH-DSA-SHA2-256f fails closed (`SUITE_UNAVAILABLE`); the old X25519 ⊕ ML-KEM-768
/ v1 suite and the v2/v3 handshakes are rejected. `/e91` no longer publishes
per-link key material and binds to `127.0.0.1` by default. The exact combiner,
parameters, sizes and measured timings are in
[`docs/secmesh-trihybrid.md`](docs/secmesh-trihybrid.md).

Why this is deliberately not X25519MLKEM768: that group is the internet default
but has a ~128-bit classical floor, Category 3 ML-KEM and one PQ assumption
family. ML-KEM/ML-DSA rest on module-LWE over power-of-two cyclotomic rings —
exactly the scope of the module-lattice paper reported on 2026-11-30 (title via
pre-publication hash; theoretical, no practical attack reported on deployed
algorithms). The response is to raise every parameter to the top set, drop the
weaker X25519 / ML-KEM-768 lane entirely, add an unstructured-lattice key
agreement hedge (FrodoKEM-1344-SHAKE, no ring or NTT) and a hash-based signature
hedge (SLH-DSA-SHA2-256f), and refuse every silent downgrade. HAWK — whose
effective key size Anthropic halved in July 2026 — appears nowhere in shipped
code, and the posture gate enforces that.

Full assumption stack, the external results, both 2026-12-23/24 review
follow-ups (external review still open, HQC queued until its standard is final),
and the known gaps (TOFU first contact, partial identity privacy, pure-JS Frodo
constant-time limits):
[`docs/secmesh-pq-posture.md`](docs/secmesh-pq-posture.md).
The long-term plan (Node 24 test matrix, external review, HQC, key storage and
rotation, anti-DoS, formal verification, audit and governance) is in
[`docs/secmesh-roadmap.md`](docs/secmesh-roadmap.md).

```bash
node node-tests/frodo1344-kat.mjs            # KAT counts 0–4 + random/tamper (28/28)
node node-tests/hybrid-suite.mjs --selftest  # combiner + primitives (22/22)
node node-tests/mesh-link.mjs --selftest     # sealed link v4: 3-family identity, bound proof, expected-name pins, downgrade (29/29)
node node-tests/pq-posture.mjs               # posture gate
```

## Papers

Author: Aarkanum Laboratories (BoogerCheeseOnRye) — ORCID
[0009-0003-2158-8376](https://orcid.org/0009-0003-2158-8376).

| Paper | Source | PDF |
| --- | --- | --- |
| *Finite-Key Security for a Discrete-Variable E91 Entanglement Fabric* — replaces the asymptotic CHSH threshold with a certified stopping rule | [`docs/secmesh-finite-key/finite-key-e91.tex`](docs/secmesh-finite-key/finite-key-e91.tex) (reproduce the table with `node docs/secmesh-finite-key/table.mjs`) | [`finite-key-e91.pdf`](docs/secmesh-finite-key/finite-key-e91.pdf) |
| *Eshkol as a Differentiable Numerics Layer for a Quantum-Secured Mesh* — what the cited language paper claims, and what the five AD modules differentiate | [`docs/eshkol/eshkol-ad.tex`](docs/eshkol/eshkol-ad.tex) | [`eshkol-ad.pdf`](docs/eshkol/eshkol-ad.pdf) |
| *SecMesh: A Self-Stabilizing Defense Field over Sealed Hybrid Links and a Finite-Key Entanglement Fabric* — the architecture as implemented, with the link protocol, threat model, evaluation and limits | [`docs/secmesh-architecture/secmesh-architecture.tex`](docs/secmesh-architecture/secmesh-architecture.tex) | [`secmesh-architecture.pdf`](docs/secmesh-architecture/secmesh-architecture.pdf) |

Build either paper with `tectonic <file>.tex` (or `pdflatex` twice). The
cryptographic posture narrative lives in
[`docs/secmesh-pq-posture.md`](docs/secmesh-pq-posture.md).

## Real device security test suite

The defense console is the *actual tool* on a real network: attackers only ever
appear from probes a **verified agent reports** — it never fabricates them. Run
the suite across your own devices:

```bash
# Device B — runs the system (defended target)
node node-tests/mesh-guardian.mjs --listen 7171 --status 7172
# then open security_defender.html with agent URL http://<B-IP>:7172/status → watch repels live

# Device A — attacker (does NOT run the system)
node node-tests/mesh-tester.mjs --target <B-IP> --port 7171 --vectors syn-slew,snaplag,udp-amp --rate 40 --count 400

# Device B again — prove the "without running the system" leg
node node-tests/mesh-control.mjs --listen 7173
node node-tests/mesh-tester.mjs --target <B-IP> --port 7173 --vectors syn-slew,snaplag,udp-amp --rate 40 --count 400 --baseline
```

The guardian rate-limits and refuses flood vectors from userspace (no firewall
claims), counts every event, and exposes `accepted / blocked / recent` as JSON at
`/status` (CORS-open) for the console's live situation board. Trafic stays on
your own LAN; testing refuses non-private targets unless `--force`.

## GIF export

`exportClipFilm` writes a **client-side GIF89a** (`.gif`) next to the PNG filmstrip
and anim player — no network, zero dependencies. The GIF now downloads directly like
the PNG (plus the raw frames manifest), so it reaches you even without File System
Access. Also saved: `<base>-frames.json` raw RGBA frames, re-encodable headlessly
with the bundled CLI:

```bash
node mri2gif.mjs <base>-frames.json [out.gif]   # → 4-frame GIF, same codec as the app
```

The 3-bits-red/3-bits-green/2-bits-blue palette + LZW encoder are a faithful port of
giflib's `EGifCompressLine` (codes emit at the current width; the width raises only
when `freeEnt >= (1 << nBits)`, keeping the encoder dict exactly one entry ahead of
the decoder). GIFs decode back to the same indices byte-for-byte, including across
the 9→10→11→12-bit boundaries.

## Sharing to another real device

1. Copy `aarkanum-test.tar.gz` over (scp/sftp, `adb push`, local Wi-Fi file drop, USB…).
2. Extract: `tar -xzf aarkanum-test.tar.gz` (Windows 10+: `tar -xzf` works in PowerShell/cmd).
3. `node selfcheck.mjs` to prove the port, then `cd app && node serve.js` and open from the browser.
4. Devices without Node can still use the app — serve the `app/` folder from anything
   (`python3 -m http.server 8080`, nginx, a static-hosting site) and browse.

Requires Node ≥ 18 for `serve.js` and the UI probes; the sealed link suite (X448 + ML-KEM-1024 + ML-DSA-87 + SLH-DSA-SHA2-256f + SHAKE256/SHA3) needs a Node 24 build whose OpenSSL provides those primitives (tested on Node v24.22.1 / OpenSSL 3.5.9) and fails closed otherwise. The web app itself is plain ES modules + three.js.

## Python package (PyPI)

Published on PyPI as [`secmesh`](https://pypi.org/project/secmesh/) (MIT license).

The Python package bundles the offline web app and adds a stdlib-only launcher
(it does not include the Node fabric, service manager or tray):

```bash
pip install secmesh
secmesh selftest           # check the bundled web app
secmesh serve              # serve it at http://127.0.0.1:8080/
```

`secmesh serve` mirrors the static file part of `app/serve.js`. For the sealed
fabric links, service manager and tray, use the Node bundle as above.

`publish.yml` is manual. Raise `version` in `pyproject.toml` first, because PyPI
refuses a version number twice. Then run the workflow by hand. It uploads with
the repository secret `PYPI_API_TOKEN`; an empty secret falls back to a trusted
publisher on PyPI (project `secmesh`, owner `BoogerCheeseOnRye`, repository
`SecMesh`, workflow `publish.yml`, environment `pypi`).

Build and check locally:

```bash
python -m pip install build twine
python -m build
python -m twine check dist/*
python -m unittest discover -s tests -v
```

## Credits

The five Eshkol automatic-differentiation modules in `node-tests/eshkol/` and the portable evaluator `node-tests/eshkol-ad-runtime.mjs` are vendored from [SecMesh-PQSI](https://github.com/0thernes/secmesh-pqsi) by Alexander S. Donahue ([0thernes](https://github.com/0thernes)), Apache-2.0, copyright (c) 2026 Alexander S. Donahue. See [`node-tests/eshkol/NOTICE.md`](node-tests/eshkol/NOTICE.md). The Eshkol language itself is by [tsotchke](https://github.com/tsotchke/eshkol) (MIT) and is not vendored here.

*Eshkol as a Differentiable Numerics Layer for a Quantum-Secured Mesh*, listed under Papers above, is by Aarkanum Laboratories (BoogerCheeseOnRye). It is a reading of the Eshkol language paper and of Donahue's five modules, and it cites his SecMesh-PQSI work.

## License

MIT. See [`LICENSE`](LICENSE).