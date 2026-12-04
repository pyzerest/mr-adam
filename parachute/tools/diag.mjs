import { defaultConfig, SCENARIOS } from '../src/data.js';
import { createSim } from '../src/deploy.js';
const c = defaultConfig(); SCENARIOS[process.argv[2]].apply(c); c.deploy.height = 30;
for (const kv of process.argv.slice(3)) { const [k,v]=kv.split('='); const path=k.split('.'); let o=c; for (let i=0;i<path.length-1;i++) o=o[path[i]]; o[path.at(-1)] = isNaN(+v)? (v==='true'?true:v==='false'?false:v) : +v; }
const sim = createSim(c);
for (let f=0; f<+(process.env.F||300); f++) sim.stepFrame();
const n=sim.now, cs=sim.canopyState;
// skirt shape: radius of skirt nodes about axis, apex height above skirt along axis
const x=sim.x, m=sim.mesh, ax=cs.axis;
let sx=0,sy=0,sz=0; for(const a of m.skirt){sx+=x[3*a];sy+=x[3*a+1];sz+=x[3*a+2];} const ns=m.skirt.length; sx/=ns;sy/=ns;sz/=ns;
const ap=m.apex[0]; const h=(x[3*ap]-sx)*ax[0]+(x[3*ap+1]-sy)*ax[1]+(x[3*ap+2]-sz)*ax[2];
// fraction of canopy area with rest-ring index > half that is "inside" (below skirt plane)
let below=0, tot=0; for(let i=0;i<sim.nc;i++){const d=(x[3*i]-sx)*ax[0]+(x[3*i+1]-sy)*ax[1]+(x[3*i+2]-sz)*ax[2]; tot+=sim.area[i]; if(d<-0.01) below+=sim.area[i];}
let exA=0,exN=0; for(let k=0;k<sim.exposure.length;k++){exA+=Math.max(sim.exposure[k],sim.exposure2[k]); exN++;}
console.log(`t=${n.t.toFixed(1)} state=${n.state} vy=${n.vy.toFixed(2)} vr=${n.vr.toFixed(2)} infl=${(n.infl*100).toFixed(0)}% open=${(n.open*100).toFixed(0)}% rs/Req=${(cs.rs/m.Req).toFixed(2)} Pcav=${n.Pcav.toFixed(3)} q=${(0.5*sim.atm.rho*n.vr**2).toFixed(3)} apexAboveSkirt=${(h*100).toFixed(1)}cm areaBelowSkirt=${(below/tot*100).toFixed(0)}% meanExposure=${(exA/exN).toFixed(2)} wind=${sim.winding} uax=${cs.uax.toFixed(2)} axisY=${ax[1].toFixed(2)} contacts=${n.selfContacts}`);
// count interpenetrated (deep wrong-side) node-triangle pairs: node within triangle footprint, |d| small, but on the side opposite its persisted flag
