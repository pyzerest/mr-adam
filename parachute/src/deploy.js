// Initial configurations: how the chute is packed / held before release.
import { Sim, clamp } from './sim.js';

// cache: optional Map-like {get(key), set(key, value)} holding baked packings, so a restart with the
// same geometry / packing skips the pre-simulation.
export function createSim(cfg, cache) {
  const sim = new Sim(cfg);
  const key = cache ? bakeKey(cfg) : null;
  const hit = key ? cache.get(key) : null;
  sim.reset();
  if (hit && restoreBake(sim, hit)) sim.bakedFromCache = true;
  else { bake(sim); if (key) cache.set(key, snapshotBake(sim)); }
  release(sim);
  return sim;
}

export function setup(sim) { sim.reset(); bake(sim); release(sim); return sim; }

// Everything the packing pre-simulation depends on (not the live aero / static / wind settings).
export function bakeKey(cfg) {
  const { canopy, lines, payload, deploy, solver, env } = cfg;
  return JSON.stringify({ canopy, lines, payload, deploy, solver, g: env.gravity, ground: env.ground });
}

export function snapshotBake(sim) {
  return { N: sim.N, x: Float64Array.from(sim.x), ball: { x: [...sim.ball.x], q: [...sim.ball.q] }, pin: Uint8Array.from(sim.pin) };
}

export function restoreBake(sim, snap) {
  if (!snap || snap.N !== sim.N || !snap.x || snap.x.length !== sim.x.length) return false;
  sim.x.set(snap.x);
  sim.ball.x = [...snap.ball.x];
  sim.ball.q = [...snap.ball.q];
  sim.ball.fixed = false;
  sim.v.fill(0);
  return true;
}

function bake(sim) {
  const c = sim.cfg, d = c.deploy, mesh = sim.mesh, nc = sim.nc, x = sim.x, b = sim.ball;
  const tunnel = d.windTunnel;
  // --- 1. open geometry: canopy rest shape above, lines straight, ball below.
  for (let i = 0; i < 3 * nc; i++) x[i] = mesh.pos[i];
  const L = c.lines.length;
  let confY = -Infinity;
  for (const a of mesh.attach) {
    const ra = Math.hypot(x[3 * a], x[3 * a + 2]);
    confY = Math.max(confY, x[3 * a + 1] - Math.sqrt(Math.max(L * L - ra * ra, 0.0004)));
  }
  const conf = [0, confY, 0];
  placeLines(sim, conf);
  b.x = [0, conf[1] - c.lines.riser - b.R, 0];
  b.q = [0, 0, 0, 1];
  // shift so the ball bottom sits at the drop height (or tunnel height)
  const H = tunnel ? d.tunnelHeight : d.height;
  translateAll(sim, [0, H - (b.x[1] - b.R), 0]);

  const state = d.state;
  if (state === 'hanging') {
    // Held by the apex: hang under gravity with no air until it settles.
    const apex = mesh.apex;
    sim.setPinned(apex, true);
    b.fixed = false;
    sim.opts = { ...sim.opts, aero: false, stat: false, damp: 6 };
    relax(sim, 0.9, 40);
    sim.setPinned(apex, false);
    const dy = H - (b.x[1] - b.R);
    translateAll(sim, [0, dy, 0]);
  } else if (state === 'folded') {
    foldCanopy(sim, Math.round(d.folds ?? 3));
    sim.opts = { ...sim.opts, aero: false, gravity: false, stat: false, damp: 30 };
    relax(sim, 0.08, 30);
  } else if (state === 'crumpled' || state === 'wrapped') {
    const wrap = state === 'wrapped';
    const target = wrap ? [...b.x] : [b.x[0], b.x[1] + b.R + 0.03, b.x[2]];
    b.fixed = true;
    // A gentle pull: squeezing harder than self-collision can resolve pushes cloth through itself,
    // and those crossings stay locked in after release (the canopy then jams half-open).
    sim.opts = { ...sim.opts, aero: false, gravity: false, stat: false, damp: 25, attractor: { x: target, k: wrap ? 300 : 250 } };
    relax(sim, 0.6, 30);
    sim.opts.attractor = null;
    sim.opts.damp = 40;
    relax(sim, 0.05, 30);
    b.fixed = false;
    const dy = H - (b.x[1] - b.R);
    translateAll(sim, [0, dy, 0]);
  }
  if (tunnel) {
    b.fixed = true;
    b.x = [0, d.tunnelHeight + b.R, 0];
  }
}

