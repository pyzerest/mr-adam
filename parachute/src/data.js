// Material, environment and scenario databases. Everything is SI internally.
// Values are typical published figures; triboelectric "charge affinity" is in nC/J
// (AlphaLab-style scale: positive materials give up electrons, negative ones take them).

export const CANOPY_MATERIALS = {
  'ldpe-thin': {
    name: 'LDPE trash bag (15 µm)', arealDensity: 0.0138, thickness: 15e-6, youngs: 0.2e9,
    permeability: 0, tribo: -90, epsR: 2.3, logRs50: 15.5, rhSens: 0.15, friction: 0.30,
    tensile: 12e6, damping: 0.08, color: '#dfe6ea', opacity: 0.72,
  },
  'hdpe-bag': {
    name: 'HDPE grocery bag (18 µm)', arealDensity: 0.0171, thickness: 18e-6, youngs: 0.8e9,
    permeability: 0, tribo: -90, epsR: 2.3, logRs50: 15.5, rhSens: 0.15, friction: 0.25,
    tensile: 25e6, damping: 0.08, color: '#f3f1ea', opacity: 0.8,
  },
  'painters-plastic': {
    name: "Painter's plastic drop cloth (0.31 mil, 8 µm HDPE)", arealDensity: 0.0075, thickness: 7.9e-6, youngs: 0.9e9,
    permeability: 0, tribo: -90, epsR: 2.3, logRs50: 15.5, rhSens: 0.15, friction: 0.22,
    tensile: 30e6, damping: 0.06, color: '#eef2f2', opacity: 0.5,
  },
  'painters-plastic-031mm': {
    name: 'Painter\'s plastic sheeting (0.31 mm, 12 mil LDPE)', arealDensity: 0.287, thickness: 310e-6, youngs: 0.2e9,
    permeability: 0, tribo: -90, epsR: 2.3, logRs50: 15.5, rhSens: 0.15, friction: 0.3,
    tensile: 14e6, damping: 0.12, color: '#e9eeee', opacity: 0.8,
  },
  'contractor-bag': {
    name: 'Contractor bag LDPE (45 µm)', arealDensity: 0.0414, thickness: 45e-6, youngs: 0.2e9,
    permeability: 0, tribo: -90, epsR: 2.3, logRs50: 15.5, rhSens: 0.15, friction: 0.3,
    tensile: 14e6, damping: 0.1, color: '#2b2f33', opacity: 0.95,
  },
  'cling-film': {
    name: 'Cling film PVC (10 µm)', arealDensity: 0.0125, thickness: 10e-6, youngs: 0.05e9,
    permeability: 0, tribo: -100, epsR: 3.2, logRs50: 13.5, rhSens: 0.35, friction: 0.85,
    tensile: 20e6, damping: 0.15, color: '#e9f4f7', opacity: 0.45,
  },
  mylar: {
    name: 'Mylar PET film (12 µm)', arealDensity: 0.0167, thickness: 12e-6, youngs: 4.0e9,
    permeability: 0, tribo: -40, epsR: 3.2, logRs50: 15, rhSens: 0.3, friction: 0.25,
    tensile: 200e6, damping: 0.05, color: '#c9d7f0', opacity: 0.6,
  },
  'space-blanket': {
    name: 'Space blanket (aluminized PET)', arealDensity: 0.0175, thickness: 12e-6, youngs: 4.0e9,
    permeability: 0, tribo: -10, epsR: 3.2, logRs50: 0.5, rhSens: 0, friction: 0.25,
    tensile: 180e6, damping: 0.05, color: '#d8c27a', opacity: 1,
  },
  'ripstop-nylon': {
    name: 'Ripstop nylon 1.1 oz (uncoated)', arealDensity: 0.040, thickness: 70e-6, youngs: 0.5e9,
    permeability: 3, tribo: 30, epsR: 3.6, logRs50: 11.5, rhSens: 0.8, friction: 0.35,
    tensile: 150e6, damping: 0.18, color: '#e8553b', opacity: 1,
  },
  'f111-nylon': {
    name: 'F-111 parachute nylon (zero-P)', arealDensity: 0.044, thickness: 75e-6, youngs: 0.6e9,
    permeability: 0.8, tribo: 30, epsR: 3.6, logRs50: 11.5, rhSens: 0.8, friction: 0.3,
    tensile: 180e6, damping: 0.18, color: '#f0b429', opacity: 1,
  },
  silnylon: {
    name: 'Silnylon (silicone coated)', arealDensity: 0.045, thickness: 60e-6, youngs: 0.45e9,
    permeability: 0, tribo: -72, epsR: 3.0, logRs50: 13.5, rhSens: 0.35, friction: 0.25,
    tensile: 140e6, damping: 0.2, color: '#3f8f6b', opacity: 1,
  },
  'tissue-paper': {
    name: 'Tissue paper (17 g/m²)', arealDensity: 0.017, thickness: 40e-6, youngs: 0.8e9,
    permeability: 120, tribo: 10, epsR: 2.0, logRs50: 10.5, rhSens: 0.9, friction: 0.5,
    tensile: 8e6, damping: 0.3, color: '#f6d6e0', opacity: 0.9,
  },
  'printer-paper': {
    name: 'Printer paper (80 g/m²)', arealDensity: 0.080, thickness: 100e-6, youngs: 4.0e9,
    permeability: 0.5, tribo: 10, epsR: 2.5, logRs50: 10.8, rhSens: 0.9, friction: 0.45,
    tensile: 40e6, damping: 0.35, color: '#fbfbf7', opacity: 1,
  },
  'coffee-filter': {
    name: 'Coffee filter', arealDensity: 0.050, thickness: 150e-6, youngs: 0.5e9,
    permeability: 60, tribo: 8, epsR: 2.0, logRs50: 10.5, rhSens: 1.0, friction: 0.55,
    tensile: 8e6, damping: 0.4, color: '#f4ecd8', opacity: 1,
  },
  'cotton-hanky': {
    name: 'Cotton handkerchief', arealDensity: 0.080, thickness: 180e-6, youngs: 0.15e9,
    permeability: 80, tribo: 5, epsR: 2.5, logRs50: 10, rhSens: 1.0, friction: 0.6,
    tensile: 30e6, damping: 0.45, color: '#9cc3e6', opacity: 1,
  },
  silk: {
    name: 'Silk (habotai 5 mm)', arealDensity: 0.022, thickness: 45e-6, youngs: 0.6e9,
    permeability: 25, tribo: 0, epsR: 3.0, logRs50: 11.5, rhSens: 0.8, friction: 0.3,
    tensile: 200e6, damping: 0.2, color: '#f2e6c9', opacity: 0.95,
  },
  'aluminum-foil': {
    name: 'Aluminum foil (16 µm)', arealDensity: 0.0432, thickness: 16e-6, youngs: 69e9,
    permeability: 0, tribo: 0, epsR: 1e6, logRs50: 0, rhSens: 0, friction: 0.35,
    tensile: 90e6, damping: 0.6, color: '#c6cbd1', opacity: 1,
  },
};

