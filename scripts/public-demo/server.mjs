// Public observer adapter. Never forwards browser cookies, credentials or writes.
import {createServer} from 'node:http';

const upstream='http://127.0.0.1:3300';
let session='';
async function connect(){
  const response=await fetch(upstream+'/');
  if(!response.ok)throw Error('Local dashboard unavailable');
  session=response.headers.getSetCookie().map(value=>value.split(';')[0]).join('; ');
  return response.text();
}
function scrub(value){
  if(Array.isArray(value))return value.map(scrub);
  if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value)
    .filter(([key])=>!/(csrf|secret|token|password|api.?key|sdk.?key|authorization|cookie)/i.test(key))
    .map(([key,item])=>[key,scrub(item)]));
  return value;
}
const server=createServer(async(req,res)=>{
  res.setHeader('Cache-Control','no-store');
  res.setHeader('X-Content-Type-Options','nosniff');
  const reply=(code,value)=>{res.writeHead(code,{'Content-Type':'application/json'});res.end(JSON.stringify(value));};
  if(req.method!=='GET')return reply(403,{error:'Public observer demo: release controls are available only locally.'});
  const path=new URL(req.url,'http://localhost').pathname;
  try{
    if(path==='/'){
      let html=await connect();
      html=html.replace("if(typeof EventSource!=='undefined')","if(false)").replace('setInterval(refresh,15000)','setInterval(refresh,3000)');
      html=html.replace('</body>',`<aside style="position:fixed;bottom:12px;left:50%;transform:translateX(-50%);z-index:99999;background:#fff8e8;color:#222;border:2px solid #222;padding:10px 18px;border-radius:8px;box-shadow:3px 3px 0 #222;font:13px system-ui;max-width:90vw;text-align:center">Live observer demo · Simulated traffic · Release controls stay local · <a href="https://github.com/Harsh16Bhardwaj/releasepilot" target="_blank" rel="noopener">Source code</a></aside></body>`);
      res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Content-Security-Policy':"default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'"});
      return res.end(html);
    }
    if(path!=='/api/state'&&path!=='/api/traffic/status'&&!/^\/api\/incidents\/[a-f0-9-]{36}\/report$/.test(path))return reply(404,{error:'Unknown public demo route'});
    if(!session)await connect();
    let response=await fetch(upstream+path,{headers:{Cookie:session},signal:AbortSignal.timeout(8000),redirect:'error'});
    if(response.status===401){await connect();response=await fetch(upstream+path,{headers:{Cookie:session},signal:AbortSignal.timeout(8000),redirect:'error'});}
    reply(response.status,scrub(await response.json()));
  }catch{return reply(503,{error:'Local demo is reconnecting. Please refresh shortly.'});}
});
server.listen(3400,'127.0.0.1',()=>console.log('Public observer gateway: http://127.0.0.1:3400'));
