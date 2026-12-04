// Parachute physics engine.
//
// Cloth: XPBD ("small steps": many substeps, one Gauss–Seidel iteration each) with
//   • stretch constraints, compliance from membrane stiffness E·t per edge
//   • isometric (Bergou) bending, stiffness B = E t³ / 12(1−ν²)
//   • internal (material) damping along edges
// Lines: tension-only XPBD segments with axial stiffness E·A, breaking load, cylinder drag.
// Payload: rigid sphere (position + quaternion) coupled to the lines with an XPBD rigid attach;
//   Reynolds-dependent drag, Magnus lift, buoyancy, spin damping, ground bounce with rolling friction.
// Aerodynamics per canopy triangle: local normal-pressure model with Darcy fabric permeability,
//   skin friction, plus a cavity (ram-air) pressure model blended by canopy openness, added air mass,
//   and Strouhal-rate asymmetric wake pressure (vortex shedding → oscillation).
// Electrostatics: per-node charge, softened Coulomb + induced-dipole (polarization) forces, image
//   forces to the ground, ball charge, ambient field, surface conduction (humidity-dependent surface
//   resistivity), air-ion leakage, triboelectric contact charging, corona/breakdown limit.
// Contacts: ground, ball, cloth self-collision (spatial hash) — all with Coulomb friction.

import { buildCanopy } from './mesh.js';
import { resolveAtmosphere, WindField, sphereCd, K_E, EPS0, mulberry } from './atmosphere.js';

const NU = 0.35; // Poisson ratio for bending stiffness
const CFM_TO_KP = 0.00508 / 124.5; // CFM/ft² @ 0.5" H₂O  →  m/(s·Pa)
const KAPPA_TRIBO = 1e-7; // (C/m²) per (nC/J) of affinity difference
const T_SKIN = 30; // dry hand, nC/J

export class Sim {
  constructor(cfg) { this.build(cfg); }

  build(cfg) {
    this.cfg = cfg;
    const c = cfg, mat = c.canopy.material, lm = c.lines.material;
    this.atm = resolveAtmosphere(c.env);
    this.rnd = mulberry(12345);
    const mesh = (this.mesh = buildCanopy(c.canopy, c.lines.count));
    const nc = (this.nc = mesh.n);
    const S = Math.max(1, Math.round(c.lines.segments));
    const nl = c.lines.count;
    const riserSegs = c.lines.riser > 0.005 ? Math.max(1, Math.round(S * c.lines.riser / Math.max(0.01, c.lines.length))) : 0;
    // particle layout: [canopy | line interior nodes | confluence | riser interior | riser end]
    const N = (this.N = nc + nl * (S - 1) + 1 + riserSegs);
    this.cf = nc + nl * (S - 1);
    this.attachP = riserSegs ? N - 1 : this.cf;
    this.x = new Float64Array(3 * N); this.p = new Float64Array(3 * N); this.v = new Float64Array(3 * N);
    this.f = new Float64Array(3 * N); this.fs = new Float64Array(3 * N); this.wind = new Float64Array(3 * N);
    this.m = new Float64Array(N); this.w = new Float64Array(N); this.madd = new Float64Array(N); this.D = new Float64Array(N);
    this.pin = new Uint8Array(N);
    this.q = new Float64Array(N); this.V = new Float64Array(N); this.alpha = new Float64Array(N);
    this.area = new Float64Array(N); this.capac = new Float64Array(N);
    this.slipG = new Float64Array(N); this.slipB = new Float64Array(N); this.touchG = new Uint8Array(N); this.touchB = new Uint8Array(N);
    this.nodeP = new Float32Array(nc); this.nodeStress = new Float32Array(nc);
    this.rest = mesh.pos; // canopy rest positions (for self-collision exclusion)

    // --- canopy masses & charge properties
    const t = mat.thickness;
    for (let i = 0; i < nc; i++) {
      const A = mesh.nodeArea[i];
      this.area[i] = A;
      this.m[i] = mat.arealDensity * A;
      const a = Math.sqrt(A / Math.PI);
      this.capac[i] = a / (2 * K_E);
      this.alpha[i] = mat.logRs50 < 6 || mat.epsR > 1000
        ? (16 / 3) * EPS0 * a * a * a
        : 3 * EPS0 * A * t * (mat.epsR - 1) / (mat.epsR + 2);
    }
    // --- stretch constraints
    const E = mat.youngs;
    const edges = mesh.edges;
    const ne = edges.length;
    this.eA = new Uint32Array(ne); this.eB = new Uint32Array(ne); this.eL = new Float64Array(ne); this.eC = new Float64Array(ne);
    this.eStrain = new Float32Array(ne); this.eF = new Float64Array(ne); this.eW = new Float64Array(ne);
    for (let k = 0; k < ne; k++) {
      const e = edges[k];
      this.eA[k] = e.a; this.eB[k] = e.b;
      const L = dist(mesh.pos, e.a, e.b);
      this.eL[k] = L;
      const Aadj = mesh.triArea[e.t1] + (e.t2 >= 0 ? mesh.triArea[e.t2] : 0);
      const kst = (E * t * Aadj) / (L * L);
      this.eC[k] = 1 / Math.max(1e-9, kst);
      this.eW[k] = L / Math.max(1e-12, Aadj); // edge force → membrane tension (N → N/m)
    }
    // node → incident edges (CSR), for the untangler
    {
      const deg = new Int32Array(nc + 1);
      for (let k = 0; k < ne; k++) { deg[edges[k].a + 1]++; deg[edges[k].b + 1]++; }
      for (let i = 0; i < nc; i++) deg[i + 1] += deg[i];
      const fill = deg.slice(0, nc), list = new Int32Array(2 * ne);
      for (let k = 0; k < ne; k++) { list[fill[edges[k].a]++] = k; list[fill[edges[k].b]++] = k; }
      this.nodeEdgeStart = deg; this.nodeEdges = list;
    }
    // --- bending stencils (Bergou isometric), weights from the flat pattern
    const B = (E * t * t * t) / (12 * (1 - NU * NU));
    const nb = mesh.bends.length;
    this.bI = new Uint32Array(nb * 4); this.bK = new Float64Array(nb * 4); this.bC = new Float64Array(nb);
    const uv = mesh.uv;
    for (let k = 0; k < nb; k++) {
      const e = mesh.bends[k];
      const x0 = uv[e.a], x1 = uv[e.b], x2 = uv[e.o1], x3 = uv[e.o2];
      const a0 = cot2(x0, x1, x2), b0 = cot2(x1, x0, x2), a1 = cot2(x0, x1, x3), b1 = cot2(x1, x0, x3);
      const K = [b0 + b1, a0 + a1, -(a0 + b0), -(a1 + b1)];
      const ids = [e.a, e.b, e.o1, e.o2];
      for (let j = 0; j < 4; j++) { this.bI[4 * k + j] = ids[j]; this.bK[4 * k + j] = K[j]; }
      const A01 = mesh.triArea[e.t1] + mesh.triArea[e.t2];
      this.bC[k] = B > 0 ? A01 / (3 * B) : 1e12;
    }
    // --- lines
    const L = c.lines.length;
    const segL = L / S;
    const EA = lm.modulus * Math.PI * (lm.diameter / 2) ** 2;
    const segs = [];
    let next = nc;
    this.lineNodes = [];
    for (let l = 0; l < nl; l++) {
      const chain = [mesh.attach[l]];
      for (let s = 1; s < S; s++) chain.push(next++);
      chain.push(this.cf);
      this.lineNodes.push(chain);
      for (let s = 0; s < S; s++) segs.push({ i: chain[s], j: chain[s + 1], rest: segL, line: l });
    }
    const riserChain = [this.cf];
    if (riserSegs) {
      const rl = c.lines.riser / riserSegs;
      for (let s = 1; s <= riserSegs; s++) riserChain.push(this.cf + s);
      for (let s = 0; s < riserSegs; s++) segs.push({ i: riserChain[s], j: riserChain[s + 1], rest: rl, line: -1 });
    }
    this.riserChain = riserChain;
    const ns = segs.length;
    this.sI = new Uint32Array(ns); this.sJ = new Uint32Array(ns); this.sL = new Float64Array(ns); this.sC = new Float64Array(ns);
    this.sAlive = new Uint8Array(ns).fill(1); this.sT = new Float64Array(ns); this.sLine = new Int32Array(ns);
    for (let k = 0; k < ns; k++) {
      const s = segs[k];
      this.sI[k] = s.i; this.sJ[k] = s.j; this.sL[k] = s.rest; this.sLine[k] = s.line;
      this.sC[k] = s.rest / Math.max(1e-6, (s.line < 0 ? 2 : 1) * EA); // riser modelled as doubled line
      const mseg = lm.linearDensity * s.rest * (s.line < 0 ? 2 : 1);
      this.m[s.i] += mseg / 2; this.m[s.j] += mseg / 2;
    }
    this.m[this.cf] += 5e-5; // knot / tape
    for (let i = 0; i < N; i++) this.w[i] = this.m[i] > 0 ? 1 / this.m[i] : 0;
    this.lam = new Float64Array(Math.max(ne, ns, nb));

    // --- payload (rigid sphere)
    const pl = c.payload;
    const R = pl.diameter / 2;
    this.ball = {
      R, m: pl.mass, I: pl.inertiaK * pl.mass * R * R, x: [0, 0, 0], p: [0, 0, 0], v: [0, 0, 0],
      q: [0, 0, 0, 1], qp: [0, 0, 0, 1], w: [pl.spinX, pl.spinY, pl.spinZ], att: [0, R, 0], fixed: false,
      Q: pl.charge * 1e-9, alpha: 4 * Math.PI * EPS0 * R * R * R * 0.1 * (pl.epsR - 1) / (pl.epsR + 2) * 3,
      contact: false, vnPre: 0, wPre: [0, 0, 0],
    };
    // --- precompute geometry helpers
    this.triN = new Float64Array(mesh.tris.length); // per-triangle normal pressure (for coloring)
    this.hashSize = 2 * nc + 1;
    this.cellStart = new Int32Array(this.hashSize + 1);
    this.cellEntries = new Int32Array(nc);
    this.wf = new WindField(c.env, 1);
    this.ventFrac = mesh.hasVent ? (Math.PI * (c.canopy.vent / 2) ** 2) / (mesh.S0 + Math.PI * (c.canopy.vent / 2) ** 2) : 0;
    this.Kp = mat.permeability * CFM_TO_KP;
    this.updateDerived();
    this.reset();
  }

  // Values derived from config that may change live (environment, coefficients).
  updateDerived() {
    const c = this.cfg;
    this.atm = resolveAtmosphere(c.env);
    this.wf.set(c.env, this.seed || 1);
    const mat = c.canopy.material;
    const RH = c.env.gas === 'air' ? c.env.humidity : 0;
    this.logRs = Math.max(0, mat.logRs50 - (mat.rhSens * (RH - 50)) / 10);
    this.humidityFactor = clamp((this.logRs - 9) / 4, 0.03, 1);
    this.Kp = mat.permeability * CFM_TO_KP;
  }

  reset() {
    this.t = 0; this.frame = 0; this.sub = 0;
    this.opts = { aero: true, gravity: true, stat: true, attractor: null, damp: 0, ballCollide: true, selfCollide: true };
    this.x.fill(0); this.v.fill(0); this.p.fill(0); this.q.fill(0); this.fs.fill(0); this.pin.fill(0);
    this.sAlive.fill(1);
    this.sideMap = null; this.triPairs = null; this.nCrossings = 0; this.edgeSideMap = null; this.edgePairs = null; this.exposure = null; this.cav = null; this.gapFace = null;
    this.vortex = { psi: this.rnd() * Math.PI * 2, amp: 0 };
    this.stats = newStats();
    this.events = [];
    this.sparks = [];
    this.landed = false;
    this.opened = false;
    this.tOpen = null;
    this.state = 'packed';
  }

  setPinned(list, on) { for (const i of list) this.pin[i] = on ? 1 : 0; }

  // ---------------------------------------------------------------- stepping
  stepFrame() {
    const c = this.cfg;
    const n = Math.max(1, Math.round(c.solver.substeps));
    const dt = c.solver.frameDt;
    const h = dt / n;
    this.sampleWind();
    this.resetFrameStats();
    for (let s = 0; s < n; s++) this.substep(h);
    this.t += dt;
    this.frame++;
    this.measure(dt);
  }

  sampleWind() {
    const N = this.N, x = this.x, out = this.wind, t = this.t;
    if (this.cfg.deploy.windTunnel) {
      // Tunnel: uniform vertical flow with turbulence intensity from the environment.
      const e = this.cfg.env;
      const fake = { ...e, windSpeed: 0, updraft: this.cfg.deploy.tunnelSpeed, windShear: 0 };
      if (!this._tunnelWf || this._tunnelKey !== JSON.stringify(fake)) { this._tunnelWf = new WindField(fake, 3); this._tunnelKey = JSON.stringify(fake); }
      for (let i = 0; i < N; i++) this._tunnelWf.sample(x[3 * i], Math.max(1, x[3 * i + 1]), x[3 * i + 2], t, out, 3 * i);
      const b = this.ball.x; const o = [0, 0, 0];
      this._tunnelWf.sample(b[0], Math.max(1, b[1]), b[2], t, o, 0); this.ballWind = o;
      return;
    }
    for (let i = 0; i < N; i++) this.wf.sample(x[3 * i], x[3 * i + 1], x[3 * i + 2], t, out, 3 * i);
    const b = this.ball.x; const o = [0, 0, 0];
    this.wf.sample(b[0], b[1], b[2], t, o, 0);
    this.ballWind = o;
  }

