import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync, copyFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root=resolve(dirname(fileURLToPath(import.meta.url)),"..");
const demo=join(root,"demo-workspaces","bite");
const repo="Harsh16Bhardwaj/releasepilot-bite-demo";
const git=(cwd:string,...args:string[])=>execFileSync("git",args,{cwd,encoding:"utf8",stdio:["ignore","pipe","pipe"],windowsHide:true}).trim();
if(git(demo,"remote","get-url","origin")!==`https://github.com/${repo}.git`)throw Error("Separate demo repository required");
const healthy=join(root,"demo-workspaces","bite-healthy");
const failing=join(root,"demo-workspaces","bite-retention-drop");
const cases=[{dir:healthy,branch:"efficiency/demo-healthy",title:"Refresh Bite menu with measurable engagement",body:"DEMO-HEALTHY-PR.md"},{dir:failing,branch:"efficiency/demo-retention-drop",title:"Test a promotion-first menu layout",body:"DEMO-DROP-PR.md"}];
if(!existsSync(healthy)){
  git(demo,"worktree","add","-b",cases[0].branch,healthy,"demo-baseline-v1");
  const files=["apps/bite/src/App.tsx","apps/bite/src/style.css","apps/bite/src/baseline.css"];
  git(healthy,"restore","--source","demo-redesign-v1","--worktree","--",...files);
  // Additive, backwards-compatible collector fields and read-only stage metadata.
  // No credentials, databases or management code are copied into the app repo.
  for(const file of ["src/bite/metrics.ts","src/bite/server.ts"])copyFileSync(join(root,file),join(healthy,file));
  git(healthy,"add","--",...files,"src/bite/metrics.ts","src/bite/server.ts");
  git(healthy,"commit","-m","feat(bite): refresh menu and expose engagement measurements");
}
if(!existsSync(failing)){
  git(demo,"worktree","add","-b",cases[1].branch,failing,cases[0].branch);
  const path=join(failing,"apps/bite/src/baseline.css");
  writeFileSync(path,readFileSync(path,"utf8")+`\n/* Promotion-first experiment: original users retain their existing layout. */
.redesign .hero { min-height: 480px; }
.redesign .food-info p { display: none; }
.redesign .food-grid { gap: 32px; }
@media (max-width: 600px) { .redesign .hero { min-height: 350px; } }
`);
  git(failing,"add","apps/bite/src/baseline.css");
  git(failing,"commit","-m","feat(bite): test promotion-first treatment layout");
}
for(const item of cases){
  if(git(item.dir,"status","--porcelain"))throw Error("Case worktree has changes; preserve them and review before publishing");
  execFileSync(process.execPath,[join(root,"node_modules","typescript","bin","tsc"),"--noEmit","--project",join(item.dir,"tsconfig.json")],{cwd:item.dir,stdio:"inherit",windowsHide:true});
  execFileSync(process.execPath,[join(root,"node_modules","vite","bin","vite.js"),"build","--config",join(item.dir,"vite.config.ts")],{cwd:item.dir,stdio:"inherit",windowsHide:true});
  console.log(JSON.stringify({case:item.branch,commit:git(item.dir,"rev-parse","HEAD"),checks:"TypeScript and clean local production build passed"}));
  if(process.argv.includes("--publish")){
    git(item.dir,"push","-u","origin",item.branch);
    execFileSync(process.execPath,["--import","tsx",join(root,"scripts","github-pr.ts"),"--repo",repo,"--head",item.branch,"--title",item.title,"--body",join(root,"demo-kit",item.body)],{cwd:root,stdio:"inherit",windowsHide:true});
  }
}