export const LINE_MATERIALS = {
  'cotton-thread': { name: 'Cotton sewing thread', linearDensity: 3.0e-5, diameter: 0.25e-3, modulus: 4e9, breakForce: 9, cd: 1.2, color: '#f2efe6' },
  'poly-thread': { name: 'Polyester sewing thread', linearDensity: 3.3e-5, diameter: 0.25e-3, modulus: 6e9, breakForce: 15, cd: 1.2, color: '#ffffff' },
  'fishing-line': { name: 'Nylon mono 4 lb (0.2 mm)', linearDensity: 3.6e-5, diameter: 0.20e-3, modulus: 2.5e9, breakForce: 18, cd: 1.15, color: '#bfe3ff' },
  'dental-floss': { name: 'Dental floss', linearDensity: 6.0e-5, diameter: 0.35e-3, modulus: 2e9, breakForce: 30, cd: 1.2, color: '#e8fff6' },
  'kevlar-thread': { name: 'Kevlar thread', linearDensity: 7.0e-5, diameter: 0.30e-3, modulus: 40e9, breakForce: 100, cd: 1.2, color: '#d7b93c' },
  yarn: { name: 'Acrylic yarn', linearDensity: 4.0e-4, diameter: 1.5e-3, modulus: 0.4e9, breakForce: 25, cd: 1.25, color: '#d84a7a' },
  'kite-string': { name: 'Braided kite string', linearDensity: 3.0e-4, diameter: 0.8e-3, modulus: 3e9, breakForce: 60, cd: 1.2, color: '#f5f5f0' },
};

