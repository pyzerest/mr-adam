import { defaultConfig, SCENARIOS, setCanopy, setEnv } from '../src/data.js';
import { createSim } from '../src/deploy.js';
const c = defaultConfig(); SCENARIOS[process.argv[2]].apply(c);
for (const kv of process.argv.slice(3)) { const [k,v]=kv.split('='); if (k==='mat') { setCanopy(c,v); continue; } if (k==='env') { setEnv(c,v); continue; } const path=k.split('.'); let o=c; for (let i=0;i<path.length-1;i++) o=o[path[i]]; o[path.at(-1)] = isNaN(+v)? (v==='true'?true:v==='false'?false:v) : +v; }
const sim = createSim(c);
const T = +(process.env.T||12); const cnt = {}; let line='';
for (let f=0; f<T*60; f++) { sim.stepFrame(); if (sim.landed) break; cnt[sim.state]=(cnt[sim.state]||0)+1; if (f%60===59) line += `${sim.state.slice(0,4)}:${(sim.now.infl*100).toFixed(0)} `; }
const tot=Object.values(cnt).reduce((a,b)=>a+b,0);
console.log(process.argv.slice(2).join(' ').padEnd(48), Object.entries(cnt).map(([k,v])=>k+' '+(v/tot*100).toFixed(0)+'%').join(', '), '|', line);
