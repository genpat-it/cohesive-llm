import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {stagedReply,workflowRequirements} from '../src/staged-tools.ts';
import {WorkflowIntentLedger} from '../src/workflow-intent.ts';

test('bounded model replies retain complete immutable evidence without mutating source objects',()=>{
 const raw={status:'PARTIAL',fullEvidence:{source:'COMPLETE_SOURCE',sha256:'source-hash'},nested:{fullEvidence:{source:'NESTED_SOURCE'},excerpt:'VISIBLE_INTERFACE'},unknowns:['dynamic interface']};
 const response=stagedReply(raw);assert.equal(response.details,raw);assert.equal(response.details.fullEvidence.source,'COMPLETE_SOURCE');assert.ok(!response.content[0].text.includes('COMPLETE_SOURCE'));assert.ok(!response.content[0].text.includes('NESTED_SOURCE'));assert.ok(response.content[0].text.includes('VISIBLE_INTERFACE'));assert.ok(response.content[0].text.includes('dynamic interface'));assert.ok(raw.nested.fullEvidence);
});

test('oversized replies remain bounded JSON and preserve fatal and focused repair facts',()=>{
 const raw={status:'FAIL',complete:false,scope:'Observed native evidence only',blockingIssue:{kind:'instrumentation',detail:'Observation workspace denied'},repair:{diagnostic:{message:'FIRST FATAL',cause:'Observed cause',path:'main.nf',line:17,column:9},repairFocus:{id:'focus-1',source:{path:'main.nf',sha256:'source-hash',line:17},facts:[{id:'fact-1',statement:'The argument position is 1',authority:'public-source',sourceRefs:['module.nf:L4']}],unresolvedQuestion:'Does the actual record satisfy the request?'},nextAction:'Edit the affected source',nextCheck:'stub'},execution:{status:'FAIL',findings:[{status:'FAIL',detail:'FIRST FATAL'}],stdout:'stdout'.repeat(30000)},fullEvidence:{source:'FULL_SOURCE'}};
 for(const maxChars of [512,2000,20000]){const reply=stagedReply(raw,maxChars);assert.equal(reply.details,raw);assert.ok(reply.content[0].text.length<=maxChars);const view=JSON.parse(reply.content[0].text);assert.equal(view.status,'FAIL');assert.equal(view.complete,false);assert.equal(view.contentTruncated,true);assert.ok(!reply.content[0].text.includes('FULL_SOURCE'));if(maxChars>=2000){assert.match(reply.content[0].text,/FIRST FATAL/);assert.match(reply.content[0].text,/focus-1/);assert.match(reply.content[0].text,/fact-1/);assert.match(reply.content[0].text,/Edit the affected source/);}}
 assert.equal(raw.repair.diagnostic.message,'FIRST FATAL');
});

test('origin wrapper keeps nested native blockers and repair provenance within the entire JSON limit',()=>{
 const observed={status:'BLOCKED',blockingIssue:{kind:'instrumentation',detail:'Owned observation directory denied'},repair:{repairFocus:{id:'focus-origin',source:{path:'lib/flow.nf',sha256:'SOURCE_SHA',line:7,column:3},facts:[{id:'fact-origin',statement:'The public input is a positional channel',authority:'public-source',sourceRefs:['lib/flow.nf:L7'],evidenceIds:['ev-source']}],unresolvedQuestion:'Which observed positional argument fails?'},diagnostic:{message:'EARLIEST FATAL',path:'main.nf',line:7,column:3},nextAction:'Repair the earliest supported cause',nextCheck:'stub'},nativeCaptures:[{id:'native-origin',diagnostic:{message:'NATIVE FATAL',path:'main.nf',line:7},validation:{status:'FAIL',findings:[{status:'FAIL',detail:'NATIVE FATAL'}]},entrySourcePreview:'source'.repeat(30000)}],stdout:'stdout'.repeat(30000)};
 const wrapper={tool:'verify_workflow',toolCallId:'call-origin',observed,retrieval:{query:'call-origin'}};
 const response=stagedReply(wrapper,12000),serialized=response.content[0].text;assert.ok(serialized.length<=12000);const parsed=JSON.parse(serialized);assert.equal(parsed.observed.status,'BLOCKED');assert.equal(parsed.observed.blockingIssue.kind,'instrumentation');
 for(const fact of ['focus-origin','fact-origin','SOURCE_SHA','Which observed positional argument fails?','EARLIEST FATAL','Repair the earliest supported cause','native-origin','NATIVE FATAL'])assert.ok(serialized.includes(fact),fact);
 assert.equal(response.details,wrapper);assert.ok(observed.stdout.length>12000);
});

test('optional exact request quotes resolve without offsets and ambiguous quotes require disambiguation',async()=>{
 const root=await mkdtemp(join(tmpdir(),'izs-staged-span-')),ledger=new WorkflowIntentLedger({state:join(root,'state')});
 try{
  const intent=await ledger.appendRequest('Keep sample-B. Return count 2.');
  const proposed=await workflowRequirements({requirements:[{id:'count',description:'Return count 2.',sourceSpan:{kind:'request',quote:'Return count 2.'}}]},intent,root);
  const recorded=await ledger.recordRequirements(proposed);assert.equal(recorded.requirements[0].sourceSpan.quote,'Return count 2.');assert.equal(recorded.requirements[0].sourceSpan.start,15);assert.equal(recorded.requirements[0].sourceSpan.end,30);assert.deepEqual(recorded.requirements[0].checkerIds,[],'quote provenance does not invent an independent checker');
  const repeated=await ledger.appendRequest('Keep sample-B and keep sample-B.');await assert.rejects(()=>workflowRequirements({requirements:[{id:'ambiguous',description:'Keep sample-B',sourceSpan:{kind:'request',quote:'sample-B'}}]},repeated,root),/exactly once/);
 }finally{await rm(root,{recursive:true,force:true});}
});

test('public source quotations are checksummed and reject changed authority between admission and retention',async()=>{
 const root=await mkdtemp(join(tmpdir(),'izs-staged-source-span-')),publicSources=join(root,'public'),ledger=new WorkflowIntentLedger({state:join(root,'state'),publicSources});
 try{
  await mkdir(publicSources);await writeFile(join(publicSources,'interface.nf'),'take: reads\nemit: summaries = reads\n');const intent=await ledger.appendRequest('Reuse the supplied public interface.');
  const proposed=await workflowRequirements({requirements:[{id:'public-port',description:'Preserve the declared port',sourceSpan:{kind:'public-source',path:'interface.nf',quote:'emit: summaries = reads'}}]},intent,publicSources);
  await writeFile(join(publicSources,'interface.nf'),'take: reads\nemit: changed = reads\n');await assert.rejects(()=>ledger.recordRequirements(proposed),/checksum/);
  await assert.rejects(()=>workflowRequirements({requirements:[{id:'hidden',description:'Invalid authority',sourceSpan:{kind:'public-source',path:'.hidden/answer.nf',quote:'answer'}}]},intent,publicSources),/visible approved/);
 }finally{await rm(root,{recursive:true,force:true});}
});
