import {mkdirSync,writeFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';

const output=fileURLToPath(new URL('../../deployments/vercel-demo/public/',import.meta.url));
const base='http://127.0.0.1:3300';
const response=await fetch(base+'/');
if(!response.ok)throw Error('Local dashboard is unavailable');
const cookie=response.headers.getSetCookie().map(s=>s.split(';')[0]).join('; ');
function scrub(value){
 if(Array.isArray(value))return value.map(scrub);
 if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).filter(([key])=>!/(csrf|secret|token|password|api.?key|sdk.?key|authorization|cookie)/i.test(key)).map(([key,item])=>[key,scrub(item)]));
 return value;
}
async function data(path){const r=await fetch(base+path,{headers:{Cookie:cookie}});if(!r.ok)throw Error('Export failed: '+r.status);return scrub(await r.json());}
const state=await data('/api/state');
const traffic=await data('/api/traffic/status').catch(()=>({service:'traffic-lab',active:null,runs:[],error:'Traffic Lab status was unavailable at capture time.'}));
const capturedAt=new Date().toISOString();
let html=await response.text();
html=html.replace("if(typeof EventSource!=='undefined')","if(false)");
const transport=`<script>const originalFetch=window.fetch.bind(window);window.fetch=function(input,options){const path=typeof input==='string'?input:input.url;if(options&&options.method&&options.method.toUpperCase()!=='GET')return Promise.resolve(new Response(JSON.stringify({error:'Hosted review snapshot. Run ReleasePilot locally to approve and launch releases.'}),{status:403,headers:{'Content-Type':'application/json'}}));return originalFetch(path==='/api/state'?'/state.json':path==='/api/traffic/status'?'/traffic.json':input,options);};</script>`;
html=html.replace('<script>',transport+'<script>');
html=html.replace('</body>',`<aside style="position:fixed;bottom:12px;left:50%;transform:translateX(-50%);z-index:99999;background:#fff8e8;color:#222;border:2px solid #222;padding:10px 18px;border-radius:8px;box-shadow:3px 3px 0 #222;font:13px system-ui;max-width:90vw;text-align:center">Hosted review snapshot · ${capturedAt} · Simulated traffic · <a href="https://github.com/Harsh16Bhardwaj/releasepilot" target="_blank" rel="noopener">Run the full agent locally</a></aside></body>`);
mkdirSync(output,{recursive:true});
writeFileSync(join(output,'index.html'),html);
writeFileSync(join(output,'state.json'),JSON.stringify({...state,hostedSnapshot:{capturedAt}}));
writeFileSync(join(output,'traffic.json'),JSON.stringify(traffic));
mkdirSync(join(output,'api/incidents'),{recursive:true});
for(const incident of state.incidents||[]){if(!/^[a-f0-9-]{36}$/.test(incident.id))continue;const report=await data('/api/incidents/'+incident.id+'/report');mkdirSync(join(output,'api/incidents',incident.id),{recursive:true});writeFileSync(join(output,'api/incidents',incident.id,'report.json'),JSON.stringify(report));}
console.log(JSON.stringify({exported:output,capturedAt,jobs:state.jobCards?.length,releases:state.releases?.length}));