// Payload: a sphere. Inertia factor k gives I = k·m·r² (thin shell 2/3, solid 2/5).
export const PAYLOADS = {
  'pingpong-40': { name: 'Ping-pong ball 40 mm (2.7 g)', diameter: 0.040, mass: 0.0027, inertiaK: 2 / 3, restitution: 0.89, friction: 0.25, tribo: -40, epsR: 2.8, color: '#ffffff' },
  'pingpong-orange': { name: 'Orange ping-pong ball 40 mm', diameter: 0.040, mass: 0.0027, inertiaK: 2 / 3, restitution: 0.89, friction: 0.25, tribo: -40, epsR: 2.8, color: '#ff8a1f' },
  'pingpong-38': { name: 'Old 38 mm ball (2.5 g)', diameter: 0.038, mass: 0.0025, inertiaK: 2 / 3, restitution: 0.88, friction: 0.25, tribo: -40, epsR: 2.8, color: '#ffffff' },
  'pingpong-rice': { name: 'Ping-pong ball, rice-filled (≈26 g)', diameter: 0.040, mass: 0.026, inertiaK: 0.45, restitution: 0.08, friction: 0.3, tribo: -40, epsR: 2.8, color: '#fff7e0' },
  'pingpong-water': { name: 'Ping-pong ball, water-filled (≈34 g)', diameter: 0.040, mass: 0.034, inertiaK: 0.12, restitution: 0.12, friction: 0.25, tribo: -40, epsR: 2.8, color: '#e8f6ff' },
  'pingpong-sand': { name: 'Ping-pong ball, sand-filled (≈53 g)', diameter: 0.040, mass: 0.053, inertiaK: 0.42, restitution: 0.04, friction: 0.3, tribo: -40, epsR: 2.8, color: '#f1e2b8' },
  'golf-ball': { name: 'Golf ball (45.9 g)', diameter: 0.0427, mass: 0.0459, inertiaK: 0.4, restitution: 0.78, friction: 0.35, tribo: -20, epsR: 3, color: '#f8f8f8' },
};

export const GROUNDS = {
  concrete: { name: 'Concrete', restitution: 0.88, friction: 0.6, tribo: 10, logRs: 9.5, epsR: 5 },
  'wood-gym': { name: 'Varnished wood (gym floor)', restitution: 0.85, friction: 0.45, tribo: 20, logRs: 12, epsR: 3 },
  tile: { name: 'Vinyl / linoleum tile', restitution: 0.86, friction: 0.4, tribo: -100, logRs: 13, epsR: 3.5 },
  carpet: { name: 'Nylon carpet', restitution: 0.45, friction: 0.9, tribo: 30, logRs: 12.5, epsR: 2 },
  grass: { name: 'Grass / damp soil', restitution: 0.35, friction: 0.8, tribo: 0, logRs: 6, epsR: 80 },
  sand: { name: 'Dry sand', restitution: 0.15, friction: 0.7, tribo: 5, logRs: 13, epsR: 3.5 },
};

export const GASES = {
  air: { name: 'Air (N₂/O₂)', R: 287.05, gamma: 1.4, mu0: 1.716e-5, T0: 273.15, S: 110.4, M: 0.0289644 },
  co2: { name: 'CO₂ (Mars)', R: 188.92, gamma: 1.29, mu0: 1.37e-5, T0: 273.15, S: 222, M: 0.04401 },
};

