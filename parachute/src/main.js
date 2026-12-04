import { defaultConfig, SCENARIOS } from './data.js';
import { createSim, bakeKey, packBake, unpackBake } from './deploy.js';
import { Renderer, RAMP_CSS } from './render.js';
import { Charts } from './charts.js';
import { buildPanel } from './ui.js';

const $ = (id) => document.getElementById(id);
const app = {
  cfg: defaultConfig(), sim: null, playing: true, timeScale: 1, acc: 0, rows: [],
  scenario: 'reno-toss', landedAt: null, simSecs: 0, wallSecs: 0, stepMs: 0,
  // replay: every simulated frame is recorded; `view` is the recorded frame on screen while
  // scrubbing / replaying (null = live), `replaying` plays the recording back without simulating
  rec: [], view: null, replaying: false, repAcc: 0, exporting: null,
};
const REC_MAX = 6000; // ~100 s at 60 fps (≈13 kB per frame)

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

// ---------------------------------------------------------------- baked packings
// The packing pre-simulation (hanging / folding / wrapping) is the slow part of a restart, and it
// only depends on geometry and the packing settings, so its result is kept in memory and in
// localStorage: restarting the same setup is instant, even after reopening the app.
const bakeCache = (() => {
  const mem = new Map();
  const hash = (s) => { let h = 0x811c9dc5; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); } return (h >>> 0).toString(16).padStart(8, '0'); };
  const idx = () => { try { return JSON.parse(localStorage.getItem('chute.bakes') || '[]'); } catch { return []; } };
  return {
    has(key) { return mem.has(key) || this.get(key) != null; },
    get(key) {
      if (mem.has(key)) return mem.get(key);
      try {
        const raw = localStorage.getItem('chute.bake.' + hash(key));
        if (!raw) return null;
        const o = JSON.parse(raw);
        if (o.key !== key) return null;
        const snap = unpackBake(o.snap);
        if (snap) mem.set(key, snap);
        return snap;
      } catch { return null; }
    },
    set(key, snap) {
      mem.set(key, snap);
      try {
        const h = hash(key), list = idx().filter((x) => x !== h);
        list.push(h);
        while (list.length > 24) localStorage.removeItem('chute.bake.' + list.shift());
        localStorage.setItem('chute.bake.' + h, JSON.stringify({ key, snap: packBake(snap) }));
        localStorage.setItem('chute.bakes', JSON.stringify(list));
      } catch { /* quota or storage unavailable: memory cache still works */ }
    },
  };
})();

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
  if (app.exporting) stopExport(false);
  const cached = bakeCache.has(bakeKey(app.cfg));
  const go = () => {
    try {
      const t0 = performance.now();
      app.sim = createSim(app.cfg, bakeCache);
      app.buildMs = performance.now() - t0;
    } catch (e) {
      console.error(e);
      flash('Could not build: ' + e.message);
      $('busy').hidden = true;
      return;
    }
    renderer.setSim(app.sim);
    charts.newRun();
    app.rows = []; app.rec = []; app.view = null; app.replaying = false;
    app.acc = 0; app.landedAt = null; app.simSecs = 0; app.wallSecs = 0;
    record();
    updateDerived();
    updateTexts(true);
    updateScrub();
    $('busy').hidden = true;
  };
  if (cached) { go(); return; }
  $('busy').hidden = false;
  setTimeout(go, 30);
}

