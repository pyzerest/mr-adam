// Three.js view of the simulation: cloth canopy (with field colouring), shroud lines coloured by
// tension, the spinning ball, ground, payload trail, corona sparks and ambient-air tracers.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

const DIV = { neg: [0x23 / 255, 0x70 / 255, 0xcd / 255], mid: [0.86, 0.86, 0.86], pos: [0xec / 255, 0x46 / 255, 0x47 / 255] };
const SEQ = ['#e4effd', '#b6d5f8', '#84b9f3', '#519ced', '#257de0', '#1b64be', '#0f4a96', '#0e3d7e'].map(hex);
function hex(h) { const n = parseInt(h.slice(1), 16); return [(n >> 16) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255]; }
function lerp3(a, b, t, out, o) { out[o] = a[0] + (b[0] - a[0]) * t; out[o + 1] = a[1] + (b[1] - a[1]) * t; out[o + 2] = a[2] + (b[2] - a[2]) * t; }
function diverging(v, out, o) { // v in [-1, 1]
  v = Math.max(-1, Math.min(1, v));
  if (v < 0) lerp3(DIV.mid, DIV.neg, -v, out, o); else lerp3(DIV.mid, DIV.pos, v, out, o);
}
function sequential(v, out, o) { // v in [0, 1]
  v = Math.max(0, Math.min(1, v)) * (SEQ.length - 1);
  const k = Math.min(SEQ.length - 2, Math.floor(v));
  lerp3(SEQ[k], SEQ[k + 1], v - k, out, o);
}
export const LEGENDS = {
  pressure: { kind: 'div', label: 'Net pressure across fabric', unit: 'Pa' },
  charge: { kind: 'div', label: 'Surface charge σ', unit: 'µC/m²' },
  stress: { kind: 'seq', label: 'Membrane tension', unit: 'N/m' },
  exposure: { kind: 'seq', label: 'Ram-air exposure', unit: '' },
};
export const RAMP_CSS = {
  div: 'linear-gradient(90deg, #2370cd, #dbdbdb, #ec4647)',
  seq: `linear-gradient(90deg, ${['#e4effd', '#b6d5f8', '#84b9f3', '#519ced', '#257de0', '#1b64be', '#0f4a96', '#0e3d7e'].join(',')})`,
};

export class Renderer {
  constructor(canvas, container) {
    this.canvas = canvas; this.container = container;
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
    this.renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(42, 1, 0.005, 400);
    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.12;
    this.controls.minDistance = 0.08;
    this.controls.maxDistance = 120;
    this.follow = true; this.showTrail = true; this.showWind = true;
    this.colorMode = 'material';
    this.range = { pressure: 1, charge: 1, stress: 1 };

    const hemi = new THREE.HemisphereLight(0xeaf2ff, 0x8a8172, 1.25);
    this.scene.add(hemi);
    const sun = (this.sun = new THREE.DirectionalLight(0xffffff, 1.9));
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    sun.shadow.bias = -0.0004;
    sun.shadow.normalBias = 0.002;
    this.scene.add(sun, sun.target);

    // ground
    this.groundMat = new THREE.MeshStandardMaterial({ color: 0x9a9a92, roughness: 0.95 });
    const ground = (this.ground = new THREE.Mesh(new THREE.PlaneGeometry(400, 400), this.groundMat));
    ground.rotation.x = -Math.PI / 2; ground.receiveShadow = true;
    this.scene.add(ground);
    const g1 = new THREE.GridHelper(40, 40, 0x000000, 0x000000);
    g1.material.transparent = true; g1.material.opacity = 0.16; g1.position.y = 0.0005;
    const g2 = new THREE.GridHelper(4, 40, 0x000000, 0x000000);
    g2.material.transparent = true; g2.material.opacity = 0.1; g2.position.y = 0.0004;
    this.grid = new THREE.Group(); this.grid.add(g1, g2);
    this.scene.add(this.grid);

    // trail
    this.trailMax = 4000;
    this.trailPos = new Float32Array(this.trailMax * 3);
    const tg = new THREE.BufferGeometry();
    tg.setAttribute('position', new THREE.BufferAttribute(this.trailPos, 3));
    tg.setDrawRange(0, 0);
    this.trail = new THREE.Line(tg, new THREE.LineBasicMaterial({ color: 0xf47230, transparent: true, opacity: 0.8 }));
    this.trail.frustumCulled = false;
    this.scene.add(this.trail);

    // sparks
    this.sparkMax = 80;
    const sg = new THREE.BufferGeometry();
    this.sparkPos = new Float32Array(this.sparkMax * 3);
    sg.setAttribute('position', new THREE.BufferAttribute(this.sparkPos, 3));
    sg.setDrawRange(0, 0);
    this.sparkPts = new THREE.Points(sg, new THREE.PointsMaterial({ color: 0xbfe0ff, size: 0.02, sizeAttenuation: true, transparent: true, opacity: 0.95, depthWrite: false, blending: THREE.AdditiveBlending }));
    this.sparkPts.frustumCulled = false;
    this.scene.add(this.sparkPts);

    // air tracers
    this.nTr = 700;
    this.trPos = new Float32Array(this.nTr * 3);
    this.trAge = new Float32Array(this.nTr);
    const trg = new THREE.BufferGeometry();
    trg.setAttribute('position', new THREE.BufferAttribute(this.trPos, 3));
    this.tracers = new THREE.Points(trg, new THREE.PointsMaterial({ color: 0x6f8fb0, size: 0.008, transparent: true, opacity: 0.55, depthWrite: false }));
    this.tracers.frustumCulled = false;
    this.scene.add(this.tracers);
    this._w = [0, 0, 0];

    this.target = new THREE.Vector3();
    new ResizeObserver(() => this.resize()).observe(container);
    this.resize();
  }