  substep(h) {
    const c = this.cfg, N = this.N, x = this.x, p = this.p, v = this.v, f = this.f, D = this.D, w = this.w;
    const g = this.atm.g, fo = this.fo || (this.fo = new Float64Array(3 * N));
    f.fill(0); D.fill(0); fo.fill(0);
    // f: aerodynamic forces (integrated linearly-implicitly), fo: all other forces (explicit)
    if (this.opts.gravity) for (let i = 0; i < N; i++) fo[3 * i + 1] -= this.m[i] * g;
    if (this.opts.aero) { this.canopyAero(h); this.lineAero(); }
    else this.madd.fill(0);
    if (this.opts.stat && c.stat.enabled) {
      // O(N²) field evaluation: thin it out automatically on fine meshes (charge moves slowly
      // compared with a substep, so this costs little accuracy)
      const ev = Math.max(1, Math.round(c.stat.evalEvery), Math.round((this.nc * this.nc) / 40000));
      if (this.sub % ev === 0) this.electrostatics(h * ev);
      for (let i = 0; i < 3 * this.nc; i++) fo[i] += this.fs[i];
    }
    const att = this.opts.attractor;
    if (att) {
      for (let i = 0; i < N; i++) {
        const k = i < this.nc ? att.k : att.k * 0.6;
        fo[3 * i] -= k * this.m[i] * (x[3 * i] - att.x[0]);
        fo[3 * i + 1] -= k * this.m[i] * (x[3 * i + 1] - att.x[1]);
        fo[3 * i + 2] -= k * this.m[i] * (x[3 * i + 2] - att.x[2]);
      }
    }
    // integrate particles: v += h·(F_other + F_aero(v_new)) / m_eff with F_aero linearised in v
    const damp = this.opts.damp > 0 ? Math.exp(-this.opts.damp * h) : 1;
    const ea = this.fs_.aeroEff;
    // anti-tunnelling: limit how far a canopy node can move relative to the canopy in one substep
    const vmaxRel = (0.9 * c.solver.collisionFrac * this.mesh.spacing) / h;
    let mvx = 0, mvy = 0, mvz = 0, mw = 0;
    for (let i = 0; i < this.nc; i++) { const m = this.m[i]; mvx += m * v[3 * i]; mvy += m * v[3 * i + 1]; mvz += m * v[3 * i + 2]; mw += m; }
    mvx /= mw; mvy /= mw; mvz /= mw;
    for (let i = 0; i < N; i++) {
      const j = 3 * i;
      p[j] = x[j]; p[j + 1] = x[j + 1]; p[j + 2] = x[j + 2];
      if (this.pin[i] || w[i] === 0) { v[j] = v[j + 1] = v[j + 2] = 0; continue; }
      const me = this.m[i] + this.madd[i];
      const so = h / me;
      // implicit part: (me + hD)·Δv = h(F_a + F_o)  →  F_o handled consistently, damping only from D
      const s = h / (me + h * D[i]);
      const ax = so * fo[j], ay = so * fo[j + 1], az = so * fo[j + 2];
      const ke = me * s / h; // fraction of the aero force actually applied (implicit damping)
      ea[0] += f[j] * ke; ea[1] += f[j + 1] * ke; ea[2] += f[j + 2] * ke;
      v[j] = (v[j] + s * f[j] + ax) * damp;
      v[j + 1] = (v[j + 1] + s * f[j + 1] + ay) * damp;
      v[j + 2] = (v[j + 2] + s * f[j + 2] + az) * damp;
      if (i < this.nc && c.solver.selfCollision) {
        const rx = v[j] - mvx, ry = v[j + 1] - mvy, rz = v[j + 2] - mvz;
        const rv = Math.hypot(rx, ry, rz);
        if (rv > vmaxRel) { const k = vmaxRel / rv; v[j] = mvx + rx * k; v[j + 1] = mvy + ry * k; v[j + 2] = mvz + rz * k; }
      }
      x[j] += h * v[j]; x[j + 1] += h * v[j + 1]; x[j + 2] += h * v[j + 2];
    }
    this.integrateBall(h);
    // Constraints must see the same inertia as the integrator: the entrained (added) air moves
    // with the canopy, so canopy nodes respond with 1/(m + m_added). Otherwise only m/(m+m_a) of
    // the aerodynamic load would ever reach the lines.
    for (let i = 0; i < this.nc; i++) w[i] = this.m[i] > 0 ? 1 / (this.m[i] + this.madd[i]) : 0;
    const it = Math.max(1, Math.round(c.solver.iterations));
    this.lam.fill(0);
    this.sT.fill(0);
    this.attachLam = 0;
    for (let k = 0; k < it; k++) {
      this.solveStretch(h);
      this.solveBend(h);
      this.solveLines(h, k === it - 1);
      this.solveAttach();
      this.solveContacts(h);
    }
    // velocities
    const ih = 1 / h;
    for (let i = 0; i < N; i++) {
      const j = 3 * i;
      v[j] = (x[j] - p[j]) * ih; v[j + 1] = (x[j + 1] - p[j + 1]) * ih; v[j + 2] = (x[j + 2] - p[j + 2]) * ih;
    }
    this.ballVelocities(h);
    this.edgeDamping(h);
    // line tensions (force at ball)
    const T = this.attachLam / (h * h);
    if (T > this.fs_.peakTension) this.fs_.peakTension = T;
    this.fs_.tensionSum += T; this.fs_.tensionN++;
    this.sub++;
  }

  // ---------------------------------------------------------------- aerodynamics
  canopyAero(h) {
    const c = this.cfg, a = c.aero, mesh = this.mesh, nc = this.nc, x = this.x, v = this.v, f = this.f, D = this.D;
    const rho = this.atm.rho, tris = mesh.tris, nt = tris.length / 3, wind = this.wind;
    // Global canopy state: area-weighted centroid / velocity / wind, axis to confluence.
    let Cx = 0, Cy = 0, Cz = 0, Vx = 0, Vy = 0, Vz = 0, Wx = 0, Wy = 0, Wz = 0, At = 0;
    for (let i = 0; i < nc; i++) {
      const A = this.area[i], j = 3 * i;
      Cx += A * x[j]; Cy += A * x[j + 1]; Cz += A * x[j + 2];
      Vx += A * v[j]; Vy += A * v[j + 1]; Vz += A * v[j + 2];
      Wx += A * wind[j]; Wy += A * wind[j + 1]; Wz += A * wind[j + 2];
      At += A;
    }
    Cx /= At; Cy /= At; Cz /= At; Vx /= At; Vy /= At; Vz /= At; Wx /= At; Wy /= At; Wz /= At;
    const cf = 3 * this.cf;
    let ax = Cx - x[cf], ay = Cy - x[cf + 1], az = Cz - x[cf + 2];
    let al = Math.hypot(ax, ay, az);
    if (al < 1e-4) { ax = 0; ay = 1; az = 0; al = 1; }
    ax /= al; ay /= al; az /= al;
    // skirt radius about the axis
    let rs = 0;
    for (const i of mesh.skirt) {
      const j = 3 * i;
      const dx = x[j] - Cx, dy = x[j + 1] - Cy, dz = x[j + 2] - Cz;
      const d = dx * ax + dy * ay + dz * az;
      rs += Math.hypot(dx - d * ax, dy - d * ay, dz - d * az);
    }
    rs /= mesh.skirt.length;
    // Mouth size from the area the skirt ring encloses when projected along the axis (shoelace).
    // A folded "taco" has a long skirt but encloses ~nothing, so it is not counted as open.
    {
      let e1x = 1, e1y = 0, e1z = 0;
      if (Math.abs(ax) > 0.9) { e1x = 0; e1y = 1; }
      const dd = e1x * ax + e1y * ay + e1z * az;
      e1x -= dd * ax; e1y -= dd * ay; e1z -= dd * az;
      const l = Math.hypot(e1x, e1y, e1z); e1x /= l; e1y /= l; e1z /= l;
      const e2x = ay * e1z - az * e1y, e2y = az * e1x - ax * e1z, e2z = ax * e1y - ay * e1x;
      const sk = mesh.skirt, n = sk.length;
      let area = 0, pu = 0, pv = 0;
      for (let k = 0; k <= n; k++) {
        const j = 3 * sk[k % n];
        const u = x[j] * e1x + x[j + 1] * e1y + x[j + 2] * e1z, v = x[j] * e2x + x[j + 1] * e2y + x[j + 2] * e2z;
        if (k > 0) area += pu * v - u * pv;
        pu = u; pv = v;
      }
      rs = Math.min(rs, Math.sqrt(Math.abs(area) / 2 / Math.PI));
    }
    const Rn = mesh.Req;
    const open = smoothstep(0.12, a.openRef, rs / Rn);
    // orientation sign: which mesh side is the cavity side
    let sn = 0;
    for (let k = 0; k < nt; k++) {
      const i0 = 3 * tris[3 * k], i1 = 3 * tris[3 * k + 1], i2 = 3 * tris[3 * k + 2];
      const ux = x[i1] - x[i0], uy = x[i1 + 1] - x[i0 + 1], uz = x[i1 + 2] - x[i0 + 2];
      const vx = x[i2] - x[i0], vy = x[i2 + 1] - x[i0 + 1], vz = x[i2 + 2] - x[i0 + 2];
      sn += (uy * vz - uz * vy) * ax + (uz * vx - ux * vz) * ay + (ux * vy - uy * vx) * az;
    }
    const sgn = sn >= 0 ? 1 : -1;
    // relative air velocity at the canopy and the axial (ram) component
    const urx = Wx - Vx, ury = Wy - Vy, urz = Wz - Vz;
    const ur = Math.hypot(urx, ury, urz);
    const uax = urx * ax + ury * ay + urz * az;
    const Kp = this.Kp;
    // ---- cavity (internal) pressure: a ram-air state variable.
    // Target: stagnation pressure of the axial inflow (a pitot-like cavity), reduced by leakage
    // through the fabric (Darcy) and the vent. The cavity can only reach it as fast as air flows
    // through the mouth: τ_fill = V / (Cd_m · A_mouth · u).
    let V = 0, Ox = 0, Oy = 0, Oz = 0;
    {
      for (const i of mesh.skirt) { Ox += x[3 * i]; Oy += x[3 * i + 1]; Oz += x[3 * i + 2]; }
      const ns = mesh.skirt.length; Ox /= ns; Oy /= ns; Oz /= ns;
      for (let k = 0; k < nt; k++) {
        const i0 = 3 * tris[3 * k], i1 = 3 * tris[3 * k + 1], i2 = 3 * tris[3 * k + 2];
        const px = x[i0] - Ox, py = x[i0 + 1] - Oy, pz = x[i0 + 2] - Oz;
        const ux = x[i1] - x[i0], uy = x[i1 + 1] - x[i0 + 1], uz = x[i1 + 2] - x[i0 + 2];
        const vx = x[i2] - x[i0], vy = x[i2 + 1] - x[i0 + 1], vz = x[i2 + 2] - x[i0 + 2];
        V += px * (uy * vz - uz * vy) + py * (uz * vx - ux * vz) + pz * (ux * vy - uy * vx);
      }
      V = Math.abs(V) / 6;
    }
    const cav = this.cav || (this.cav = { P: 0 });
    let target = 0;
    const qax = uax > 0 ? 0.5 * rho * uax * uax : 0;
    if (uax > 0) {
      const cc = 0.5 * rho * a.cpCavity * uax;
      target = (cc * uax) / (1 + cc * Kp);
      target *= Math.max(0.15, 1 - a.ventLoss * this.ventFrac);
    }
    const Am = Math.PI * rs * rs + 1e-6;
    const flow = 0.6 * Am * Math.max(Math.abs(uax), 0.05 * ur, 0.02);
    const tau = Math.min(1.5, V / flow);
    cav.P += (target - cav.P) * (1 - Math.exp(-h / Math.max(tau * (target < cav.P ? 0.5 : 1), 1e-5)));
    const Pin = cav.P;
    const wakeQ = a.cpWake * qax * open; // base suction on the outside of an open, bluff canopy
    cav.V = V; cav.tau = tau;
    // vortex shedding: rotating asymmetric pressure at the Strouhal frequency
    const Dp = Math.max(0.02, 2 * rs);
    const fr = (a.strouhal * Math.abs(uax)) / Dp;
    const vs = this.vortex;
    vs.psi += 2 * Math.PI * fr * h * (0.7 + 0.6 * this.rnd()) + (this.rnd() - 0.5) * 0.02;
    vs.amp += (a.vortex - vs.amp) * Math.min(1, h * fr * 2) + (this.rnd() - 0.5) * a.vortex * Math.sqrt(h * Math.max(fr, 0.1)) * 0.8;
    let e1x = 1, e1y = 0, e1z = 0;
    if (Math.abs(ax) > 0.9) { e1x = 0; e1y = 1; }
    let d1 = e1x * ax + e1y * ay + e1z * az;
    e1x -= d1 * ax; e1y -= d1 * ay; e1z -= d1 * az;
    d1 = Math.hypot(e1x, e1y, e1z); e1x /= d1; e1y /= d1; e1z /= d1;
    const e2x = ay * e1z - az * e1y, e2y = az * e1x - ax * e1z, e2z = ax * e1y - ay * e1x;
    const cp = Math.cos(vs.psi), sp = Math.sin(vs.psi);
    const dpx = e1x * cp + e2x * sp, dpy = e1y * cp + e2y * sp, dpz = e1z * cp + e2z * sp;
    const vamp = vs.amp * open;
    // added air mass (apparent mass of the inflated canopy)
    const ma = a.addedMass * rho * Math.min(V, (2 / 3) * Math.PI * rs * rs * rs * 1.5) * open;
    for (let i = 0; i < nc; i++) this.madd[i] = (ma * this.area[i]) / At;
    // viewpoint for ram-air exposure: on the axis just below the mouth (skirt centroid)
    const dcf = Math.max(0, (Ox - x[cf]) * ax + (Oy - x[cf + 1]) * ay + (Oz - x[cf + 2]) * az);
    const off = Math.min(0.3 * Rn, 0.9 * dcf + 1e-3);
    const Pv = [Ox - ax * off, Oy - ay * off, Oz - az * off];
    // second viewpoint inside the canopy (between mouth and centroid) reaches pleats and folds
    const Pc = [Cx - ax * 0.1 * Rn, Cy - ay * 0.1 * Rn, Cz - az * 0.1 * Rn];
    if (!this.exposure || this.sub % 6 === 0) {
      const ntr = nt;
      if (!this.exposure) { this.exposure = new Float32Array(ntr); this.exposure2 = new Float32Array(ntr); }
      this.updateExposure(Pv, [ax, ay, az], this.exposure);
      this.updateExposure(Pc, [ax, ay, az], this.exposure2);
    }
    const ex2 = this.exposure2;
    const hr = 0.5 * rho, cn = a.cn, cs = a.cpWake, cfr = a.cf, ingress = a.foldIngress ?? 0.35;
    const gapF = c.solver.selfCollision ? this.gapFace : null;
    let Fx = 0, Fy = 0, Fz = 0;
    const third = 1 / 3;
    for (let k = 0; k < nt; k++) {
      const a0 = tris[3 * k], a1 = tris[3 * k + 1], a2 = tris[3 * k + 2];
      const i0 = 3 * a0, i1 = 3 * a1, i2 = 3 * a2;
      const ux = x[i1] - x[i0], uy = x[i1 + 1] - x[i0 + 1], uz = x[i1 + 2] - x[i0 + 2];
      const vx = x[i2] - x[i0], vy = x[i2 + 1] - x[i0 + 1], vz = x[i2 + 2] - x[i0 + 2];
      let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      const n2 = Math.hypot(nx, ny, nz);
      if (n2 < 1e-14) continue;
      const A = 0.5 * n2;
      nx /= n2; ny /= n2; nz /= n2;
      const tvx = (v[i0] + v[i1] + v[i2]) * third, tvy = (v[i0 + 1] + v[i1 + 1] + v[i2 + 1]) * third, tvz = (v[i0 + 2] + v[i1 + 2] + v[i2 + 2]) * third;
      const wx = (wind[i0] + wind[i1] + wind[i2]) * third, wy = (wind[i0 + 1] + wind[i1 + 1] + wind[i2 + 1]) * third, wz = (wind[i0 + 2] + wind[i1 + 2] + wind[i2 + 2]) * third;
      const rx = tvx - wx, ry = tvy - wy, rz = tvz - wz;
      const vr = Math.hypot(rx, ry, rz);
      const vn = rx * nx + ry * ny + rz * nz;
      // ---- two-face pressure model. n_out = sgn·n points out of the cavity.
      // Each face sees the air moving relative to the panel: a face the air runs into gets
      // stagnation-type pressure Cn·½ρ|w||w·n| (linear in sin α, flat-plate-like at high α);
      // a face the air leaves is in separated flow and gets base suction. The cavity face also
      // carries the ram-air cavity pressure Pin. Outer leeward faces of an open canopy sit in its
      // wake (Cp_wake·q∞). This gives the restoring force when the canopy tilts into the wind.
      const wn = -(rx * nx + ry * ny + rz * nz) * sgn; // air velocity along n_out (>0: air hits the inner face)
      const qloc = hr * vr * Math.abs(wn);
      let pIn, pOut;
      if (wn > 0) { pIn = cn * qloc; pOut = -cs * qloc; }
      else { pIn = -cs * qloc; pOut = cn * qloc; }
      if (wn > 0 && open > 0) pOut = -Math.max(cs * qloc, wakeQ); // outer face inside the wake
      // breathing / flutter relative to the canopy mean motion (air inside moves with the canopy)
      const bx = tvx - Vx, by = tvy - Vy, bz = tvz - Vz;
      const bn = (bx * nx + by * ny + bz * nz) * sgn;
      const Pb = hr * cn * Math.hypot(bx, by, bz) * bn;
      let mod = 0;
      if (vamp > 0) {
        const cx = (x[i0] + x[i1] + x[i2]) * third - Cx, cy = (x[i0 + 1] + x[i1 + 1] + x[i2 + 1]) * third - Cy, cz = (x[i0 + 2] + x[i1 + 2] + x[i2 + 2]) * third - Cz;
        mod = clamp((vamp * (cx * dpx + cy * dpy + cz * dpz)) / (rs + 1e-3), -0.8, 0.8);
      }
      // Ram (cavity) pressure reaches only surfaces the inflow can see: a depth buffer rendered
      // from the line confluence decides exposure (inner walls of an open canopy, the bottom layer
      // of a folded stack, the inside of a streaming sock). The exposed face is pushed away from
      // the confluence — film is two-sided, so inverted / folded-over panels behave the same.
      const exA = this.exposure[k], exB = ex2[k];
      const ex = Math.max(exA, exB);
      let pCav = 0;
      if (Pin > 0 && ingress > 0 && gapF) {
        // gap pressure: air that seeps into a fold pressurises the gap between adjacent layers,
        // so a face with another layer close in front of it is pushed away from that layer
        // (outer layers of a stack go outward, middle layers feel it on both sides and cancel)
        const gf = gapF[k];
        if (gf) pCav += Pin * ingress * (1 - ex) * (((gf & 2) ? 1 : 0) - ((gf & 1) ? 1 : 0)) * (1 + mod);
      }
      if (ex > 0 && Pin > 0) {
        const VP = exA >= exB ? Pv : Pc;
        const lx = VP[0] - (x[i0] + x[i1] + x[i2]) * third, ly = VP[1] - (x[i0 + 1] + x[i1 + 1] + x[i2 + 1]) * third, lz = VP[2] - (x[i0 + 2] + x[i1 + 2] + x[i2 + 2]) * third;
        const look = (nx * lx + ny * ly + nz * lz) / (Math.hypot(lx, ly, lz) + 1e-9);
        const sv = look >= 0 ? 1 : -1; // +n faces the viewpoint when sv = 1
        // the face that sees the viewpoint must also face the canopy axis / mouth side, otherwise it
        // is the outside of a folded stack lying in the external flow
        const gx = (x[i0] + x[i1] + x[i2]) * third - Cx, gy = (x[i0 + 1] + x[i1 + 1] + x[i2 + 1]) * third - Cy, gz = (x[i0 + 2] + x[i1 + 2] + x[i2 + 2]) * third - Cz;
        const ga = gx * ax + gy * ay + gz * az;
        let qx = -(gx - ga * ax), qy = -(gy - ga * ay), qz = -(gz - ga * az);
        const ql = Math.hypot(qx, qy, qz);
        const wq = ql > 0.1 * rs + 1e-4 ? 1 / ql : 0;
        qx = qx * wq - 0.6 * ax; qy = qy * wq - 0.6 * ay; qz = qz * wq - 0.6 * az;
        const toAxis = (sv * (nx * qx + ny * qy + nz * qz)) / Math.hypot(qx, qy, qz);
        pCav += -sv * Pin * ex * smoothstep(0.0, 0.25, Math.abs(look)) * smoothstep(-0.15, 0.2, toAxis) * (1 + mod);
      }
      const inner = (1 - open) * pIn - open * Pb;
      let dP = (inner - pOut) * sgn + pCav; // along +n
      // through-flow (Darcy permeability) bleeds off part of the pressure difference
      dP /= 1 + hr * (cn + cs) * vr * Kp;
      const Pn = dP;
      this.triN[k] = dP * sgn;
      let fx = Pn * A * nx, fy = Pn * A * ny, fz = Pn * A * nz;
      const cl = hr * (cn + cs) * vr;
      // skin friction (both faces)
      const tx = rx - vn * nx, ty = ry - vn * ny, tz = rz - vn * nz;
      const vt = Math.hypot(tx, ty, tz);
      const cf2 = hr * cfr * 2 * A * vt;
      fx -= cf2 * tx; fy -= cf2 * ty; fz -= cf2 * tz;
      fx *= third; fy *= third; fz *= third;
      f[i0] += fx; f[i0 + 1] += fy; f[i0 + 2] += fz;
      f[i1] += fx; f[i1 + 1] += fy; f[i1 + 2] += fz;
      f[i2] += fx; f[i2 + 1] += fy; f[i2 + 2] += fz;
      Fx += 3 * fx; Fy += 3 * fy; Fz += 3 * fz;
      const dd = (cl * A + cf2) * third;
      D[a0] += dd; D[a1] += dd; D[a2] += dd;
    }
    const st = this.fs_;
    st.aero[0] += Fx; st.aero[1] += Fy; st.aero[2] += Fz; st.aeroN++;
    this.canopyState = { C: [Cx, Cy, Cz], V: [Vx, Vy, Vz], W: [Wx, Wy, Wz], axis: [ax, ay, az], rs, open, Pcav: Pin, Pwake: wakeQ, vol: V, tau, uax, ur, sgn, ma };
  }

