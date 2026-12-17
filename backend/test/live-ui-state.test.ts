import test from 'node:test';
import assert from 'node:assert/strict';
import {preferredWorkflowEntry,linkedWorkflow,linkedOutput,editorRefreshKey,validationRequest,LiveSourceState,currentDiagram,activeJob,inProgressNotice,preferredLiveFile} from '../../frontend/src/live-state.ts';

test('source notifications coalesce within one second and reject an older HTTP refresh',async()=>{
 const state=new LiveSourceState(),old=state.begin();let refreshed=0;
 state.changed('first',()=>refreshed++);await new Promise(resolve=>setTimeout(resolve,40));state.changed('second',()=>refreshed++);
 assert.equal(state.accepts(old),false);await new Promise(resolve=>setTimeout(resolve,550));assert.equal(refreshed,1);assert.equal(state.hash,'second');const current=state.begin();assert.equal(state.accepts(current),true);state.reset();assert.equal(state.accepts(current),false);
 assert.equal(currentDiagram({sourceHash:'old',revisionHash:'old',mermaid:'graph',links:{},stale:false},'second'),false);assert.equal(currentDiagram({sourceHash:'old',revisionHash:'second',mermaid:'graph',links:{},stale:true},'second'),true);
});

test('the first main.nf draft replaces automatic input selection while manual file choice is preserved',()=>{
 const inputs=[{path:'params.json',size:2}],draft=[...inputs,{path:'main.nf',size:30}];assert.equal(preferredLiveFile(inputs,'main.nf',false),'params.json');assert.equal(preferredLiveFile(draft,'params.json',false),'main.nf');assert.equal(preferredLiveFile(draft,'params.json',true),'params.json');
});

test('reconnected staged jobs stay active beyond two minutes and cancellation clears the informational banner',()=>{
 const started=Date.parse('2026-11-15T10:00:00Z'),job={id:'job',kind:'chat',status:'running',controllerMode:'staged' as const,createdAt:new Date(started-1000).toISOString(),startedAt:new Date(started).toISOString()};
 assert.equal(inProgressNotice(job,started+119999),undefined);assert.match(inProgressNotice(job,started+120000)!,/still in progress/);assert.equal(activeJob([job])?.id,'job');assert.equal(inProgressNotice({...job,status:'cancelled'},started+150000),undefined);assert.equal(activeJob([{...job,status:'cancelled'}]),null);assert.equal(activeJob([{...job,kind:'diagram'}]),null);assert.equal(inProgressNotice({...job,controllerMode:'legacy'},started+150000),undefined);
});

test('a new request or stale receipt refreshes the interactive editor without a file change',()=>{
 const key=(stale:boolean,epoch:number)=>editorRefreshKey('same',{version:'26.04.6',parser:'v1'},{stale,receiptIds:['same']},epoch);
 assert.notEqual(key(false,1),key(true,1));
 assert.notEqual(key(true,1),key(true,2));
 assert.equal(key(false,1),key(false,1));
});
test('run uses the saved project inputs without asking for verification',()=>{
 assert.deepEqual(validationRequest('functional'),{mode:'functional',useProjectInputs:true});
 assert.deepEqual(validationRequest('stub'),{mode:'stub',useProjectInputs:true});
 assert.deepEqual(validationRequest('preview',true),{mode:'preview',useProjectInputs:true});
 assert.deepEqual(validationRequest('lint'),{mode:'lint'});
});

test('a workflow link can focus only an accessible project and the matching saved output',()=>{
 const revision='e'.repeat(64),id='nf_'+'c'.repeat(24),project={id:'p1'},nodes=[{kind:'output',id}];
 const hash='#workflow=p1&revision='+revision+'&output='+id+'&sample=LAB12';
 assert.equal(linkedWorkflow([project],'#unrelated'),undefined);
 assert.throws(()=>linkedWorkflow([],hash),/unavailable/);
 assert.throws(()=>linkedWorkflow([project],hash.replace(id,'..%2Ffile')),/invalid/);
 const link=linkedWorkflow([project],hash)!;
 assert.equal(link.project,project);assert.equal(link.focus.sample,'LAB12');
 assert.equal(linkedOutput({revision,nodes},link.focus),nodes[0]);
 assert.equal(linkedOutput({revision:'0'.repeat(64),nodes},link.focus),undefined);
 assert.equal(linkedOutput({revision,nodes:[{kind:'component',id}]},link.focus),undefined);
});

test('the interactive view follows a first entry draft unless the user pinned another workflow',()=>{
 const modules=['subworkflows/sample.nf','modules/other.nf'];
 const complete=[...modules,'main.nf'];
 assert.equal(preferredWorkflowEntry([]),'');
 assert.equal(preferredWorkflowEntry(modules),modules[0]);
 assert.equal(preferredWorkflowEntry(complete),'main.nf');
 assert.equal(preferredWorkflowEntry(complete,modules[1]),modules[1]);
 assert.equal(preferredWorkflowEntry(complete,'deleted.nf'),'main.nf');
});