// ---------------------------------------------------------------- transport
const playIcon = $('icoPlay');
function setPlaying(p) {
  app.playing = p;
  if (p) { app.replaying = false; app.view = null; }
  drawPlayIcon();
}
function drawPlayIcon() {
  const on = app.playing || app.replaying;
  playIcon.innerHTML = on ? '<path class="fill" d="M6 4h4v16H6zM14 4h4v16h-4z"/>' : '<path class="fill" d="M7 4l13 8-13 8z"/>';
}
function atLiveEnd() { return app.view == null || app.view >= app.rec.length - 1; }
function finished() { return app.landedAt != null && app.sim.t - app.landedAt > 2 && !app.sim.cfg.deploy.windTunnel; }
// Play: from a scrubbed position the recording plays back from there and joins the live
// simulation when it catches up; from the live end it simulates; after touchdown it restarts.
function startPlayback() {
  if (!atLiveEnd()) { app.replaying = true; app.repAcc = 0; drawPlayIcon(); return; }
  if (finished()) { rebuild(); setPlaying(true); return; }
  setPlaying(true);
}
function pausePlayback() { app.playing = false; app.replaying = false; drawPlayIcon(); }
$('btnPlay').onclick = () => { if (app.exporting) return; if (app.playing || app.replaying) pausePlayback(); else startPlayback(); };
$('btnReset').onclick = () => { rebuild(); setPlaying(true); };
$('btnStep').onclick = () => { if (app.exporting) return; pausePlayback(); if (!atLiveEnd()) { showFrame(app.view + 1); return; } app.view = null; stepOnce(); renderer.update(); updateTexts(true); updateScrub(); };
$('speed').onchange = (e) => { app.timeScale = +e.target.value; };
$('colorMode').onchange = (e) => { renderer.colorMode = e.target.value; refreshView(); updateLegend(); };
for (const [id, key] of [['camFollow', 'follow'], ['showWind', 'showWind'], ['showTrail', 'showTrail']]) {
  $(id).onclick = () => { renderer[key] = !renderer[key]; $(id).classList.toggle('on', renderer[key]); };
}
$('camReset').onclick = () => renderer.frame();
addEventListener('keydown', (e) => {
  if (e.target.closest('input, select, textarea')) return;
  if (e.code === 'Space') { e.preventDefault(); $('btnPlay').click(); }
  else if (e.key === 'r' || e.key === 'R') $('btnReset').click();
  else if (e.key === '.') $('btnStep').click();
  else if (e.key === ',') { pausePlayback(); if (app.rec.length) showFrame(Math.max(0, (app.view ?? app.rec.length - 1) - 1)); }
  else if (e.key === 'Home') { pausePlayback(); if (app.rec.length) showFrame(0); }
  else if (e.key === 'End') { pausePlayback(); if (app.rec.length) showFrame(app.rec.length - 1); }
});

// ---------------------------------------------------------------- replay
const scrub = $('scrub'), scrubT = $('scrubT');
function snapshot(s) {
  const nc = s.nc, ns = s.sI.length, sub = Math.max(1, Math.round(s.cfg.solver.substeps)), h = s.cfg.solver.frameDt / sub, ih2 = 1 / (h * h);
  const sT = new Float32Array(ns);
  for (let k = 0; k < ns; k++) sT[k] = Math.max(0, -s.sT[k] * ih2);
  const ex = new Float32Array(s.triN.length);
  if (s.exposure) for (let k = 0; k < ex.length; k++) ex[k] = Math.max(s.exposure[k], s.exposure2[k]);
  return {
    t: s.t, x: Float32Array.from(s.x), ball: { x: [...s.ball.x], q: [...s.ball.q] }, sT, sAlive: Uint8Array.from(s.sAlive),
    triN: Float32Array.from(s.triN), q: Float32Array.from(s.q.subarray(0, nc)), nodeStress: Float32Array.from(s.nodeStress), ex,
    now: s.now, state: s.state, trailN: renderer.trailN || 0, events: s.events.length,
  };
}
function updateScrub() {
  const n = app.rec.length;
  scrub.max = Math.max(0, n - 1);
  scrub.value = app.view == null ? Math.max(0, n - 1) : app.view;
  const t = n ? app.rec[+scrub.value].t : 0;
  scrubT.textContent = `${t.toFixed(2)} s / ${n ? app.rec[n - 1].t.toFixed(2) : '0.00'} s`;
  $('btnReplay').disabled = n < 2;
  $('btnVideo').disabled = n < 2 && !app.exporting;
  $('timeline').classList.toggle('viewing', app.view != null);
}
function showFrame(k) {
  if (!app.rec.length) return;
  k = Math.max(0, Math.min(app.rec.length - 1, Math.round(k)));
  app.view = k;
  const fr = app.rec[k];
  renderer.update(false, fr);
  renderer.trail.geometry.setDrawRange(0, Math.min(fr.trailN, renderer.trailN || 0));
  updateTexts(true, fr);
  updateScrub();
}
function refreshView() { if (app.view != null) showFrame(app.view); else renderer.update(); }
scrub.oninput = () => { if (app.exporting) return; pausePlayback(); showFrame(+scrub.value); };
$('btnReplay').onclick = () => {
  if (app.exporting || app.rec.length < 2) return;
  app.playing = false;
  showFrame(0);
  app.replaying = true; app.repAcc = 0;
  drawPlayIcon();
};