  // Visibility of each canopy triangle from the confluence point (azimuthal-equidistant depth
  // buffer around the canopy axis). exposure[t] ∈ [0,1] = share of its pixels it is nearest in.
  updateExposure(Pv, a, ex) {
    const x = this.x, tris = this.mesh.tris, nt = tris.length / 3, nc = this.nc;
    const pu = this._pu || (this._pu = new Float64Array(nc)), pv = this._pv || (this._pv = new Float64Array(nc)), pd = this._pd || (this._pd = new Float64Array(nc));
    let e1 = Math.abs(a[1]) < 0.9 ? [a[2], 0, -a[0]] : [0, -a[2], a[1]];
    const l1 = Math.hypot(...e1); e1 = [e1[0] / l1, e1[1] / l1, e1[2] / l1];
    const e2 = [a[1] * e1[2] - a[2] * e1[1], a[2] * e1[0] - a[0] * e1[2], a[0] * e1[1] - a[1] * e1[0]];
    let tmax = 0;
    for (let i = 0; i < nc; i++) {
      const dx = x[3 * i] - Pv[0], dy = x[3 * i + 1] - Pv[1], dz = x[3 * i + 2] - Pv[2];
      const d = Math.hypot(dx, dy, dz) + 1e-9;
      const ca = (dx * a[0] + dy * a[1] + dz * a[2]) / d;
      const th = Math.acos(clamp(ca, -1, 1));
      const u = dx * e1[0] + dy * e1[1] + dz * e1[2], v = dx * e2[0] + dy * e2[1] + dz * e2[2];
      const r = Math.hypot(u, v) + 1e-12;
      pu[i] = (th * u) / r; pv[i] = (th * v) / r; pd[i] = d;
      if (th > tmax) tmax = th;
      if (th > 2.7) pd[i] = -1; // too close to the antipodal seam of the projection
    }
    const G = 80, span = Math.max(tmax, 1e-3) * 1.02, cs = (2 * span) / G;
    const zb = this._zb || (this._zb = new Float64Array(G * G));
    zb.fill(Infinity);
    const tol = Math.max(0.6 * this.cfg.solver.collisionFrac * this.mesh.spacing, 5e-4);
    for (let pass = 0; pass < 2; pass++) {
      for (let t = 0; t < nt; t++) {
        const A = tris[3 * t], B = tris[3 * t + 1], C = tris[3 * t + 2];
        if (pd[A] < 0 || pd[B] < 0 || pd[C] < 0) { if (pass === 1) ex[t] = 0; continue; }
        const depth = (pd[A] + pd[B] + pd[C]) / 3;
        const axp = (pu[A] + span) / cs, ayp = (pv[A] + span) / cs, bxp = (pu[B] + span) / cs, byp = (pv[B] + span) / cs, cxp = (pu[C] + span) / cs, cyp = (pv[C] + span) / cs;
        const minx = Math.max(0, Math.floor(Math.min(axp, bxp, cxp))), maxx = Math.min(G - 1, Math.floor(Math.max(axp, bxp, cxp)));
        const miny = Math.max(0, Math.floor(Math.min(ayp, byp, cyp))), maxy = Math.min(G - 1, Math.floor(Math.max(ayp, byp, cyp)));
        const den = (byp - cyp) * (axp - cxp) + (cxp - bxp) * (ayp - cyp);
        if ((maxx - minx) * (maxy - miny) > G * G * 0.05) { if (pass === 1) ex[t] = 0; continue; } // wraps the seam
        let cov = 0, win = 0;
        const deg = Math.abs(den) < 1e-9;
        for (let gy = miny; gy <= maxy; gy++) for (let gx = minx; gx <= maxx; gx++) {
          if (!deg) {
            const px = gx + 0.5, py = gy + 0.5;
            const l1 = ((byp - cyp) * (px - cxp) + (cxp - bxp) * (py - cyp)) / den;
            const l2 = ((cyp - ayp) * (px - cxp) + (axp - cxp) * (py - cyp)) / den;
            if (l1 < -0.15 || l2 < -0.15 || l1 + l2 > 1.15) continue;
          }
          const id = gy * G + gx;
          if (pass === 0) { if (depth < zb[id]) zb[id] = depth; }
          else { cov++; if (depth <= zb[id] + tol) win++; }
        }
        if (pass === 1) ex[t] = cov ? Math.min(1, (1.4 * win) / cov) : 1;
      }
    }
  }

  lineAero() {
    const lm = this.cfg.lines.material, rho = this.atm.rho, x = this.x, v = this.v, f = this.f, D = this.D, wind = this.wind;
    const d = lm.diameter, cd = lm.cd, ns = this.sI.length;
    let Fx = 0, Fy = 0, Fz = 0;
    for (let k = 0; k < ns; k++) {
      if (!this.sAlive[k]) continue;
      const i = 3 * this.sI[k], j = 3 * this.sJ[k];
      let tx = x[j] - x[i], ty = x[j + 1] - x[i + 1], tz = x[j + 2] - x[i + 2];
      const L = Math.hypot(tx, ty, tz);
      if (L < 1e-9) continue;
      tx /= L; ty /= L; tz /= L;
      const rx = 0.5 * (v[i] + v[j] - wind[i] - wind[j]), ry = 0.5 * (v[i + 1] + v[j + 1] - wind[i + 1] - wind[j + 1]), rz = 0.5 * (v[i + 2] + v[j + 2] - wind[i + 2] - wind[j + 2]);
      const va = rx * tx + ry * ty + rz * tz;
      const nx = rx - va * tx, ny = ry - va * ty, nz = rz - va * tz;
      const vn = Math.hypot(nx, ny, nz);
      const dw = this.sLine[k] < 0 ? 2 * d : d;
      const kn = 0.5 * rho * cd * dw * L * vn, ka = 0.5 * rho * 0.02 * Math.PI * dw * L * Math.abs(va);
      const fx = -(kn * nx + ka * va * tx) * 0.5, fy = -(kn * ny + ka * va * ty) * 0.5, fz = -(kn * nz + ka * va * tz) * 0.5;
      f[i] += fx; f[i + 1] += fy; f[i + 2] += fz; f[j] += fx; f[j + 1] += fy; f[j + 2] += fz;
      D[this.sI[k]] += kn * 0.5; D[this.sJ[k]] += kn * 0.5;
      Fx += 2 * fx; Fy += 2 * fy; Fz += 2 * fz;
    }
    const st = this.fs_;
    st.lineAero[0] += Fx; st.lineAero[1] += Fy; st.lineAero[2] += Fz;
  }