// Environment presets. pressure: null => from altitude with ISA lapse; wind in m/s.
export const ENVIRONMENTS = {
  reno: {
    name: 'Reno, NV classroom — 1373 m, 21 °C, 25 % RH, still', gas: 'air', altitude: 1373, temperature: 21, pressure: null,
    humidity: 25, gravity: 9.797, windSpeed: 0, windDir: 0, windShear: 0, turbulence: 0.03, turbLength: 0.5,
    updraft: 0, ground: 'tile', eField: 0, airConductivity: 1.2e-14,
  },
  'reno-gym': {
    name: 'Reno, NV gym — 1373 m, 20 °C, 25 % RH, HVAC drafts', gas: 'air', altitude: 1373, temperature: 20, pressure: null,
    humidity: 25, gravity: 9.797, windSpeed: 0.3, windDir: 40, windShear: 0, turbulence: 0.25, turbLength: 2,
    updraft: 0.05, ground: 'wood-gym', eField: 0, airConductivity: 1.2e-14,
  },
  classroom: {
    name: 'Classroom — sea level, 21 °C, 45 % RH, still', gas: 'air', altitude: 0, temperature: 21, pressure: null,
    humidity: 45, gravity: 9.80665, windSpeed: 0, windDir: 0, windShear: 0, turbulence: 0.03, turbLength: 0.5,
    updraft: 0, ground: 'tile', eField: 0, airConductivity: 1e-14,
  },
  gym: {
    name: 'School gym — 20 °C, 35 % RH, HVAC drafts', gas: 'air', altitude: 50, temperature: 20, pressure: null,
    humidity: 35, gravity: 9.80665, windSpeed: 0.3, windDir: 40, windShear: 0, turbulence: 0.25, turbLength: 2,
    updraft: 0.05, ground: 'wood-gym', eField: 0, airConductivity: 1e-14,
  },
  stairwell: {
    name: 'Stairwell — stack-effect updraft 0.3 m/s', gas: 'air', altitude: 30, temperature: 19, pressure: null,
    humidity: 40, gravity: 9.80665, windSpeed: 0.1, windDir: 90, windShear: 0, turbulence: 0.35, turbLength: 1.2,
    updraft: 0.3, ground: 'concrete', eField: 0, airConductivity: 1e-14,
  },
  'dry-winter': {
    name: 'Dry winter indoors — 21 °C, 12 % RH', gas: 'air', altitude: 0, temperature: 21, pressure: null,
    humidity: 12, gravity: 9.80665, windSpeed: 0, windDir: 0, windShear: 0, turbulence: 0.03, turbLength: 0.5,
    updraft: 0, ground: 'carpet', eField: 0, airConductivity: 1.5e-14,
  },
  'humid-summer': {
    name: 'Humid summer outdoors — 31 °C, 80 % RH, 1.5 m/s', gas: 'air', altitude: 0, temperature: 31, pressure: null,
    humidity: 80, gravity: 9.80665, windSpeed: 1.5, windDir: 0, windShear: 0.16, turbulence: 0.15, turbLength: 8,
    updraft: 0, ground: 'grass', eField: 130, airConductivity: 0.8e-14,
  },
  'breezy-field': {
    name: 'Breezy field — 15 °C, 55 % RH, 5 m/s gusty', gas: 'air', altitude: 100, temperature: 15, pressure: null,
    humidity: 55, gravity: 9.80665, windSpeed: 5, windDir: 0, windShear: 0.16, turbulence: 0.2, turbLength: 15,
    updraft: 0, ground: 'grass', eField: 130, airConductivity: 1e-14,
  },
  'thermal-lot': {
    name: 'Sunny parking lot — thermal updraft 0.8 m/s', gas: 'air', altitude: 200, temperature: 33, pressure: null,
    humidity: 30, gravity: 9.80665, windSpeed: 1, windDir: 200, windShear: 0.14, turbulence: 0.3, turbLength: 10,
    updraft: 0.8, ground: 'concrete', eField: 130, airConductivity: 1e-14,
  },
  denver: {
    name: 'Denver, CO — 1609 m, 18 °C, 25 % RH', gas: 'air', altitude: 1609, temperature: 18, pressure: null,
    humidity: 25, gravity: 9.796, windSpeed: 0, windDir: 0, windShear: 0, turbulence: 0.03, turbLength: 0.5,
    updraft: 0, ground: 'wood-gym', eField: 0, airConductivity: 1.2e-14,
  },
  'pikes-peak': {
    name: 'Pikes Peak summit — 4302 m, 2 °C, 30 % RH', gas: 'air', altitude: 4302, temperature: 2, pressure: null,
    humidity: 30, gravity: 9.792, windSpeed: 3, windDir: 270, windShear: 0.12, turbulence: 0.2, turbLength: 10,
    updraft: 0, ground: 'sand', eField: 150, airConductivity: 3e-14,
  },
  mars: {
    name: 'Mars, Jezero crater — 610 Pa, −63 °C', gas: 'co2', altitude: 0, temperature: -63, pressure: 610,
    humidity: 0, gravity: 3.721, windSpeed: 3, windDir: 0, windShear: 0.1, turbulence: 0.2, turbLength: 10,
    updraft: 0, ground: 'sand', eField: 0, airConductivity: 1e-12,
  },
};

