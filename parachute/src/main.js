import { defaultConfig, SCENARIOS } from './data.js';
import { createSim } from './deploy.js';
import { Renderer, RAMP_CSS } from './render.js';
import { Charts } from './charts.js';
import { buildPanel } from './ui.js';

const $ = (id) => document.getElementById(id);
const app = {
  cfg: defaultConfig(), sim: null, playing: true, timeScale: 1, acc: 0, rows: [],
  scenario: 'class-toss', landedAt: null, simSecs: 0, wallSecs: 0, stepMs: 0,
};

// ---------------------------------------------------------------- theme
const root = document.documentElement;
try { const th = localStorage.getItem('chute.theme'); if (th) root.dataset.theme = th; } catch { /* storage unavailable */ }
$('btnTheme').onclick = () => {
  const dark = root.dataset.theme ? root.dataset.theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
  root.dataset.theme = dark ? 'light' : 'dark';
  try { localStorage.setItem('chute.theme', root.dataset.theme); } catch { /* ignore */ }
  charts.dirty = true; charts.draw(true);
};

// ---------------------------------------------------------------- scenario list
const scenSel = $('scenario');
for (const [k, s] of Object.entries(SCENARIOS)) { const o = document.createElement('option'); o.value = k; o.textContent = s.name; scenSel.appendChild(o); }
const custom = document.createElement('option'); custom.value = 'custom'; custom.textContent = 'Custom setup'; custom.hidden = true; scenSel.appendChild(custom);
scenSel.onchange = () => {
  if (scenSel.value === 'custom') return;
  loadScenario(scenSel.value);
};
function loadScenario(key) {
  app.scenario = key;
  app.cfg = defaultConfig();
  SCENARIOS[key].apply(app.cfg);
  scenSel.value = key; custom.hidden = true;
  panel.refresh();
  rebuild();
}
function markCustom() { custom.hidden = false; scenSel.value = 'custom'; app.scenario = 'custom'; }

// ---------------------------------------------------------------- view
const renderer = new Renderer($('gl'), $('viewport'));
const charts = new Charts($('charts'));
const panel = buildPanel({
  tabs: $('tabs'), body: $('tabbody'), getCfg: () => app.cfg,
  onChange: (f, section) => {
    markCustom();
    if (/\.(color|opacity)$/.test(f.path)) { renderer.applyMaterialLook(); return; }
    if (section.mode === 'rebuild') { scheduleRebuild(); return; }
    if (f.reset) { flash('Applies on restart'); return; }
    if ((section.id === 'env' || section.id === 'solver') && app.sim) {
      app.sim.updateDerived();
      renderer.setGroundLook();
      updateDerived();
    }
  },
});

let rebuildTimer = null;
function scheduleRebuild() {
  clearTimeout(rebuildTimer);
  rebuildTimer = setTimeout(rebuild, 400);
}

function rebuild() {
  $('busy').hidden = false;
  setTimeout(() => {
    try {
      const t0 = performance.now();
      app.sim = createSim(app.cfg);
      app.buildMs = performance.now() - t0;
    } catch (e) {
      console.error(e);
      flash('Could not build: ' + e.message);
      $('busy').hidden = true;
      return;
    }
    renderer.setSim(app.sim);
    charts.newRun();
    app.rows = [];
    app.acc = 0; app.landedAt = null; app.simSecs = 0; app.wallSecs = 0;
    record();
    updateDerived();
    updateTexts(true);
    $('busy').hidden = true;
  }, 30);
}

// ---------------------------------------------------------------- transport
const playIcon = $('icoPlay');
function setPlaying(p) {
  app.playing = p;
  playIcon.innerHTML = p ? '<path class="fill" d="M6 4h4v16H6zM14 4h4v16h-4z"/>' : '<path class="fill" d="M7 4l13 8-13 8z"/>';
}
$('btnPlay').onclick = () => { if (!app.playing && app.landedAt != null && app.sim.t - app.landedAt > 2) { rebuild(); setPlaying(true); return; } setPlaying(!app.playing); };
$('btnReset').onclick = () => { rebuild(); setPlaying(true); };
$('btnStep').onclick = () => { setPlaying(false); stepOnce(); renderer.update(); updateTexts(true); };
$('speed').onchange = (e) => { app.timeScale = +e.target.value; };
$('colorMode').onchange = (e) => { renderer.colorMode = e.target.value; renderer.update(); updateLegend(); };
for (const [id, key] of [['camFollow', 'follow'], ['showWind', 'showWind'], ['showTrail', 'showTrail']]) {
  $(id).onclick = () => { renderer[key] = !renderer[key]; $(id).classList.toggle('on', renderer[key]); };
}
$('camReset').onclick = () => renderer.frame();
addEventListener('keydown', (e) => {
  if (e.target.closest('input, select, textarea')) return;
  if (e.code === 'Space') { e.preventDefault(); $('btnPlay').click(); }
  else if (e.key === 'r' || e.key === 'R') $('btnReset').click();
  else if (e.key === '.') $('btnStep').click();
});