  // ---------------------------------------------------------------- payload
  integrateBall(h) {
    const b = this.ball, c = this.cfg, rho = this.atm.rho, g = this.atm.g;
    b.p[0] = b.x[0]; b.p[1] = b.x[1]; b.p[2] = b.x[2];
    b.qp[0] = b.q[0]; b.qp[1] = b.q[1]; b.qp[2] = b.q[2]; b.qp[3] = b.q[3];
    b.vnPre = b.v[1];
    b.wPre = [b.v[0], b.v[1], b.v[2]];
    if (b.fixed) { b.v[0] = b.v[1] = b.v[2] = 0; b.w[0] = b.w[1] = b.w[2] = 0; return; }
    const Vb = (4 / 3) * Math.PI * b.R ** 3;
    let fx = 0, fy = 0, fz = 0, Dd = 0;
    if (this.opts.gravity) fy += -b.m * g + rho * Vb * g;
    if (this.opts.aero) {
      const W = this.ballWind || [0, 0, 0];
      const rx = b.v[0] - W[0], ry = b.v[1] - W[1], rz = b.v[2] - W[2];
      const vr = Math.hypot(rx, ry, rz);
      const Aref = Math.PI * b.R * b.R;
      if (vr > 1e-6) {
        const Re = (rho * vr * 2 * b.R) / this.atm.mu;
        const Cd = c.payload.cdModel === 're' ? sphereCd(Re) : c.payload.cdFixed;
        const k = 0.5 * rho * Cd * Aref * vr;
        fx -= k * rx; fy -= k * ry; fz -= k * rz; Dd = k;
        this.ballRe = Re; this.ballCd = Cd;
        // Magnus lift ∝ ω × v_rel
        const wm = Math.hypot(b.w[0], b.w[1], b.w[2]);
        if (wm > 1e-3) {
          const S = (b.R * wm) / vr, CL = S / (2 * S + 1);
          const cx = b.w[1] * rz - b.w[2] * ry, cy = b.w[2] * rx - b.w[0] * rz, cz = b.w[0] * ry - b.w[1] * rx;
          const cm = Math.hypot(cx, cy, cz);
          if (cm > 1e-12) { const s = (0.5 * rho * CL * Aref * vr * vr) / cm; fx += s * cx; fy += s * cy; fz += s * cz; }
        }
      }
      // aerodynamic spin damping torque (rotating sphere, turbulent regime)
      const wm = Math.hypot(b.w[0], b.w[1], b.w[2]);
      const tq = 0.5 * rho * 0.0103 * b.R ** 5 * wm * 2 * Math.PI;
      const dw = Math.min(1, (tq * h) / b.I);
      b.w[0] *= 1 - dw; b.w[1] *= 1 - dw; b.w[2] *= 1 - dw;
    }
    // electrostatic force on ball (computed in electrostatics())
    if (this.ballFs) { fx += this.ballFs[0]; fy += this.ballFs[1]; fz += this.ballFs[2]; }
    const s = h / (b.m + h * Dd);
    b.v[0] += s * fx; b.v[1] += s * fy; b.v[2] += s * fz;
    b.x[0] += h * b.v[0]; b.x[1] += h * b.v[1]; b.x[2] += h * b.v[2];
    // orientation
    quatIntegrate(b.q, b.w, h);
    this.fs_.ballAero = [fx, fy + b.m * g - rho * Vb * g, fz];
  }

  ballAttachPoint() {
    const b = this.ball, r = quatRotate(b.q, b.att);
    return [b.x[0] + r[0], b.x[1] + r[1], b.x[2] + r[2], r];
  }

  solveAttach() {
    const b = this.ball, i = this.attachP, x = this.x, wi = this.pin[i] ? 0 : this.w[i];
    const [px, py, pz, r] = this.ballAttachPoint();
    let dx = x[3 * i] - px, dy = x[3 * i + 1] - py, dz = x[3 * i + 2] - pz;
    const C = Math.hypot(dx, dy, dz);
    if (C < 1e-12) return;
    dx /= C; dy /= C; dz /= C;
    let wb = 0;
    if (!b.fixed) {
      const rnx = r[1] * dz - r[2] * dy, rny = r[2] * dx - r[0] * dz, rnz = r[0] * dy - r[1] * dx;
      wb = 1 / b.m + (rnx * rnx + rny * rny + rnz * rnz) / b.I;
    }
    if (wi + wb === 0) return;
    const lam = C / (wi + wb);
    x[3 * i] -= wi * lam * dx; x[3 * i + 1] -= wi * lam * dy; x[3 * i + 2] -= wi * lam * dz;
    this.attachLam += lam;
    if (!b.fixed) {
      const Px = lam * dx, Py = lam * dy, Pz = lam * dz;
      b.x[0] += Px / b.m; b.x[1] += Py / b.m; b.x[2] += Pz / b.m;
      const tx = (r[1] * Pz - r[2] * Py) / b.I, ty = (r[2] * Px - r[0] * Pz) / b.I, tz = (r[0] * Py - r[1] * Px) / b.I;
      quatAddRot(b.q, tx, ty, tz);
    }
  }

  ballVelocities(h) {
    const b = this.ball;
    if (b.fixed) return;
    const ih = 1 / h;
    b.v[0] = (b.x[0] - b.p[0]) * ih; b.v[1] = (b.x[1] - b.p[1]) * ih; b.v[2] = (b.x[2] - b.p[2]) * ih;
    // angular velocity from quaternion change
    const qp = b.qp, q = b.q;
    // dq = q * conj(qp)
    const cx = -qp[0], cy = -qp[1], cz = -qp[2], cw = qp[3];
    let dx = q[3] * cx + q[0] * cw + q[1] * cz - q[2] * cy;
    let dy = q[3] * cy - q[0] * cz + q[1] * cw + q[2] * cx;
    let dz = q[3] * cz + q[0] * cy - q[1] * cx + q[2] * cw;
    const dw = q[3] * cw - q[0] * cx - q[1] * cy - q[2] * cz;
    const s = dw < 0 ? -2 * ih : 2 * ih;
    b.w[0] = dx * s; b.w[1] = dy * s; b.w[2] = dz * s;
    // ground contact: restitution + rolling friction
    const gnd = this.atm.ground;
    if (this.cfg.solver.groundEnabled && b.x[1] - b.R <= 1e-4) {
      const pl = this.cfg.payload;
      const vnPre = b.vnPre;
      if (!this.landed && vnPre < -0.05 && this.t > 0.05) {
        this.landed = true; this.landT = this.t; this.landV = Math.abs(vnPre);
        this.landPos = [b.x[0], b.x[2]];
        this.events.push({ t: this.t, msg: `Touchdown at ${Math.abs(vnPre).toFixed(2)} m/s` });
      }
      let dvn = 0;
      const e = Math.sqrt(pl.restitution * gnd.restitution);
      if (vnPre < -0.15) { const tgt = -e * vnPre; dvn = tgt - b.v[1]; b.v[1] = tgt; }
      else if (b.v[1] < 0) { dvn = -b.v[1]; b.v[1] = 0; }
      // contact point velocity: v + ω × (−R ŷ)
      const R = b.R;
      const vcx = b.v[0] + b.w[1] * 0 - b.w[2] * -R, vcz = b.v[2] + b.w[0] * -R - b.w[1] * 0;
      const vct = Math.hypot(vcx, vcz);
      if (vct > 1e-9) {
        const k = b.I / (b.m * R * R);
        let J = (b.m * vct) / (1 + 1 / k); // impulse to reach rolling
        const mu = Math.sqrt(pl.friction * gnd.friction);
        const Jmax = mu * b.m * (Math.abs(dvn) + this.atm.g * h);
        if (J > Jmax) J = Jmax;
        const jx = (-J * vcx) / vct, jz = (-J * vcz) / vct;
        b.v[0] += jx / b.m; b.v[2] += jz / b.m;
        // torque r × J with r = (0,−R,0)
        b.w[0] += (-R * jz) / b.I; b.w[2] += (R * jx) / b.I;
      }
      // rolling resistance
      const rr = Math.exp(-h * 1.5);
      b.w[0] *= rr; b.w[1] *= rr; b.w[2] *= rr;
      b.contact = true;
    } else b.contact = false;
  }

  // ---------------------------------------------------------------- constraints
  solveStretch(h) {
    const x = this.x, w = this.w, pin = this.pin, A = this.eA, B = this.eB, L = this.eL, Cc = this.eC, ne = A.length;
    const ih2 = 1 / (h * h);
    for (let k = 0; k < ne; k++) {
      const a = A[k], b = B[k];
      const wa = pin[a] ? 0 : w[a], wb = pin[b] ? 0 : w[b];
      const W = wa + wb;
      if (W === 0) continue;
      const ia = 3 * a, ib = 3 * b;
      let dx = x[ib] - x[ia], dy = x[ib + 1] - x[ia + 1], dz = x[ib + 2] - x[ia + 2];
      const d = Math.hypot(dx, dy, dz);
      if (d < 1e-12) continue;
      const C = d - L[k];
      const at = Cc[k] * ih2;
      const dl = (-C - at * this.lam[k]) / (W + at);
      this.lam[k] += dl;
      this.eF[k] = -this.lam[k] * ih2; // constraint force (small-steps XPBD): + = tension
      const s = dl / d;
      dx *= s; dy *= s; dz *= s;
      x[ia] -= wa * dx; x[ia + 1] -= wa * dy; x[ia + 2] -= wa * dz;
      x[ib] += wb * dx; x[ib + 1] += wb * dy; x[ib + 2] += wb * dz;
    }
  }

  solveBend(h) {
    const x = this.x, w = this.w, pin = this.pin, I = this.bI, K = this.bK, nb = this.bC.length;
    const ih2 = 1 / (h * h);
    for (let k = 0; k < nb; k++) {
      const at = this.bC[k] * ih2;
      if (at > 1e9) continue;
      let sx = 0, sy = 0, sz = 0, den = 0;
      for (let j = 0; j < 4; j++) {
        const i = I[4 * k + j], kk = K[4 * k + j];
        sx += kk * x[3 * i]; sy += kk * x[3 * i + 1]; sz += kk * x[3 * i + 2];
        den += (pin[i] ? 0 : w[i]) * kk * kk;
      }
      const C = Math.hypot(sx, sy, sz);
      if (C < 1e-12 || den === 0) continue;
      const dl = -C / (den + at);
      sx /= C; sy /= C; sz /= C;
      for (let j = 0; j < 4; j++) {
        const i = I[4 * k + j];
        if (pin[i]) continue;
        const s = w[i] * K[4 * k + j] * dl;
        x[3 * i] += s * sx; x[3 * i + 1] += s * sy; x[3 * i + 2] += s * sz;
      }
    }
  }

  solveLines(h, last) {
    const x = this.x, w = this.w, pin = this.pin, ns = this.sI.length;
    const ih2 = 1 / (h * h);
    const brk = this.cfg.lines.breakable, bf = this.cfg.lines.material.breakForce;
    const lam = this.sT;
    for (let k = 0; k < ns; k++) {
      if (!this.sAlive[k]) continue;
      const a = this.sI[k], b = this.sJ[k];
      const wa = pin[a] ? 0 : w[a], wb = pin[b] ? 0 : w[b];
      const W = wa + wb;
      if (W === 0) continue;
      const ia = 3 * a, ib = 3 * b;
      let dx = x[ib] - x[ia], dy = x[ib + 1] - x[ia + 1], dz = x[ib + 2] - x[ia + 2];
      const d = Math.hypot(dx, dy, dz);
      const C = d - this.sL[k];
      if (C <= 0) { lam[k] = 0; continue; } // slack: strings can't push
      const at = this.sC[k] * ih2;
      const dl = (-C - at * lam[k]) / (W + at);
      lam[k] += dl;
      const s = dl / d;
      dx *= s; dy *= s; dz *= s;
      x[ia] -= wa * dx; x[ia + 1] -= wa * dy; x[ia + 2] -= wa * dz;
      x[ib] += wb * dx; x[ib + 1] += wb * dy; x[ib + 2] += wb * dz;
      if (last) {
        const T = -lam[k] * ih2;
        if (T > this.fs_.maxLineT) this.fs_.maxLineT = T;
        const lim = this.sLine[k] < 0 ? 2 * bf : bf;
        if (brk && T > lim && this.t > 0) {
          this.sAlive[k] = 0;
          this.events.push({ t: this.t, msg: `${this.sLine[k] < 0 ? 'Riser' : 'Line ' + (this.sLine[k] + 1)} snapped at ${T.toFixed(1)} N` });
        }
      }
    }
  }