// --- 2. release
function release(sim) {
  const c = sim.cfg, d = c.deploy, b = sim.ball, tunnel = d.windTunnel, state = d.state;
  if (tunnel) { b.fixed = true; b.x = [0, d.tunnelHeight + b.R, 0]; }
  sim.opts = { aero: true, gravity: true, stat: true, attractor: null, damp: 0, ballCollide: true, selfCollide: true };
  sim.sAlive.fill(1);
  const s = tunnel ? 0 : d.launchSpeed, el = (d.launchElev * Math.PI) / 180, az = (d.launchAzim * Math.PI) / 180;
  const v0 = [s * Math.cos(el) * Math.cos(az), s * Math.sin(el), s * Math.cos(el) * Math.sin(az)];
  for (let i = 0; i < sim.N; i++) { sim.v[3 * i] = v0[0]; sim.v[3 * i + 1] = v0[1]; sim.v[3 * i + 2] = v0[2]; }
  for (let i = 0; i < 3 * sim.N; i++) sim.p[i] = sim.x[i];
  b.v = [...v0];
  b.p = [...b.x];
  b.w = [c.payload.spinX, c.payload.spinY, c.payload.spinZ];
  b.fixed = tunnel;
  sim.t = 0; sim.frame = 0; sim.sub = 0;
  sim.initCharge();
  sim.resetFrameStats();
  sim.stats.maxAlt = b.x[1] - b.R;
  sim.startAlt = b.x[1] - b.R;
  sim.measure(c.solver.frameDt);
  sim.events = [{ t: 0, msg: tunnel ? `Wind tunnel at ${d.tunnelSpeed} m/s` : `Released (${state}) from ${(b.x[1] - b.R).toFixed(2)} m` }];
  return sim;
}

// Serialisable form of a bake snapshot (for localStorage) and back.
export function packBake(snap) {
  return { N: snap.N, x: Array.from(snap.x, (v) => +v.toFixed(6)), ball: snap.ball, pin: Array.from(snap.pin) };
}
export function unpackBake(o) {
  if (!o || !Array.isArray(o.x)) return null;
  return { N: o.N, x: Float64Array.from(o.x), ball: o.ball, pin: Uint8Array.from(o.pin || []) };
}

function placeLines(sim, conf) {
  const x = sim.x;
  for (const chain of sim.lineNodes) {
    const a = chain[0], n = chain.length - 1;
    for (let s = 1; s < n; s++) {
      const t = s / n, j = 3 * chain[s];
      x[j] = x[3 * a] + (conf[0] - x[3 * a]) * t;
      x[j + 1] = x[3 * a + 1] + (conf[1] - x[3 * a + 1]) * t;
      x[j + 2] = x[3 * a + 2] + (conf[2] - x[3 * a + 2]) * t;
    }
  }
  const cf = 3 * sim.cf;
  x[cf] = conf[0]; x[cf + 1] = conf[1]; x[cf + 2] = conf[2];
  const rc = sim.riserChain, rl = sim.cfg.lines.riser;
  for (let s = 1; s < rc.length; s++) {
    const j = 3 * rc[s];
    x[j] = conf[0]; x[j + 1] = conf[1] - (rl * s) / (rc.length - 1); x[j + 2] = conf[2];
  }
}

function translateAll(sim, d) {
  const x = sim.x;
  for (let i = 0; i < sim.N; i++) { x[3 * i] += d[0]; x[3 * i + 1] += d[1]; x[3 * i + 2] += d[2]; }
  sim.ball.x = [sim.ball.x[0] + d[0], sim.ball.x[1] + d[1], sim.ball.x[2] + d[2]];
}

