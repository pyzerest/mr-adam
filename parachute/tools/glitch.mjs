// Per-frame anomaly scan: max cloth node speed, ball acceleration, line tension, NaNs.
import { defaultConfig, SCENARIOS, setCanopy, setEnv } from '../src/data.js';
import { createSim } from '../src/deploy.js';
const c = defaultConfig(); SCENARIOS[process.argv[2]].apply(c);
for (const kv of process.argv.slice(3)) { const [k,v]=kv.split('='); if (k==='mat') { setCanopy(c,v); continue; } if (k==='env') { setEnv(c,v); continue; } const path=k.split('.'); let o=c; for (let i=0;i<path.length-1;i++) o=o[path[i]]; o[path.at(-1)] = isNaN(+v)? (v==='true'?true:v==='false'?false:v) : +v; }
const sim = createSim(c);
const T = +(process.env.T||4);
let pv = [...sim.ball.v];
console.log(`t0 ball v=${sim.ball.v.map(v=>v.toFixed(2))} x=${sim.ball.x.map(v=>v.toFixed(2))}`);
for (let f=0; f<T*60; f++) {
  sim.stepFrame();
  let vmax=0, imax=-1; for (let i=0;i<sim.N;i++){ const s=Math.hypot(sim.v[3*i],sim.v[3*i+1],sim.v[3*i+2]); if(s>vmax){vmax=s;imax=i;} }
  const b=sim.ball; const acc=Math.hypot(b.v[0]-pv[0],b.v[1]-pv[1],b.v[2]-pv[2])/c.solver.frameDt; pv=[...b.v];
  const nan = Number.isNaN(vmax)||b.v.some(Number.isNaN);
  const flag = nan ? 'NaN' : (vmax>12 ? 'FASTNODE' : '') + (acc>80 ? ' BALLACC' : '') + (sim.now.peakTension>1.0 ? ' TENSION' : '');
  if (flag || f%15===0) console.log(`${sim.t.toFixed(3)} vmaxNode=${vmax.toFixed(2)}(${imax<sim.nc?'cloth':'line'} ${imax}) ballV=${b.v.map(v=>v.toFixed(2))} acc=${acc.toFixed(1)} peakT=${sim.now.peakTension.toFixed(3)}N contacts=${sim.now.selfContacts} ${sim.state} ${flag}`);
  if (nan) break;
}
console.log(sim.events.map(e=>e.t.toFixed(2)+' '+e.msg).join(' | '));