  solveContacts(h) {
    const c = this.cfg, x = this.x, p = this.p, w = this.w, pin = this.pin, N = this.N, nc = this.nc;
    const mat = c.canopy.material, gnd = this.atm.ground, b = this.ball;
    const thick = 0.0015;
    // ground
    if (c.solver.groundEnabled) {
      const mu = Math.sqrt(mat.friction * gnd.friction);
      for (let i = 0; i < N; i++) {
        const j = 3 * i;
        if (x[j + 1] >= thick || pin[i]) continue;
        const pen = thick - x[j + 1];
        x[j + 1] = thick;
        const dx = x[j] - p[j], dz = x[j + 2] - p[j + 2];
        const dt = Math.hypot(dx, dz);
        if (dt < mu * pen * 1.2) { x[j] = p[j]; x[j + 2] = p[j + 2]; }
        else { const s = Math.min(1, (mu * pen) / dt); x[j] -= dx * s; x[j + 2] -= dz * s; }
        if (i < nc) { this.touchG[i] = 1; this.slipG[i] += dt; }
      }
      if (b.x[1] < b.R && !b.fixed) b.x[1] = b.R;
    }
    // ball vs particles
    if (this.opts.ballCollide) {
      const R = b.R + thick, wb = b.fixed ? 0 : 1 / b.m;
      const mu = Math.sqrt(mat.friction * this.cfg.payload.friction);
      for (let i = 0; i < N; i++) {
        if (i === this.attachP) continue;
        const j = 3 * i;
        let dx = x[j] - b.x[0], dy = x[j + 1] - b.x[1], dz = x[j + 2] - b.x[2];
        const d2 = dx * dx + dy * dy + dz * dz;
        if (d2 >= R * R) continue;
        const d = Math.sqrt(d2) || 1e-9;
        dx /= d; dy /= d; dz /= d;
        const pen = R - d;
        const wi = pin[i] ? 0 : w[i], W = wi + wb;
        if (W === 0) continue;
        const si = (wi / W) * pen, sb = (wb / W) * pen;
        x[j] += si * dx; x[j + 1] += si * dy; x[j + 2] += si * dz;
        b.x[0] -= sb * dx; b.x[1] -= sb * dy; b.x[2] -= sb * dz;
        // friction relative to ball surface
        let rx = x[j] - p[j] - (b.x[0] - b.p[0]), ry = x[j + 1] - p[j + 1] - (b.x[1] - b.p[1]), rz = x[j + 2] - p[j + 2] - (b.x[2] - b.p[2]);
        const rn = rx * dx + ry * dy + rz * dz;
        rx -= rn * dx; ry -= rn * dy; rz -= rn * dz;
        const rt = Math.hypot(rx, ry, rz);
        if (rt > 1e-12) {
          const s = rt < mu * pen ? 1 : (mu * pen) / rt;
          x[j] -= rx * s * (wi / W); x[j + 1] -= ry * s * (wi / W); x[j + 2] -= rz * s * (wi / W);
        }
        if (i < nc) { this.touchB[i] = 1; this.slipB[i] += rt; }
      }
    }
    // cloth self-collision
    if (c.solver.selfCollision && this.opts.selfCollide && this.t >= (this.collideAfter || 0)) this.selfCollide();
  }

  // Candidate pairs are gathered with a spatial hash at a padded radius every few substeps;
  // each substep then only resolves those pairs (Müller-style neighbour caching).
  buildPairs(r, restMin) {
    const nc = this.nc, x = this.x, rest = this.rest;
    const r2 = r * r, d02 = restMin * restMin;
    const inv = 1 / r, size = this.hashSize, start = this.cellStart, ent = this.cellEntries;
    start.fill(0);
    const hc = (xi, yi, zi) => Math.abs((xi * 92837111) ^ (yi * 689287499) ^ (zi * 283923481)) % size;
    const cellOf = this._cellOf || (this._cellOf = new Int32Array(nc));
    for (let i = 0; i < nc; i++) {
      const hh = hc(Math.floor(x[3 * i] * inv), Math.floor(x[3 * i + 1] * inv), Math.floor(x[3 * i + 2] * inv));
      cellOf[i] = hh; start[hh]++;
    }
    let s = 0;
    for (let i = 0; i < size; i++) { s += start[i]; start[i] = s; }
    start[size] = s;
    for (let i = 0; i < nc; i++) { start[cellOf[i]]--; ent[start[cellOf[i]]] = i; }
    let pairs = this.pairs || (this.pairs = new Int32Array(nc * 32));
    let np = 0;
    const seen = this._seen || (this._seen = new Int32Array(size).fill(-1));
    for (let i = 0; i < nc; i++) {
      const ix = 3 * i;
      const cx = Math.floor(x[ix] * inv), cy = Math.floor(x[ix + 1] * inv), cz = Math.floor(x[ix + 2] * inv);
      for (let ox = -1; ox <= 1; ox++) for (let oy = -1; oy <= 1; oy++) for (let oz = -1; oz <= 1; oz++) {
        const hh = hc(cx + ox, cy + oy, cz + oz);
        if (seen[hh] === i) continue; // hash collisions can map two cells to one bucket
        seen[hh] = i;
        for (let e = start[hh]; e < start[hh + 1]; e++) {
          const j = ent[e];
          if (j <= i) continue;
          const jx = 3 * j;
          const dx = x[jx] - x[ix], dy = x[jx + 1] - x[ix + 1], dz = x[jx + 2] - x[ix + 2];
          if (dx * dx + dy * dy + dz * dz >= r2) continue;
          const rx = rest[jx] - rest[ix], ry = rest[jx + 1] - rest[ix + 1], rz = rest[jx + 2] - rest[ix + 2];
          if (rx * rx + ry * ry + rz * rz < d02) continue; // neighbours in the rest state
          if (np + 2 > pairs.length) { const nw = new Int32Array(pairs.length * 2); nw.set(pairs); pairs = this.pairs = nw; }
          pairs[np++] = i; pairs[np++] = j;
        }
      }
    }
    for (let i = 0; i < size; i++) seen[i] = -1;
    this.nPairs = np >> 1;
  }

  // Cloth self-collision: every node against nearby triangles (point–triangle with thickness).
  // Candidate pairs are collected every few substeps with a spatial hash of triangle centroids,
  // remembering which side of the triangle the node was on, so layers cannot pass through each
  // other between nodes (vertex-only collision lets fine layers interlock and jam).
  // Spatial hash of triangle centroids (cell size cs).
  buildTriHash(cs) {
    const x = this.x, tris = this.mesh.tris, nt = tris.length / 3, inv = 1 / cs;
    const size = this.triHashSize || (this.triHashSize = 2 * nt + 1);
    const start = this.triStart || (this.triStart = new Int32Array(size + 1));
    const ent = this.triEnt || (this.triEnt = new Int32Array(nt));
    const cellOf = this.triCell || (this.triCell = new Int32Array(nt));
    const hc = (xi, yi, zi) => Math.abs((xi * 92837111) ^ (yi * 689287499) ^ (zi * 283923481)) % size;
    start.fill(0);
    for (let t = 0; t < nt; t++) {
      const a = 3 * tris[3 * t], b = 3 * tris[3 * t + 1], c = 3 * tris[3 * t + 2];
      const h = hc(Math.floor(((x[a] + x[b] + x[c]) / 3) * inv), Math.floor(((x[a + 1] + x[b + 1] + x[c + 1]) / 3) * inv), Math.floor(((x[a + 2] + x[b + 2] + x[c + 2]) / 3) * inv));
      cellOf[t] = h; start[h]++;
    }
    let s = 0;
    for (let i = 0; i < size; i++) { s += start[i]; start[i] = s; }
    start[size] = s;
    for (let t = 0; t < nt; t++) { start[cellOf[t]]--; ent[start[cellOf[t]]] = t; }
    return { size, start, ent, hc, inv };
  }

  // Candidate (node, triangle) pairs, gathered with the triangle hash every few substeps. The
  // gather radius is wide enough to hold every triangle that an edge of the node could pierce;
  // the contact solver then only resolves the pairs inside the contact reach (side ≠ 0).
  // Order: gather → untangle (may move nodes) → flag sides from the final geometry.
  buildTriPairs(th) {
    const nc = this.nc, x = this.x, rest = this.rest, tris = this.mesh.tris, nt = tris.length / 3;
    const sp = this.mesh.spacing;
    const cs = sp * 0.9 + 2 * th;
    const { size, start, ent, hc, inv } = this.buildTriHash(cs);
    let P = this.triPairs || (this.triPairs = new Int32Array(nc * 24));
    let np = 0;
    const seen = this._triSeen || (this._triSeen = new Int32Array(size).fill(-1));
    const rmin2 = (1.2 * sp) ** 2;
    // an edge of i (length ≈ sp) can only pierce triangles whose centroid is within
    // sp (far endpoint) + 0.6 sp (circumradius) of i; the hash's 3×3×3 cells cover ≥ cs ≈ 1.1 sp
    // from i, so the gather reach is capped there (a long edge in a sharply stretched spot is rare)
    const gather = Math.min(1.15 * sp, cs), gather2 = gather * gather;
    for (let i = 0; i < nc; i++) {
      const ix = 3 * i, px = x[ix], py = x[ix + 1], pz = x[ix + 2];
      const cx = Math.floor(px * inv), cy = Math.floor(py * inv), cz = Math.floor(pz * inv);
      for (let ox = -1; ox <= 1; ox++) for (let oy = -1; oy <= 1; oy++) for (let oz = -1; oz <= 1; oz++) {
        const h = hc(cx + ox, cy + oy, cz + oz);
        if (seen[h] === i) continue;
        seen[h] = i;
        for (let e = start[h]; e < start[h + 1]; e++) {
          const t = ent[e];
          const a = tris[3 * t], b = tris[3 * t + 1], c = tris[3 * t + 2];
          if (a === i || b === i || c === i) continue;
          const A = 3 * a, B = 3 * b, C = 3 * c;
          const gx = (x[A] + x[B] + x[C]) / 3 - px, gy = (x[A + 1] + x[B + 1] + x[C + 1]) / 3 - py, gz = (x[A + 2] + x[B + 2] + x[C + 2]) / 3 - pz;
          if (gx * gx + gy * gy + gz * gz > gather2) continue;
          // skip triangles that are near the node in the sewn rest state (same neighbourhood)
          let near = false;
          for (let j = 0; j < 3; j++) {
            const v = 3 * tris[3 * t + j];
            const dx = rest[v] - rest[ix], dy = rest[v + 1] - rest[ix + 1], dz = rest[v + 2] - rest[ix + 2];
            if (dx * dx + dy * dy + dz * dz < rmin2) { near = true; break; }
          }
          if (near) continue;
          if (np + 3 > P.length) { const nw = new Int32Array(P.length * 2); nw.set(P); P = this.triPairs = nw; }
          P[np++] = i; P[np++] = t; P[np++] = 0;
        }
      }
    }
    for (let i = 0; i < size; i++) seen[i] = -1;
    this.nTriPairs = np / 3;
    const moved = this.moved || (this.moved = new Uint8Array(nc));
    moved.fill(0);
    if (this.cfg.solver.untangle !== false) this.untangle(th);
    this.flagPairs(th);
  }

  // Edge–triangle intersections: the cloth has passed through itself. Point–triangle contacts
  // cannot undo that (every node near the crossing already sits at the correct distance from the
  // *wrong* side, so the contacts hold the tangle in place). Each crossing is retracted directly:
  // the endpoint of the piercing edge nearest to the pierced triangle is moved back through it
  // (the shortest way out of the crossing) and the triangle moves the other way, mass-weighted.
  // The move is applied to x and p alike, so it carries no velocity kick; the moved nodes get
  // their side flags rebuilt from geometry in flagPairs().
  untangle(th) {
    const nc = this.nc, x = this.x, p = this.p, rest = this.rest, tris = this.mesh.tris, w = this.w, pin = this.pin;
    const A = this.eA, B = this.eB, es = this.nodeEdgeStart, el = this.nodeEdges, moved = this.moved;
    const rmin2 = (1.2 * this.mesh.spacing) ** 2;
    let P = this.triPairs, np = this.nTriPairs;
    const np0 = np; // pairs appended below are contacts only, not new crossing candidates
    let n = 0;
    for (let k = 0; k < np0; k++) {
      const i = P[3 * k], t = P[3 * k + 1];
      const t0 = tris[3 * t], t1 = tris[3 * t + 1], t2 = tris[3 * t + 2];
      const P0 = 3 * t0, P1 = 3 * t1, P2 = 3 * t2;
      for (let q = es[i]; q < es[i + 1]; q++) {
        const e = el[q];
        const j = A[e] === i ? B[e] : A[e];
        if (j === t0 || j === t1 || j === t2) continue;
        // the far endpoint must not be a rest-state neighbour of the triangle either (crease, not crossing)
        const jx = 3 * j;
        let near = false;
        for (let m = 0; m < 3; m++) {
          const v = 3 * tris[3 * t + m];
          const dx = rest[v] - rest[jx], dy = rest[v + 1] - rest[jx + 1], dz = rest[v + 2] - rest[jx + 2];
          if (dx * dx + dy * dy + dz * dz < rmin2) { near = true; break; }
        }
        if (near) continue;
        const ia = 3 * i, ib = jx;
        const ux = x[P1] - x[P0], uy = x[P1 + 1] - x[P0 + 1], uz = x[P1 + 2] - x[P0 + 2];
        const vx = x[P2] - x[P0], vy = x[P2 + 1] - x[P0 + 1], vz = x[P2 + 2] - x[P0 + 2];
        let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
        const nl = Math.hypot(nx, ny, nz);
        if (nl < 1e-14) continue;
        nx /= nl; ny /= nl; nz /= nl;
        const da = (x[ia] - x[P0]) * nx + (x[ia + 1] - x[P0 + 1]) * ny + (x[ia + 2] - x[P0 + 2]) * nz;
        const db = (x[ib] - x[P0]) * nx + (x[ib + 1] - x[P0 + 1]) * ny + (x[ib + 2] - x[P0 + 2]) * nz;
        if (da * db >= 0) continue;
        const s = da / (da - db);
        const qx = x[ia] + s * (x[ib] - x[ia]) - x[P0], qy = x[ia + 1] + s * (x[ib + 1] - x[ia + 1]) - x[P0 + 1], qz = x[ia + 2] + s * (x[ib + 2] - x[ia + 2]) - x[P0 + 2];
        const d00 = ux * ux + uy * uy + uz * uz, d01 = ux * vx + uy * vy + uz * vz, d11 = vx * vx + vy * vy + vz * vz;
        const d20 = qx * ux + qy * uy + qz * uz, d21 = qx * vx + qy * vy + qz * vz;
        const den = d00 * d11 - d01 * d01;
        if (den < 1e-20) continue;
        const bv = (d11 * d20 - d01 * d21) / den, bw = (d00 * d21 - d01 * d20) / den, bu = 1 - bv - bw;
        if (bu < 0 || bv < 0 || bw < 0) continue;
        // retract the shallower endpoint through the triangle, to one thickness on the far side
        const shallowI = Math.abs(da) <= Math.abs(db);
        const mv = shallowI ? i : j, di = shallowI ? da : db;
        if (pin[mv]) continue;
        const delta = (di < 0 ? th : -th) - di;
        const wi = w[mv], w0 = pin[t0] ? 0 : w[t0], w1 = pin[t1] ? 0 : w[t1], w2 = pin[t2] ? 0 : w[t2];
        const W = wi + w0 * bu * bu + w1 * bv * bv + w2 * bw * bw;
        if (W === 0) continue;
        const kk = delta / W;
        const ii = 3 * mv;
        let m = wi * kk;
        x[ii] += m * nx; x[ii + 1] += m * ny; x[ii + 2] += m * nz; p[ii] += m * nx; p[ii + 1] += m * ny; p[ii + 2] += m * nz;
        m = -w0 * bu * kk; x[P0] += m * nx; x[P0 + 1] += m * ny; x[P0 + 2] += m * nz; p[P0] += m * nx; p[P0 + 1] += m * ny; p[P0 + 2] += m * nz;
        m = -w1 * bv * kk; x[P1] += m * nx; x[P1 + 1] += m * ny; x[P1 + 2] += m * nz; p[P1] += m * nx; p[P1 + 1] += m * ny; p[P1 + 2] += m * nz;
        m = -w2 * bw * kk; x[P2] += m * nx; x[P2 + 1] += m * ny; x[P2 + 2] += m * nz; p[P2] += m * nx; p[P2 + 1] += m * ny; p[P2 + 2] += m * nz;
        moved[mv] = 1; moved[t0] = 1; moved[t1] = 1; moved[t2] = 1;
        if (!shallowI) {
          // the far endpoint was moved: make sure it has a contact pair with this triangle until the next gather
          if (3 * np + 3 > P.length) { const nw = new Int32Array(P.length * 2); nw.set(P); P = this.triPairs = nw; }
          P[3 * np] = j; P[3 * np + 1] = t; P[3 * np + 2] = 0; np++;
        }
        n++;
      }
    }
    this.nTriPairs = np;
    this.nCrossings = n;
    if (n > this.fs_.crossings) this.fs_.crossings = n;
    return n;
  }

