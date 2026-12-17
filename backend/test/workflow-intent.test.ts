import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {WorkflowIntentLedger} from '../src/workflow-intent.ts';

test('resumed edits keep exact ordered request IDs and reject a changed prefix or turn',async()=>{
 const home=await mkdtemp(join(tmpdir(),'izs-intent-resume-'));try{
  const ledger=new WorkflowIntentLedger({state:home});
  await ledger.ensureRequestPrefix(['Count every sample.']);
  await ledger.appendRequest('Add group totals.','request-2');
  const retry=await ledger.appendRequest('Add group totals.','request-2');
  assert.deepEqual(retry.requests.map(r=>r.id),['request-1','request-2']);
  assert.deepEqual((await ledger.ensureRequestPrefix(['Count every sample.'])).requests,retry.requests);
  await assert.rejects(ledger.ensureRequestPrefix(['Count selected samples.']),/prefix differs/);
  await assert.rejects(ledger.appendRequest('Remove group totals.','request-2'),/differs from retained turn/);
  await assert.rejects(ledger.appendRequest('Add a legend.','request-4'),/Missing earlier scientist request/);
 }finally{await rm(home,{recursive:true,force:true});}
});

test('intent retains ordered raw requests and admits exact spans without treating a quotation as proof',async()=>{
 const home=await mkdtemp(join(tmpdir(),'izs-intent-'));try{
  const ledger=new WorkflowIntentLedger({state:home});await ledger.appendRequest('Count every sample.');await ledger.appendRequest('Add group totals; preserve counts.');
  const intent=await ledger.recordRequirements({requirements:[{id:'counts',description:'Count every sample',sourceSpan:{kind:'request',requestId:'request-1',start:0,end:19,quote:'Count every sample.'},checkerIds:['counts-check']}],assumptions:['Sample IDs are unique']});
  assert.deepEqual(intent.requests.map(r=>r.text),['Count every sample.','Add group totals; preserve counts.']);assert.equal(intent.requirements[0].admission,'SPAN_VERIFIED');assert.match(intent.requirements[0].scope,/entailment/);
  assert.deepEqual((await new WorkflowIntentLedger({state:home}).read()).requirements,intent.requirements);
  const bound=await ledger.recordRequirements({requirements:[{...intent.requirements[0],checkerIds:['counts-check','additional-check']}]});assert.equal(bound.requirements[0].checkerIds.length,2);
  await assert.rejects(ledger.recordRequirements({requirements:[{...intent.requirements[0],description:'Weaken counts'}]}),/immutable/);
  await assert.rejects(ledger.recordRequirements({requirements:[{id:'invented',description:'Invented',sourceSpan:{kind:'request',requestId:'request-2',start:0,end:3,quote:'All'}}]}),/quote/);
 }finally{await rm(home,{recursive:true,force:true});}
});

test('public authority requires the exact configured public source, checksum and quotation',async()=>{
 const home=await mkdtemp(join(tmpdir(),'izs-intent-source-'));try{
  const root=join(home,'public');await mkdir(root);const source='take: samples\nemit: report = rows\n';await writeFile(join(root,'flow.nf'),source);
  const ledger=new WorkflowIntentLedger({state:join(home,'state'),publicSources:root});const span={kind:'public-source' as const,path:'flow.nf',sha256:createHash('sha256').update(source).digest('hex'),start:0,end:13,quote:'take: samples'};
  assert.equal((await ledger.recordRequirements({requirements:[{id:'input',description:'Public sample input',sourceSpan:span}]})).requirements.length,1);
  await assert.rejects(ledger.recordRequirements({requirements:[{id:'wrong',description:'Wrong hash',sourceSpan:{...span,sha256:'0'.repeat(64)}}]}),/checksum/);
  await assert.rejects(ledger.recordRequirements({requirements:[{id:'private',description:'Escape',sourceSpan:{...span,path:'../private/answer.nf'}}]}),/Hidden|Invalid project path/);
  await assert.rejects(ledger.recordRequirements({requirements:[{id:'hidden',description:'Hidden',sourceSpan:{...span,path:'.archived/flow.nf'}}]}),/Hidden/);
 }finally{await rm(home,{recursive:true,force:true});}
});