// ---------------------------------------------------------------- save / load / export
function download(name, data, type) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(data instanceof Blob ? data : new Blob([data], { type }));
  a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}
const stamp = () => new Date().toISOString().slice(0, 19).replace(/[T:]/g, '-');
const runName = () => (app.scenario === 'custom' ? 'custom' : app.scenario) + '-' + stamp();
$('btnSave').onclick = () => download('chute-config.json', JSON.stringify(app.cfg, null, 2), 'application/json');
$('btnLoad').onclick = () => $('fileLoad').click();
$('fileLoad').onchange = async (e) => {
  const f = e.target.files[0];
  if (!f) return;
  try {
    const loaded = JSON.parse(await f.text());
    delete loaded._run;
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

// Settings summary burned into exported videos (and shown in the export JSON).
function settingsLines(cfg) {
  const c = cfg.canopy, l = cfg.lines, p = cfg.payload, e = cfg.env, d = cfg.deploy;
  const shape = c.shape === 'circle' ? `${(c.size * 100).toFixed(0)} cm circle` : `${(c.size * 100).toFixed(0)} cm ${c.shape}${c.shape === 'ellipse' || c.shape === 'rectangle' ? ` ×${c.aspect}` : ''}`;
  const dome = c.preform > 0 ? `, ${c.preform}° dome` : '';
  const vent = c.vent > 0.005 ? `, ${(c.vent * 100).toFixed(1)} cm vent` : '';
  const launch = d.windTunnel ? `Wind tunnel ${d.tunnelSpeed} m/s` : `${d.state}, ${d.height} m` + (d.launchSpeed > 0 ? `, thrown ${d.launchSpeed} m/s at ${d.launchElev}°` : ', dropped');
  const wind = e.windSpeed > 0 ? `, wind ${e.windSpeed} m/s` : '';
  return [
    `${app.scenario === 'custom' ? 'Custom setup' : SCENARIOS[app.scenario]?.name || app.scenario}`,
    `Canopy: ${shape}${dome}${vent} — ${c.material.name}`,
    `Lines: ${l.count} × ${(l.length * 100).toFixed(0)} cm ${l.material.name}${l.riser > 0.005 ? `, riser ${(l.riser * 100).toFixed(0)} cm` : ''}`,
    `Payload: ${p.name}${p.charge ? `, ${p.charge} nC` : ''}`,
    `Air: ${e.name || e.preset}${wind}${e.updraft ? `, updraft ${e.updraft} m/s` : ''}`,
    `Launch: ${launch}`,
  ];
}

// ---------------------------------------------------------------- video export
// Replays the recording at 1× while a MediaRecorder captures a 2-D canvas: the 3-D view plus a
// HUD and a settings caption, so the video explains itself. The config (with the outcome) is
// saved alongside as JSON so the run can be reloaded.
const VIDEO_MIMES = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm', 'video/mp4'];
$('btnVideo').onclick = () => { if (app.exporting) stopExport(true); else startExport(); };
function startExport() {
  if (app.rec.length < 2) { flash('Nothing recorded yet'); return; }
  const mime = VIDEO_MIMES.find((m) => window.MediaRecorder && MediaRecorder.isTypeSupported(m));
  if (!mime) { flash('Video recording is not supported in this browser'); return; }
  const gl = $('gl');
  const scale = Math.min(1, 1920 / Math.max(1, gl.width));
  const cv = document.createElement('canvas');
  cv.width = Math.round(gl.width * scale); cv.height = Math.round(gl.height * scale);
  const ctx = cv.getContext('2d');
  const stream = cv.captureStream(0);
  const track = stream.getVideoTracks()[0];
  const rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 12e6 });
  const chunks = [];
  rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
  rec.onstop = () => {
    const ex = app.exporting; app.exporting = null;
    $('btnVideo').textContent = 'Export video'; $('btnVideo').classList.remove('rec');
    updateScrub();
    if (!ex || !ex.keep) return;
    const name = runName();
    download(name + (mime.startsWith('video/mp4') ? '.mp4' : '.webm'), new Blob(chunks, { type: mime }));
    const s = app.sim;
    const meta = { ...app.cfg, _run: { scenario: app.scenario, settings: settingsLines(app.cfg), exported: new Date().toISOString(), events: s.events, outcome: { ...s.stats, tOpen: s.tOpen, landT: s.landT ?? null, landV: s.landV ?? null, flightTime: s.landed ? s.landT : s.t } } };
    setTimeout(() => download(name + '.json', JSON.stringify(meta, null, 2), 'application/json'), 700);
    flash('Video and settings saved');
  };
  const savedScale = app.timeScale;
  app.exporting = { rec, track, cv, ctx, keep: true, savedScale, lines: settingsLines(app.cfg) };
  app.timeScale = 1;
  app.playing = false;
  showFrame(0);
  app.replaying = true; app.repAcc = 0;
  drawPlayIcon();
  $('btnVideo').textContent = 'Stop export'; $('btnVideo').classList.add('rec');
  rec.start(250);
}
function stopExport(keep) {
  const ex = app.exporting;
  if (!ex) return;
  ex.keep = keep;
  app.timeScale = ex.savedScale;
  app.replaying = false; drawPlayIcon();
  if (ex.rec.state !== 'inactive') ex.rec.stop(); else ex.rec.onstop();
}
function captureFrame() {
  const ex = app.exporting, gl = $('gl'), cv = ex.cv, ctx = ex.ctx;
  const W = cv.width, H = cv.height;
  ctx.drawImage(gl, 0, 0, W, H);
  const fr = app.rec[app.view ?? app.rec.length - 1], n = fr.now;
  const k = Math.max(0.6, Math.min(1.6, W / 1200));
  // HUD
  ctx.font = `600 ${Math.round(26 * k)}px ${getComputedStyle(document.body).fontFamily}`;
  ctx.textBaseline = 'top';
  const hud = app.cfg.deploy.windTunnel
    ? [`t ${n.t.toFixed(2)} s`, `${(n.drag * 1e3).toFixed(1)} mN drag`, `Cd ${Number.isFinite(n.Cd) ? n.Cd.toFixed(3) : '—'}`]
    : [`t ${n.t.toFixed(2)} s`, `${n.alt.toFixed(2)} m`, `${(-n.vy).toFixed(2)} m/s ↓`, `${(n.infl * 100).toFixed(0)} % inflated`];
  const STATE = { packed: 'Packed', inflating: 'Inflating', open: 'Open', collapsed: 'Collapsed', inverted: 'Partial inversion', landed: 'Landed' };
  hud.unshift(STATE[fr.state] || fr.state);
  let y = 14 * k;
  for (const [i, line] of hud.entries()) {
    ctx.font = `${i ? 600 : 700} ${Math.round((i ? 24 : 20) * k)}px ${getComputedStyle(document.body).fontFamily}`;
    const w = ctx.measureText(line).width;
    ctx.fillStyle = 'rgba(20,22,26,0.62)'; ctx.fillRect(12 * k, y - 4 * k, w + 20 * k, (i ? 32 : 28) * k);
    ctx.fillStyle = '#fff'; ctx.fillText(line, 22 * k, y);
    y += (i ? 36 : 32) * k;
  }
  // settings caption
  ctx.font = `${Math.round(15 * k)}px ${getComputedStyle(document.body).fontFamily}`;
  const lh = 20 * k, lines = ex.lines, bh = lines.length * lh + 16 * k;
  ctx.fillStyle = 'rgba(20,22,26,0.72)'; ctx.fillRect(0, H - bh, W, bh);
  ctx.fillStyle = '#fff';
  for (const [i, line] of lines.entries()) {
    if (i === 0) ctx.font = `700 ${Math.round(16 * k)}px ${getComputedStyle(document.body).fontFamily}`;
    else ctx.font = `${Math.round(15 * k)}px ${getComputedStyle(document.body).fontFamily}`;
    ctx.fillText(line, 16 * k, H - bh + 8 * k + i * lh);
  }
  ctx.font = `${Math.round(12 * k)}px ${getComputedStyle(document.body).fontFamily}`;
  ctx.fillStyle = 'rgba(255,255,255,0.7)';
  const tag = 'Chute Lab';
  ctx.fillText(tag, W - ctx.measureText(tag).width - 14 * k, H - 18 * k);
  ex.track.requestFrame();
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
  if (app.rec.length < REC_MAX) app.rec.push(snapshot(s));
}

