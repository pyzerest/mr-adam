// Small-multiple time-series charts (one measure per chart, one y-axis each). The current run is
// series 1; the previous run is kept as series 2 for comparison. Hovering any chart moves a shared
// crosshair across all of them and shows the values at that time.

export const CHARTS = [
  { key: 'alt', title: 'Altitude', unit: 'm', get: (n) => n.alt, zero: true },
  { key: 'vd', title: 'Descent rate', unit: 'm/s', get: (n) => -n.vy, zero: true },
  { key: 'drag', title: 'Aerodynamic drag', unit: 'mN', get: (n) => n.drag * 1e3, zero: true },
  { key: 'infl', title: 'Inflation (proj. / flat area)', unit: '%', get: (n) => n.infl * 100, zero: true, max: 100 },
  { key: 'ten', title: 'Riser tension', unit: 'mN', get: (n) => n.tension * 1e3, zero: true },
  { key: 'q', title: 'Canopy charge |q|', unit: 'nC', get: (n) => n.qAbs * 1e9, zero: true },
];

export class Charts {
  constructor(root) {
    this.root = root;
    this.cur = { t: [], v: CHARTS.map(() => []) };
    this.prev = null;
    this.hoverT = null;
    this.dirty = true;
    this.last = 0;
    root.innerHTML = '';
    this.items = CHARTS.map((c, i) => {
      const box = document.createElement('div');
      box.className = 'chart';
      box.innerHTML = `<div class="title"><span>${c.title}</span><span class="unit">${c.unit}</span></div>`;
      const cv = document.createElement('canvas');
      cv.setAttribute('role', 'img');
      cv.setAttribute('aria-label', `${c.title} over time`);
      box.appendChild(cv);
      const tip = document.createElement('div'); tip.className = 'tip'; tip.hidden = true; box.appendChild(tip);
      root.appendChild(box);
      const move = (e) => {
        const r = cv.getBoundingClientRect();
        const px = (e.touches ? e.touches[0].clientX : e.clientX) - r.left;
        const it = this.items[i];
        if (!it.sx) return;
        this.hoverT = Math.max(0, it.sx.inv(px));
        this.hoverIdx = i;
        this.dirty = true; this.draw(true);
      };
      cv.addEventListener('pointermove', move);
      cv.addEventListener('pointerleave', () => { this.hoverT = null; this.dirty = true; this.draw(true); });
      return { c, cv, tip, box };
    });
    this.legend = document.createElement('div');
    this.legend.className = 'chartlegend';
    root.appendChild(this.legend);
    this.updateLegend();
    new ResizeObserver(() => { this.dirty = true; this.draw(true); }).observe(root);
  }

  updateLegend() {
    this.legend.innerHTML = `<span><i style="background:var(--series-1)"></i>This run</span>` +
      (this.prev ? `<span><i style="background:var(--series-2)"></i>Previous run</span>` : '');
  }

  newRun() {
    if (this.cur.t.length > 5) this.prev = this.cur;
    this.cur = { t: [], v: CHARTS.map(() => []) };
    this.updateLegend();
    this.dirty = true;
  }

  push(now) {
    const c = this.cur;
    if (c.t.length && now.t <= c.t.at(-1)) return;
    c.t.push(now.t);
    CHARTS.forEach((ch, i) => { const y = ch.get(now); c.v[i].push(Number.isFinite(y) ? y : null); });
    this.dirty = true;
  }

  draw(force = false) {
    const nowMs = performance.now();
    if (!this.dirty || (!force && nowMs - this.last < 90)) return;
    this.last = nowMs; this.dirty = false;
    const css = getComputedStyle(document.documentElement);
    const col = {
      s1: css.getPropertyValue('--series-1').trim(), s2: css.getPropertyValue('--series-2').trim(),
      grid: css.getPropertyValue('--grid').trim(), text: css.getPropertyValue('--text-secondary').trim(),
      ink: css.getPropertyValue('--text-tertiary').trim(), surf: css.getPropertyValue('--surface-1').trim(),
    };
    const runs = [this.prev, this.cur].filter(Boolean);
    let tMax = 1;
    for (const r of runs) if (r.t.length) tMax = Math.max(tMax, r.t.at(-1));
    tMax = niceCeil(tMax);
    this.items.forEach((it, i) => this.drawOne(it, i, runs, tMax, col));
  }