  // Side flags for the gathered pairs. A node keeps the side it was on while it stays within the
  // thickness of a triangle (no tunnelling flips between gathers); deeper ones, and nodes the
  // untangler moved, take the geometric side. Pairs outside the contact reach get side 0.
  flagPairs(th) {
    const x = this.x, tris = this.mesh.tris, nt = tris.length / 3, sp = this.mesh.spacing;
    const P = this.triPairs, np = this.nTriPairs, moved = this.moved;
    const reach2 = (sp * 0.75 + 2 * th) ** 2;
    const oldSide = this.sideMap || new Map(), newSide = new Map();
    const gapFace = this.gapFace && this.gapFace.length === nt ? this.gapFace.fill(0) : (this.gapFace = new Uint8Array(nt));
    const gapMax = 0.6 * sp;
    for (let k = 0; k < np; k++) {
      const i = P[3 * k], t = P[3 * k + 1];
      const ix = 3 * i, px = x[ix], py = x[ix + 1], pz = x[ix + 2];
      const A = 3 * tris[3 * t], B = 3 * tris[3 * t + 1], C = 3 * tris[3 * t + 2];
      const gx = (x[A] + x[B] + x[C]) / 3 - px, gy = (x[A + 1] + x[B + 1] + x[C + 1]) / 3 - py, gz = (x[A + 2] + x[B + 2] + x[C + 2]) / 3 - pz;
      if (gx * gx + gy * gy + gz * gz > reach2) { P[3 * k + 2] = 0; continue; }
      const ux = x[B] - x[A], uy = x[B + 1] - x[A + 1], uz = x[B + 2] - x[A + 2];
      const vx = x[C] - x[A], vy = x[C + 1] - x[A + 1], vz = x[C + 2] - x[A + 2];
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      const nl = Math.hypot(nx, ny, nz);
      if (nl < 1e-14) { P[3 * k + 2] = 0; continue; }
      const dn = ((px - x[A]) * nx + (py - x[A + 1]) * ny + (pz - x[A + 2]) * nz) / nl;
      const key = i * nt + t;
      let side = dn >= 0 ? 1 : -1;
      const prev = oldSide.get(key);
      if (prev !== undefined && Math.abs(dn) < th && !moved[i]) side = prev;
      newSide.set(key, side);
      P[3 * k + 2] = side;
      if (Math.abs(dn) < gapMax) gapFace[t] |= side > 0 ? 1 : 2; // bit1: a layer in front of +n, bit2: of −n
    }
    this.sideMap = newSide;
  }

  selfCollide() {
    const x = this.x, p = this.p, w = this.w, pin = this.pin, tris = this.mesh.tris;
    const th = this.cfg.solver.collisionFrac * this.mesh.spacing;
    if (this.sub % 4 === 0 || this.triPairs == null || this._pairTh !== th) { this.buildTriPairs(th); this._pairTh = th; }
    const P = this.triPairs, np = this.nTriPairs;
    const mu = this.cfg.canopy.material.friction;
    let contacts = 0;
    for (let k = 0; k < np; k++) {
      const i = P[3 * k], t = P[3 * k + 1], side = P[3 * k + 2];
      if (side === 0) continue; // outside the contact reach (gathered for the untangler only)
      const a = tris[3 * t], b = tris[3 * t + 1], c = tris[3 * t + 2];
      const I = 3 * i, A = 3 * a, B = 3 * b, C = 3 * c;
      const ux = x[B] - x[A], uy = x[B + 1] - x[A + 1], uz = x[B + 2] - x[A + 2];
      const vx = x[C] - x[A], vy = x[C + 1] - x[A + 1], vz = x[C + 2] - x[A + 2];
      let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      const nl = Math.hypot(nx, ny, nz);
      if (nl < 1e-14) continue;
      nx /= nl; ny /= nl; nz /= nl;
      const qx = x[I] - x[A], qy = x[I + 1] - x[A + 1], qz = x[I + 2] - x[A + 2];
      const d = (qx * nx + qy * ny + qz * nz) * side;
      if (d >= th) continue;
      if (d < -2 * th) continue; // too deep — treat as a genuine crossing we can't untangle
      // barycentric coordinates of the projection
      const d00 = ux * ux + uy * uy + uz * uz, d01 = ux * vx + uy * vy + uz * vz, d11 = vx * vx + vy * vy + vz * vz;
      const d20 = qx * ux + qy * uy + qz * uz, d21 = qx * vx + qy * vy + qz * vz;
      const den = d00 * d11 - d01 * d01;
      if (den < 1e-20) continue;
      const bv = (d11 * d20 - d01 * d21) / den, bw = (d00 * d21 - d01 * d20) / den, bu = 1 - bv - bw;
      const tol = -0.05;
      if (bu < tol || bv < tol || bw < tol) continue;
      const wi = pin[i] ? 0 : w[i], wa = pin[a] ? 0 : w[a], wb = pin[b] ? 0 : w[b], wc = pin[c] ? 0 : w[c];
      const W = wi + wa * bu * bu + wb * bv * bv + wc * bw * bw;
      if (W === 0) continue;
      const pen = th - d;
      const s = pen / W;
      const sx = nx * side * s, sy = ny * side * s, sz = nz * side * s;
      x[I] += wi * sx; x[I + 1] += wi * sy; x[I + 2] += wi * sz;
      x[A] -= wa * bu * sx; x[A + 1] -= wa * bu * sy; x[A + 2] -= wa * bu * sz;
      x[B] -= wb * bv * sx; x[B + 1] -= wb * bv * sy; x[B + 2] -= wb * bv * sz;
      x[C] -= wc * bw * sx; x[C + 1] -= wc * bw * sy; x[C + 2] -= wc * bw * sz;
      // Coulomb friction on relative tangential motion during this substep
      let tx = (x[I] - p[I]) - (bu * (x[A] - p[A]) + bv * (x[B] - p[B]) + bw * (x[C] - p[C]));
      let ty = (x[I + 1] - p[I + 1]) - (bu * (x[A + 1] - p[A + 1]) + bv * (x[B + 1] - p[B + 1]) + bw * (x[C + 1] - p[C + 1]));
      let tz = (x[I + 2] - p[I + 2]) - (bu * (x[A + 2] - p[A + 2]) + bv * (x[B + 2] - p[B + 2]) + bw * (x[C + 2] - p[C + 2]));
      const tn = tx * nx + ty * ny + tz * nz;
      tx -= tn * nx; ty -= tn * ny; tz -= tn * nz;
      const tl = Math.hypot(tx, ty, tz);
      if (tl > 1e-12) {
        const f = (tl < mu * pen ? 1 : (mu * pen) / tl) / W;
        x[I] -= wi * f * tx; x[I + 1] -= wi * f * ty; x[I + 2] -= wi * f * tz;
        x[A] += wa * bu * f * tx; x[A + 1] += wa * bu * f * ty; x[A + 2] += wa * bu * f * tz;
        x[B] += wb * bv * f * tx; x[B + 1] += wb * bv * f * ty; x[B + 2] += wb * bv * f * tz;
        x[C] += wc * bw * f * tx; x[C + 1] += wc * bw * f * ty; x[C + 2] += wc * bw * f * tz;
      }
      contacts++;
    }
    if (this.cfg.solver.edgeCollision) contacts += this.edgeCollide(th);
    this.fs_.selfContacts += contacts;
  }

  // Edge–edge contacts. Point–triangle tests alone let two edges slide through each other
  // (no vertex ever enters a triangle), which happens constantly when crumpled cloth flips over;
  // the point–triangle side flags then lock the crossing in and the canopy jams in a tangle.
  buildEdgePairs(th) {
    const x = this.x, rest = this.rest, A = this.eA, B = this.eB, ne = A.length, sp = this.mesh.spacing;
    const cs = 1.6 * sp + 2 * th, inv = 1 / cs;
    const size = this.edgeHashSize || (this.edgeHashSize = 2 * ne + 1);
    const start = this.edgeStart || (this.edgeStart = new Int32Array(size + 1));
    const ent = this.edgeEnt || (this.edgeEnt = new Int32Array(ne));
    const cellOf = this.edgeCell || (this.edgeCell = new Int32Array(ne));
    const hc = (xi, yi, zi) => Math.abs((xi * 92837111) ^ (yi * 689287499) ^ (zi * 283923481)) % size;
    const mid = (k, j) => (x[3 * A[k] + j] + x[3 * B[k] + j]) / 2;
    start.fill(0);
    for (let k = 0; k < ne; k++) { const h = hc(Math.floor(mid(k, 0) * inv), Math.floor(mid(k, 1) * inv), Math.floor(mid(k, 2) * inv)); cellOf[k] = h; start[h]++; }
    let acc = 0;
    for (let i = 0; i < size; i++) { acc += start[i]; start[i] = acc; }
    start[size] = acc;
    for (let k = 0; k < ne; k++) { start[cellOf[k]]--; ent[start[cellOf[k]]] = k; }
    let P = this.edgePairs || (this.edgePairs = new Int32Array(ne * 12));
    let np = 0;
    const seen = this._edgeSeen || (this._edgeSeen = new Int32Array(size).fill(-1));
    const rmin2 = (3 * sp) ** 2, reach = 2 * th + 0.25 * sp;
    if (!this.restMid) {
      this.restMid = new Float64Array(3 * ne);
      for (let k = 0; k < ne; k++) for (let j = 0; j < 3; j++) this.restMid[3 * k + j] = (rest[3 * A[k] + j] + rest[3 * B[k] + j]) / 2;
    }
    const rm = this.restMid, len = this.eL;
    const oldSide = this.edgeSideMap || new Map(), newSide = new Map();
    const cp = this._cp || (this._cp = [0, 0, 0, 0, 0, 0]);
    for (let e = 0; e < ne; e++) {
      const a = A[e], b = B[e];
      const cx = Math.floor(mid(e, 0) * inv), cy = Math.floor(mid(e, 1) * inv), cz = Math.floor(mid(e, 2) * inv);
      for (let ox = -1; ox <= 1; ox++) for (let oy = -1; oy <= 1; oy++) for (let oz = -1; oz <= 1; oz++) {
        const h = hc(cx + ox, cy + oy, cz + oz);
        if (seen[h] === e) continue;
        seen[h] = e;
        for (let q = start[h]; q < start[h + 1]; q++) {
          const f = ent[q];
          if (f <= e) continue;
          const c = A[f], d = B[f];
          if (c === a || c === b || d === a || d === b) continue;
          // skip edges within a few spacings in the sewn rest shape: that is ordinary bending of
          // one patch of cloth, not two layers meeting
          let dx = rm[3 * e] - rm[3 * f], dy = rm[3 * e + 1] - rm[3 * f + 1], dz = rm[3 * e + 2] - rm[3 * f + 2];
          if (dx * dx + dy * dy + dz * dz < rmin2) continue;
          dx = mid(e, 0) - mid(f, 0); dy = mid(e, 1) - mid(f, 1); dz = mid(e, 2) - mid(f, 2);
          const lim = 0.5 * (len[e] + len[f]) + reach;
          if (dx * dx + dy * dy + dz * dz > lim * lim) continue;
          if (!segClosest(x, a, b, c, d, cp)) continue;
          if (cp[5] > reach) continue;
          const sd = cp[4]; // signed separation along n = (d1 × d2)/|…|
          const key = e * ne + f;
          let side = sd >= 0 ? 1 : -1;
          const prev = oldSide.get(key);
          if (prev !== undefined && Math.abs(sd) < th) side = prev;
          newSide.set(key, side);
          if (np + 3 > P.length) { const nw = new Int32Array(P.length * 2); nw.set(P); P = this.edgePairs = nw; }
          P[np++] = e; P[np++] = f; P[np++] = side;
        }
      }
    }
    for (let i = 0; i < size; i++) seen[i] = -1;
    this.nEdgePairs = np / 3;
    this.edgeSideMap = newSide;
  }