  resize() {
    const w = this.container.clientWidth, h = this.container.clientHeight;
    if (!w || !h) return;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  setSim(sim) {
    this.sim = sim;
    const c = sim.cfg, nc = sim.nc, mesh = sim.mesh;
    // canopy
    if (this.canopy) { this.scene.remove(this.canopy); this.canopy.geometry.dispose(); this.canopy.material.dispose(); }
    const geo = new THREE.BufferGeometry();
    this.cPos = new Float32Array(nc * 3);
    this.cCol = new Float32Array(nc * 3);
    geo.setAttribute('position', new THREE.BufferAttribute(this.cPos, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(this.cCol, 3));
    geo.setIndex(new THREE.BufferAttribute(new Uint32Array(mesh.tris), 1));
    const mat = new THREE.MeshStandardMaterial({ side: THREE.DoubleSide, vertexColors: true, roughness: 0.55, metalness: 0.0 });
    this.canopy = new THREE.Mesh(geo, mat);
    this.canopy.castShadow = true; this.canopy.receiveShadow = true;
    this.canopy.frustumCulled = false;
    this.scene.add(this.canopy);
    this.applyMaterialLook();
    // hem (skirt) outline
    if (this.hem) { this.scene.remove(this.hem); this.hem.geometry.dispose(); }
    this.hemPos = new Float32Array((mesh.skirt.length + 1) * 3);
    const hg = new THREE.BufferGeometry(); hg.setAttribute('position', new THREE.BufferAttribute(this.hemPos, 3));
    this.hem = new THREE.Line(hg, new THREE.LineBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.25 }));
    this.hem.frustumCulled = false;
    this.scene.add(this.hem);
    // lines
    if (this.lines) { this.scene.remove(this.lines); this.lines.geometry.dispose(); }
    const ns = sim.sI.length;
    this.lPos = new Float32Array(ns * 6); this.lCol = new Float32Array(ns * 6);
    const lg = new THREE.BufferGeometry();
    lg.setAttribute('position', new THREE.BufferAttribute(this.lPos, 3));
    lg.setAttribute('color', new THREE.BufferAttribute(this.lCol, 3));
    this.lines = new THREE.LineSegments(lg, new THREE.LineBasicMaterial({ vertexColors: true }));
    this.lines.frustumCulled = false;
    this.scene.add(this.lines);
    // ball
    if (this.ball) { this.scene.remove(this.ball); this.ball.geometry.dispose(); this.ball.material.map?.dispose(); this.ball.material.dispose(); }
    const R = sim.ball.R;
    this.ball = new THREE.Mesh(new THREE.SphereGeometry(R, 40, 24), new THREE.MeshStandardMaterial({ map: ballTexture(c.payload.color), roughness: 0.35 }));
    this.ball.castShadow = true;
    this.scene.add(this.ball);
    this.setGroundLook();
    // reset trail, tracers and camera framing
    this.trailN = 0; this.trail.geometry.setDrawRange(0, 0);
    const span = Math.max(0.25, c.canopy.size, c.lines.length);
    this.tracerBox = Math.max(1.2, span * 4);
    this.trAge.fill(-1);
    this.update(true);
    if (!this._framed) { this.frame(); this._framed = true; }
    else this.snapTarget();
  }

