# Mr. Adam — FRC robot CAD

A browser CAD tool built to make FRC robot design feel obvious: Onshape's layout, Blender's viewport,
a built-in FRC parts library, and wiring that routes itself.

```bash
npm install
npm run dev      # http://localhost:5173
npm run build    # static site in dist/
```

It opens with a sample swerve drivebase so there is something to poke at. Your design autosaves in the
browser; **Export / Import** saves it as a `.json` file.

## What it does

| | |
|---|---|
| **Extrusions** | Press `T`, click, drag, click. Length snaps to ½" and the hole pattern grows with it. Drag the orange arrows on a selected tube to resize. Profiles: 2×1, 1×1, 2×2, ½" hex shaft; holes on ½" pitch, 1" pitch, or none. |
| **Plates** | Press `P`, pick the Top / Front / Right plane or any flat face, sketch rectangles, lines, circles and holes, click a dimension to type a value, then ✓ to extrude. Depth, material (aluminum / polycarbonate) and side are in the Extrude panel; double-click a plate to edit its sketch. Holes of neighbouring parts show as white dots you can snap to. |
| **Parts library** | Swerve module, wheels, Kraken / Falcon / NEO / NEO 550 / CIM, SPARK MAX, Talon SRX, roboRIO, PDH, battery, breaker, radio, RSL, CANcoder, Pigeon, Limelight, gears, sprockets, pulleys, bearings, gearbox, pneumatics, gussets. Click or drag a tile into the view; `S` opens a quick-add palette at the cursor. |
| **Assembly** | Drag a part and it snaps hole-to-hole or onto a face and mates itself. Moving a part carries everything mounted on it. The Mate tool (`M`) joins two connectors by hand; mates can be fastened, revolute or slider. |
| **Wiring** | **Auto-wire** builds the harness (battery → breaker → PDH, a PDH channel per device, motor leads to controllers, one CAN daisy chain, Ethernet, RSL) and routes every cable along the structure by the shortest path without crossing another cable. Click a wire and drag a handle to pin it somewhere else; everything stays crossing-free. The Wire tool (`W`) connects two ports by hand. |
| **BOM** | Part counts, weight, and cable lengths per type. |

## Controls

| Key | Action |
|---|---|
| MMB drag / Shift+MMB / wheel | Orbit / pan / zoom (Alt+LMB and right-drag also orbit) |
| `1` `3` `7` (Shift = opposite), `5` | Front / right / top view, perspective ↔ ortho |
| `F`, `Home` | Frame selection / everything |
| `G`, `R` | Grab / rotate; then `X` `Y` `Z` to lock an axis, type a number, Enter |
| `Shift+D`, `X` / `Del` | Duplicate, delete |
| `Ctrl+Z`, `Ctrl+Shift+Z` | Undo, redo |

## How the wire router works

The robot volume is voxelised into ½" cells (`src/wiring/router.js`). Parts mark cells solid; each wire is
routed with A* over the grid and claims the cells it uses, so two wires can never occupy the same space.
Cells touching a part are cheaper than open air, which makes cables hug tubes and plates. If a wire is
forced to cross, it is ripped up along with the wires it hit and they are re-routed in a different order.

Units are inches throughout. Parts are simplified procedural models, not vendor CAD.

---

# Chute Lab — ping-pong-ball parachute simulator

A second app in this repo (`parachute/`): a physics engine for small parachutes carrying a ping-pong ball.
Run `npm run dev` and open **http://localhost:5173/parachute/** (the production build puts it at
`dist/parachute/index.html`).

Pick a scenario from the top bar or set everything yourself in the left panel. Fields in **Canopy**, **Lines**,
**Payload** and **Launch** restart the run; **Air**, **Static**, **Aero** and **Solver** apply live. Color the canopy
by material, pressure difference, surface charge, membrane tension or ram-air exposure. Charts compare this
run with the previous one; **Export CSV** saves the whole time series, **Save / Load config** round-trips JSON.
Keys: `Space` play/pause, `R` restart, `.` / `,` step forward / back, `Home` / `End` jump in the replay.

The default scenario is a classroom toss in **Reno, NV (1373 m)**; the Air tab has Reno classroom and gym presets next
to the sea-level ones, so you can see what the thinner air does to the same chute.

**Replay and video.** Every run is recorded as it plays. Drag the timeline under the 3-D view to scrub through it,
press **Replay** to watch it again (no re-simulation), and press Play from any point to continue. Restarting the same
setup is instant: the packing step (hanging, folding, wrapping) is baked once and cached, also across app restarts.
**Export video** replays the run while recording a `.webm` of the view with the altitude / speed HUD and a caption of
the settings burned in, and saves a `.json` of the full configuration and outcome next to it (Load config accepts it).

## What is simulated

| | |
|---|---|
| **Cloth** | XPBD with small steps (20 substeps/frame). Stretch stiffness from E·t, isometric bending from E·t³/12(1−ν²), material damping, point–triangle self-collision with friction plus an untangling pass that finds cloth which has passed through itself and pulls it back out (so crumpled canopies open instead of jamming), any planform (circle, ellipse, square, rectangle, polygon, cross), apex vent, sewn dome preform. Membrane tension comes from the constraint forces. |
| **Lines** | Tension-only segments with EA stiffness and cylinder drag that snap at their break force; optional riser. |
| **Payload** | Rigid sphere with quaternion spin, Cd(Re), Magnus lift, buoyancy, spin damping, ground bounce, rolling friction. Presets range from a 2.7 g ball to water- and sand-filled ones and a golf ball. |
| **Aerodynamics** | Per-triangle two-face pressure (windward stagnation, leeward suction, wake). Ram-air cavity pressure has a finite filling time, a Darcy permeability (CFM) loss and vent loss. Ram pressure only reaches surfaces the inflow can see (depth buffers) and air can get between folded layers. Also: breathing, added air mass, Strouhal vortex shedding, skin friction. Integrated linearly-implicitly. |
| **Static** | Coulomb forces between charged cloth patches, induced polarization, ground image charges, ball charge, ambient E-field. Charge moves by humidity-dependent surface conduction and leaks through the air. Contact charging against the floor and ball follows the triboelectric series. Charge is clamped at corona breakdown (shown as sparks). Packing charges touching layers oppositely, which is why folded film clings. |
| **Atmosphere** | ISA pressure, moist-air density, Sutherland viscosity, air or CO₂, power-law wind shear, von Kármán turbulence, updrafts. Presets range from Reno and sea-level classrooms and dry winter to Denver, Pikes Peak and Mars. |
| **Packing** | Open, held by the apex, pie-folded (1–4 folds), wrapped around the ball, or crumpled; thrown at any speed and angle. There is also a wind-tunnel mode with the ball held fixed to measure Cd. |

Detected outcomes include opening time, terminal velocity, Cd₀, opening shock, line breaks, streamers that never
open, and partial inversion (skirt winding number ≠ 1).

Checks: a 40 cm LDPE canopy in the 3 m/s tunnel gives Cd₀ ≈ 0.71, and the force balance closes (aero = weight +
riser tension). Free descent with a 2.7 g ball is about 1 m/s airspeed. Results are converged at 20 substeps.

## Windows desktop app

`desktop/` wraps Chute Lab in Electron. To build a single portable `.exe` (works from Linux or Windows):

```bash
cd desktop
npm install
npm run dist     # → desktop/release/ChuteLab-1.0.0-portable.exe
```

`npm start` runs it as a desktop window without packaging.
