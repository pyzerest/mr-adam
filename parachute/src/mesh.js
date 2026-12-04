// Canopy pattern generation. The canopy is cut as a flat pattern (u,v) and meshed with
// concentric rings that follow the outline, so gores/attach points land exactly on nodes.
// An optional preform maps the pattern onto a spherical cap (sewn gores, rest lengths in 3D).

function outline(c) {
  const s = c.size, pts = [];
  switch (c.shape) {
    case 'circle': {
      const R = s / 2, n = 720;
      for (let i = 0; i < n; i++) { const a = (i / n) * Math.PI * 2; pts.push([R * Math.cos(a), R * Math.sin(a)]); }
      break;
    }
    case 'ellipse': {
      const a0 = s / 2, b0 = (s * c.aspect) / 2, n = 720;
      for (let i = 0; i < n; i++) { const a = (i / n) * Math.PI * 2; pts.push([a0 * Math.cos(a), b0 * Math.sin(a)]); }
      break;
    }
    case 'square':
    case 'rectangle': {
      const w = s / 2, d = c.shape === 'square' ? s / 2 : (s * c.aspect) / 2;
      pts.push([w, -d], [w, d], [-w, d], [-w, -d]);
      break;
    }
    case 'polygon': {
      const n = Math.max(3, Math.round(c.sides)), R = s / 2;
      for (let i = 0; i < n; i++) { const a = (i / n) * Math.PI * 2; pts.push([R * Math.cos(a), R * Math.sin(a)]); }
      break;
    }
    case 'cross': {
      const h = s / 2, a = s / 6; // arm half-width = span/6 (classic cruciform 1:3)
      pts.push([h, -a], [h, a], [a, a], [a, h], [-a, h], [-a, a], [-h, a], [-h, -a], [-a, -a], [-a, -h], [a, -h], [a, -a]);
      break;
    }
    default: throw new Error('unknown shape ' + c.shape);
  }
  return pts;
}

function arcParam(pts) {
  const n = pts.length, cum = [0];
  for (let i = 0; i < n; i++) {
    const a = pts[i], b = pts[(i + 1) % n];
    cum.push(cum[i] + Math.hypot(b[0] - a[0], b[1] - a[1]));
  }
  const P = cum[n];
  return {
    P,
    at(s) {
      s = ((s % 1) + 1) % 1;
      const L = s * P;
      let lo = 0, hi = n;
      while (hi - lo > 1) { const m = (lo + hi) >> 1; if (cum[m] <= L) lo = m; else hi = m; }
      const a = pts[lo], b = pts[(lo + 1) % n], t = (L - cum[lo]) / (cum[lo + 1] - cum[lo] || 1);
      return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
    },
  };
}