  setGroundLook() {
    const c = this.sim.cfg;
    const gcol = { concrete: 0xa8a7a2, 'wood-gym': 0xc59a62, tile: 0xcfd2cc, carpet: 0x6d6a78, grass: 0x6f9a4c, sand: 0xd9c48f }[c.env.ground] ?? 0xa0a0a0;
    this.groundMat.color.setHex(gcol);
    this.ground.visible = this.grid.visible = c.solver.groundEnabled;
  }

  applyMaterialLook() {
    if (!this.canopy) return;
    const m = this.sim.cfg.canopy.material;
    const mat = this.canopy.material;
    mat.transparent = m.opacity < 0.99;
    mat.opacity = m.opacity;
    mat.depthWrite = m.opacity > 0.6;
    mat.metalness = /alumin|space|foil|mylar/i.test(m.name) ? 0.6 : 0;
    mat.roughness = mat.metalness > 0 ? 0.3 : /paper|cotton|filter|tissue/i.test(m.name) ? 0.9 : 0.5;
    mat.needsUpdate = true;
    this.baseColor = hex(m.color);
  }

  focusPoint() {
    const s = this.sim, fr = this.viewFrame, b = fr ? fr.ball.x : s.ball.x, x = fr ? fr.x : s.x;
    let cx = 0, cy = 0, cz = 0;
    for (let i = 0; i < s.nc; i++) { cx += x[3 * i]; cy += x[3 * i + 1]; cz += x[3 * i + 2]; }
    cx /= s.nc; cy /= s.nc; cz /= s.nc;
    return new THREE.Vector3((b[0] + cx) / 2, (b[1] + cy) / 2, (b[2] + cz) / 2);
  }

  frame() {
    const p = this.focusPoint();
    const c = this.sim.cfg;
    const d = Math.max(0.9, 3.2 * Math.max(c.canopy.size, c.lines.length));
    this.controls.target.copy(p);
    this.camera.position.set(p.x + d * 0.75, p.y + d * 0.25, p.z + d * 0.95);
    this.camera.near = Math.max(0.003, d * 0.004);
    this.camera.updateProjectionMatrix();
    this.target.copy(p);
  }

  snapTarget() {
    const p = this.focusPoint();
    const delta = p.clone().sub(this.controls.target);
    this.controls.target.add(delta); this.camera.position.add(delta); this.target.copy(p);
  }

