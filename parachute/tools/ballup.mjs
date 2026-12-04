import { defaultConfig, SCENARIOS } from '../src/data.js';
import { createSim } from '../src/deploy.js';
for (const scen of ['class-toss','stair-drop','static-fail','nylon-toss','square-coffee','water-ball']) for (const st of ['open','hanging','folded','wrapped','crumpled']) {
  const c = defaultConfig(); SCENARIOS[scen].apply(c); c.deploy.state = st; c.deploy.launchSpeed = 0; c.deploy.height = 5;
  const sim = createSim(c); const y0 = sim.ball.x[1]; let ymax = y0, vmax = 0, tmax = 0;
  for (let f = 0; f < 90; f++) { sim.stepFrame(); if (sim.ball.x[1] > ymax) { ymax = sim.ball.x[1]; tmax = sim.t; } vmax = Math.max(vmax, sim.ball.v[1]); }
  if (ymax - y0 > 0.01 || vmax > 0.3) console.log(scen.padEnd(14), st.padEnd(9), `rose ${((ymax - y0) * 100).toFixed(1)} cm, peak up-speed ${vmax.toFixed(2)} m/s at t=${tmax.toFixed(2)}s`);
}
console.log('done');
