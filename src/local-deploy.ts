import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import {randomUUID}from'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { root, codexEnvironment, type Config } from './config.js';
import type { Plan } from './controller.js';
import { RepairGitHub } from './repair-github.js';

export interface LocalArtifact { directory:string; commit:string; }
const repo='Harsh16Bhardwaj/releasepilot-bite-demo';
const remote=`https://github.com/${repo}.git`;
const deploymentRoot=join(root,'.runtime','deployments');
export function allowedDeploymentPath(path:string,mode:string){
 return mode==='100644' && !path.includes('..') && !path.includes('\\') &&
 (/^apps\/bite\/(src\/[A-Za-z0-9_./-]+\.(?:tsx?|css)|public\/[A-Za-z0-9_./-]+\.(?:jpg|png|webp|svg|md)|index\.html)$/.test(path)||/^src\/bite\/[A-Za-z0-9_-]+\.ts$/.test(path)||path==='src/config.ts');
}
async function command(binary:string,args:string[],cwd:string,timeout=90_000){
 await new Promise<void>((done,reject)=>{
  const child=spawn(binary,args,{cwd,env:codexEnvironment(),windowsHide:true,stdio:['ignore','pipe','pipe']});
  let output='';const timer=setTimeout(()=>{child.kill();reject(Error('Trusted local build timed out'));},timeout);
  const capture=(chunk:Buffer)=>{output+=chunk.toString();if(output.length>100_000)output=output.slice(-100_000);};
  child.stdout?.on('data',capture);child.stderr?.on('data',capture);
  child.once('error',e=>{clearTimeout(timer);reject(e);});
  child.once('exit',code=>{clearTimeout(timer);code===0?done():reject(Error('Trusted local check failed: '+output.slice(-1600)));});
 });
}
export class LocalDemoDeploy {
 readonly api:RepairGitHub;
 constructor(readonly configuredRepo:string,readonly cfg:Config){this.api=new RepairGitHub(configuredRepo);}
 async build(plan:Plan,commit:string):Promise<LocalArtifact>{
  if(plan.repo!==repo||this.configuredRepo!==repo||!/^[a-f0-9]{40}$/.test(commit))throw Error('Local demo deployment scope mismatch');
  const checkout=join(root,'demo-workspaces','bite');
  const git=(...args:string[])=>execFileSync('git',args,{cwd:checkout,encoding:'utf8',windowsHide:true,maxBuffer:2_000_000,stdio:['ignore','pipe','pipe']}).trim();
  if(git('remote','get-url','origin')!==remote)throw Error('Unexpected application remote');
  git('fetch','origin','main');
  git('cat-file','-e',commit+'^{commit}');
  const directory=resolve(deploymentRoot,commit);
  if(dirname(directory)!==resolve(deploymentRoot))throw Error('Invalid deployment directory');
  mkdirSync(directory,{recursive:true});
  const files=git('ls-tree','-r',commit).split('\n').map(line=>{const [metadata,path]=line.split('\t');return {mode:metadata?.split(' ')[0],path};}).filter(f=>f.path&&allowedDeploymentPath(f.path,f.mode));
  if(files.length>100)throw Error('Deployment source exceeds bounded Bite scope');
  for(const file of files){
   const data=execFileSync('git',['show',`${commit}:${file.path}`],{cwd:checkout,windowsHide:true,maxBuffer:8_000_000,stdio:['ignore','pipe','pipe']});
   if(data.length>5_000_000)throw Error('Oversized demo asset');
   if(file.path==='src/config.ts'&&!data.equals(readFileSync(join(root,'src/config.ts'))))throw Error('Deployment configuration changed; manual adapter review required');
   const target=join(directory,file.path);mkdirSync(dirname(target),{recursive:true});writeFileSync(target,data);
  }
  for(const required of ['src/bite/server.ts','src/bite/metrics.ts','apps/bite/src/App.tsx','apps/bite/src/main.tsx','src/config.ts'])if(!existsSync(join(directory,required)))throw Error('Missing known Bite source');
  const types=join(directory,'trusted-tsconfig.json');
  writeFileSync(types,JSON.stringify({compilerOptions:{target:'ES2023',module:'NodeNext',moduleResolution:'NodeNext',strict:true,esModuleInterop:true,skipLibCheck:true,noEmit:true,types:['node'],jsx:'react-jsx'},include:['src/**/*.ts','apps/bite/src/**/*.ts','apps/bite/src/**/*.tsx']}));
  await command(process.execPath,[join(root,'node_modules/typescript/bin/tsc'),'--project',types],directory);
  await command(process.execPath,[join(root,'scripts/build-approved-bite.mjs'),directory,commit],root);
  return {directory,commit};
 }
 async deploy(artifact:LocalArtifact){
  if(dirname(resolve(artifact.directory))!==resolve(deploymentRoot))throw Error('Deployment artifact outside trusted runtime');
  const existing=await fetch('http://127.0.0.1:3100/api/health',{signal:AbortSignal.timeout(1500)}).then(r=>r.json()).catch(()=>null) as any;
  if(existing?.commit===artifact.commit&&!existing.dirty&&existing.mode==='production')return existing;
  // Stop only a positively identified Bite listener belonging to this workspace.
  const ps=String.raw`$listener=Get-NetTCPConnection -LocalPort 3100 -State Listen -ErrorAction SilentlyContinue; if($listener){$p=Get-CimInstance Win32_Process -Filter ('ProcessId='+$listener.OwningProcess); if($p.CommandLine -match 'D:[\\/]ps5' -and $p.CommandLine -match 'src[\\/]bite[\\/]server\.ts'){Stop-Process -Id $p.ProcessId}else{throw 'Port3100 is not owned by Bite'}}`;
  execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',ps],{windowsHide:true,stdio:['ignore','pipe','pipe']});
  const env={...codexEnvironment(),BITE_PORT:'3100',BITE_DATABASE:join(root,'.runtime','bite-live','bite.sqlite'),
   FLAGSMITH_SDK_KEY:this.cfg.flagsmith.sdkKey,FLAGSMITH_SDK_URL:this.cfg.flagsmith.sdkUrl,
   FLAGSMITH_REFRESH_SECONDS:'5',FLAGSMITH_ROLLOUT_SEGMENT_ID:this.cfg.flagsmith.rolloutSegmentId,
   PILOT_CONTROL_SECRET:process.env.PILOT_CONTROL_SECRET||'',BITE_DISABLE_FLAGSMITH:'false'};
  const log=join(root,'.runtime','bite-deployment.log');
  const {openSync,closeSync}=await import('node:fs');const fd=openSync(log,'a');
  const child:ChildProcess=spawn(process.execPath,['--import','tsx',join(artifact.directory,'src/bite/server.ts'),'--production'],{cwd:artifact.directory,env,windowsHide:true,detached:true,stdio:['ignore',fd,fd]});
  child.on('error',()=>{});child.unref();closeSync(fd);
  writeFileSync(join(root,'.runtime','active-deployment.json'),JSON.stringify({...artifact,pid:child.pid}));
  for(let i=0;i<40;i++){
   await new Promise(r=>setTimeout(r,500));
   const health=await fetch('http://127.0.0.1:3100/api/health',{signal:AbortSignal.timeout(1500)}).then(r=>r.json()).catch(()=>null) as any;
   if(health?.commit===artifact.commit&&!health.dirty){const session=await fetch('http://127.0.0.1:3100/api/session',{headers:{'X-Bite-Simulation':'true'}});const cookie=session.headers.getSetCookie().map(value=>value.split(';')[0]).join('; ');const headers={'Content-Type':'application/json',Cookie:cookie};for(const name of ['page_view','active_time'])await fetch('http://127.0.0.1:3100/api/events',{method:'POST',headers,body:JSON.stringify({id:randomUUID(),name})});await fetch('http://127.0.0.1:3100/api/session/end',{method:'POST',headers,body:'{}'});return await fetch('http://127.0.0.1:3100/api/health').then(r=>r.json());}
  }
  throw Error('Deployed Bite did not become healthy; consult local deployment log');
 }
}