  // frame: an optional recorded frame ({x, ball, sT, sAlive, triN, q, nodeStress, ex}) to draw
  // instead of the live simulation state (replay / scrubbing).
  update(force = false, frame = null) {
    const s = this.sim;
    if (!s) return;
    const x = frame ? frame.x : s.x, nc = s.nc, mesh = s.mesh;
    this.viewFrame = frame; // the camera follows what is on screen (a recorded frame while scrubbing)
    for (let i = 0; i < 3 * nc; i++) this.cPos[i] = x[i];
    this.colorCanopy(frame);
    const geo = this.canopy.geometry;
    geo.attributes.position.needsUpdate = true;
    geo.attributes.color.needsUpdate = true;
    geo.computeVertexNormals();
    geo.computeBoundingSphere();
    const sk = mesh.skirt;
    for (let k = 0; k <= sk.length; k++) { const j = 3 * sk[k % sk.length]; this.hemPos[3 * k] = x[j]; this.hemPos[3 * k + 1] = x[j + 1]; this.hemPos[3 * k + 2] = x[j + 2]; }
    this.hem.geometry.attributes.position.needsUpdate = true;
    // lines coloured by tension (fraction of break strength)
    const lm = s.cfg.lines.material, base = hex(lm.color), hot = [0.93, 0.27, 0.28], warm = [0.96, 0.6, 0.15];
    const sub = Math.max(1, Math.round(s.cfg.solver.substeps)), h = s.cfg.solver.frameDt / sub, ih2 = 1 / (h * h);
    const ns = s.sI.length, lp = this.lPos, lc = this.lCol;
    const alive = frame ? frame.sAlive : s.sAlive;
    for (let k = 0; k < ns; k++) {
      const a = 3 * s.sI[k], b = 3 * s.sJ[k], o = 6 * k;
      if (!alive[k]) { for (let j = 0; j < 6; j++) lp[o + j] = x[a + (j % 3)]; continue; }
      lp[o] = x[a]; lp[o + 1] = x[a + 1]; lp[o + 2] = x[a + 2];
      lp[o + 3] = x[b]; lp[o + 4] = x[b + 1]; lp[o + 5] = x[b + 2];
      const T = frame ? frame.sT[k] : Math.max(0, -s.sT[k] * ih2);
      const fr = Math.min(1, T / (lm.breakForce * (s.sLine[k] < 0 ? 2 : 1)));
      const t = Math.sqrt(fr);
      if (t < 0.5) lerp3(base, warm, t * 2, lc, o); else lerp3(warm, hot, (t - 0.5) * 2, lc, o);
      lc[o + 3] = lc[o]; lc[o + 4] = lc[o + 1]; lc[o + 5] = lc[o + 2];
    }
    this.lines.geometry.attributes.position.needsUpdate = true;
    this.lines.geometry.attributes.color.needsUpdate = true;
    // ball
    const B = frame ? frame.ball : s.ball;
    this.ball.position.set(B.x[0], B.x[1], B.x[2]);
    this.ball.quaternion.set(B.q[0], B.q[1], B.q[2], B.q[3]);
    if (frame) { this.trail.visible = this.showTrail; this.sparkPts.geometry.setDrawRange(0, 0); return; }
    // trail
    if (this.showTrail) {
      const n = this.trailN || 0, tp = this.trailPos;
      const lx = n ? tp[3 * (n - 1)] : 1e9, ly = n ? tp[3 * (n - 1) + 1] : 1e9, lz = n ? tp[3 * (n - 1) + 2] : 1e9;
      if (Math.hypot(B.x[0] - lx, B.x[1] - ly, B.x[2] - lz) > 0.004) {
        if (n >= this.trailMax) { tp.copyWithin(0, 3); this.trailN = n - 1; }
        const m = this.trailN || 0;
        tp[3 * m] = B.x[0]; tp[3 * m + 1] = B.x[1]; tp[3 * m + 2] = B.x[2];
        this.trailN = m + 1;
        this.trail.geometry.setDrawRange(0, this.trailN);
        this.trail.geometry.attributes.position.needsUpdate = true;
      }
    }
    this.trail.visible = this.showTrail;
    // sparks (corona discharge / contact sparks), shown briefly
    const sp = s.sparks;
    while (sp.length && s.t - sp[0].t > 0.25) sp.shift();
    let nsp = 0;
    for (const e of sp) { if (nsp >= this.sparkMax) break; const j = 3 * e.i; this.sparkPos[3 * nsp] = x[j]; this.sparkPos[3 * nsp + 1] = x[j + 1]; this.sparkPos[3 * nsp + 2] = x[j + 2]; nsp++; }
    this.sparkPts.geometry.setDrawRange(0, nsp);
    this.sparkPts.geometry.attributes.position.needsUpdate = true;
  }

  colorCanopy(frame = null) {
    const s = this.sim, nc = s.nc, col = this.cCol, mode = this.colorMode;
    if (mode === 'material' || !this.baseColor) {
      const c = this.baseColor || [0.9, 0.9, 0.9];
      for (let i = 0; i < nc; i++) { col[3 * i] = c[0]; col[3 * i + 1] = c[1]; col[3 * i + 2] = c[2]; }
      this.legendInfo = null;
      return;
    }
    const tris = s.mesh.tris, nt = tris.length / 3;
    const acc = this._acc || (this._acc = new Float64Array(nc));
    const cnt = this._cnt || (this._cnt = new Float64Array(nc));
    if (acc.length !== nc) { this._acc = new Float64Array(nc); this._cnt = new Float64Array(nc); return this.colorCanopy(frame); }
    let vmax = 0;
    const triN = frame ? frame.triN : s.triN, q = frame ? frame.q : s.q, stress = frame ? frame.nodeStress : s.nodeStress;
    if (mode === 'pressure' || mode === 'exposure') {
      acc.fill(0); cnt.fill(0);
      const ex1 = frame ? frame.ex : s.exposure, ex2 = frame ? null : s.exposure2;
      for (let k = 0; k < nt; k++) {
        const v = mode === 'pressure' ? triN[k] : (ex1 ? (ex2 ? Math.max(ex1[k], ex2[k]) : ex1[k]) : 0);
        for (let j = 0; j < 3; j++) { const i = tris[3 * k + j]; acc[i] += v; cnt[i]++; }
      }
      for (let i = 0; i < nc; i++) { acc[i] = cnt[i] ? acc[i] / cnt[i] : 0; vmax = Math.max(vmax, Math.abs(acc[i])); }
    } else if (mode === 'charge') {
      for (let i = 0; i < nc; i++) { acc[i] = (q[i] / s.area[i]) * 1e6; vmax = Math.max(vmax, Math.abs(acc[i])); }
    } else if (mode === 'stress') {
      for (let i = 0; i < nc; i++) { acc[i] = stress[i]; vmax = Math.max(vmax, acc[i]); }
    }
    let r;
    if (mode === 'exposure') r = 1;
    else {
      // smoothed symmetric auto-range so colours don't flicker
      const floor = { pressure: 0.02, charge: 0.05, stress: 0.01 }[mode];
      const target = Math.max(floor, vmax);
      const prev = this.range[mode] || target;
      r = target > prev ? target : prev + (target - prev) * 0.05;
      this.range[mode] = r;
    }
    const div = mode === 'pressure' || mode === 'charge';
    for (let i = 0; i < nc; i++) { if (div) diverging(acc[i] / r, col, 3 * i); else sequential(acc[i] / r, col, 3 * i); }
    const L = LEGENDS[mode];
    this.legendInfo = { ...L, lo: div ? -r : 0, hi: r };
  }

