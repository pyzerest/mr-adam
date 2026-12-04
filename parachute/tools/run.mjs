// Headless run of a scenario with overrides; prints a state/inflation timeline and the event log.
//   node parachute/tools/run.mjs <scenario> [path.to.key=value ...] [mat=<canopy preset>] [env=<env preset>]
//   T=<seconds> to change run length (default 6).
import { defaultConfig, SCENARIOS, setCanopy, setEnv } from '../src/data.js';
import { createSim } from '../src/deploy.js';
const c = defaultConfig(); SCENARIOS[process.argv[2]].apply(c);
for (const kv of process.argv.slice(3)) { const [k, v] = kv.split('='); if (k === 'mat') { setCanopy(c, v); continue; } if (k === 'env') { setEnv(c, v); continue; } const path = k.split('.'); let o = c; for (let i = 0; i < path.length - 1; i++) o = o[path[i]]; o[path.at(-1)] = isNaN(+v) ? (v === 'true' ? true : v === 'false' ? false : v) : +v; }
const sim = createSim(c);
let line = '';
for (let f = 0; f < Math.round((+process.env.T || 6) * 60); f++) {
  sim.stepFrame();
  if (f % 20 === 19) line += `[${sim.t.toFixed(2)} y=${sim.now.alt.toFixed(2)} vy=${sim.now.vy.toFixed(2)} open=${sim.now.open.toFixed(2)} infl=${sim.now.infl.toFixed(2)} ${sim.state}] `;
  if (sim.landed && f > sim.landT * 60 + 20) break;
}
console.log(line, '\n', sim.events.map((e) => e.t.toFixed(2) + ' ' + e.msg).join(' | '));
