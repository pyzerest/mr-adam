# Chute Lab — engineering notes & open problems

Handoff notes for anyone (human or agent) continuing work on the parachute simulator.
User-facing docs are in the repo `README.md`; this file is about how the engine works and what is broken.

## Layout

| File | What it does |
|---|---|
| `src/data.js` | Material / line / payload / ground / gas / environment databases, `defaultConfig()`, `SCENARIOS`. All SI. |
| `src/atmosphere.js` | ISA + moist-air density, Sutherland viscosity, breakdown field, wind field (shear + random-Fourier turbulence), sphere Cd(Re). |
| `src/mesh.js` | Canopy pattern → ring mesh (tris, edges, bending stencils, skirt / attach / apex indices). |
| `src/sim.js` | The engine (`Sim`): XPBD small-steps loop in `substep()`, aero in `canopyAero()`, ball, lines, contacts, self-collision, electrostatics, `measure()` → `sim.now` / `sim.stats` / `sim.events`. |
| `src/deploy.js` | Initial packing (open / hanging / folded / wrapped / crumpled) via short pre-simulations, then release. |
| `src/main.js`, `ui.js`, `render.js`, `charts.js`, `style.css` | Browser app (Three.js view, schema-driven panels, charts). |
| `tools/*.mjs` | Headless diagnostics (run with `node parachute/tools/<script>.mjs …` from the repo root). |
| `../desktop/` | Electron wrapper → portable Windows exe (`cd desktop && npm install && npm run dist`). |

Everything in `src/` except the UI files runs in Node, so physics can be tested headlessly. The browser app also takes
URL parameters for headless checks and sharing: `?scenario=<key>&t=<seconds>` steps a run synchronously to `t` and pauses
(any `path.to.key=value` override works too; `document.body.dataset.ready` is set when done), `?pause=1` loads paused.

## App features worth knowing about (main.js)

- **Baked packings are cached.** `createSim(cfg, cache)` keys the packing pre-simulation on geometry + packing + solver
  settings (`bakeKey`), stores the baked positions in memory and localStorage (24 most recent), and a restart with the
  same setup skips the bake entirely (≈3 ms instead of 0.5–1 s). The release phase (velocities, charge) always runs.
- **Replay.** Every simulated frame is recorded (`snapshot()` ≈ 13 kB: positions, ball, line tensions, pressure /
  charge / stress / exposure fields, telemetry). The timeline under the viewport scrubs through it; Replay plays it back
  without simulating and joins the live simulation when it reaches the end. `,`/`.` step back/forward, Home/End jump.
- **Export video.** Replays at 1× while a `MediaRecorder` captures a 2-D canvas (WebGL view + HUD + settings caption);
  downloads `<scenario>-<stamp>.webm` plus a `.json` of the config with a `_run` block (events, outcome). Load config
  strips `_run`.

## Diagnostic scripts (`tools/`)

| Script | Use |
|---|---|
| `run.mjs <scenario> [k=v…]` | Timeline of altitude / speed / openness / inflation / state + event log. `T=10` for longer runs. |
| `stuck.mjs <scenario> [k=v…]` | Fraction of time in each state and inflation per second (detects jammed canopies). |
| `isect.mjs <scenario> [k=v…]` | Counts cloth self-intersections (edge passing through a triangle) every 0.5 s. A flat sheet gives 0. `countIntersections(sim)` is exported. |
| `diag.mjs <scenario> [k=v…]` | Snapshot of the canopy state (mouth radius, cavity pressure, exposure, winding, contacts). `F=<frames>`. |
| `ballup.mjs` | Drops every scenario × packing with zero throw and reports any upward ball motion. |
| `glitch.mjs <scenario> [k=v…]` | Per-frame anomaly scan: fastest node, ball acceleration spikes, tension spikes, NaNs. `T=<s>`. |
| `prof.mjs <scenario>` | ms/frame per engine function. |

Overrides are `path.to.key=value` on the config (e.g. `deploy.height=30 solver.selfCollision=false`), plus `mat=<canopy preset>` and `env=<environment preset>`.

## Validated

- Wind tunnel (`wind-tunnel`, 40 cm LDPE, 3 m/s): Cd₀ ≈ 0.71; force balance closes (aero ≈ weight + riser tension).
- Free descent (`stair-drop`): drag = system weight; ≈ 1.0 m/s airspeed for a 2.7 g ball under a 40 cm trash-bag canopy.
- Results converged at 20 substeps.
- Membrane tension is computed from XPBD constraint forces (`eF`), not geometric strain (strain is solver residual).
- Added air mass: constraints use `w = 1/(m + m_added)` for canopy nodes (was a bug that hid ~60 % of the aero load).

## Resolved — canopies jammed in a crumpled, half-open shape

**Symptom (was):** after a toss the canopy ended in a jagged blob (30–35 % inflation, or worse) for the rest of the flight,
with 100–200 edge-through-triangle self-intersections that never cleared.

**Cause:** collision was point–triangle only, so two edges could slip through each other without any vertex entering a
triangle. Once crossed, every node near the crossing sat at the correct distance from the *wrong* side of the other layer,
so the persistent side flags held the tangle in place (nothing was "wrong" locally; the topology was).

**Fix (`Sim.untangle`, `solver.untangle`, on by default):** every pair gather (4 substeps) also tests the edges of each
gathered node against the nearby triangles for a genuine crossing (rest-state neighbours excluded, same rule as contacts).
Each crossing is retracted directly: the endpoint nearest the pierced triangle is moved back through it to one contact
thickness on the far side, the triangle's vertices move the other way (mass-weighted), x and p are moved together so there
is no velocity kick, and the moved nodes get their side flags from geometry in `flagPairs()`. The pair gather radius was
widened to 1.15 spacings so it holds every triangle an edge could pierce; pairs beyond the contact reach carry side 0 and
are skipped by the contact solver. Cost is nil (the pair build was restructured, total ms/frame went 12.0 → 11.5).

Result: `stuck.mjs class-toss deploy.height=30` goes from 93 % "collapsed" to 97–99 % "open" at 45–60 % inflation,
intersections fall to 0–5 within ~2 s (`isect.mjs`); the healthy `stair-drop` is unchanged (~55 %).

What remains: a 6 m/s toss is chaotic (1-ULP differences between V8 versions change the outcome), so the browser and
Node can show different flights for the same settings, and a toss still sometimes ends crumpled / partially inverted
(winding 0) for a while before opening. Those states are now transient rather than locked. `now.crossings` (telemetry
"Cloth crossings fixed") shows how many retractions the last frame needed.

## Open problem 2 — multi-fold packs

`deploy.state=folded` with `deploy.folds ≥ 2` usually inverts partially (skirt winding 0); 3–4 folds often never open.
This might be realistic for tight film packs, but it is unconfirmed. Scenarios use 1 fold. `skirtWinding()` detects it.

## Open problem 3 — performance

~15–18 ms/frame for 350 cloth nodes (roughly real time on a laptop). Electrostatics is O(N²) and auto-thins
(`evalEvery ≥ N²/40000`). A Web Worker for the sim and/or a Barnes–Hut field would help finer meshes.

## Resolved reports

- "Ball gets sent upwards": reproduced with `tools/ballup.mjs`. Causes were (a) the `class-toss` scenario deliberately throws the
  ball up at 6 m/s, (b) gusty wind lifting a large canopy like a kite (physical), and (c) unrealistically bouncy filled
  balls rebounding off the floor. (c) fixed: rice / water / sand balls now have restitution 0.08 / 0.12 / 0.04.