// ---------------------------------------------------------------- save / load / export
function download(name, text, type) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
$('btnSave').onclick = () => download('chute-config.json', JSON.stringify(app.cfg, null, 2), 'application/json');
$('btnLoad').onclick = () => $('fileLoad').click();
$('fileLoad').onchange = async (e) => {
  const f = e.target.files[0];
  if (!f) return;
  try {
    const loaded = JSON.parse(await f.text());
    app.cfg = deepMerge(defaultConfig(), loaded);
    markCustom(); panel.refresh(); rebuild();
  } catch (err) { flash('Invalid config file'); }
  e.target.value = '';
};
$('btnCsv').onclick = () => {
  const cols = ['t', 'x', 'y', 'z', 'vx', 'vy', 'vz', 'alt', 'speed', 'drag_N', 'Cd', 'inflation', 'openness', 'Pcav_Pa', 'tension_N', 'qTot_C', 'qAbs_C', 'sigmaMax_Cm2', 'maxStaticF_N', 'selfContacts', 'state'];
  const lines = [cols.join(',')].concat(app.rows.map((r) => r.join(',')));
  download('chute-run.csv', lines.join('\n'), 'text/csv');
};
function deepMerge(a, b) {
  for (const k of Object.keys(b)) {
    if (b[k] && typeof b[k] === 'object' && !Array.isArray(b[k]) && a[k] && typeof a[k] === 'object') deepMerge(a[k], b[k]);
    else a[k] = b[k];
  }
  return a;
}

// ---------------------------------------------------------------- stepping
function stepOnce() {
  const t0 = performance.now();
  app.sim.stepFrame();
  const ms = performance.now() - t0;
  app.stepMs = app.stepMs ? app.stepMs * 0.9 + ms * 0.1 : ms;
  record();
  if (app.sim.landed && app.landedAt == null) app.landedAt = app.sim.t;
}
function record() {
  const s = app.sim, n = s.now, b = s.ball;
  if (!n) return;
  charts.push(n);
  const r6 = (v) => (Number.isFinite(v) ? +v.toPrecision(6) : '');
  app.rows.push([r6(n.t), r6(b.x[0]), r6(b.x[1]), r6(b.x[2]), r6(b.v[0]), r6(b.v[1]), r6(b.v[2]), r6(n.alt), r6(n.speed), r6(n.drag), r6(n.Cd), r6(n.infl), r6(n.open), r6(n.Pcav), r6(n.tension), r6(n.qTot), r6(n.qAbs), r6(n.sMax), r6(n.maxStaticF), n.selfContacts, n.state]);
}

let last = performance.now(), lastText = 0;
function loop(now) {
  const real = Math.min(0.1, (now - last) / 1000);
  last = now;
  const s = app.sim;
  if (s && app.playing) {
    const dt = s.cfg.solver.frameDt;
    app.acc += real * app.timeScale;
    const t0 = performance.now();
    let steps = 0;
    while (app.acc >= dt) {
      stepOnce(); steps++;
      app.acc -= dt;
      if (performance.now() - t0 > 28) { app.acc = Math.min(app.acc, dt); break; }
    }
    app.simSecs += steps * dt; app.wallSecs += real;
    if (steps) { renderer.update(); renderer.stepTracers(steps * dt); }
    // stop a couple of seconds after touchdown (the ball has rolled to rest by then)
    if (app.landedAt != null && s.t - app.landedAt > 2.5 && !s.cfg.deploy.windTunnel) setPlaying(false);
  }
  renderer.render(real);
  charts.draw();
  if (now - lastText > 160) { updateTexts(); lastText = now; }
  requestAnimationFrame(loop);
}