  edgeCollide(th) {
    if (this.sub % 4 === 0 || this.edgePairs == null || this._ePairTh !== th) { this.buildEdgePairs(th); this._ePairTh = th; }
    const x = this.x, w = this.w, pin = this.pin, A = this.eA, B = this.eB, P = this.edgePairs, np = this.nEdgePairs;
    const cp = this._cp;
    let contacts = 0;
    for (let k = 0; k < np; k++) {
      const e = P[3 * k], f = P[3 * k + 1], side = P[3 * k + 2];
      const a = A[e], b = B[e], c = A[f], d = B[f];
      if (!segClosest(x, a, b, c, d, cp)) continue;
      const s = cp[0], t = cp[1], nx = cp[2], ny = cp[3], nz = cp[6];
      const dsep = cp[4] * side;
      if (dsep >= th || dsep < -2 * th) continue;
      const wa = pin[a] ? 0 : w[a], wb = pin[b] ? 0 : w[b], wc = pin[c] ? 0 : w[c], wd = pin[d] ? 0 : w[d];
      const W = wa * (1 - s) * (1 - s) + wb * s * s + wc * (1 - t) * (1 - t) + wd * t * t;
      if (W === 0) continue;
      const lam = (th - dsep) / W;
      const gx = nx * side * lam, gy = ny * side * lam, gz = nz * side * lam;
      let o = 3 * a, m = wa * (1 - s); x[o] += m * gx; x[o + 1] += m * gy; x[o + 2] += m * gz;
      o = 3 * b; m = wb * s; x[o] += m * gx; x[o + 1] += m * gy; x[o + 2] += m * gz;
      o = 3 * c; m = wc * (1 - t); x[o] -= m * gx; x[o + 1] -= m * gy; x[o + 2] -= m * gz;
      o = 3 * d; m = wd * t; x[o] -= m * gx; x[o + 1] -= m * gy; x[o + 2] -= m * gz;
      contacts++;
    }
    return contacts;
  }

  edgeDamping(h) {
    const kd = clamp(this.cfg.canopy.material.damping * h * 400, 0, 0.5);
    if (kd <= 0) return;
    const v = this.v, x = this.x, w = this.w, pin = this.pin, A = this.eA, B = this.eB, ne = A.length;
    for (let k = 0; k < ne; k++) {
      const a = A[k], b = B[k];
      const wa = pin[a] ? 0 : w[a], wb = pin[b] ? 0 : w[b], W = wa + wb;
      if (W === 0) continue;
      const ia = 3 * a, ib = 3 * b;
      let ex = x[ib] - x[ia], ey = x[ib + 1] - x[ia + 1], ez = x[ib + 2] - x[ia + 2];
      const l = Math.hypot(ex, ey, ez);
      if (l < 1e-12) continue;
      ex /= l; ey /= l; ez /= l;
      const dv = (v[ib] - v[ia]) * ex + (v[ib + 1] - v[ia + 1]) * ey + (v[ib + 2] - v[ia + 2]) * ez;
      const s = (kd * dv) / W;
      v[ia] += wa * s * ex; v[ia + 1] += wa * s * ey; v[ia + 2] += wa * s * ez;
      v[ib] -= wb * s * ex; v[ib + 1] -= wb * s * ey; v[ib + 2] -= wb * s * ez;
    }
  }

  // ---------------------------------------------------------------- electrostatics
  initCharge() {
    const c = this.cfg, st = c.stat, mat = c.canopy.material, nc = this.nc;
    this.q.fill(0);
    this.ball.Q = c.payload.charge * 1e-9;
    if (!st.enabled || st.mode === 'none') return;
    let mean = st.sigmaMean, patch = st.sigmaPatch;
    if (st.mode === 'auto') {
      // Packing by hand: rubbing against dry skin and peeling folds apart.
      const eq = KAPPA_TRIBO * (mat.tribo - T_SKIN) * this.humidityFactor;
      mean = 0.15 * eq;
      patch = 0.5 * Math.abs(eq) + 1.0e-6 * this.humidityFactor; // peel-off charging creates bipolar patches even for like materials
      this.autoSigma = { mean, patch };
    }
    const sbd = this.atm.sigmaBd;
    const sc = Math.max(0.005, st.patchScale);
    const noise = makeNoise(777);
    const uv = this.mesh.uv, x = this.x;
    // Background: net charge from handling plus a mosaic of bipolar patches (peel / rub marks).
    const packed = this.cfg.deploy.state !== 'open' && this.cfg.deploy.state !== 'hanging';
    const bg = packed ? 0.35 : 1;
    for (let i = 0; i < nc; i++) {
      const n = 0.6 * noise(uv[i][0] / sc, uv[i][1] / sc) + 0.4 * noise(uv[i][0] / (sc * 0.45) + 17, uv[i][1] / (sc * 0.45) - 9);
      this.q[i] = (mean + patch * n * 1.6 * bg) * this.area[i];
    }
    // Contact electrification of the packed state: every pair of surfaces pressed together while
    // packing exchanges charge, so touching layers end up oppositely charged (this is what makes
    // folded film cling). Sign follows a spatial mosaic so neighbouring contacts agree.
    if (packed) {
      const sp = this.mesh.spacing;
      this.buildPairs(Math.max(0.55 * sp, 2.5 * this.cfg.solver.collisionFrac * sp), 1.2 * sp);
      const pr = this.pairs, np = this.nPairs;
      const cnt = new Float64Array(nc);
      for (let k = 0; k < np; k++) { cnt[pr[2 * k]]++; cnt[pr[2 * k + 1]]++; }
      for (let k = 0; k < np; k++) {
        const i = pr[2 * k], j = pr[2 * k + 1];
        const mx = (x[3 * i] + x[3 * j]) / 2, my = (x[3 * i + 1] + x[3 * j + 1]) / 2, mz = (x[3 * i + 2] + x[3 * j + 2]) / 2;
        const sg = noise(mx / sc + my / (2 * sc), mz / sc - my / (2 * sc)) >= 0 ? 1 : -1;
        const A = Math.min(this.area[i], this.area[j]);
        const dq = sg * patch * 1.4 * A / Math.sqrt(Math.max(cnt[i], cnt[j]));
        this.q[i] += dq; this.q[j] -= dq;
      }
      this.pairs = null;
    }
    for (let i = 0; i < nc; i++) {
      const lim = sbd * this.area[i];
      this.q[i] = clamp(this.q[i], -lim, lim);
    }
  }

  electrostatics(dt) {
    const c = this.cfg, st = c.stat, nc = this.nc, x = this.x, q = this.q, fs = this.fs, V = this.V, al = this.alpha;
    const k = K_E, eps = st.softening * this.mesh.spacing, eps2 = eps * eps;
    const pol = st.polarization;
    fs.fill(0);
    for (let i = 0; i < nc; i++) V[i] = (2 * k * q[i]) / Math.sqrt(this.area[i] / Math.PI);
    let maxF = 0;
    for (let i = 0; i < nc; i++) {
      const qi = q[i], ix = 3 * i, xi = x[ix], yi = x[ix + 1], zi = x[ix + 2];
      const ai = al[i], qi2 = qi * qi;
      let fxi = 0, fyi = 0, fzi = 0, Vi = 0;
      for (let j = i + 1; j < nc; j++) {
        const jx = 3 * j;
        const dx = x[jx] - xi, dy = x[jx + 1] - yi, dz = x[jx + 2] - zi;
        const r2 = dx * dx + dy * dy + dz * dz + eps2;
        const ir = 1 / Math.sqrt(r2), ir2 = ir * ir, ir3 = ir * ir2;
        const qj = q[j];
        let s = k * qi * qj * ir3; // + = repulsive (force on j along +d)
        if (pol) s -= 2 * k * k * (al[j] * qi2 + ai * qj * qj) * ir3 * ir3; // induced-dipole attraction
        const fx = s * dx, fy = s * dy, fz = s * dz;
        fxi -= fx; fyi -= fy; fzi -= fz;
        fs[jx] += fx; fs[jx + 1] += fy; fs[jx + 2] += fz;
        Vi += k * qj * ir;
        V[j] += k * qi * ir;
      }
      fs[ix] += fxi; fs[ix + 1] += fyi; fs[ix + 2] += fzi;
      V[i] += Vi;
    }
    // ball charge & polarizable ball
    const b = this.ball;
    const bf = [0, 0, 0];
    if (b.Q !== 0 || pol) {
      for (let i = 0; i < nc; i++) {
        const ix = 3 * i;
        const dx = x[ix] - b.x[0], dy = x[ix + 1] - b.x[1], dz = x[ix + 2] - b.x[2];
        const r2 = dx * dx + dy * dy + dz * dz + eps2;
        const ir = 1 / Math.sqrt(r2), ir3 = ir * ir * ir;
        let s = k * q[i] * b.Q * ir3;
        if (pol) s -= 2 * k * k * (b.alpha * q[i] * q[i] + al[i] * b.Q * b.Q) * ir3 * ir3;
        fs[ix] += s * dx; fs[ix + 1] += s * dy; fs[ix + 2] += s * dz;
        bf[0] -= s * dx; bf[1] -= s * dy; bf[2] -= s * dz;
        V[i] += k * b.Q * ir;
      }
    }
    // image forces from the (dielectric / conducting) floor
    const gnd = this.atm.ground;
    if (st.imageForces && c.solver.groundEnabled) {
      const beta = gnd.epsR > 1e3 ? 1 : (gnd.epsR - 1) / (gnd.epsR + 1);
      for (let i = 0; i < nc; i++) {
        const y = Math.max(0, x[3 * i + 1]);
        const d2 = 4 * y * y + eps2;
        fs[3 * i + 1] -= (k * q[i] * q[i] * beta) / d2;
        V[i] -= (k * q[i] * beta) / Math.sqrt(d2);
      }
      const yb = Math.max(b.R, b.x[1]);
      bf[1] -= (k * b.Q * b.Q * beta) / (4 * yb * yb);
    }
    // ambient vertical field (fair-weather field points down: E_y = −E)
    const E0 = c.env.eField || 0;
    if (E0) { for (let i = 0; i < nc; i++) fs[3 * i + 1] -= q[i] * E0; bf[1] -= b.Q * E0; }
    this.ballFs = bf;
    for (let i = 0; i < nc; i++) { const m = Math.hypot(fs[3 * i], fs[3 * i + 1], fs[3 * i + 2]); if (m > maxF) maxF = m; }
    this.fs_.maxStaticF = Math.max(this.fs_.maxStaticF, maxF);
    this.chargeDynamics(dt);
  }

  chargeDynamics(dt) {
    const c = this.cfg, st = c.stat, nc = this.nc, q = this.q, V = this.V, mat = c.canopy.material, gnd = this.atm.ground;
    // air-ion leakage
    const fa = Math.exp(-dt / this.atm.airTau);
    for (let i = 0; i < nc; i++) q[i] *= fa;
    this.ball.Q *= fa;
    // surface conduction along fabric (neutralises bipolar patches, spreads net charge)
    if (st.conduction) {
      const G = Math.pow(10, -this.logRs); // siemens per square
      const A = this.eA, B = this.eB, ne = A.length, cap = this.capac;
      for (let e = 0; e < ne; e++) {
        const a = A[e], b2 = B[e];
        const Cp = (cap[a] * cap[b2]) / (cap[a] + cap[b2]);
        const fr = (1 - Math.exp((-dt * G) / Cp)) / 3;
        if (fr < 1e-9) continue;
        const dq = (V[a] - V[b2]) * Cp * fr;
        q[a] -= dq; q[b2] += dq;
        V[a] -= dq / cap[a]; V[b2] += dq / cap[b2];
      }
    }
    // contact effects
    const hf = this.humidityFactor, L = 0.04;
    const Tg = gnd.tribo, Tb = c.payload.tribo, Tm = mat.tribo;
    const Rsg = Math.pow(10, gnd.logRs), Rsm = Math.pow(10, this.logRs);
    for (let i = 0; i < nc; i++) {
      const A = this.area[i];
      if (this.touchG[i]) {
        if (st.contactCharging) {
          const eq = KAPPA_TRIBO * (Tm - Tg) * hf;
          const fr = 1 - Math.exp(-this.slipG[i] / L - dt * 2);
          q[i] += (eq * A - q[i]) * fr * 0.5;
        }
        // drain into the floor through the fabric and floor surface resistance
        const tau = this.capac[i] * (Rsm + Rsg);
        q[i] *= Math.exp(-dt / tau);
      }
      if (this.touchB[i] && st.contactCharging) {
        const eq = KAPPA_TRIBO * (Tm - Tb) * hf;
        const fr = 1 - Math.exp(-this.slipB[i] / L - dt * 2);
        const dq = (eq * A - q[i]) * fr * 0.5;
        q[i] += dq; this.ball.Q -= dq;
      }
      this.touchG[i] = 0; this.touchB[i] = 0; this.slipG[i] = 0; this.slipB[i] = 0;
    }
    if (this.ball.contact && c.solver.groundEnabled) {
      const capB = 4 * Math.PI * EPS0 * this.ball.R;
      this.ball.Q *= Math.exp(-dt / (capB * (1e14 + Rsg)));
    }
    // corona / breakdown: surface charge can't exceed ε₀·E_bd
    const sbd = this.atm.sigmaBd;
    for (let i = 0; i < nc; i++) {
      const lim = sbd * this.area[i];
      if (q[i] > lim || q[i] < -lim) {
        q[i] = q[i] > 0 ? lim * 0.85 : -lim * 0.85;
        this.fs_.sparks++;
        if (this.sparks.length < 60) this.sparks.push({ i, t: this.t });
      }
    }
  }

  // ---------------------------------------------------------------- measurement
  resetFrameStats() {
    this.fs_ = {
      aero: [0, 0, 0], lineAero: [0, 0, 0], aeroN: 0, peakTension: 0, tensionSum: 0, tensionN: 0,
      maxLineT: 0, maxStaticF: 0, sparks: 0, selfContacts: 0, crossings: 0, ballAero: [0, 0, 0], aeroEff: [0, 0, 0], subs: 0,
    };
  }