  drawOne(it, i, runs, tMax, col) {
    const { cv, c, tip } = it;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const W = cv.clientWidth, H = cv.clientHeight;
    if (!W || !H) return;
    if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) { cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); }
    const g = cv.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, W, H);
    let lo = c.zero ? 0 : Infinity, hi = -Infinity;
    for (const r of runs) for (const y of r.v[i]) if (y != null) { lo = Math.min(lo, y); hi = Math.max(hi, y); }
    if (!Number.isFinite(hi)) { hi = 1; lo = 0; }
    if (c.max != null) hi = Math.max(Math.min(hi, c.max), hi > c.max * 0.5 ? c.max : hi);
    if (hi - lo < 1e-9) hi = lo + 1;
    const ticks = niceTicks(lo, hi, 3);
    lo = Math.min(lo, ticks[0]); hi = Math.max(hi, ticks.at(-1));
    const L = 36, R = 14, T = 6, B = 16;
    const sx = (t) => L + (t / tMax) * (W - L - R);
    sx.inv = (px) => ((px - L) / (W - L - R)) * tMax;
    const sy = (y) => T + (1 - (y - lo) / (hi - lo)) * (H - T - B);
    it.sx = sx;
    g.font = '10px ui-monospace, Menlo, monospace';
    g.lineWidth = 1;
    g.strokeStyle = col.grid; g.fillStyle = col.ink; g.textAlign = 'right'; g.textBaseline = 'middle';
    for (const tk of ticks) {
      const y = Math.round(sy(tk)) + 0.5;
      g.beginPath(); g.moveTo(L, y); g.lineTo(W - R, y); g.stroke();
      g.fillText(fmtTick(tk), L - 4, y);
    }
    g.textAlign = 'center'; g.textBaseline = 'alphabetic';
    const xt = niceTicks(0, tMax, Math.max(2, Math.floor((W - L - R) / 46))).filter((tk) => tk <= tMax + 1e-9);
    xt.forEach((tk, j) => { g.textAlign = j === xt.length - 1 ? 'right' : 'center'; g.fillText(fmtTick(tk) + (j === xt.length - 1 ? ' s' : ''), Math.min(sx(tk), W - 1), H - 3); });
    const drawRun = (r, color) => {
      g.strokeStyle = color; g.lineWidth = 2; g.lineJoin = 'round'; g.lineCap = 'round';
      g.beginPath();
      let pen = false, lastPx = -1;
      const ys = r.v[i];
      for (let k = 0; k < r.t.length; k++) {
        const y = ys[k];
        if (y == null) { pen = false; continue; }
        const px = sx(r.t[k]);
        if (pen && px - lastPx < 0.6 && k < r.t.length - 1) continue;
        const py = sy(Math.min(hi, Math.max(lo, y)));
        if (!pen) { g.moveTo(px, py); pen = true; } else g.lineTo(px, py);
        lastPx = px;
      }
      g.stroke();
    };
    if (this.prev) drawRun(this.prev, col.s2);
    drawRun(this.cur, col.s1);
    // crosshair + tooltip
    if (this.hoverT != null) {
      const x = Math.round(sx(this.hoverT)) + 0.5;
      g.strokeStyle = col.text; g.lineWidth = 1; g.setLineDash([3, 3]);
      g.beginPath(); g.moveTo(x, T); g.lineTo(x, H - B); g.stroke(); g.setLineDash([]);
      const vals = [];
      for (const [r, color] of [[this.cur, col.s1], [this.prev, col.s2]]) {
        if (!r) continue;
        const k = nearest(r.t, this.hoverT);
        if (k < 0) continue;
        const y = r.v[i][k];
        if (y == null) continue;
        g.fillStyle = color; g.strokeStyle = col.surf; g.lineWidth = 2;
        g.beginPath(); g.arc(sx(r.t[k]), sy(Math.min(hi, Math.max(lo, y))), 4, 0, Math.PI * 2); g.fill(); g.stroke();
        vals.push(`<span style="color:${color}">●</span> ${fmtVal(y)} ${c.unit}`);
      }
      if (vals.length && this.hoverIdx === i) {
        tip.hidden = false;
        tip.innerHTML = `t ${this.hoverT.toFixed(2)} s<br>${vals.join('<br>')}`;
        const left = Math.min(W - 110, Math.max(0, x + 10));
        tip.style.left = left + 'px'; tip.style.top = '22px';
      } else tip.hidden = true;
    } else tip.hidden = true;
  }
}

function nearest(ts, t) {
  if (!ts.length) return -1;
  let lo = 0, hi = ts.length - 1;
  if (t >= ts[hi]) return hi;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (ts[m] <= t) lo = m; else hi = m; }
  return t - ts[lo] < ts[hi] - t ? lo : hi;
}
function niceStep(span, n) {
  const raw = span / Math.max(1, n), p = 10 ** Math.floor(Math.log10(raw)), f = raw / p;
  return (f < 1.5 ? 1 : f < 3 ? 2 : f < 7 ? 5 : 10) * p;
}
function niceTicks(lo, hi, n) {
  const st = niceStep(hi - lo, n), out = [];
  for (let v = Math.floor(lo / st) * st; v <= hi + st * 0.999; v += st) out.push(+v.toPrecision(10));
  return out;
}
function niceCeil(v) { const st = niceStep(v, 4); return Math.ceil(v / st) * st; }
function fmtTick(v) { const a = Math.abs(v); return a >= 1000 ? (v / 1000).toFixed(a >= 10000 ? 0 : 1) + 'k' : a >= 10 || v === 0 ? v.toFixed(0) : a >= 1 ? v.toFixed(1).replace(/\.0$/, '') : v.toPrecision(2); }
function fmtVal(v) { const a = Math.abs(v); return a >= 100 ? v.toFixed(0) : a >= 10 ? v.toFixed(1) : v.toFixed(2); }
