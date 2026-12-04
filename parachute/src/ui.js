// Schema-driven parameter panels. Every field maps to a config path; `scale` converts SI to the
// displayed unit. Sections marked `rebuild` restart the run (they change geometry or masses);
// the others are applied live to the running simulation.
import { CANOPY_MATERIALS, LINE_MATERIALS, PAYLOADS, ENVIRONMENTS, GROUNDS, GASES, setCanopy, setLines, setPayload, setEnv } from './data.js';

const opts = (db) => Object.entries(db).map(([k, v]) => [k, v.name]);
const num = (path, label, unit, o = {}) => ({ type: 'num', path, label, unit, ...o });
const sel = (path, label, options, o = {}) => ({ type: 'sel', path, label, options, ...o });
const bool = (path, label, o = {}) => ({ type: 'bool', path, label, ...o });
const preset = (path, label, options, apply, o = {}) => ({ type: 'preset', path, label, options, apply, ...o });

export const SCHEMA = [
  {
    id: 'canopy', title: 'Canopy', mode: 'rebuild',
    groups: [
      {
        title: 'Shape & pattern', fields: [
          sel('canopy.shape', 'Planform', [['circle', 'Circle'], ['ellipse', 'Ellipse'], ['square', 'Square'], ['rectangle', 'Rectangle'], ['polygon', 'Regular polygon'], ['cross', 'Cross (cruciform)']]),
          num('canopy.size', 'Span / diameter', 'cm', { scale: 100, min: 5, max: 200, step: 1, range: [10, 120] }),
          num('canopy.aspect', 'Aspect ratio', '', { min: 0.2, max: 5, step: 0.05, show: (c) => c.canopy.shape === 'ellipse' || c.canopy.shape === 'rectangle' }),
          num('canopy.sides', 'Sides', '', { min: 3, max: 24, step: 1, show: (c) => c.canopy.shape === 'polygon' }),
          num('canopy.preform', 'Sewn dome (cap angle)', '°', { min: 0, max: 90, step: 1, range: [0, 90], help: '0 = flat sheet; >0 = shaped gores (hemisphere ≈ 90°).' }),
          num('canopy.vent', 'Apex vent diameter', 'cm', { scale: 100, min: 0, max: 50, step: 0.5 }),
          num('canopy.resolution', 'Mesh spacing', 'mm', { scale: 1000, min: 6, max: 60, step: 1, help: 'Finer = more detailed cloth, slower. Static cost grows with N².' }),
        ],
      },
      {
        title: 'Material', fields: [
          preset('canopy.materialPreset', 'Preset', opts(CANOPY_MATERIALS), setCanopy),
          num('canopy.material.arealDensity', 'Areal density', 'g/m²', { scale: 1000, min: 1, max: 400, step: 0.1 }),
          num('canopy.material.thickness', 'Thickness', 'µm', { scale: 1e6, min: 2, max: 2000, step: 1 }),
          num('canopy.material.youngs', "Young's modulus", 'GPa', { scale: 1e-9, min: 0.001, max: 200, step: 0.01 }),
          num('canopy.material.tensile', 'Tensile strength', 'MPa', { scale: 1e-6, min: 1, max: 2000, step: 1 }),
          num('canopy.material.permeability', 'Air permeability', 'CFM', { min: 0, max: 400, step: 0.1, help: 'ft³/min/ft² at ½" water. 0 = film, ~1 = zero-P nylon, 100+ = paper / cotton.' }),
          num('canopy.material.friction', 'Self-friction μ', '', { min: 0, max: 2, step: 0.01 }),
          num('canopy.material.damping', 'Internal damping', '', { min: 0, max: 1, step: 0.01 }),
          num('canopy.material.tribo', 'Charge affinity', 'nC/J', { min: -200, max: 100, step: 1, help: 'Triboelectric series; negative grabs electrons (PE −90, PVC −100, nylon +30).' }),
          num('canopy.material.epsR', 'Permittivity εr', '', { min: 1, max: 1e6, step: 0.1 }),
          num('canopy.material.logRs50', 'log₁₀ surface resistivity @50 %RH', 'Ω/□', { min: 0, max: 18, step: 0.1 }),
          num('canopy.material.rhSens', 'Humidity sensitivity', 'dec/10%', { min: 0, max: 2, step: 0.05 }),
          { type: 'color', path: 'canopy.material.color', label: 'Color' },
          num('canopy.material.opacity', 'Opacity', '', { min: 0.1, max: 1, step: 0.05 }),
        ],
      },
    ],
  },
  {
    id: 'lines', title: 'Lines', mode: 'rebuild',
    groups: [
      {
        title: 'Rigging', fields: [
          num('lines.count', 'Shroud lines', '', { min: 2, max: 24, step: 1 }),
          num('lines.length', 'Line length', 'cm', { scale: 100, min: 3, max: 200, step: 1, range: [5, 120] }),
          num('lines.riser', 'Riser (confluence → ball)', 'cm', { scale: 100, min: 0, max: 50, step: 0.5 }),
          num('lines.segments', 'Segments per line', '', { min: 1, max: 16, step: 1 }),
          bool('lines.breakable', 'Lines can snap'),
        ],
      },
      {
        title: 'Line material', fields: [
          preset('lines.materialPreset', 'Preset', opts(LINE_MATERIALS), setLines),
          num('lines.material.linearDensity', 'Linear density', 'g/m', { scale: 1000, min: 0.001, max: 5, step: 0.001 }),
          num('lines.material.diameter', 'Diameter', 'mm', { scale: 1000, min: 0.02, max: 5, step: 0.01 }),
          num('lines.material.modulus', 'Elastic modulus', 'GPa', { scale: 1e-9, min: 0.01, max: 200, step: 0.1 }),
          num('lines.material.breakForce', 'Break strength', 'N', { min: 0.1, max: 1000, step: 0.1 }),
          num('lines.material.cd', 'Cylinder Cd', '', { min: 0.5, max: 2, step: 0.05 }),
        ],
      },
    ],
  },
  {
    id: 'payload', title: 'Payload', mode: 'rebuild',
    groups: [
      {
        title: 'Ball', fields: [
          preset('payload.preset', 'Preset', opts(PAYLOADS), setPayload),
          num('payload.diameter', 'Diameter', 'mm', { scale: 1000, min: 5, max: 120, step: 0.1 }),
          num('payload.mass', 'Mass', 'g', { scale: 1000, min: 0.1, max: 500, step: 0.1, range: [0.5, 60] }),
          num('payload.inertiaK', 'Inertia factor k (I = k·m·r²)', '', { min: 0.05, max: 0.67, step: 0.01 }),
          num('payload.restitution', 'Restitution', '', { min: 0, max: 1, step: 0.01 }),
          num('payload.friction', 'Friction μ', '', { min: 0, max: 2, step: 0.01 }),
          sel('payload.cdModel', 'Ball drag model', [['re', 'Cd(Re) — Morrison fit'], ['fixed', 'Fixed Cd']]),
          num('payload.cdFixed', 'Fixed Cd', '', { min: 0, max: 2, step: 0.01, show: (c) => c.payload.cdModel === 'fixed' }),
        ],
      },
      {
        title: 'Spin & charge', fields: [
          num('payload.spinX', 'Spin ωx', 'rad/s', { min: -500, max: 500, step: 1 }),
          num('payload.spinY', 'Spin ωy', 'rad/s', { min: -500, max: 500, step: 1 }),
          num('payload.spinZ', 'Spin ωz', 'rad/s', { min: -500, max: 500, step: 1 }),
          num('payload.tribo', 'Charge affinity', 'nC/J', { min: -200, max: 100, step: 1 }),
          num('payload.epsR', 'Permittivity εr', '', { min: 1, max: 100, step: 0.1 }),
          num('payload.charge', 'Initial charge', 'nC', { min: -50, max: 50, step: 0.1 }),
        ],
      },
    ],
  },
  {
    id: 'env', title: 'Air', mode: 'live',
    groups: [
      {
        title: 'Atmosphere', fields: [
          preset('env.preset', 'Environment preset', opts(ENVIRONMENTS), setEnv, { wide: true }),
          sel('env.gas', 'Gas', opts(GASES)),
          num('env.altitude', 'Altitude', 'm', { min: -400, max: 9000, step: 1 }),
          num('env.temperature', 'Temperature', '°C', { min: -120, max: 60, step: 0.5 }),
          num('env.pressure', 'Pressure override', 'Pa', { min: 1, max: 120000, step: 1, nullable: true, help: 'Blank = standard atmosphere at this altitude.' }),
          num('env.humidity', 'Relative humidity', '%', { min: 0, max: 100, step: 1, range: [0, 100] }),
          num('env.gravity', 'Gravity', 'm/s²', { min: 0.1, max: 30, step: 0.001 }),
        ],
      },
      {
        title: 'Wind', fields: [
          num('env.windSpeed', 'Wind speed (at 2 m)', 'm/s', { min: 0, max: 30, step: 0.1, range: [0, 12] }),
          num('env.windDir', 'Wind from', '°', { min: 0, max: 360, step: 1 }),
          num('env.windShear', 'Shear exponent', '', { min: 0, max: 0.5, step: 0.01 }),
          num('env.turbulence', 'Turbulence intensity', '', { min: 0, max: 1, step: 0.01 }),
          num('env.turbLength', 'Gust length scale', 'm', { min: 0.05, max: 100, step: 0.05 }),
          num('env.updraft', 'Updraft', 'm/s', { min: -3, max: 5, step: 0.05 }),
        ],
      },
      {
        title: 'Ground & field', fields: [
          sel('env.ground', 'Floor', opts(GROUNDS)),
          num('env.eField', 'Ambient E-field (up)', 'V/m', { min: -50000, max: 50000, step: 10, help: 'Fair-weather field ≈ 130 V/m outdoors, ~0 indoors.' }),
          num('env.airConductivity', 'Air conductivity', 'fS/m', { scale: 1e15, min: 0.1, max: 10000, step: 0.1 }),
        ],
      },
    ],
  },
  {
    id: 'stat', title: 'Static', mode: 'live',
    groups: [
      {
        title: 'Electrostatics', fields: [
          bool('stat.enabled', 'Simulate static'),
          sel('stat.mode', 'Initial charge', [['auto', 'Auto — from handling & humidity'], ['manual', 'Manual σ'], ['none', 'Neutral']], { reset: true }),
          num('stat.sigmaMean', 'Mean surface charge σ', 'µC/m²', { scale: 1e6, min: -30, max: 30, step: 0.1, reset: true, show: (c) => c.stat.mode === 'manual' }),
          num('stat.sigmaPatch', 'Patch charge amplitude', 'µC/m²', { scale: 1e6, min: 0, max: 30, step: 0.1, reset: true, show: (c) => c.stat.mode === 'manual' }),
          num('stat.patchScale', 'Patch size', 'cm', { scale: 100, min: 0.5, max: 50, step: 0.5, reset: true }),
          bool('stat.contactCharging', 'Contact (tribo) charging'),
          bool('stat.polarization', 'Induced polarization'),
          bool('stat.imageForces', 'Ground image forces'),
          bool('stat.conduction', 'Surface conduction / leakage'),
          num('stat.softening', 'Near-field softening', '× spacing', { min: 0.1, max: 2, step: 0.05 }),
          num('stat.evalEvery', 'Field update every', 'substeps', { min: 1, max: 20, step: 1 }),
        ],
      },
    ],
    note: 'Charge is clamped at the corona breakdown limit σ = ε₀·E_bd (scaled with air density). Dry air keeps charge for minutes; humid air and conductive fabrics bleed it in milliseconds.',
  },
  {
    id: 'deploy', title: 'Launch', mode: 'rebuild',
    groups: [
      {
        title: 'Packing', fields: [
          sel('deploy.state', 'Initial state', [['open', 'Open, flat'], ['hanging', 'Held by apex'], ['folded', 'Pie-folded'], ['wrapped', 'Wrapped around ball'], ['crumpled', 'Crumpled on top']]),
          num('deploy.folds', 'Folds', '', { min: 1, max: 4, step: 1, show: (c) => c.deploy.state === 'folded', help: 'Each fold doubles the layers. Tight multi-layer packs can streamer or invert.' }),
        ],
      },
      {
        title: 'Release', fields: [
          bool('deploy.windTunnel', 'Wind-tunnel mode (ball held)'),
          num('deploy.tunnelSpeed', 'Tunnel speed', 'm/s', { min: 0.2, max: 30, step: 0.1, show: (c) => c.deploy.windTunnel }),
          num('deploy.height', 'Release height', 'm', { min: 0.2, max: 200, step: 0.1, range: [0.5, 30], show: (c) => !c.deploy.windTunnel }),
          num('deploy.launchSpeed', 'Throw speed', 'm/s', { min: 0, max: 40, step: 0.1, range: [0, 20], show: (c) => !c.deploy.windTunnel }),
          num('deploy.launchElev', 'Throw elevation', '°', { min: -90, max: 90, step: 1, show: (c) => !c.deploy.windTunnel }),
          num('deploy.launchAzim', 'Throw azimuth', '°', { min: -180, max: 180, step: 1, show: (c) => !c.deploy.windTunnel }),
        ],
      },
    ],
  },
  {
    id: 'aero', title: 'Aero', mode: 'live',
    groups: [
      {
        title: 'Pressure model', fields: [
          num('aero.cn', 'Normal-force coeff. Cn', '', { min: 0, max: 2, step: 0.01, help: 'Windward face pressure = Cn·½ρ|w||w·n| (flat plate ≈ 0.85–1.2).' }),
          num('aero.cpWake', 'Wake suction Cp', '', { min: 0, max: 1.5, step: 0.01 }),
          num('aero.cpCavity', 'Cavity ram recovery', '', { min: 0, max: 1.5, step: 0.01 }),
          num('aero.cf', 'Skin friction Cf', '', { min: 0, max: 0.1, step: 0.001 }),
          num('aero.ventLoss', 'Vent pressure loss', '', { min: 0, max: 10, step: 0.1 }),
          num('aero.foldIngress', 'Air ingress between layers', '', { min: 0, max: 1, step: 0.01 }),
          num('aero.openRef', 'Fully-open mouth ratio', '', { min: 0.2, max: 1, step: 0.01 }),
        ],
      },
      {
        title: 'Unsteady effects', fields: [
          num('aero.addedMass', 'Added-mass coefficient', '', { min: 0, max: 2, step: 0.01 }),
          num('aero.vortex', 'Vortex-shedding amplitude', '', { min: 0, max: 0.6, step: 0.01 }),
          num('aero.strouhal', 'Strouhal number', '', { min: 0.05, max: 0.4, step: 0.01 }),
        ],
      },
    ],
  },
  {
    id: 'solver', title: 'Solver', mode: 'live',
    groups: [
      {
        title: 'Integrator (XPBD, small steps)', fields: [
          num('solver.substeps', 'Substeps per frame', '', { min: 4, max: 80, step: 1, range: [5, 60], help: 'Default 20 (converged). More = stiffer, more accurate cloth; slower.' }),
          bool('solver.selfCollision', 'Cloth self-collision'),
          bool('solver.untangle', 'Untangle crossings', { help: 'Finds cloth that has passed through itself and pulls it back out, so crumpled canopies can still open.' }),
          bool('solver.edgeCollision', 'Edge–edge collision (experimental)', { help: 'Stops edges slipping through each other. Slower; currently makes some canopies stiffer.' }),
          num('solver.collisionFrac', 'Contact thickness', '× spacing', { min: 0.03, max: 0.5, step: 0.01 }),
          bool('solver.groundEnabled', 'Ground'),
        ],
      },
    ],
  },
];

