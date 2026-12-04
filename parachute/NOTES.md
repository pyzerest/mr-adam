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

Everything in `src/` except the UI files runs in Node, so physics can be tested headlessly.

## Diagnostic scripts (`tools/`)

| Script | Use |
|---|---|
| `run.mjs <scenario> [k=v…]` | Timeline of altitude / speed / openness / inflation / state + event log. `T=10` for longer runs. |
| `stuck.mjs <scenario> [k=v…]` | Fraction of time in each state and inflation per second (detects jammed canopies). |
| `isect.mjs <scenario> [k=v…]` | Counts cloth self-intersections (edge passing through a triangle) every 0.5 s. A flat sheet gives 0. `countIntersections(sim)` is exported. |
| `diag.mjs <scenario> [k=v…]` | Snapshot of the canopy state (mouth radius, cavity pressure, exposure, winding, contacts). `F=<frames>`. |
| `ballup.mjs` | Drops every scenario × packing with zero throw and reports any upward ball motion. |
| `prof.mjs <scenario>` | ms/frame per engine function. |

Overrides are `path.to.key=value` on the config (e.g. `deploy.height=30 solver.selfCollision=false`), plus `mat=<canopy preset>` and `env=<environment preset>`.

## Validated

- Wind tunnel (`wind-tunnel`, 40 cm LDPE, 3 m/s): Cd₀ ≈ 0.71; force balance closes (aero ≈ weight + riser tension).
- Free descent (`stair-drop`): drag = system weight; ≈ 1.0 m/s airspeed for a 2.7 g ball under a 40 cm trash-bag canopy.
- Results converged at 20 substeps.
- Membrane tension is computed from XPBD constraint forces (`eF`), not geometric strain (strain is solver residual).
- Added air mass: constraints use `w = 1/(m + m_added)` for canopy nodes (was a bug that hid ~60 % of the aero load).

## Open problem 1 — canopies jam in a crumpled, half-open shape (HIGH)

**Symptom (user report):** after opening, the canopy can end up in a jagged, crumpled blob and stays like that for the rest of
the flight. Inflation sits around 30–35 % (a healthy canopy is ~58 %) while the mouth is fully open and the cavity is at full ram pressure.

**Reproduce:**

```bash
node parachute/tools/stuck.mjs class-toss deploy.height=30      # ~33–35 % inflation forever
node parachute/tools/stuck.mjs stair-drop deploy.height=30      # healthy reference, ~58 %
node parachute/tools/isect.mjs class-toss deploy.state=hanging  # ~100+ locked self-intersections
node parachute/tools/isect.mjs stair-drop                       # healthy: ~15
```

It happens after the ball is thrown upward (`class-toss`, `nylon-toss`): the canopy flips over at apogee and crumples.

**Findings so far**
- The jammed state has ~1100 cloth contacts (healthy: ~70) and 100–200 edge-through-triangle intersections that never clear.
- Cause of the intersections: collision is point–triangle only, so two edges can slip through each other with no vertex entering a
  triangle. The point–triangle side flags (`sideMap`, persisted while |d| < thickness) then hold the crossing in place.
- The old wrapped packing (attractor k = 900) produced 181 intersections before release; it is now k = 300 for 0.6 s
  (`deploy.js`), which cuts this a lot. Default toss inflation went from 33 % to 35 % — better, but not fixed.
- An edge–edge collision pass exists (`buildEdgePairs` / `edgeCollide` / `segClosest` in `sim.js`, toggle
  `solver.edgeCollision`, **off by default**). Excluding pairs within 1.2 spacings in the rest shape made the healthy
  canopy too stiff (58 % → 33 %); with 3 spacings the healthy case is fine (~52 %) but the tossed case is not fixed (~26 %)
  and it costs ~11 ms/frame (the pair build dominates).
- Raising gap pressure (`aero.foldIngress=1`) or setting friction to 0 each help a little (33 → ~40–44 %).
- With self-collision off the tossed canopy is even worse (6 %): the cloth passes freely through itself into a tangle.

**Ideas not yet tried**
- Global intersection analysis / untangling (Baraff, Witkin & Kass 2003, "Untangling cloth"): find intersection contours each
  few frames and push the enclosed region back through, instead of locking crossings with persistent side flags.
- Continuous collision detection (swept vertex–face and edge–edge) instead of the relative-velocity clamp.
- Speed up the edge-pair build (reuse the triangle hash, or only test edges of triangles already in contact).
- Physics side: inside an inflated canopy every fold that opens into the cavity should see the full cavity pressure.
  Currently gap faces get `Pin · foldIngress` (0.35). Consider scaling ingress toward 1 with mouth openness.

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
