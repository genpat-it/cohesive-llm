import test from 'node:test';
import assert from 'node:assert/strict';
import {chatRequest} from '../src/assistant-routing.ts';
import {matchesEntry,preferredLiveFile,validationRequest,verificationRequest,workflowTarget} from '../src/live-state.ts';

test('a new sibling stays pending until saved, then takes over from the imported entry',()=>{
 const original=['main.nf','modules/report.nf'];
 const entries=[...original,'workflow.nf'];
 assert.deepEqual(workflowTarget(original,'workflow.nf',true),{entry:'workflow.nf',pending:true,chatEntry:undefined});
 const chosen=workflowTarget(entries,'workflow.nf',true);
 assert.deepEqual(chosen,{entry:'workflow.nf',pending:false,chatEntry:'workflow.nf'});
 const files=entries.map(path=>({path,size:32}));
 assert.equal(preferredLiveFile(files,'main.nf',false,chosen.entry),'workflow.nf');
 assert.equal(preferredLiveFile(files,'modules/report.nf',true,chosen.entry),'modules/report.nf');
 assert.equal(workflowTarget(entries,undefined,false).entry,'main.nf');
 assert.equal(workflowTarget(original,'workflow.nf',false).chatEntry,undefined);
 assert.equal(workflowTarget(['modules/report.nf'],undefined,false).chatEntry,undefined);
});

test('manual checks, diagram verification and follow-ups share the selected entry',()=>{
 for(const path of ['workflow-2.nf','reports/main.nf','main.nf']){
  const {entry,chatEntry}=workflowTarget(['main.nf',path],path,false);
  for(const mode of ['auto','staged','draft'] as const){
   assert.equal(chatRequest('Add a column',null,mode,'functional',chatEntry).workflowEntry,path);
  }
  for(const mode of ['discussion','legacy'] as const){
   assert.equal('workflowEntry' in chatRequest('Explain the columns',null,mode,'functional',chatEntry),false);
  }
  assert.deepEqual(validationRequest('functional',false,entry),{mode:'functional',useProjectInputs:true,entry:path});
  assert.deepEqual(validationRequest('lint',false,entry),{mode:'lint',entry:path});
  assert.deepEqual(verificationRequest('stub',true,entry),{goal:'stub',forceRun:true,entry:path});
  assert.deepEqual(verificationRequest('functional',false,entry,true),{goal:'functional',forceRun:false,entry:path,channelObservation:true});
 }
});

test('results need the same workflow path, even when both entry files are named main.nf',()=>{
 const entry='reports/main.nf';
 assert.equal(matchesEntry(entry,{entry:'./'+entry}),true);
 assert.equal(matchesEntry(entry,{identityRequest:{entry},execution:{entry}}),true);
 assert.equal(matchesEntry(entry,{identityRequest:{entry},execution:{entry:'main.nf'}}),false);
 assert.equal(matchesEntry(entry,{execution:{entry:'main.nf'}}),false);
 assert.equal(matchesEntry('main.nf',{entry}),false);
 assert.equal(matchesEntry('main.nf',{}),true);
 assert.equal(matchesEntry(entry,{}),false);
});