  stepTracers(dt) {
    const s = this.sim;
    this.tracers.visible = this.showWind;
    if (!this.showWind || !s) return;
    const wf = s.cfg.deploy.windTunnel ? s._tunnelWf : s.wf;
    if (!wf) return;
    const B = this.tracerBox, c = this.target, p = this.trPos, w = this._w, t = s.t;
    const tunnel = s.cfg.deploy.windTunnel;
    for (let k = 0; k < this.nTr; k++) {
      const o = 3 * k;
      let reseed = this.trAge[k] < 0 || this.trAge[k] > 6;
      if (!reseed) {
        const dx = p[o] - c.x, dy = p[o + 1] - c.y, dz = p[o + 2] - c.z;
        if (Math.abs(dx) > B / 2 || Math.abs(dy) > B / 2 || Math.abs(dz) > B / 2 || p[o + 1] < 0) reseed = true;
      }
      if (reseed) {
        p[o] = c.x + (Math.random() - 0.5) * B;
        p[o + 1] = Math.max(0.01, c.y + (Math.random() - 0.5) * B);
        p[o + 2] = c.z + (Math.random() - 0.5) * B;
        this.trAge[k] = Math.random() * 3;
        continue;
      }
      wf.sample(p[o], tunnel ? Math.max(1, p[o + 1]) : p[o + 1], p[o + 2], t, w, 0);
      p[o] += w[0] * dt; p[o + 1] += w[1] * dt; p[o + 2] += w[2] * dt;
      this.trAge[k] += dt;
    }
    this.tracers.geometry.attributes.position.needsUpdate = true;
  }

  render(realDt) {
    const s = this.sim;
    if (s && this.follow) {
      const p = this.focusPoint();
      const k = 1 - Math.exp(-realDt * 6);
      const np = this.target.clone().lerp(p, k);
      const delta = np.clone().sub(this.target);
      this.target.copy(np);
      this.controls.target.add(delta);
      this.camera.position.add(delta);
    } else if (s) this.target.copy(this.controls.target);
    // keep the camera above the floor
    if (this.camera.position.y < 0.02) this.camera.position.y = 0.02;
    // sun follows the action so shadows stay crisp
    const T = this.target;
    const span = s ? Math.max(0.4, s.cfg.canopy.size * 2.5) : 1;
    this.sun.position.set(T.x + 2, T.y + 6, T.z + 3);
    this.sun.target.position.copy(T);
    const sc = this.sun.shadow.camera;
    sc.left = -span; sc.right = span; sc.top = span; sc.bottom = -span; sc.near = 0.1; sc.far = 30;
    sc.updateProjectionMatrix();
    this.controls.update();
    this.renderer.render(this.scene, this.camera);
  }
}

function ballTexture(color) {
  const cv = document.createElement('canvas');
  cv.width = 256; cv.height = 128;
  const g = cv.getContext('2d');
  g.fillStyle = color; g.fillRect(0, 0, 256, 128);
  // seam around the equator and a printed logo band so spin is visible
  g.fillStyle = 'rgba(0,0,0,0.18)'; g.fillRect(0, 62, 256, 4);
  g.fillStyle = '#d23b3c'; g.fillRect(20, 30, 46, 22);
  g.fillStyle = '#1b2a4a'; g.fillRect(150, 76, 30, 14);
  g.fillStyle = '#1b2a4a'; g.font = 'bold 15px sans-serif'; g.fillText('3★', 26, 47);
  const t = new THREE.CanvasTexture(cv);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