let last = performance.now(), lastText = 0, lastScrub = 0;
function loop(now) {
  const real = Math.min(0.1, (now - last) / 1000);
  last = now;
  const s = app.sim;
  if (s && app.replaying) {
    // play the recording back; when it reaches the live end, carry on simulating
    const dt = s.cfg.solver.frameDt;
    app.repAcc += real * app.timeScale;
    let k = app.view ?? 0, steps = 0;
    while (app.repAcc >= dt && k < app.rec.length - 1) { k++; steps++; app.repAcc -= dt; }
    if (steps) { showFrame(k); renderer.stepTracers(steps * dt); }
    if (k >= app.rec.length - 1) {
      if (app.exporting) { renderer.render(real); captureFrame(); stopExport(true); }
      else if (finished()) pausePlayback();
      else setPlaying(true);
    }
  } else if (s && app.playing) {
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
    if (now - lastScrub > 100) { updateScrub(); lastScrub = now; }
  }
  renderer.render(real);
  if (app.exporting && app.replaying) captureFrame();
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

// frame: a recorded frame to show instead of the live state (scrubbing / replay)
function updateTexts(force, frame) {
  const s = app.sim;
  if (!s || !s.now) return;
  if (!frame && app.view != null && app.rec[app.view]) frame = app.rec[app.view];
  const n = frame ? frame.now : s.now, st = s.stats, c = s.cfg;
  const tunnel = c.deploy.windTunnel;
  const replayTag = frame && app.view != null && app.view < app.rec.length - 1 ? `<div class="state replay"><i></i>${app.exporting ? 'Exporting video' : 'Replay'}</div>` : '';
  $('hud').innerHTML = replayTag +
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
    row('Cloth crossings fixed', String(n.crossings ?? 0)),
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
    row(tunnel ? 'Tunnel time' : 'Flight time', s.landed ? f(s.landT, 2) + ' s' : f(s.now.t, 2) + ' s'),
    row('Touchdown speed', landV != null ? f(landV, 2) + ' m/s' : '—', landV != null ? (landV < 1.5 ? 'good' : landV < 3 ? 'warn' : 'bad') : ''),
  ].join('');
  // events (up to the frame being shown)
  const ev = frame ? s.events.slice(0, frame.events) : s.events;
  if (force || ev.length !== app.evN) {
    app.evN = ev.length;
    $('events').innerHTML = ev.map((e) => `<li><b>${e.t.toFixed(2)}s</b><span>${escapeHtml(e.msg)}</span></li>`).join('');
  }
  const rt = app.wallSecs > 0.5 ? app.simSecs / app.wallSecs : null;
  $('perf').textContent = `${s.nc} cloth nodes · ${c.solver.substeps} substeps · ${f(app.stepMs, 1)} ms/frame` + (rt != null && app.playing ? ` · ${f(rt, 2)}× real time` : '') + (s.bakedFromCache ? ' · packing from cache' : '');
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
// URL parameters (for sharing / headless checks): ?scenario=<key>&t=<seconds>&pause=1&k.e.y=value
const params = new URLSearchParams(location.search);
setPlaying(true);
loadScenario(SCENARIOS[params.get('scenario')] ? params.get('scenario') : 'reno-toss');
if (params.has('t')) {
  const stopAt = +params.get('t');
  const wait = setInterval(() => {
    if (!app.sim) return;
    clearInterval(wait);
    for (const [k, v] of params) if (k.includes('.')) { const ks = k.split('.'); let o = app.cfg; for (let i = 0; i < ks.length - 1; i++) o = o[ks[i]]; o[ks.at(-1)] = isNaN(+v) ? v : +v; }
    if ([...params.keys()].some((k) => k.includes('.'))) { app.sim = createSim(app.cfg, bakeCache); renderer.setSim(app.sim); app.rec = []; record(); }
    setPlaying(false);
    while (app.sim.t < stopAt - 1e-6) stepOnce();
    renderer.update(); renderer.snapTarget(); updateTexts(true); updateScrub();
    document.body.dataset.ready = '1';
  }, 50);
} else if (params.get('pause')) setPlaying(false);
window.chuteApp = app; // for headless checks
requestAnimationFrame(loop);