// Pie-fold the flat pattern n times (each fold halves the wedge and doubles the layer count),
// stack layers at the collision thickness, lay the packet flat and hang the ball under the skirt.
function foldCanopy(sim, n) {
  const mesh = sim.mesh, nc = sim.nc, x = sim.x, b = sim.ball, c = sim.cfg;
  const gap = c.solver.collisionFrac * mesh.spacing * 1.15;
  const normals = [];
  // first fold across x=0, then v=0, then successive bisectors
  normals.push([1, 0]);
  if (n > 1) normals.push([0, 1]);
  let ang = Math.PI / 4;
  // each further fold bisects the remaining wedge [ang, 90°] and folds its lower half up
  for (let k = 2; k < n; k++) { normals.push([-Math.sin(ang), Math.cos(ang)]); ang = (ang + Math.PI / 2) / 2; }
  // Fold in 3D: the half on the negative side of each crease is rolled 180° over the stack
  // around an axis just above it. Material near the crease follows a semicircle whose radius
  // grows with the depth of the layer, so outer wraps go around inner ones (no crossing creases).
  const P = mesh.uv.map((p) => [p[0], 0, p[1]]);
  for (const nn of normals) {
    let ymax = -Infinity;
    for (const p of P) ymax = Math.max(ymax, p[1]);
    const ya = ymax + gap / 2;
    for (let i = 0; i < nc; i++) {
      const p = P[i];
      const s = p[0] * nn[0] + p[2] * nn[1];
      if (s >= 0) continue;
      const d = -s, r = ya - p[1];
      let s2, y2;
      if (d < Math.PI * r) { const ph = d / r; s2 = -r * Math.sin(ph); y2 = ya - r * Math.cos(ph); }
      else { s2 = d - Math.PI * r; y2 = 2 * ya - p[1]; }
      p[0] += (s2 - s) * nn[0]; p[2] += (s2 - s) * nn[1]; p[1] = y2;
    }
  }
  const yb = b.x[1] + b.R;
  // Stand the packet up the way a folded chute is held for a toss: skirt edge down at the
  // lines, apex up, layers vertical. (Rotate the wedge axis skirt→apex onto +y.)
  const ac = [0, 0, 0];
  for (const a of mesh.attach) for (let k = 0; k < 3; k++) ac[k] += P[a][k] / mesh.attach.length;
  const ap = [0, 0, 0];
  for (const a of mesh.apex) for (let k = 0; k < 3; k++) ap[k] += P[a][k] / mesh.apex.length;
  let ex = ap[0] - ac[0], ez = ap[2] - ac[2];
  const el = Math.hypot(ex, ez) || 1;
  ex /= el; ez /= el;
  let minY = Infinity;
  const Q = P.map((p) => {
    const dx = p[0] - ac[0], dy = p[1] - ac[1], dz = p[2] - ac[2];
    const along = dx * ex + dz * ez, side = -dx * ez + dz * ex;
    // along → +y, stack direction (old y) → x, side → z
    const q = [dy, along, side];
    minY = Math.min(minY, q[1]);
    return q;
  });
  const base = yb + 0.03 - Math.min(0, minY);
  for (let i = 0; i < nc; i++) {
    x[3 * i] = Q[i][0] + b.x[0];
    x[3 * i + 1] = base + Q[i][1];
    x[3 * i + 2] = Q[i][2] + b.x[2];
  }
  // lines: bundled loosely between skirt cluster and the ball
  const conf = [b.x[0], b.x[1] + b.R + c.lines.riser, b.x[2]];
  placeLines(sim, conf);
  // jitter the slack lines so they're not perfectly collinear
  for (const chain of sim.lineNodes) for (let s = 1; s < chain.length - 1; s++) {
    const j = 3 * chain[s];
    x[j] += (sim.rnd() - 0.5) * 0.02; x[j + 2] += (sim.rnd() - 0.5) * 0.02; x[j + 1] = Math.max(x[j + 1], yb - 0.005);
  }
}

function relax(sim, seconds, substeps) {
  const c = sim.cfg;
  const saved = c.solver.substeps;
  c.solver.substeps = substeps;
  const frames = Math.ceil(seconds / c.solver.frameDt);
  for (let f = 0; f < frames; f++) {
    sim.resetFrameStats();
    const h = c.solver.frameDt / substeps;
    for (let s = 0; s < substeps; s++) sim.substep(h);
  }
  c.solver.substeps = saved;
  sim.v.fill(0);
  sim.ball.v = [0, 0, 0];
  sim.ball.w = [0, 0, 0];
}

export { clamp };
