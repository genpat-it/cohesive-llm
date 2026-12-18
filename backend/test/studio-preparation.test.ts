import {strict as assert} from 'node:assert';
import {existsSync} from 'node:fs';
import {mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import test,{type TestContext} from 'node:test';
import {config,ROOT} from '../src/config.ts';
import {createWorkflowContext} from '../src/workflow-context.ts';
import {runAgent} from '../src/agent.ts';

const component=`include { normalize } from '../functions/common'
workflow step_report {
 take:
 rows
 main:
 labels = rows.map { row -> normalize(row) }
 emit:
 output = labels
}
`;
const relative='lab/steps/step_report.nf',dependency='lab/functions/common.nf';
const advice='Could we use lab step_report to label the rows?';
const needsParser={skip:!existsSync(join(ROOT,'.tools/tree-sitter-python/bin/python'))};
async function fixture(t:TestContext){
 const root=await mkdtemp(join(tmpdir(),'studio-source-prep-')),cwd=join(root,'project'),state=join(root,'state'),publicSources=join(root,'public');
 const original=config.publicSources;
 t.after(async()=>{config.publicSources=original;await rm(root,{recursive:true,force:true});});
 config.publicSources=publicSources;
 for(const dir of [cwd,state,join(publicSources,'lab/steps'),join(publicSources,'lab/functions')])await mkdir(dir,{recursive:true});
 await writeFile(join(publicSources,relative),component);
 await writeFile(join(publicSources,dependency),'def normalize(value) { return value.toString() }\n');
 const prepare=(request:string,discussion:readonly string[]=[],studio=true)=>createWorkflowContext({
  cwd,state,publicSources,version:'26.04.6',parser:'v1',requests:[request],
  studioAuthoringContext:studio?{discussion}:undefined,
 }).prepare();
 return {cwd,state,publicSources,prepare};
}

test('Studio discovers candidate paths without guessing a component or imposing new requirements',async t=>{
 const {prepare}=await fixture(t);
 const packet=await prepare('Create a report using lab steps.');
 assert.deepEqual(packet.studioSources?.libraries,['lab']);
 assert.equal(packet.studioSources?.candidates[0],relative);
 assert.equal(packet.draft,undefined);
 assert.equal(packet.partialDraft,undefined);
 const followup=await prepare('Okay, create it.',[advice,'What should the output look like?']);
 assert.deepEqual(followup.studioSources?.libraries,['lab']);
 assert.equal(followup.studioSources?.candidates[0],relative);
 assert.equal(followup.draft,undefined);
 for(const text of ['Use lab to create a workflow for the report.','Create a workflow using lab for the report.']){
  const generic=await prepare(text);
  assert.deepEqual(generic.studioSources?.symbols,[],text);
  assert.ok(generic.studioSources?.candidates.includes(relative),text);
 }
 const changed=await prepare('Okay, create it.',[advice,'Actually, start over with another project.']);
 assert.deepEqual(changed.studioSources?.libraries,[]);
 assert.equal(changed.draft,undefined);
 const legacy=await prepare('Create a report using lab step_report.',[],false);
 assert.equal(legacy.studioSources,undefined);
 assert.equal(legacy.draft,undefined);
});

test('Ambiguous, superseded and unrelated requests cannot stage a discussed source',async t=>{
 const {prepare}=await fixture(t);
 for(const [request,prior] of [
  ['Please implement it.', 'Could we use lab step_report or another module?'],
  ['Build a different workflow instead.',advice],
  ['Create a separate invoice report.',advice],
  ['Do it without lab step_report.',advice],
  ['Run the existing workflow.',advice],
  ['Implement it.', 'What does lab step_report do?'],
  ['Implement it.', 'What does “Could we use lab step_report?” mean?'],
  ['Implement it.', advice+' '.repeat(1300)+'Do not copy this component.'],
 ]){
  const packet=await prepare(request,[prior]);
  assert.equal(packet.draft,undefined,request);
  assert.equal(packet.partialDraft,undefined,request);
 }
});

test('Duplicate declarations keep the automatic handoff unresolved',async t=>{
 const {prepare,publicSources}=await fixture(t);
 await writeFile(join(publicSources,'lab/steps/duplicate.nf'),component);
 const packet=await prepare('Create a report using lab step_report.');
 assert.deepEqual(packet.studioSources?.symbols,['step_report']);
 assert.equal(packet.draft,undefined);
 assert.equal(packet.partialDraft,undefined);
 assert.ok(packet.unknowns.some(detail=>detail.includes('uniquely resolve')));
});

const existingEntry="workflow { channel.of('local title').view() }\n";
async function beforeModel(t:TestContext,request:string,discussion:string[],requireEntry:boolean,conflict=false,existing=false){
 const {cwd,state}=await fixture(t);
 if(existing)await writeFile(join(cwd,'main.nf'),existingEntry);
 if(conflict){
  await mkdir(join(cwd,'lab/functions'),{recursive:true});
  await writeFile(join(cwd,dependency),'local function\n');
 }
 const events:{kind:string;data:any}[]=[];
 const abort=new AbortController();
 let packet:any;
 t.mock.method(globalThis,'fetch',async (_url:unknown,init:RequestInit)=>{
  packet=JSON.parse(String(init.body));
  abort.abort();
  throw new DOMException('Stopped before model generation','AbortError');
 });
 await runAgent({cwd,state,controllerMode:'staged',liveUpdates:true,studioAuthoringContext:{discussion},
  requireWorkflowEntry:requireEntry,firstEntryDraft:requireEntry,prompt:request,signal:abort.signal,
  emit:(kind,data)=>events.push({kind,data})}).catch(error=>{if(!abort.signal.aborted)throw error;});
 assert.ok(packet);
 const requirements=events.find(event=>event.kind==='workflow_requirements')?.data.requests;
 assert.deepEqual(requirements.map((entry:{text:string})=>entry.text),[request]);
 return {packet,cwd,events};
}

test('A confirmed Studio module gets its exact declaration and dependency without params or forced main',needsParser,async t=>{
 const {packet,cwd,events}=await beforeModel(t,'Okay, implement it.',[advice],false);
 assert.equal(await readFile(join(cwd,relative),'utf8'),component);
 assert.equal(await readFile(join(cwd,dependency),'utf8'),'def normalize(value) { return value.toString() }\n');
 assert.equal(events.find(event=>event.kind==='draft_dependencies_staged')?.data.status,'PASS');
 assert.ok(JSON.stringify(packet.messages).includes(advice));
 assert.ok(JSON.stringify(packet.messages).includes('labels.view()'));
 const handoff=packet.messages.map((m:unknown)=>JSON.stringify(m)).find((m:string)=>m.includes('Earlier scientist messages for reference resolution only.'));
 assert.ok(handoff?.includes(advice)&&handoff.indexOf(advice)<handoff.lastIndexOf('Okay, implement it.'));
 assert.ok(JSON.stringify(packet.messages).includes(relative));
 assert.ok(!existsSync(join(cwd,'main.nf')));
 assert.ok(!packet.tools.some((tool:any)=>tool.function.name==='write_main_workflow'));
});

test('A project conflict prevents copying anything and leaves discovery available',needsParser,async t=>{
 const {packet,cwd,events}=await beforeModel(t,'Create a workflow using lab step_report.',[],true,true);
 assert.equal(events.find(event=>event.kind==='draft_dependencies_staged')?.data.status,'BLOCKED');
 assert.equal(await readFile(join(cwd,dependency),'utf8'),'local function\n');
 assert.ok(JSON.stringify(packet.messages).includes('Project already contains a different file'));
 assert.ok(!existsSync(join(cwd,relative)));
 assert.ok(packet.tools.some((tool:any)=>tool.function.name==='workflow_context'));
});

test('A library-only workflow request writes first without preselecting a file',async t=>{
 const {packet,cwd,events}=await beforeModel(t,'Create a workflow using lab steps for a report.',[],true);
 assert.deepEqual(packet.tools.map((tool:any)=>tool.function.name),['write_main_workflow']);
 assert.equal(packet.tool_choice.function.name,'write_main_workflow');
 assert.equal(packet.parallel_tool_calls,false);
 assert.ok(JSON.stringify(packet.messages).includes(relative));
 assert.ok(!events.some(event=>event.kind==='first_entry_deferred'));
 assert.ok(!existsSync(join(cwd,relative)));
});

test('A partially resolved request stages known files but still writes first',needsParser,async t=>{
 const {packet,cwd}=await beforeModel(t,'Create a workflow using lab step_report and step_unknown.',[],true);
 assert.equal(packet.tool_choice.function.name,'write_main_workflow');
 assert.ok(JSON.stringify(packet.messages).includes('step_unknown'));
 assert.equal(await readFile(join(cwd,relative),'utf8'),component);
});

test('A confirmed library name can retain a proposed exact component across discussion',needsParser,async t=>{
 const {packet,cwd}=await beforeModel(t,'So create it using lab.',[advice],true);
 assert.equal(packet.tool_choice.function.name,'write_main_workflow');
 assert.equal(await readFile(join(cwd,relative),'utf8'),component);
});

for(const mode of ['selected','wrong-symbol','wrong-path','comment','conflict','changed-source'] as const){
 test('The first entry can stage only a prepared literal import: '+mode,needsParser,async t=>{
  const {cwd,state,publicSources}=await fixture(t);
  const events:{kind:string;data:any}[]=[];
  const abort=new AbortController();
  const symbol=mode==='wrong-symbol'?'other':'step_report';
  const module=mode==='wrong-path'?'./other/step_report':'./lab/steps/step_report';
  const content=(mode==='comment'?'// ':'')+'include { '+symbol+" as report } from '"+module+"'\nworkflow {\n  report(channel.of('Rome','Bari')).output.view()\n}\n";
  if(mode==='conflict'){
   await mkdir(join(cwd,'lab/functions'),{recursive:true});
   await writeFile(join(cwd,dependency),'local function\n');
  }
  let calls=0;
  t.mock.method(globalThis,'fetch',async (_url:unknown,init:RequestInit)=>{
   if(++calls===1){
    const packet=JSON.parse(String(init.body));
    assert.equal(packet.tool_choice.function.name,'write_main_workflow');
    assert.ok(JSON.stringify(packet.messages).includes('preparedImports'));
    assert.ok(!existsSync(join(cwd,relative)));
    if(mode==='changed-source')await writeFile(join(publicSources,dependency),'changed\n');
    const chunk=(delta:unknown,finish_reason:string|null)=>'data: '+JSON.stringify({id:'chatcmpl-test',choices:[{index:0,delta,finish_reason}]})+'\n\n';
    const tool_calls=[{index:0,id:'save',type:'function',function:{name:'write_main_workflow',arguments:JSON.stringify({content})}}];
    return new Response(chunk({role:'assistant',tool_calls},null)+chunk({},'tool_calls')+'data: [DONE]\n\n',{headers:{'content-type':'text/event-stream'}});
   }
   abort.abort();
   throw new DOMException('Stopped after first model response','AbortError');
  });
  await runAgent({cwd,state,controllerMode:'staged',liveUpdates:true,studioAuthoringContext:{discussion:[]},
   requireWorkflowEntry:true,firstEntryDraft:true,prompt:'Create a workflow using lab steps for a report.',signal:abort.signal,
   emit:(kind,data)=>{events.push({kind,data});if(kind==='draft_saved')abort.abort();}}).catch(error=>{if(!abort.signal.aborted)throw error;});
  assert.equal(await readFile(join(cwd,'main.nf'),'utf8'),content);
  const staged=events.find(event=>event.kind==='draft_dependencies_staged')?.data;
  if(mode==='selected'){
   assert.deepEqual(staged?.files,[relative,dependency]);
   assert.equal(staged.status,'PASS');
   for(const name of [relative,dependency])assert.deepEqual(await readFile(join(cwd,name)),await readFile(join(publicSources,name)));
  }else{
   assert.equal(staged?.status,['conflict','changed-source'].includes(mode)?'BLOCKED':undefined);
   assert.ok(!existsSync(join(cwd,relative)));
   if(mode==='conflict')assert.equal(await readFile(join(cwd,dependency),'utf8'),'local function\n');
   else assert.ok(!existsSync(join(cwd,dependency)));
  }
 });
}

test('The latest instruction may name a replacement library without retaining old hints',needsParser,async t=>{
 const {prepare,publicSources}=await fixture(t);
 await mkdir(join(publicSources,'other'));
 const plan=await prepare('Reuse those report steps from lab instead.',['Can we use other step_old?']);
 assert.deepEqual(plan.studioSources?.previous,[]);
 assert.deepEqual(plan.studioSources?.libraries,['lab']);
 assert.ok(plan.studioSources?.candidates.includes(relative));
 assert.equal(plan.draft,undefined);
 const direct=await prepare('Use lab step_report instead of other step_old.',['Can we use other step_old?']);
 assert.deepEqual(direct.studioSources?.symbols,['step_report']);
 assert.deepEqual(direct.draft?.copyItems.map(item=>item.source),[relative,dependency]);
});

test('An existing project entry is available to the model for editing without prestaging or replacement',needsParser,async t=>{
 const {packet,cwd,events}=await beforeModel(t,'Update my workflow using lab step_report.',[],true,false,true);
 assert.equal(await readFile(join(cwd,'main.nf'),'utf8'),existingEntry);
 assert.ok(JSON.stringify(packet.messages).includes('local title'));
 assert.ok(packet.tools.some((tool:any)=>tool.function.name==='edit'));
 assert.ok(!packet.tools.some((tool:any)=>tool.function.name==='write_main_workflow'));
 assert.ok(!events.some(event=>event.kind==='draft_dependencies_staged'));
 assert.ok(!existsSync(join(cwd,relative)));
});

test('New executable projects can reuse prepared components before the first write',needsParser,async t=>{
 const {packet,cwd,events}=await beforeModel(t,'Create a workflow using lab step_report.',[],true);
 assert.equal(await readFile(join(cwd,relative),'utf8'),component);
 const receipt=events.find(event=>event.kind==='draft_dependencies_staged')?.data;
 assert.equal(receipt.status,'PASS');
 assert.deepEqual(receipt.files,[relative,dependency]);
 assert.equal(packet.tool_choice.function.name,'write_main_workflow');
 const messages=JSON.stringify(packet.messages);
 assert.ok(messages.includes(relative));
 assert.ok(messages.includes('rows.map'));
 assert.ok(messages.includes('def normalize'));
 assert.ok(messages.includes('unnamed workflow'));
});

test('A city or output key after the component list is data, never another requested module',needsParser,async t=>{
 const {prepare}=await fixture(t);
 const packet=await prepare('OK, create it.',['Could we use lab step_report in a workflow to print labels for Rome and Bari?']);
 assert.deepEqual(packet.studioSources?.symbols,['step_report']);
 assert.deepEqual(packet.draft?.copyItems.map(item=>item.source),[relative,dependency]);
 const output=await prepare('Create a workflow using lab step_report to print CITY_A and CITY_B.');
 assert.deepEqual(output.studioSources?.symbols,['step_report']);
 const many=await prepare('Create a workflow using lab step_report and step_sort to print city labels.');
 assert.deepEqual(many.studioSources?.symbols,['step_report','step_sort']);
});

test('A recovered coding call keeps the referenced task and library outside the executable ledger',async t=>{
 const {cwd,state}=await fixture(t);
 const prompt='So create it using lab.';
 const earlier='Can we use lab steps for a workflow that makes city labels for Rome and Bari?';
 const events:{kind:string;data:any}[]=[],packets:any[]=[];
 const abort=new AbortController();
 t.mock.method(globalThis,'fetch',async (_url:unknown,init:RequestInit)=>{
  packets.push(JSON.parse(String(init.body)));
  if(packets.length===1){
   const chunk=(delta:unknown,finish_reason:string|null)=>'data: '+JSON.stringify({choices:[{index:0,delta,finish_reason}]})+'\n\n';
   return new Response(chunk({role:'assistant',content:''},null)+chunk({},'stop')+'data: [DONE]\n\n',{headers:{'content-type':'text/event-stream'}});
  }
  abort.abort();
  throw new DOMException('Stopped after capturing the new session','AbortError');
 });
 await runAgent({cwd,state,controllerMode:'staged',liveUpdates:true,studioAuthoringContext:{discussion:[earlier]},
  requireWorkflowEntry:true,firstEntryDraft:true,prompt,reasoning:'low',signal:abort.signal,
  emit:(kind,data)=>events.push({kind,data})}).catch(error=>{if(!abort.signal.aborted)throw error;});
 assert.ok(events.some(e=>e.kind==='reasoning_recovery'));
 assert.equal(packets.length,2);
 for(const packet of packets){
  const messages=JSON.stringify(packet.messages);
  assert.ok(messages.includes(earlier));
  assert.ok(messages.includes('workflow step_report'));
  assert.ok(messages.includes(prompt));
 }
 assert.deepEqual(events.find(e=>e.kind==='workflow_requirements')?.data.requests.map((r:any)=>r.text),[prompt]);
 assert.ok(!existsSync(join(cwd,relative)));
});
