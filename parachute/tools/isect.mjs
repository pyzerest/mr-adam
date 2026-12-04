import { defaultConfig, SCENARIOS } from '../src/data.js';
import { createSim } from '../src/deploy.js';
export function countIntersections(sim) {
  const x = sim.x, T = sim.mesh.tris, nt = T.length/3, E = sim.mesh.edges;
  // brute force with bbox culling via grid
  const cs = sim.mesh.spacing*1.5, grid = new Map();
  const key=(a,b,c)=>a+','+b+','+c;
  for (let t=0;t<nt;t++){ let mn=[1e9,1e9,1e9],mx=[-1e9,-1e9,-1e9]; for(let j=0;j<3;j++){const v=3*T[3*t+j]; for(let k=0;k<3;k++){mn[k]=Math.min(mn[k],x[v+k]);mx[k]=Math.max(mx[k],x[v+k]);}}
    for(let a=Math.floor(mn[0]/cs);a<=Math.floor(mx[0]/cs);a++)for(let b=Math.floor(mn[1]/cs);b<=Math.floor(mx[1]/cs);b++)for(let c=Math.floor(mn[2]/cs);c<=Math.floor(mx[2]/cs);c++){const k=key(a,b,c); if(!grid.has(k))grid.set(k,[]); grid.get(k).push(t);} }
  let n=0; const seen=new Set();
  for (let e=0;e<E.length;e++){ const A=3*E[e].a,B=3*E[e].b; const mid=[0,1,2].map(k=>(x[A+k]+x[B+k])/2);
    const cand = grid.get(key(...mid.map(v=>Math.floor(v/cs))))||[];
    for (const t of cand){ const i0=T[3*t],i1=T[3*t+1],i2=T[3*t+2]; if([i0,i1,i2].includes(E[e].a)||[i0,i1,i2].includes(E[e].b)) continue;
      const P0=3*i0,P1=3*i1,P2=3*i2; const u=[0,1,2].map(k=>x[P1+k]-x[P0+k]), v=[0,1,2].map(k=>x[P2+k]-x[P0+k]); const nn=[u[1]*v[2]-u[2]*v[1],u[2]*v[0]-u[0]*v[2],u[0]*v[1]-u[1]*v[0]];
      const da=[0,1,2].reduce((s,k)=>s+(x[A+k]-x[P0+k])*nn[k],0), db=[0,1,2].reduce((s,k)=>s+(x[B+k]-x[P0+k])*nn[k],0);
      if (da*db>=0) continue; const s=da/(da-db); const p=[0,1,2].map(k=>x[A+k]+s*(x[B+k]-x[A+k])-x[P0+k]);
      const d00=u[0]*u[0]+u[1]*u[1]+u[2]*u[2], d01=u[0]*v[0]+u[1]*v[1]+u[2]*v[2], d11=v[0]*v[0]+v[1]*v[1]+v[2]*v[2], d20=p[0]*u[0]+p[1]*u[1]+p[2]*u[2], d21=p[0]*v[0]+p[1]*v[1]+p[2]*v[2]; const den=d00*d11-d01*d01;
      const bv=(d11*d20-d01*d21)/den, bw=(d00*d21-d01*d20)/den; if (bv>=0&&bw>=0&&bv+bw<=1){ const kk=e*nt+t; if(!seen.has(kk)){seen.add(kk);n++;} } } }
  return n;
}
if (process.argv[1].endsWith('isect.mjs') && process.argv[2]) {
  const c = defaultConfig(); SCENARIOS[process.argv[2]].apply(c); c.deploy.height = 30;
  for (const kv of process.argv.slice(3)) { const [k,v]=kv.split('='); const path=k.split('.'); let o=c; for (let i=0;i<path.length-1;i++) o=o[path[i]]; o[path.at(-1)] = isNaN(+v)? (v==='true'?true:v==='false'?false:v) : +v; }
  const sim = createSim(c); let out=`t0:${countIntersections(sim)} `;
  for (let f=1; f<=600; f++) { sim.stepFrame(); if (f%30===0) out+=`${(f/60).toFixed(1)}:${countIntersections(sim)}/${(sim.now.infl*100).toFixed(0)}% `; }
  console.log(process.argv.slice(2).join(' '), '\n', out);
}
