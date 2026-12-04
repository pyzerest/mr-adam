import { defaultConfig, SCENARIOS, setCanopy, setEnv } from '../src/data.js';
import { createSim } from '../src/deploy.js';
import { Sim } from '../src/sim.js';
const c = defaultConfig(); SCENARIOS[process.argv[2]||'stair-drop'].apply(c); c.deploy.height=50;
for (const kv of process.argv.slice(3)) { const [k,v]=kv.split('='); if (k==='mat') { setCanopy(c,v); continue; } if (k==='env') { setEnv(c,v); continue; } const path=k.split('.'); let o=c; for (let i=0;i<path.length-1;i++) o=o[path[i]]; o[path.at(-1)] = isNaN(+v)? (v==='true'?true:v==='false'?false:v) : +v; }
const sim = createSim(c);
const T = {};
for (const name of ['canopyAero','lineAero','electrostatics','solveStretch','solveBend','solveLines','solveContacts','selfCollide','edgeDamping','integrateBall','measure','sampleWind','buildPairs','edgeCollide','buildEdgePairs','buildTriPairs']) {
  const orig = Sim.prototype[name];
  sim[name] = function(...a){ const t=performance.now(); const r=orig.apply(this,a); T[name]=(T[name]||0)+performance.now()-t; return r; };
}
const t0=performance.now(); const F=180;
for (let f=0; f<F; f++) sim.stepFrame();
const tot=performance.now()-t0;
console.log('nc',sim.nc,'total ms/frame', (tot/F).toFixed(2));
for (const [k,v] of Object.entries(T).sort((a,b)=>b[1]-a[1])) console.log(k.padEnd(16),(v/F).toFixed(2));
