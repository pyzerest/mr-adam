import { GASES, GROUNDS } from './data.js';

export const EPS0 = 8.8541878128e-12;
export const K_E = 1 / (4 * Math.PI * EPS0);

// Saturation vapour pressure over water (Buck 1996), Pa, T in °C.
export function pSat(Tc) {
  return 611.21 * Math.exp((18.678 - Tc / 234.5) * (Tc / (257.14 + Tc)));
}

// Resolve an environment config into physical air properties.
export function resolveAtmosphere(env) {
  const gas = GASES[env.gas] || GASES.air;
  const T = env.temperature + 273.15;
  let p = env.pressure;
  if (p == null || !(p > 0)) {
    // International Standard Atmosphere barometric formula (troposphere).
    const L = 0.0065, T0 = 288.15, p0 = 101325, R = 8.314462618;
    p = p0 * Math.pow(1 - (L * env.altitude) / T0, (env.gravity * gas.M) / (R * L));
  }
  const pv = env.gas === 'air' ? Math.min(p * 0.99, (env.humidity / 100) * pSat(env.temperature)) : 0;
  const pd = p - pv;
  const rho = pd / (gas.R * T) + pv / (461.495 * T); // moist air: dry part + vapour part
  const mu = gas.mu0 * Math.pow(T / gas.T0, 1.5) * (gas.T0 + gas.S) / (T + gas.S); // Sutherland
  const c = Math.sqrt(gas.gamma * gas.R * T);
  // Dielectric breakdown of the gas scales roughly with density (Paschen, large-gap limit).
  const Ebd = 3.0e6 * (rho / 1.204);
  const ground = GROUNDS[env.ground] || GROUNDS.concrete;
  return {
    T, p, pv, rho, mu, nu: mu / rho, c, g: env.gravity, Ebd, sigmaBd: EPS0 * Ebd, ground,
    airTau: EPS0 / Math.max(1e-18, env.airConductivity),
  };
}

// Wind field: mean wind with power-law shear + updraft + random-Fourier-mode turbulence
// with a von Kármán-like spectrum. Divergence-free-ish (modes perpendicular to wavevector).
export class WindField {
  constructor(env, seed = 1) {
    this.set(env, seed);
  }
  set(env, seed = 1) {
    this.env = env;
    const rnd = mulberry(seed * 7919 + 13);
    const L = Math.max(0.05, env.turbLength);
    const U = Math.max(0.25, Math.hypot(env.windSpeed, env.updraft));
    const sigma = env.turbulence * U;
    const N = 16;
    this.modes = [];
    let sumE = 0;
    const ks = [];
    for (let i = 0; i < N; i++) {
      // log-spaced wavenumbers from 0.3/L to 30/L
      const k = (0.3 / L) * Math.pow(100, (i + rnd()) / N);
      const kl = k * L;
      const E = Math.pow(kl, 4) / Math.pow(1 + kl * kl, 17 / 6); // von Kármán energy spectrum shape
      const dk = k * Math.log(100) / N;
      ks.push([k, E * dk]);
      sumE += E * dk;
    }
    for (const [k, e] of ks) {
      const dir = randUnit(rnd);
      let a = randUnit(rnd);
      // amplitude direction perpendicular to wavevector (incompressible)
      const d = a[0] * dir[0] + a[1] * dir[1] + a[2] * dir[2];
      a = [a[0] - d * dir[0], a[1] - d * dir[1], a[2] - d * dir[2]];
      const al = Math.hypot(a[0], a[1], a[2]) || 1;
      const amp = sigma * Math.sqrt((3 * e) / sumE);
      this.modes.push({
        kx: k * dir[0], ky: k * dir[1], kz: k * dir[2],
        ax: (amp * a[0]) / al, ay: (amp * a[1]) / al, az: (amp * a[2]) / al,
        w: k * U * (0.5 + rnd()) * 0.6, ph: rnd() * Math.PI * 2,
      });
    }
    const th = (env.windDir * Math.PI) / 180;
    this.dir = [Math.cos(th), 0, Math.sin(th)];
  }
  // Writes wind velocity at (x,y,z,t) into out[o..o+2].
  sample(x, y, z, t, out, o) {
    const e = this.env;
    const h = Math.max(0.05, y);
    const shear = e.windShear > 0 ? Math.pow(h / 2, e.windShear) : 1;
    const U = e.windSpeed * shear;
    let u = U * this.dir[0], v = e.updraft, w = U * this.dir[2];
    // Frozen turbulence advected with the mean wind.
    const xa = x - U * this.dir[0] * t, za = z - U * this.dir[2] * t, ya = y - e.updraft * t;
    for (const m of this.modes) {
      const s = Math.cos(m.kx * xa + m.ky * ya + m.kz * za + m.w * t + m.ph);
      u += m.ax * s; v += m.ay * s; w += m.az * s;
    }
    // Near the ground vertical gusts are suppressed.
    if (y < 0.3) v *= y / 0.3;
    out[o] = u; out[o + 1] = v; out[o + 2] = w;
  }
}

export function mulberry(a) {
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function randUnit(r) {
  const z = r() * 2 - 1, t = r() * Math.PI * 2, s = Math.sqrt(1 - z * z);
  return [s * Math.cos(t), z, s * Math.sin(t)];
}

// Drag coefficient of a smooth sphere vs Reynolds number (Morrison 2013 correlation).
export function sphereCd(Re) {
  if (Re < 1e-6) return 0;
  const a = 24 / Re;
  const b = (2.6 * (Re / 5)) / (1 + Math.pow(Re / 5, 1.52));
  const r = Re / 263000;
  const c = (0.411 * Math.pow(r, -7.94)) / (1 + Math.pow(r, -8));
  const d = (0.25 * (Re / 1e6)) / (1 + Re / 1e6);
  return a + b + c + d;
}