const BASE = {
  canopy: {
    shape: 'circle', size: 0.40, aspect: 1.0, sides: 6, preform: 0, vent: 0.0, resolution: 0.02,
    materialPreset: 'ldpe-thin', material: { ...CANOPY_MATERIALS['ldpe-thin'] },
  },
  lines: {
    count: 8, length: 0.40, riser: 0.0, segments: 6,
    materialPreset: 'cotton-thread', material: { ...LINE_MATERIALS['cotton-thread'] }, breakable: true,
  },
  payload: {
    preset: 'pingpong-40', ...PAYLOADS['pingpong-40'], spinX: 0, spinY: 0, spinZ: 0, cdModel: 're', cdFixed: 0.47, charge: 0,
  },
  env: { preset: 'reno', ...ENVIRONMENTS.reno },
  stat: {
    enabled: true, mode: 'auto', sigmaMean: -2e-6, sigmaPatch: 4e-6, patchScale: 0.06,
    contactCharging: true, polarization: true, imageForces: true, conduction: true, evalEvery: 3, softening: 0.45,
  },
  deploy: {
    state: 'wrapped', folds: 1, height: 2.5, launchSpeed: 4.5, launchElev: 85, launchAzim: 0,
    windTunnel: false, tunnelSpeed: 3, tunnelHeight: 1.2,
  },
  aero: {
    cn: 0.85, cpCavity: 1.0, cpWake: 0.4, cf: 0.012, addedMass: 0.5, vortex: 0.12, strouhal: 0.14, ventLoss: 2.0, foldIngress: 0.35,
    openRef: 0.55,
  },
  solver: { substeps: 20, iterations: 1, selfCollision: true, untangle: true, edgeCollision: false, collisionFrac: 0.12, frameDt: 1 / 60, groundEnabled: true },
};

export function defaultConfig() {
  return structuredClone(BASE);
}

