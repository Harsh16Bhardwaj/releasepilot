import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {ControllerStore,evaluate,type Release,type Window} from '../src/controller.js';
import {demoPreset,normalizePolicy} from '../src/policy.js';
import {initializeFeedback,saveJobPolicy,jobPolicyDraft} from '../src/operator-state.js';
import {incidentReport} from '../src/incident-report.js';
test('both queued jobs keep independent dropdown thresholds without granting permissions',()=>{
 const dir=mkdtempSync(join(tmpdir(),'two-case-'));const store=new ControllerStore(join(dir,'test.sqlite'));
 try{initializeFeedback(store);for(const pr of [3,4]){const head=String(pr).repeat(40),key=`owner/repo:${pr}:${head}`;store.db.prepare("INSERT INTO ingestion VALUES(?,?,'pending',0)").run(key,JSON.stringify({pr,head}));saveJobPolicy(store,'owner/repo','demo',{jobKey:key,percentages:demoPreset.percentages,policy:{...demoPreset.policy,metricThresholds:{engagementRate:pr===3?20:25,avgActiveSeconds:2}}});}
 assert.equal(jobPolicyDraft(store,'owner/repo:3:'+'3'.repeat(40))?.policy?.metricThresholds?.engagementRate,20);
 assert.equal(jobPolicyDraft(store,'owner/repo:4:'+'4'.repeat(40))?.policy?.metricThresholds?.engagementRate,25);
 assert.equal(store.all().length,0);assert.equal(store.db.prepare('SELECT count(*) n FROM approvals').get()?.n,0);
 }finally{store.close();rmSync(dir,{recursive:true,force:true});}
});
test('simulation policy qualifies healthy 3 and 8 then reports measured retention loss at20',()=>{
 const r:Release={id:'release',plan:{repo:'owner/repo',pr:4,head:'a'.repeat(40),environment:'demo',flag:'menu_redesign',...demoPreset},version:1,state:'Observing',stage:0,reason:'',original:0,expected:3,started:1000,windowEnd:1000,breaches:0,baseline:null,build:'b'.repeat(40)};
 const w:Window={from:1000,to:32000,releaseId:r.id,stageId:r.id+':0',build:r.build!,frozen:true,fresh:true,eligible:true,simulatedOnly:true,control:{completed:12,cartRate:40,engagementRate:90,avgActiveSeconds:4.2},treatment:{completed:12,cartRate:60,engagementRate:92,avgActiveSeconds:4.3,requests:70,errors:0}};
 assert.equal(evaluate(r,w,33000),'healthy');r.stage=1;w.stageId='release:1';assert.equal(evaluate(r,w,33000),'healthy');
 r.stage=2;w.stageId='release:2';w.treatment.engagementRate=30;w.treatment.avgActiveSeconds=.5;assert.equal(evaluate(r,w,33000),'product');
 const report=incidentReport(r,'product breach',w);assert.equal(report.stage.percentage,20);assert.equal(report.samples.treatment,12);assert.ok(report.measured.some(m=>m.metric==='avgActiveSeconds'&&m.threshold===2&&m.adverseDifference!>=3));
 assert.equal(evaluate(r,{...w,simulatedOnly:false},33000),'hold');
 assert.throws(()=>normalizePolicy({...demoPreset.policy,simulationOnly:false}),/simulation-only/);
});