export function getPath(o, path) { return path.split('.').reduce((a, k) => (a == null ? a : a[k]), o); }
export function setPath(o, path, v) {
  const ks = path.split('.'); let t = o;
  for (let i = 0; i < ks.length - 1; i++) t = t[ks[i]];
  t[ks.at(-1)] = v;
}

const fmt = (v, step) => {
  if (v == null || !Number.isFinite(v)) return '';
  const d = step >= 1 ? 0 : Math.min(6, Math.max(0, Math.ceil(-Math.log10(step) - 1e-9)));
  const r = +v.toFixed(d);
  return Math.abs(r) >= 1e5 || (Math.abs(r) < 1e-3 && r !== 0) ? v.toPrecision(4) : String(r);
};

// Builds the tabbed panel. onChange(field, section) is called after the config was mutated.
export function buildPanel({ tabs, body, getCfg, onChange }) {
  let active = 'canopy';
  try { active = localStorage.getItem('chute.tab') || active; } catch { /* storage unavailable */ }
  if (!SCHEMA.some((s) => s.id === active)) active = 'canopy';
  const inputs = [];

  function renderTabs() {
    tabs.innerHTML = '';
    for (const s of SCHEMA) {
      const b = document.createElement('button');
      b.textContent = s.title;
      b.setAttribute('role', 'tab');
      b.setAttribute('aria-selected', String(s.id === active));
      b.onclick = () => { active = s.id; try { localStorage.setItem('chute.tab', active); } catch { /* ignore */ } renderTabs(); renderBody(); };
      tabs.appendChild(b);
    }
  }

  function renderBody() {
    const cfg = getCfg();
    const s = SCHEMA.find((x) => x.id === active);
    body.innerHTML = '';
    inputs.length = 0;
    for (const g of s.groups) {
      const grp = document.createElement('div');
      grp.className = 'group';
      const h = document.createElement('h4');
      h.textContent = g.title;
      const badge = document.createElement('span');
      badge.className = 'badge' + (s.mode === 'live' ? ' live' : '');
      badge.textContent = s.mode === 'live' ? 'live' : 'restarts run';
      h.appendChild(badge);
      grp.appendChild(h);
      for (const f of g.fields) {
        if (f.show && !f.show(cfg)) continue;
        grp.appendChild(fieldEl(f, s, cfg));
      }
      body.appendChild(grp);
    }
    if (s.note) { const n = document.createElement('div'); n.className = 'note'; n.textContent = s.note; body.appendChild(n); }
  }

  function fieldEl(f, s, cfg) {
    const row = document.createElement('div');
    row.className = 'field' + (f.wide ? ' wide' : '');
    const id = 'f_' + f.path.replace(/\./g, '_');
    const lab = document.createElement('label');
    lab.htmlFor = id; lab.textContent = f.label;
    row.appendChild(lab);
    const ctl = document.createElement('div');
    ctl.className = 'ctl';
    row.appendChild(ctl);
    const val = getPath(cfg, f.path);
    const commit = (v) => { setPath(getCfg(), f.path, v); onChange(f, s); };
    if (f.type === 'num') {
      const sc = f.scale ?? 1;
      const inp = document.createElement('input');
      inp.type = 'number'; inp.id = id; inp.step = f.step ?? 'any';
      if (f.min != null) inp.min = f.min; if (f.max != null) inp.max = f.max;
      inp.value = val == null ? '' : fmt(val * sc, f.step ?? 0.001);
      if (f.nullable) inp.placeholder = 'auto';
      ctl.appendChild(inp);
      const u = document.createElement('span'); u.className = 'unit'; u.textContent = f.unit || ''; ctl.appendChild(u);
      let rng = null;
      if (f.range) {
        rng = document.createElement('input');
        rng.type = 'range'; rng.min = f.range[0]; rng.max = f.range[1]; rng.step = f.step ?? 'any';
        rng.value = val * sc;
        rng.setAttribute('aria-label', f.label);
        row.appendChild(rng);
        rng.oninput = () => { inp.value = rng.value; commit(+rng.value / sc); };
      }
      inp.onchange = () => {
        if (inp.value === '' && f.nullable) { commit(null); return; }
        let x = +inp.value;
        if (!Number.isFinite(x)) { inp.value = fmt(getPath(getCfg(), f.path) * sc, f.step ?? 0.001); return; }
        if (f.min != null) x = Math.max(f.min, x);
        if (f.max != null) x = Math.min(f.max, x);
        inp.value = fmt(x, f.step ?? 0.001);
        if (rng) rng.value = x;
        commit(x / sc);
      };
      inputs.push({ f, inp, rng });
    } else if (f.type === 'sel' || f.type === 'preset') {
      const se = document.createElement('select');
      se.id = id;
      for (const [k, name] of f.options) { const o = document.createElement('option'); o.value = k; o.textContent = name; se.appendChild(o); }
      if (f.type === 'preset' && !f.options.some(([k]) => k === val)) {
        const o = document.createElement('option'); o.value = val ?? 'custom'; o.textContent = 'Custom'; se.appendChild(o);
      }
      se.value = val ?? '';
      se.onchange = () => {
        if (f.type === 'preset') { f.apply(getCfg(), se.value); onChange(f, s); renderBody(); }
        else { commit(se.value); renderBody(); }
      };
      ctl.appendChild(se);
    } else if (f.type === 'bool') {
      const sw = document.createElement('label'); sw.className = 'switch';
      const cb = document.createElement('input'); cb.type = 'checkbox'; cb.id = id; cb.checked = !!val;
      const sp = document.createElement('span');
      sw.append(cb, sp);
      cb.onchange = () => { commit(cb.checked); renderBody(); };
      ctl.appendChild(sw);
    } else if (f.type === 'color') {
      const ci = document.createElement('input'); ci.type = 'color'; ci.id = id; ci.value = val;
      ci.style.cssText = 'width:44px;height:28px;padding:0;border:1px solid var(--border);border-radius:6px;background:none';
      ci.oninput = () => commit(ci.value);
      ctl.appendChild(ci);
    }
    if (f.help) { const hp = document.createElement('div'); hp.className = 'help'; hp.textContent = f.help; row.appendChild(hp); }
    return row;
  }

  renderTabs();
  renderBody();
  return { refresh: renderBody };
}