// Full scenarios: partial overrides applied on top of the defaults.
export const SCENARIOS = {
  'reno-toss': {
    name: 'Reno classroom toss — trash-bag chute wrapped on ball (1373 m)',
    apply: (c) => { setEnv(c, 'reno'); setCanopy(c, 'ldpe-thin'); c.deploy.state = 'wrapped'; c.deploy.height = 1.4; c.deploy.launchSpeed = 6; c.deploy.launchElev = 88; },
  },
  'reno-gym-drop': {
    name: 'Reno gym drop — painter\'s plastic chute from the bleachers (6 m)',
    apply: (c) => { setEnv(c, 'reno-gym'); setCanopy(c, 'painters-plastic'); c.deploy.state = 'hanging'; c.deploy.height = 6; c.deploy.launchSpeed = 0; },
  },
  'class-toss': {
    name: 'Sea-level classroom toss — same chute, denser air',
    apply: (c) => { setEnv(c, 'classroom'); setCanopy(c, 'ldpe-thin'); c.deploy.state = 'wrapped'; c.deploy.height = 1.4; c.deploy.launchSpeed = 6; c.deploy.launchElev = 88; },
  },
  'stair-drop': {
    name: 'Stairwell drop — open canopy from 6 m',
    apply: (c) => { setEnv(c, 'stairwell'); setCanopy(c, 'ldpe-thin'); c.deploy.state = 'hanging'; c.deploy.height = 6; c.deploy.launchSpeed = 0; },
  },
  'static-fail': {
    name: 'Dry winter — static cling stops it opening',
    apply: (c) => { setEnv(c, 'dry-winter'); setCanopy(c, 'ldpe-thin'); c.deploy.state = 'folded'; c.deploy.folds = 1; c.deploy.height = 4; c.deploy.launchSpeed = 0; c.stat.mode = 'auto'; },
  },
  'humid-paper': {
    name: 'Humid summer — tissue-paper chute, charge bleeds away',
    apply: (c) => { setEnv(c, 'humid-summer'); setCanopy(c, 'tissue-paper'); c.deploy.state = 'folded'; c.deploy.folds = 1; c.deploy.height = 4; c.deploy.launchSpeed = 0; },
  },
  'nylon-toss': {
    name: 'Breezy field — ripstop nylon, hemispherical, thrown up',
    apply: (c) => { setEnv(c, 'breezy-field'); setCanopy(c, 'ripstop-nylon'); c.canopy.preform = 70; c.canopy.size = 0.45; c.canopy.vent = 0.04; c.lines.length = 0.45; c.deploy.state = 'crumpled'; c.deploy.height = 1.6; c.deploy.launchSpeed = 9; c.deploy.launchElev = 80; },
  },
  'square-coffee': {
    name: 'Coffee-filter square canopy, gym drop',
    apply: (c) => { setEnv(c, 'gym'); setCanopy(c, 'coffee-filter'); c.canopy.shape = 'square'; c.canopy.size = 0.25; c.lines.count = 4; c.lines.length = 0.3; c.deploy.state = 'open'; c.deploy.height = 4; c.deploy.launchSpeed = 0; },
  },
  'water-ball': {
    name: 'Heavy payload — water-filled ball, nylon chute',
    apply: (c) => { setEnv(c, 'classroom'); setCanopy(c, 'f111-nylon'); setPayload(c, 'pingpong-water'); c.canopy.size = 0.6; c.lines.length = 0.6; c.deploy.state = 'hanging'; c.deploy.height = 8; c.deploy.launchSpeed = 0; },
  },
  'wind-tunnel': {
    name: 'Wind tunnel — measure drag coefficient at 3 m/s',
    apply: (c) => { setEnv(c, 'classroom'); c.env.turbulence = 0.02; setCanopy(c, 'ldpe-thin'); c.deploy.state = 'open'; c.deploy.windTunnel = true; c.deploy.tunnelSpeed = 3; c.deploy.launchSpeed = 0; },
  },
  denver: {
    name: 'Denver vs. sea level — thinner air, faster descent',
    apply: (c) => { setEnv(c, 'denver'); setCanopy(c, 'ldpe-thin'); c.deploy.state = 'hanging'; c.deploy.height = 6; c.deploy.launchSpeed = 0; },
  },
  mars: {
    name: 'Mars — same chute in 610 Pa CO₂',
    apply: (c) => { setEnv(c, 'mars'); setCanopy(c, 'mylar'); c.stat.enabled = false; c.deploy.state = 'hanging'; c.deploy.height = 20; c.deploy.launchSpeed = 0; },
  },
};

export function setEnv(c, key) { c.env = { preset: key, ...structuredClone(ENVIRONMENTS[key]) }; }
export function setCanopy(c, key) { c.canopy.materialPreset = key; c.canopy.material = { ...CANOPY_MATERIALS[key] }; }
export function setLines(c, key) { c.lines.materialPreset = key; c.lines.material = { ...LINE_MATERIALS[key] }; }
export function setPayload(c, key) {
  const keep = { spinX: c.payload.spinX, spinY: c.payload.spinY, spinZ: c.payload.spinZ, cdModel: c.payload.cdModel, cdFixed: c.payload.cdFixed, charge: c.payload.charge };
  c.payload = { preset: key, ...PAYLOADS[key], ...keep };
}