// ---------------------------------------------------------------- text panels
const STATE_COL = { packed: 'var(--text-tertiary)', inflating: 'var(--warn)', open: 'var(--good)', collapsed: 'var(--bad)', inverted: 'var(--bad)', landed: 'var(--accent)' };
const STATE_TXT = { packed: 'Packed / streamer', inflating: 'Inflating', open: 'Open', collapsed: 'Collapsed', inverted: 'Partial inversion', landed: 'Landed' };
const f = (v, d = 2) => (v == null || !Number.isFinite(v) ? '—' : v.toFixed(d));
const si = (v, unit, d = 2) => {
  if (v == null || !Number.isFinite(v)) return '—';
  const a = Math.abs(v);
  const pre = [[1e-9, 'n'], [1e-6, 'µ'], [1e-3, 'm'], [1, ''], [1e3, 'k']];
  let p = pre[3];
  for (const q of pre) if (a >= q[0] * 0.9999) p = q;
  if (a === 0) p = pre[3];
  return (v / p[0]).toFixed(d) + ' ' + p[1] + unit;
};
const row = (k, v, cls = '') => `<div class="row"><span class="k">${k}</span><span class="v ${cls}">${v}</span></div>`;

function updateTexts(force) {
  const s = app.sim;
  if (!s || !s.now) return;
  const n = s.now, st = s.stats, c = s.cfg;
  const tunnel = c.deploy.windTunnel;
  $('hud').innerHTML =
    `<div class="state"><i style="background:${STATE_COL[n.state] || 'gray'}"></i>${STATE_TXT[n.state] || n.state}</div>` +
    (tunnel
      ? `<div class="big">${f(n.drag * 1e3, 1)}<small>mN drag</small></div><div class="big">${f(n.Cd, 3)}<small>Cd₀</small></div>`
      : `<div class="big">${f(n.alt, 2)}<small>m</small></div><div class="big">${f(-n.vy, 2)}<small>m/s ↓</small></div>`) +
    `<div class="big" style="font-size:14px">t ${f(n.t, 2)}<small>s</small></div>`;
  const sigmaFrac = n.sMax / Math.max(1e-12, n.sigmaBd);
  const stressFrac = n.maxStress / Math.max(1e-9, n.stressLimit);
  $('telemetry').innerHTML = [
    row('Speed', f(n.speed) + ' m/s'),
    row('Drift', f(n.drift) + ' m'),
    row('Rel. airspeed', f(n.vr) + ' m/s'),
    row('Aero drag', si(n.drag, 'N')),
    row('Drag coeff. Cd₀', n.state === 'landed' || n.vr < 0.3 ? '—' : f(n.Cd, 3)),
    row('Inflation', f(n.infl * 100, 0) + ' %'),
    row('Mouth openness', f(n.open * 100, 0) + ' %'),
    row('Cavity pressure', f(n.Pcav, 3) + ' Pa'),
    row('Added air mass', f(n.addedMass * 1e3, 2) + ' g'),
    row('Riser tension', si(n.tension, 'N')),
    row('Max line tension', si(st.maxLineT, 'N'), st.maxLineT > c.lines.material.breakForce * 0.7 ? 'warn' : ''),
    row('Fabric tension', `${f(n.maxStress, 2)} N/m (${f(stressFrac * 100, 1)} %)`, stressFrac > 0.7 ? 'bad' : ''),
    row('Canopy net charge', si(n.qTot, 'C')),
    row('Canopy |charge|', si(n.qAbs, 'C')),
    row('Peak σ / breakdown', f(sigmaFrac * 100, 0) + ' %', sigmaFrac > 0.95 ? 'warn' : ''),
    row('Max static force', si(n.maxStaticF, 'N')),
    row('Ball charge', si(n.ballQ, 'C')),
    row('Ball Re / Cd', `${f(n.Re, 0)} / ${f(n.ballCd, 2)}`),
    row('Ball spin', f(n.spin, 1) + ' rad/s'),
    row('Cloth contacts', String(n.selfContacts)),
  ].join('');
  // outcome
  const tOpen = s.tOpen, landV = s.landed ? s.landV : null;
  $('summary').innerHTML = [
    row('Time to open', tOpen != null ? f(tOpen, 2) + ' s' : (s.state === 'inverted' ? 'inverted' : 'not yet'), tOpen != null ? 'good' : ''),
    row('Altitude at opening', s.openAlt != null ? f(s.openAlt, 2) + ' m' : '—'),
    row('Height lost to open', s.openAlt != null ? f(s.startAlt - s.openAlt + Math.max(0, st.maxAlt - s.startAlt), 2) + ' m' : '—'),
    row('Terminal velocity', st.vtAvg != null ? f(st.vtAvg, 2) + ' m/s' : '—'),
    row('Avg. Cd₀ (open)', st.cdAvg != null ? f(st.cdAvg, 3) : '—'),
    row('Apogee', f(st.maxAlt, 2) + ' m'),
    row('Peak opening load', f(st.peakG, 1) + ' g'),
    row('Max speed', f(st.maxSpeed, 2) + ' m/s'),
    row('Corona sparks', String(st.sparks)),
    row(tunnel ? 'Tunnel time' : 'Flight time', s.landed ? f(s.landT, 2) + ' s' : f(n.t, 2) + ' s'),
    row('Touchdown speed', landV != null ? f(landV, 2) + ' m/s' : '—', landV != null ? (landV < 1.5 ? 'good' : landV < 3 ? 'warn' : 'bad') : ''),
  ].join('');
  // events
  const ev = s.events;
  if (force || ev.length !== app.evN) {
    app.evN = ev.length;
    $('events').innerHTML = ev.map((e) => `<li><b>${e.t.toFixed(2)}s</b><span>${escapeHtml(e.msg)}</span></li>`).join('');
  }
  const rt = app.wallSecs > 0.5 ? app.simSecs / app.wallSecs : null;
  $('perf').textContent = `${s.nc} cloth nodes · ${c.solver.substeps} substeps · ${f(app.stepMs, 1)} ms/frame` + (rt != null && app.playing ? ` · ${f(rt, 2)}× real time` : '');
  if (app.wallSecs > 3) { app.simSecs *= 0.5; app.wallSecs *= 0.5; }
  updateLegend();
}