export function buildCanopy(c, lineCount) {
  const pts = outline(c);
  const arc = arcParam(pts);
  // For cross shapes start at an arm tip so lines go to the arm ends.
  const s0 = c.shape === 'cross' ? 0.5 / 12 : 0;
  let area = 0;
  for (let i = 0; i < pts.length; i++) { const a = pts[i], b = pts[(i + 1) % pts.length]; area += a[0] * b[1] - b[0] * a[1]; }
  area = Math.abs(area) / 2;
  const Req = Math.sqrt(area / Math.PI);
  const h = Math.max(0.004, c.resolution);
  const ventFrac = Math.min(0.8, Math.max(0, c.vent / c.size));
  const hasVent = ventFrac > 0.02;
  const f0 = hasVent ? ventFrac : 0;
  const K = Math.max(2, Math.round((Req * (1 - f0)) / h));
  const uv = [], rings = [];
  const N = Math.max(1, lineCount);
  for (let k = 0; k <= K; k++) {
    const f = f0 + ((1 - f0) * k) / K;
    if (f < 1e-9) { rings.push({ idx: [uv.length], f }); uv.push([0, 0]); continue; }
    let n;
    if (k === K) n = N * Math.max(1, Math.round((arc.P) / (h * N)));
    else n = Math.max(6, Math.round((arc.P * f) / h));
    const idx = [];
    // stagger alternate rings by half a node for a nicer triangulation
    const off = k === K ? s0 : (k % 2 ? 0.5 / n : 0);
    for (let j = 0; j < n; j++) {
      const p = arc.at(off + j / n);
      idx.push(uv.length);
      uv.push([p[0] * f, p[1] * f]);
    }
    rings.push({ idx, f, off });
  }
  // Zip consecutive rings together.
  const tris = [];
  for (let k = 0; k < K; k++) {
    const A = rings[k], B = rings[k + 1];
    if (A.idx.length === 1) {
      const c0 = A.idx[0], nb = B.idx.length;
      for (let j = 0; j < nb; j++) tris.push([c0, B.idx[j], B.idx[(j + 1) % nb]]);
      continue;
    }
    const na = A.idx.length, nb = B.idx.length;
    const pa = (i) => A.off + i / na, pb = (j) => B.off + j / nb;
    // align start: find j such that pb(j) is closest to pa(0)
    let i = 0, j = 0, guard = 0;
    while (i < na || j < nb) {
      if (++guard > 4 * (na + nb)) break;
      const na1 = pa(i + 1), nb1 = pb(j + 1);
      if (i < na && (j >= nb || na1 <= nb1)) {
        tris.push([A.idx[i % na], A.idx[(i + 1) % na], B.idx[j % nb]]); i++;
      } else {
        tris.push([A.idx[i % na], B.idx[(j + 1) % nb], B.idx[j % nb]]); j++;
      }
    }
  }
  const n = uv.length;
  // Orient every triangle CCW seen from +y in the flat pattern (u→x, v→z), i.e. normal +y.
  for (const t of tris) {
    const a = uv[t[0]], b = uv[t[1]], cc = uv[t[2]];
    const ny = (b[1] - a[1]) * (cc[0] - a[0]) - (b[0] - a[0]) * (cc[1] - a[1]);
    if (ny < 0) { const tmp = t[1]; t[1] = t[2]; t[2] = tmp; }
  }
  // 3D rest shape (flat or spherical cap preform).
  let rhoMax = 0;
  for (const p of uv) rhoMax = Math.max(rhoMax, Math.hypot(p[0], p[1]));
  const th = (Math.min(90, Math.max(0, c.preform)) * Math.PI) / 180;
  const pos = new Float64Array(n * 3);
  for (let i = 0; i < n; i++) {
    const [u, v] = uv[i];
    if (th < 0.01) { pos[3 * i] = u; pos[3 * i + 1] = 0; pos[3 * i + 2] = v; continue; }
    const Rs = rhoMax / th, rho = Math.hypot(u, v), t = rho / Rs;
    const sx = rho > 1e-12 ? u / rho : 0, sz = rho > 1e-12 ? v / rho : 0;
    pos[3 * i] = Rs * Math.sin(t) * sx;
    pos[3 * i + 1] = Rs * (Math.cos(t) - Math.cos(th));
    pos[3 * i + 2] = Rs * Math.sin(t) * sz;
  }
  const T = new Uint32Array(tris.length * 3);
  tris.forEach((t, i) => { T[3 * i] = t[0]; T[3 * i + 1] = t[1]; T[3 * i + 2] = t[2]; });
  // Edges and bending stencils.
  const edgeMap = new Map();
  const edges = [], bends = [];
  for (let ti = 0; ti < tris.length; ti++) {
    const t = tris[ti];
    for (let e = 0; e < 3; e++) {
      const a = t[e], b = t[(e + 1) % 3], o = t[(e + 2) % 3];
      const key = a < b ? a * n + b : b * n + a;
      const rec = edgeMap.get(key);
      if (rec) { rec.o2 = o; rec.t2 = ti; } else { const r = { a, b, o1: o, t1: ti, o2: -1, t2: -1 }; edgeMap.set(key, r); edges.push(r); }
    }
  }
  for (const e of edges) if (e.o2 >= 0) bends.push(e);
  // Lumped node areas (rest, 3D).
  const nodeArea = new Float64Array(n), triArea = new Float64Array(tris.length);
  let S0 = 0;
  for (let ti = 0; ti < tris.length; ti++) {
    const [a, b, cc] = tris[ti];
    const A = triAreaOf(pos, a, b, cc);
    triArea[ti] = A; S0 += A;
    nodeArea[a] += A / 3; nodeArea[b] += A / 3; nodeArea[cc] += A / 3;
  }
  const outer = rings[K].idx;
  const step = outer.length / N;
  const attach = [];
  for (let k = 0; k < N; k++) attach.push(outer[Math.round(k * step) % outer.length]);
  let flatArea = 0;
  for (const t of tris) {
    const a = uv[t[0]], b = uv[t[1]], cc = uv[t[2]];
    flatArea += Math.abs((b[0] - a[0]) * (cc[1] - a[1]) - (b[1] - a[1]) * (cc[0] - a[0])) / 2;
  }
  return {
    n, uv, pos, tris: T, edges, bends, nodeArea, triArea, S0: flatArea, clothArea: S0,
    skirt: outer, attach, inner: rings[0].idx, apex: hasVent ? rings[0].idx : [rings[0].idx[0]],
    spacing: h, Req, rhoMax, ringOf: ringsIndex(rings, n), hasVent,
  };
}

function ringsIndex(rings, n) {
  const r = new Int32Array(n);
  rings.forEach((R, k) => R.idx.forEach((i) => { r[i] = k; }));
  return r;
}

export function triAreaOf(p, a, b, c) {
  const ax = p[3 * b] - p[3 * a], ay = p[3 * b + 1] - p[3 * a + 1], az = p[3 * b + 2] - p[3 * a + 2];
  const bx = p[3 * c] - p[3 * a], by = p[3 * c + 1] - p[3 * a + 1], bz = p[3 * c + 2] - p[3 * a + 2];
  const cx = ay * bz - az * by, cy = az * bx - ax * bz, cz = ax * by - ay * bx;
  return 0.5 * Math.hypot(cx, cy, cz);
}