  measure(dt) {
    const fs = this.fs_, b = this.ball, cs = this.canopyState || { open: 0, rs: 0, V: [0, 0, 0], W: [0, 0, 0], axis: [0, 1, 0], Pcav: 0, ur: 0, uax: 0 };
    const n = Math.max(1, fs.aeroN);
    const Fa = [fs.aeroEff[0] / n, fs.aeroEff[1] / n, fs.aeroEff[2] / n];
    const rel = [cs.V[0] - cs.W[0], cs.V[1] - cs.W[1], cs.V[2] - cs.W[2]];
    const vr = Math.hypot(...rel);
    const qd = 0.5 * this.atm.rho * vr * vr;
    const drag = vr > 1e-3 ? -(Fa[0] * rel[0] + Fa[1] * rel[1] + Fa[2] * rel[2]) / vr : 0;
    const S0 = this.mesh.S0;
    const Cd = qd > 1e-4 ? drag / (qd * S0) : NaN;
    // fabric stress
    let maxStress = 0;
    const x = this.x, mat = this.cfg.canopy.material;
    this.nodeStress.fill(0);
    for (let k = 0; k < this.eA.length; k++) {
      const a = this.eA[k], bb = this.eB[k];
      const l = Math.hypot(x[3 * bb] - x[3 * a], x[3 * bb + 1] - x[3 * a + 1], x[3 * bb + 2] - x[3 * a + 2]);
      const strain = (l - this.eL[k]) / this.eL[k];
      this.eStrain[k] = strain;
      // Membrane tension from the constraint force the solver actually applied (the geometric
      // strain of a nearly inextensible film is dominated by solver residual, not by load).
      const sN = Math.max(0, this.eF[k]) * this.eW[k]; // N/m
      if (sN > maxStress) maxStress = sN;
      if (sN > this.nodeStress[a]) this.nodeStress[a] = sN;
      if (sN > this.nodeStress[bb]) this.nodeStress[bb] = sN;
    }
    let qTot = 0, qAbs = 0, sMax = 0;
    for (let i = 0; i < this.nc; i++) {
      qTot += this.q[i]; qAbs += Math.abs(this.q[i]);
      const s = Math.abs(this.q[i] / this.area[i]); if (s > sMax) sMax = s;
    }
    const vc = Math.hypot(...cs.V);
    const pdir = (vr > 0.25 && (vc > 0.25 || this.cfg.deploy.windTunnel)) ? rel.map((r) => r / vr) : [0, 1, 0];
    const proj = this.frame % 4 === 0 || !this.lastProj ? this.projectedArea(pdir) : this.lastProj;
    this.lastProj = proj;
    const infl = proj / S0;
    if (!this.opened && infl > 0.3 && cs.open > 0.4 && this.t > 0.02) {
      this.opened = true; this.tOpen = this.t; this.openAlt = b.x[1] - b.R;
      this.events.push({ t: this.t, msg: `Canopy open (${(infl * 100).toFixed(0)} % inflated)` });
    }
    // Skirt winding number about the canopy axis: 1 for a healthy canopy, ≠1 when a lobe has
    // turned inside out (partial inversion — the skirt crosses itself like a figure 8).
    if (this.frame % 4 === 0 || this.winding == null) this.winding = this.skirtWinding();
    const invNow = this.winding !== 1 && !this.landed && this.t > 0.25 && cs.open > 0.2;
    this._invT = invNow ? (this._invT || 0) + dt : 0;
    const inverted = this._invT > 0.3;
    if (inverted && !this._invReported) {
      this._invReported = true;
      this.events.push({ t: this.t, msg: `Partial inversion — skirt winding ${this.winding}` });
    }
    if (this.landed) this.state = 'landed';
    else if (inverted) this.state = 'inverted';
    else if (infl > 0.3 && cs.open > 0.4) this.state = 'open';
    else if (this.opened) this.state = 'collapsed';
    else if (infl > 0.1 || cs.open > 0.15) this.state = 'inflating';
    else this.state = 'packed';
    const st = this.stats;
    const vb = Math.hypot(...b.v);
    const acc = this._lastBV ? Math.hypot(b.v[0] - this._lastBV[0], b.v[1] - this._lastBV[1], b.v[2] - this._lastBV[2]) / dt : 0;
    this._lastBV = [...b.v];
    const T = fs.tensionN ? fs.tensionSum / fs.tensionN : 0;
    st.peakTension = Math.max(st.peakTension, fs.peakTension);
    st.maxLineT = Math.max(st.maxLineT, fs.maxLineT);
    st.maxStress = Math.max(st.maxStress, maxStress);
    st.maxSpeed = Math.max(st.maxSpeed, vb);
    st.sparks += fs.sparks;
    st.peakG = Math.max(st.peakG, T / (b.m * this.atm.g));
    st.maxAlt = Math.max(st.maxAlt, b.x[1] - b.R);
    // terminal velocity: smoothed descent rate while open and not landed
    if (this.state === 'open' && !this.landed && b.v[1] < 0 && this.t - this.tOpen > 0.3) st.vtAvg = st.vtAvg == null ? -b.v[1] : st.vtAvg + (-b.v[1] - st.vtAvg) * 0.03;
    if (Number.isFinite(Cd) && Cd > 0 && this.state === 'open' && !this.landed && b.v[1] < 0 && this.t - this.tOpen > 0.3) st.cdAvg = st.cdAvg == null ? Cd : st.cdAvg + (Cd - st.cdAvg) * 0.03;
    // in the wind tunnel the measured drag is what matters
    const totalMass = this.totalMass();
    this.now = {
      t: this.t, alt: b.x[1] - b.R, vx: b.v[0], vy: b.v[1], vz: b.v[2], speed: vb, acc, drag, Cd, qd, vr,
      tension: T, peakTension: fs.peakTension, infl, proj, open: cs.open, rs: cs.rs, Pcav: cs.Pcav,
      qTot, qAbs, sMax, sigmaBd: this.atm.sigmaBd, maxStress, stressLimit: mat.tensile * mat.thickness,
      maxStaticF: fs.maxStaticF, selfContacts: fs.selfContacts, crossings: fs.crossings, Re: this.ballRe || 0, ballCd: this.ballCd || 0,
      ballQ: b.Q, addedMass: cs.ma || 0, spin: Math.hypot(...b.w), drift: Math.hypot(b.x[0], b.x[2]),
      state: this.state, totalMass,
    };
  }

  skirtWinding() {
    const x = this.x, sk = this.mesh.skirt, n = sk.length, nc = this.nc;
    // axis: skirt centroid → canopy centroid (robust to swinging and tilt)
    let sx = 0, sy = 0, sz = 0, gx = 0, gy = 0, gz = 0;
    for (const a of sk) { sx += x[3 * a]; sy += x[3 * a + 1]; sz += x[3 * a + 2]; }
    for (let i = 0; i < nc; i++) { gx += x[3 * i]; gy += x[3 * i + 1]; gz += x[3 * i + 2]; }
    const axis = norm([gx / nc - sx / n, gy / nc - sy / n, gz / nc - sz / n]);
    let e1 = Math.abs(axis[1]) < 0.9 ? cross(axis, [0, 1, 0]) : cross(axis, [1, 0, 0]);
    e1 = norm(e1);
    const e2 = cross(axis, e1);
    let cx = 0, cy = 0, cz = 0;
    for (const a of sk) { cx += x[3 * a]; cy += x[3 * a + 1]; cz += x[3 * a + 2]; }
    cx /= n; cy /= n; cz /= n;
    let wind = 0, prev = null;
    for (let k = 0; k <= n; k++) {
      const a = 3 * sk[k % n], dx = x[a] - cx, dy = x[a + 1] - cy, dz = x[a + 2] - cz;
      const ang = Math.atan2(dx * e2[0] + dy * e2[1] + dz * e2[2], dx * e1[0] + dy * e1[1] + dz * e1[2]);
      if (prev != null) { let d = ang - prev; if (d > Math.PI) d -= 2 * Math.PI; else if (d < -Math.PI) d += 2 * Math.PI; wind += d; }
      prev = ang;
    }
    return Math.abs(Math.round(wind / (2 * Math.PI)));
  }

  totalMass() {
    let m = this.ball.m;
    for (let i = 0; i < this.N; i++) m += this.m[i];
    return m;
  }

  // Area of the canopy silhouette seen along `dir` (rasterised, robust to folds and self-overlap).
  projectedArea(dir) {
    const x = this.x, tris = this.mesh.tris, nt = tris.length / 3, nc = this.nc;
    let e1 = Math.abs(dir[1]) < 0.9 ? cross(dir, [0, 1, 0]) : cross(dir, [1, 0, 0]);
    e1 = norm(e1);
    const e2 = cross(dir, e1);
    const u = new Float64Array(nc), v = new Float64Array(nc);
    let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
    for (let i = 0; i < nc; i++) {
      const px = x[3 * i], py = x[3 * i + 1], pz = x[3 * i + 2];
      u[i] = px * e1[0] + py * e1[1] + pz * e1[2];
      v[i] = px * e2[0] + py * e2[1] + pz * e2[2];
      if (u[i] < u0) u0 = u[i]; if (u[i] > u1) u1 = u[i]; if (v[i] < v0) v0 = v[i]; if (v[i] > v1) v1 = v[i];
    }
    const G = 96, span = Math.max(u1 - u0, v1 - v0, 1e-4), cs = span / G;
    const grid = new Uint8Array(G * G);
    for (let k = 0; k < nt; k++) {
      const a = tris[3 * k], b = tris[3 * k + 1], c = tris[3 * k + 2];
      const ax = (u[a] - u0) / cs, ay = (v[a] - v0) / cs, bx = (u[b] - u0) / cs, by = (v[b] - v0) / cs, cx = (u[c] - u0) / cs, cy = (v[c] - v0) / cs;
      const minx = Math.max(0, Math.floor(Math.min(ax, bx, cx))), maxx = Math.min(G - 1, Math.ceil(Math.max(ax, bx, cx)));
      const miny = Math.max(0, Math.floor(Math.min(ay, by, cy))), maxy = Math.min(G - 1, Math.ceil(Math.max(ay, by, cy)));
      const den = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy);
      if (Math.abs(den) < 1e-12) continue;
      for (let gy = miny; gy <= maxy; gy++) for (let gx = minx; gx <= maxx; gx++) {
        const px = gx + 0.5, py = gy + 0.5;
        const l1 = ((by - cy) * (px - cx) + (cx - bx) * (py - cy)) / den;
        const l2 = ((cy - ay) * (px - cx) + (ax - cx) * (py - cy)) / den;
        if (l1 >= 0 && l2 >= 0 && l1 + l2 <= 1) grid[gy * G + gx] = 1;
      }
    }
    let cnt = 0;
    for (let i = 0; i < G * G; i++) cnt += grid[i];
    return cnt * cs * cs;
  }
}

// Closest points of segments ab and cd (interior only; endpoint contacts are point–triangle
// territory). out = [s, t, nx, ny, sepAlongN, dist, nz], n = normalised (ab × cd).
function segClosest(x, a, b, c, d, out) {
  const A = 3 * a, B = 3 * b, C = 3 * c, D = 3 * d;
  const ux = x[B] - x[A], uy = x[B + 1] - x[A + 1], uz = x[B + 2] - x[A + 2];
  const vx = x[D] - x[C], vy = x[D + 1] - x[C + 1], vz = x[D + 2] - x[C + 2];
  const wx = x[A] - x[C], wy = x[A + 1] - x[C + 1], wz = x[A + 2] - x[C + 2];
  let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
  const nl = Math.hypot(nx, ny, nz);
  const uu = ux * ux + uy * uy + uz * uz, vv = vx * vx + vy * vy + vz * vz;
  if (nl < 0.05 * Math.sqrt(uu * vv)) return false; // near-parallel: no well-defined crossing side
  nx /= nl; ny /= nl; nz /= nl;
  const uv = ux * vx + uy * vy + uz * vz, uw = ux * wx + uy * wy + uz * wz, vw = vx * wx + vy * wy + vz * wz;
  const den = uu * vv - uv * uv;
  const s = (uv * vw - vv * uw) / den, t = (uu * vw - uv * uw) / den;
  if (s <= 0.02 || s >= 0.98 || t <= 0.02 || t >= 0.98) return false;
  const px = wx + s * ux - t * vx, py = wy + s * uy - t * vy, pz = wz + s * uz - t * vz;
  out[0] = s; out[1] = t; out[2] = nx; out[3] = ny; out[6] = nz;
  out[4] = px * nx + py * ny + pz * nz;
  out[5] = Math.hypot(px, py, pz);
  return true;
}

function newStats() {
  return { peakTension: 0, maxLineT: 0, maxStress: 0, maxSpeed: 0, sparks: 0, peakG: 0, maxAlt: 0, vtAvg: null, cdAvg: null };
}

// ---------------------------------------------------------------- math helpers
function dist(p, a, b) { return Math.hypot(p[3 * b] - p[3 * a], p[3 * b + 1] - p[3 * a + 1], p[3 * b + 2] - p[3 * a + 2]); }
function cot2(p, q, r) { // cot of angle at p in triangle (p,q,r), 2D
  const ux = q[0] - p[0], uy = q[1] - p[1], vx = r[0] - p[0], vy = r[1] - p[1];
  const cr = Math.abs(ux * vy - uy * vx);
  return (ux * vx + uy * vy) / Math.max(cr, 1e-12);
}
export function clamp(x, a, b) { return x < a ? a : x > b ? b : x; }
export function smoothstep(a, b, x) { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); }
function cross(a, b) { return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]; }
function norm(a) { const l = Math.hypot(...a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; }
export function quatRotate(q, v) {
  const [x, y, z, w] = q;
  const ix = w * v[0] + y * v[2] - z * v[1], iy = w * v[1] + z * v[0] - x * v[2], iz = w * v[2] + x * v[1] - y * v[0], iw = -x * v[0] - y * v[1] - z * v[2];
  return [ix * w + iw * -x + iy * -z - iz * -y, iy * w + iw * -y + iz * -x - ix * -z, iz * w + iw * -z + ix * -y - iy * -x];
}
function quatAddRot(q, rx, ry, rz) { // q += 0.5·[r,0]·q
  const [x, y, z, w] = q;
  q[0] += 0.5 * (rx * w + ry * z - rz * y);
  q[1] += 0.5 * (ry * w + rz * x - rx * z);
  q[2] += 0.5 * (rz * w + rx * y - ry * x);
  q[3] += 0.5 * (-rx * x - ry * y - rz * z);
  const l = Math.hypot(q[0], q[1], q[2], q[3]);
  q[0] /= l; q[1] /= l; q[2] /= l; q[3] /= l;
}
function quatIntegrate(q, w, h) { quatAddRot(q, w[0] * h, w[1] * h, w[2] * h); }

// Smooth 2D value noise in [-1,1].
function makeNoise(seed) {
  const r = mulberry(seed), P = new Float64Array(512);
  for (let i = 0; i < 512; i++) P[i] = r() * 2 - 1;
  const hash = (i, j) => P[((i * 73856093) ^ (j * 19349663)) & 511];
  return (x, y) => {
    const i = Math.floor(x), j = Math.floor(y), fx = x - i, fy = y - j;
    const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
    const a = hash(i, j), b = hash(i + 1, j), c = hash(i, j + 1), d = hash(i + 1, j + 1);
    return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy;
  };
}