function updateLegend() {
  const L = renderer.legendInfo, el = $('colorLegend');
  if (!L || renderer.colorMode === 'material') { el.innerHTML = ''; return; }
  const ramp = RAMP_CSS[L.kind];
  const fm = (v) => (Math.abs(v) >= 100 ? v.toFixed(0) : Math.abs(v) >= 1 ? v.toFixed(1) : v.toFixed(2));
  el.innerHTML = `<div>${L.label}${L.unit ? ` (${L.unit})` : ''}</div><div class="bar" style="background:${ramp}"></div>` +
    `<div class="ends"><span>${fm(L.lo)}</span>${L.kind === 'div' ? '<span>0</span>' : ''}<span>${fm(L.hi)}</span></div>`;
}

function updateDerived() {
  const s = app.sim; if (!s) return;
  const a = s.atm, c = s.cfg, m = c.canopy.material;
  const canopyMass = m.arealDensity * s.mesh.clothArea;
  const total = s.totalMass();
  const S0 = s.mesh.S0;
  const vEst = Math.sqrt((2 * total * a.g) / (a.rho * 0.75 * S0));
  const tauAir = a.airTau;
  $('derived').innerHTML = [
    row('Air density ρ', f(a.rho, 4) + ' kg/m³'),
    row('Pressure', f(a.p / 1000, 2) + ' kPa'),
    row('Viscosity μ', f(a.mu * 1e6, 2) + ' µPa·s'),
    row('Breakdown field', f(a.Ebd / 1e6, 2) + ' MV/m'),
    row('Max σ (corona)', f(a.sigmaBd * 1e6, 1) + ' µC/m²'),
    row('Air discharge τ', tauAir > 120 ? f(tauAir / 60, 1) + ' min' : f(tauAir, 1) + ' s'),
    row('Fabric log₁₀ Rs', f(s.logRs, 1) + ' Ω/□', s.logRs < 11 ? 'good' : s.logRs > 13 ? 'warn' : ''),
    row('Flat canopy area', f(S0 * 1e4, 0) + ' cm²'),
    row('Canopy mass', f(canopyMass * 1e3, 2) + ' g'),
    row('System mass', f(total * 1e3, 2) + ' g'),
    row('Est. descent (Cd 0.75)', f(vEst, 2) + ' m/s'),
    row('Handling charge (mean)', s.autoSigma && c.stat.mode === 'auto' ? `${f(s.autoSigma.mean * 1e6, 2)} µC/m²` : '—'),
  ].join('');
}

function escapeHtml(t) { return String(t).replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch])); }
let flashT = null;
function flash(msg) {
  let el = $('flash');
  if (!el) { el = document.createElement('div'); el.id = 'flash'; el.className = 'perf'; el.style.cssText = 'top:10px;bottom:auto;left:50%;right:auto;transform:translateX(-50%);font-size:12px'; $('viewport').appendChild(el); }
  el.textContent = msg; el.hidden = false;
  clearTimeout(flashT); flashT = setTimeout(() => { el.hidden = true; }, 2200);
}

// ---------------------------------------------------------------- go
setPlaying(true);
loadScenario('class-toss');
requestAnimationFrame(loop);
