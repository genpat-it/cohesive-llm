import {strict as assert} from 'node:assert';
import {mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import test,{type TestContext} from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {createStudioServer} from '../studio/server.ts';
import {execute} from '../src/worker.ts';
import {config} from '../src/config.ts';
import {WorkflowIntentLedger} from '../src/workflow-intent.ts';
import {ToolProgress} from '../src/tool-progress.ts';

const original="workflow { println 'ORIGINAL' }\n";
const draft="workflow {\n  channel.of('red', 'blue').view()\n}\n";
const entry='workflow-2.nf';
const create='Create a new workflow using steps in this project to print two labels, red and blue.';
type Action={name:string;args:object};
async function setup(t:TestContext){
 const runtime=await mkdtemp(join(tmpdir(),'studio-entry-'));
 const before={...config}, env={JAVA_BIN:process.env.JAVA_BIN,NEXTFLOW_JAR:process.env.NEXTFLOW_JAR,IZS_KEV_URL:process.env.IZS_KEV_URL};
 t.after(async()=>{
  Object.assign(config,before);
  for(const [key,value] of Object.entries(env))if(value===undefined)delete process.env[key];else process.env[key]=value;
  await rm(runtime,{recursive:true,force:true});
 });
 await mkdir(join(runtime,'public'));
 // A deterministic provider drives the real Pi loop. Native execution is
 // optional and uses only literal colour labels, without any analysis tools.
 if(process.env.STUDIO_ENTRY_NATIVE!=='1'){
  const java=join(runtime,'java'),jar=join(runtime,'test.jar');
  await writeFile(jar,'mock command');
  await writeFile(java,`#!/bin/sh
case "$*" in
 *-XshowSettings:properties*) echo "java.home = ${runtime}" ;;
 *-jar*version*) echo "N E X T F L O W ~ version 26.04.6" ;;
 -version) echo "openjdk version 25-test" ;;
 *"run workflow-2.nf "*) echo red; grep -q green workflow-2.nf && echo green || echo blue ;;
 *) echo 'Wrong entry' >&2; exit 1 ;;
esac
`,{mode:0o755});
  process.env.JAVA_BIN=java;process.env.NEXTFLOW_JAR=jar;
 }
 delete process.env.IZS_KEV_URL;
 Object.assign(config,{model:'qwen4-local-test',modelUrl:'http://mock.invalid/v1',modelKey:'test',thinking:true,localWorker:true,
   nextflow:'26.04.6',parser:'v1',publicSources:join(runtime,'public'),inferenceProfile:undefined,maxCalls:12});
 const events:{kind:string;data:any}[]=[],packets:any[]=[];
 let actions:Action[]=[],counter=0;
 t.mock.method(globalThis,'fetch',async (_url:unknown,init:RequestInit)=>{
  const packet=JSON.parse(String(init.body));
  packets.push(packet);
  const a=packet.tools?.length?actions.shift():undefined;
  const message=a?{tool_calls:[{index:0,id:'interaction-'+(++counter),type:'function',function:{name:a.name,arguments:JSON.stringify(a.args)}}]}:{content:'Finished.'};
  const chunk=(delta:unknown,finish_reason:string|null)=>'data: '+JSON.stringify({id:'chatcmpl-test',choices:[{index:0,delta,finish_reason}]})+'\n\n';
  return new Response(chunk({role:'assistant',...message},null)+chunk({},a?'tool_calls':'stop')+'data: [DONE]\n\n',{headers:{'content-type':'text/event-stream'}});
 });
 const {app,store}=await createStudioServer({runtime,launch:(req,emit,signal)=>execute(req,(kind,data)=>{
  events.push({kind,data});emit(kind,data);
 },signal)});
 t.after(()=>app.close());
 const credentials={username:'tester',password:'long-synthetic-password'};
 store.addUser(credentials.username,credentials.password);
 const auth=await app.inject({method:'POST',url:'/api/auth/login',payload:credentials});
 const headers={cookie:String(auth.headers['set-cookie']).split(';')[0],'x-csrf-token':auth.json().csrf};
 const project=(await app.inject({method:'POST',url:'/api/projects',headers,payload:{name:'Weather'}})).json();
 const session=store.addSession(project.id);
 const cwd=join(runtime,'projects',project.id),state=join(runtime,'agent-state',session.id);
 await mkdir(cwd,{recursive:true});
 await writeFile(join(cwd,'main.nf'),original);
 await writeFile(join(cwd,'workflow.nf'),'// Existing file\n');
 const url='/api/sessions/'+session.id;
 async function send(path:string,payload:object,sequence:Action[]=[]){
  packets.length=events.length=0;actions=[...sequence];
  const response=await app.inject({method:'POST',url:url+'/'+path,headers,payload});
  assert.equal(response.statusCode,200,response.body);
  const status=()=>store.db.prepare('SELECT status FROM jobs WHERE id=?').get(response.json().id)?.status;
  for(let i=0;i<6000&&['running','queued'].includes(String(status()));i++)await delay(10);
  assert.equal(status(),'done',JSON.stringify(store.events(session.id,0).at(-1)?.data));
  assert.equal(await readFile(join(cwd,'main.nf'),'utf8'),original);
  assert.equal(await readFile(join(cwd,'workflow.nf'),'utf8'),'// Existing file\n');
  return response.json();
 }
 const by=(kind:string)=>events.filter(e=>e.kind===kind).map(e=>e.data);
 return {cwd,state,send,by,packets,events,session:async()=>(await app.inject({method:'GET',url,headers})).json()};
}

test('Studio checks the first separate draft, then edits, reopens and manually checks the same entry',async t=>{
 const {cwd,state,send,by,packets,events,session}=await setup(t);
 const root=new WorkflowIntentLedger({state});
 await root.appendRequest('Keep the original workflow unchanged.');
 const job=await send('messages',{controllerMode:'auto',text:create},[{name:'write_main_workflow',args:{content:draft}}]);
 assert.equal(job.workflowEntry,entry);
 assert.deepEqual(events.filter(e=>['context_prepared','studio_draft_context','first_entry_contract'].includes(e.kind))
  .map(e=>e.data.phase??e.kind),['context_prepared','studio_draft_context','REQUESTED','SAVED']);
 assert.deepEqual(packets[0].tools.map((f:any)=>f.function.name),['write_main_workflow']);
 assert.equal(packets[0].tool_choice.function.name,'write_main_workflow');
 assert.match(JSON.stringify(packets[0].messages),/workflow-2\.nf/);
 assert.equal(await readFile(join(cwd,entry),'utf8'),draft);
 assert.equal(by('draft_saved')[0].path,entry);
 const inspected=by('studio_draft_inspection')[0];
 assert.equal(inspected?.sha256,by('draft_saved')[0].sha256);
 assert.ok(inspected.imports===null||inspected.imports===0);
 assert.deepEqual(by('first_entry_contract').map(e=>[e.phase,e.path]),[['REQUESTED',entry],['SAVED',entry]]);
 assert.equal(by('automatic_workflow_check')[0].cause,'first_draft');
 const check=()=>{
  const result=by('workflow_verification').at(-1);
  assert.equal(result?.identityRequest.entry,entry);
  assert.equal(result?.execution.entry,entry);
  assert.equal(result?.execution.status,'PASS',JSON.stringify(result?.execution.findings));
  assert.ok(result?.identity.dependencies.includes(entry));
  assert.ok(!result?.identity.dependencies.includes('main.nf'));
  return result.identity.progressHash;
 };
 const before=check();
 const recorded=(await readFile(join(state,'evidence/index.jsonl'),'utf8')).trim().split('\n').map(line=>JSON.parse(line));
 const save=recorded.find(item=>item.tool==='write_main_workflow');
 assert.equal(save.entryPath,entry);
 assert.notEqual(save.before.progressHash,save.after.progressHash);
 assert.equal((await session()).workflowEntry,entry);
 assert.deepEqual((await root.read()).requests.map(r=>r.text),['Keep the original workflow unchanged.']);
 const edit='Change the second label to green.';
 await send('messages',{controllerMode:'staged',text:edit},[{name:'edit',args:{path:entry,oldText:"'blue'",newText:"'green'"}}]);
 assert.equal(by('first_entry_contract').length,0);
 assert.equal(await readFile(join(cwd,entry),'utf8'),draft.replace('blue','green'));
 const after=check();assert.notEqual(before,after);
 await send('verify',{goal:'functional',forceRun:true});
 assert.equal(check(),after);
 assert.deepEqual(by('workflow_requirements')[0].requests.map((r:any)=>r.text),[create,edit]);
 await send('validate',{mode:'functional'});
 const run=by('validation').at(-1);
 assert.equal(run.entry,entry);
 assert.equal(run.status,'PASS',JSON.stringify(run.findings));
 assert.match(run.stdout,/green/);
 assert.doesNotMatch(run.stdout,/ORIGINAL/);
});

test('a genuine repeat cycle still reports an unverified draft after recovery',async t=>{
 const {send,by}=await setup(t);
 const reads=Array.from({length:6},()=>({name:'read',args:{path:'main.nf'}}));
 await send('messages',{controllerMode:'auto',text:'Edit my workflow to change the title.'},reads);
 assert.equal(by('native_launch').length,0);
 assert.equal(by('studio_partial_handoff').length,1);
 assert.equal(by('controller_outcome').at(-1).status,'blocked');
 assert.equal(by('controller_progress').at(-1).stage,'blocked');
 assert.match(by('assistant').at(-1).text,/main\.nf.*No current verification/);
 assert.equal(by('unresolved_cycle').length,0);
 assert.equal(by('controller_outcome').at(-1).blockingIssue.code,'REPEATED_INSPECTION');
});

test('Studio follows the shared repeat guard and resets it on an entry change',()=>{
 const turn={message:{content:[{type:'toolCall',name:'read',id:'1',arguments:{path:'a.nf'}}]},toolResults:[{toolCallId:'1',isError:false,content:'same'}]};
 const live=new ToolProgress('/tmp',true),headless=new ToolProgress('/tmp');
 for(const guard of [live,headless]){
  assert.equal(guard.observe('a',turn),undefined);
  assert.equal(guard.observe('b',turn),undefined);
  assert.equal(guard.observe('b',turn),undefined);
  assert.equal(guard.observe('b',turn)?.repeats,3);
 }
});

test('Studio pauses before a forced write when local source context is absent beyond the first 100 paths',async t=>{
 const {cwd,send,by,packets}=await setup(t);
 await mkdir(join(cwd,'steps'));
 await Promise.all(Array.from({length:105},(_,i)=>writeFile(join(cwd,'a'+i+'.txt'),'test')));
 await writeFile(join(cwd,'steps/report.nf'),"// Local project source\n");
 await send('messages',{controllerMode:'auto',text:'Create a new workflow using steps, print a report of the labels.'},
  [{name:'write_main_workflow',args:{content:draft}}]);
 assert.equal(by('first_entry_contract').length,0);
 assert.equal(by('studio_draft_context')[0]?.files,1);
 assert.equal(by('studio_draft_context')[0]?.localPreviews,0);
 assert.equal(by('controller_outcome').at(-1)?.blockingIssue?.code,'PROJECT_CONTEXT_MISSING');
 const notice=by('assistant').at(-1)?.text;
 assert.match(notice,/Studio stopped before drafting.*1 Nextflow file in steps.*coding model was never called/);
 assert.equal(by('studio_draft_context')[0]?.detail,notice);
 assert.equal(by('controller_outcome').at(-1)?.verificationStatus,'NOT_RUN');
 assert.equal(packets.length,0);
 assert.equal(by('native_launch').length,0);
 await assert.rejects(readFile(join(cwd,entry)),{code:'ENOENT'});
});

test('inspecting different files with identical contents permits the next edit and check',async t=>{
 const {cwd,send,by}=await setup(t);
 const paths=Array.from({length:7},(_,i)=>'label-'+i+'.txt');
 await Promise.all(paths.map(path=>writeFile(join(cwd,path),'red\n')));
 await send('messages',{controllerMode:'auto',text:create},[
  {name:'write_main_workflow',args:{content:draft}},
  ...paths.map(path=>({name:'bash',args:{command:'cat '+path,timeout:30}})),
  {name:'edit',args:{path:entry,oldText:"'blue'",newText:"'green'"}},
 ]);
 assert.equal(by('studio_partial_handoff').length,0);
 assert.equal(by('tool_end').filter(row=>row.name==='bash'&&!row.isError).length,paths.length);
 assert.equal(await readFile(join(cwd,entry),'utf8'),draft.replace('blue','green'));
 assert.deepEqual(by('automatic_workflow_check').map(row=>row.cause),['first_draft','repaired_source']);
 assert.equal(by('native_launch').length,2);
});

test('shell inspection continues after a minute of model latency and the edit is rechecked',async t=>{
 const {cwd,send,by,packets}=await setup(t);
 // The third model request follows the first shell result. Advance wall time
 // without sleeping or changing the timeouts of individual commands.
 const now=Date.now;
 t.mock.method(Date,'now',()=>now()+(packets.length>=3?90_000:0));
 const probe=(color:string)=>({name:'bash',args:{command:'echo '+color}});
 await send('messages',{controllerMode:'auto',text:create},[
  {name:'write_main_workflow',args:{content:draft}},
  probe('one'),probe('two'),probe('three'),probe('four'),
  {name:'edit',args:{path:entry,oldText:"'blue'",newText:"'green'"}},
  probe('five')
 ]);
 assert.equal(by('studio_partial_handoff').length,0);
 assert.equal(by('tool_end').filter(row=>row.name==='bash'&&!row.isError).length,5);
 assert.ok(packets.some(packet=>packet.messages.some((m:any)=>m.role==='tool'&&JSON.stringify(m.content).includes('four'))));
 assert.equal(by('studio_tool_deferred').length,0);
 assert.equal(by('studio_shell_timeout').length,0);
 assert.equal(await readFile(join(cwd,entry),'utf8'),draft.replace('blue','green'));
 assert.deepEqual(by('automatic_workflow_check').map(row=>row.cause),['first_draft','repaired_source']);
 assert.equal(by('native_launch').length,2);
});

test('repeated shell output can be followed by a fresh observation and a checked edit',async t=>{
 const {cwd,send,by,packets}=await setup(t);
 await send('messages',{controllerMode:'auto',text:create},[
  {name:'write_main_workflow',args:{content:draft}},
  ...[1,2,3].map(n=>({name:'bash',args:{command:'echo red # '+n}})),
  {name:'bash',args:{command:'echo incoming-green',timeout:45}},
  {name:'edit',args:{path:entry,oldText:"'blue'",newText:"'green'"}},
 ]);
 assert.equal(by('studio_tool_deferred').length,0);
 assert.ok(packets.some(packet=>packet.messages.some((m:any)=>m.role==='tool'&&JSON.stringify(m.content).includes('incoming-green'))));
 assert.equal(by('studio_partial_handoff').length,0);
 assert.equal(await readFile(join(cwd,entry),'utf8'),draft.replace('blue','green'));
 assert.deepEqual(by('automatic_workflow_check').map(row=>row.cause),['first_draft','repaired_source']);
});

test('inspecting nine distinct pages before editing is allowed',async t=>{
 const {cwd,send,by}=await setup(t);
 await writeFile(join(cwd,'labels.txt'),'label\n'.repeat(10));
 await send('messages',{controllerMode:'auto',text:create},[
  {name:'write_main_workflow',args:{content:draft}},
  ...Array.from({length:9},(_,i)=>({name:'read',args:{path:'labels.txt',offset:i+1,limit:1}})),
  {name:'edit',args:{path:entry,oldText:"'blue'",newText:"'green'"}},
 ]);
 assert.equal(by('studio_tool_deferred').length,0);
 assert.equal(by('studio_partial_handoff').length,0);
 assert.equal(await readFile(join(cwd,entry),'utf8'),draft.replace('blue','green'));
});
