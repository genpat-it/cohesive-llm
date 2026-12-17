import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createAgentSession,DefaultResourceLoader,ModelRuntime,SessionManager,SettingsManager,estimateTokens} from '@earendil-works/pi-coding-agent';
import {retainSelectedHistory} from '../src/context-retention.ts';
import {evidenceContext} from '../src/pi-evidence-context.ts';
import {digestContext} from '../src/context-budget.ts';

const usage={input:22000,output:2,cacheRead:0,cacheWrite:0,totalTokens:22002,cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}};
function observed(manager:SessionManager,callId:string,text:string,toolName='read'){
 manager.appendMessage({role:'assistant',content:[{type:'toolCall',id:callId,name:toolName,arguments:{path:'main.nf'}}],api:'openai-completions',provider:'controlled-retention',model:'controlled-model',usage,stopReason:'toolUse',timestamp:Date.now()});
 const content=[{type:'text' as const,text}];const id=manager.appendMessage({role:'toolResult',toolCallId:callId,toolName,content,isError:false,timestamp:Date.now()});
 return{id,contentHash:digestContext({content,isError:false})};
}

test('persisted oldest-result edits reach actual Pi wire and invalidate stale usage before compaction',{timeout:10000},async()=>{
 const root=await mkdtemp(join(tmpdir(),'izs-retention-wire-')),cwd=join(root,'project'),state=join(root,'state');await mkdir(cwd);
 const manager=SessionManager.create(cwd,join(state,'sessions'));
 const request='Preserve sample-B and [sample,List[Path]], both paired paths and the shared reference.';manager.appendMessage({role:'user',content:request,timestamp:Date.now()});
 const text='EXACT_SAMPLE_B R1.fastq R2.fastq\n'+'public source text '.repeat(1400),references:any[]=[];
 const first=observed(manager,'old-read',text),last=observed(manager,'new-read',text);
 for(const [index,item]of [first,last].entries())references.push({id:'ev-owned-'+index,toolCallId:index?'new-read':'old-read',tool:'read',contentHash:item.contentHash,subject:'main.nf',isError:false,after:{sourceHash:'same-source'}});
 const rawEstimate=manager.buildSessionProjection().messages.reduce((sum,message)=>sum+estimateTokens(message),0);assert.ok(rawEstimate>10000);
 const retained=retainSelectedHistory(manager,references);assert.equal(retained.replacements,1);assert.ok(retained.canonicalProjectedSessionEstimate<10000);assert.ok(retained.canonicalProjectedSessionEstimate<rawEstimate);
 const packets:any[]=[],events:any[]=[];
 const mockFetch:typeof fetch=async(_input,init)=>{const packet=JSON.parse(String(init?.body));packets.push(packet);return new Response('data: '+JSON.stringify({choices:[{index:0,delta:{role:'assistant',content:'Controlled continuation completed.'},finish_reason:null}]})+'\n\n'+'data: '+JSON.stringify({choices:[{index:0,delta:{},finish_reason:'stop'}],usage:{prompt_tokens:100,completion_tokens:2}})+'\n\n'+'data: [DONE]\n\n',{headers:{'content-type':'text/event-stream'}});};
 const runtime=await ModelRuntime.create({authPath:join(root,'auth.json'),modelsPath:null,allowModelNetwork:false,refreshOnCreate:false});runtime.registerProvider('controlled-retention',{baseUrl:'http://controlled.invalid/v1',api:'openai-completions',apiKey:'controlled',models:[{id:'controlled-model',name:'controlled-model',reasoning:false,input:['text'],cost:{input:0,output:0,cacheRead:0,cacheWrite:0},contextWindow:12000,maxTokens:512}]});
 const original=runtime.streamSimple.bind(runtime);runtime.streamSimple=((model:any,context:any,options:any)=>original(model,context,{...options,fetch:mockFetch})) as typeof runtime.streamSimple;
 const model=runtime.getModel('controlled-retention','controlled-model');assert.ok(model);
 const settings=SettingsManager.inMemory({compaction:{enabled:true,reserveTokens:2000,keepRecentTokens:1000},retry:{enabled:false,maxRetries:0},providerRetry:{maxRetries:0}} as any);
 const loader=new DefaultResourceLoader({cwd,agentDir:state,settingsManager:settings,systemPrompt:'Preserve the exact scientific request and observed tuples.',noExtensions:true,noSkills:true,noPromptTemplates:true,noThemes:true,noContextFiles:true});await loader.reload();
 const {session}=await createAgentSession({cwd,agentDir:state,model,modelRuntime:runtime,thinkingLevel:'off',resourceLoader:loader,settingsManager:settings,sessionManager:manager});session.setActiveToolsByName(['read']);session.subscribe(event=>events.push(event.type));
 try{
  assert.ok(session.getContextUsage()!.tokens!<10000,'persisted edits invalidate the old22000-token usage estimate');
  await session.prompt('Continue the same scientist request from the retained exact evidence.');assert.equal(packets.length,1);assert.ok(packets[0].tools?.length,'this is a coding request, not an unexpected summary');assert.ok(!events.includes('compaction_start'));
  const messages=packets[0].messages,old=messages.find((message:any)=>message.role==='tool'&&message.tool_call_id==='old-read'),latest=messages.find((message:any)=>message.role==='tool'&&message.tool_call_id==='new-read');
  assert.equal(JSON.parse(old.content).evidenceId,'ev-owned-0');assert.equal(JSON.parse(old.content).supersededBy,'ev-owned-1');assert.equal(latest.content,text);assert.ok(JSON.stringify(messages).includes(request));
  for(const id of ['old-read','new-read']){assert.equal(messages.filter((message:any)=>message.role==='tool'&&message.tool_call_id===id).length,1);assert.equal(messages.filter((message:any)=>message.role==='assistant'&&message.tool_calls?.some((call:any)=>call.id===id)).length,1);}
  const raw=manager.getEntry(first.id!);assert.equal(raw?.type,'message');assert.equal((raw as any).message.content[0].text,text,'raw original evidence is unchanged');
  const reopened=SessionManager.open(manager.getSessionFile()!,join(state,'sessions'));assert.equal((reopened.buildSessionProjection().messages.find((message:any)=>message.role==='toolResult'&&message.toolCallId==='old-read') as any).content[0].text,old.content);
 }finally{session.dispose();await rm(root,{recursive:true,force:true});}
});

test('reused provider ids bind their own hashed evidence and ambiguous occurrences remain visible',async()=>{
 const root=await mkdtemp(join(tmpdir(),'izs-retention-collision-'));
 try{
  const manager=SessionManager.create(root,join(root,'sessions')),a=observed(manager,'reused','OLD_PUBLIC_SOURCE '+('A'.repeat(1500))),b=observed(manager,'reused','NEW_PUBLIC_SOURCE '+('B'.repeat(1500)));
  const refs=[{id:'ev-old',toolCallId:'reused',tool:'read',contentHash:a.contentHash,subject:'main.nf',after:{sourceHash:'old'}},{id:'ev-new',toolCallId:'reused',tool:'read',contentHash:b.contentHash,subject:'main.nf',after:{sourceHash:'new'}}];
  assert.equal(retainSelectedHistory(manager,refs).replacements,1);const old=manager.buildSessionProjection().messages.find((message:any)=>message.role==='toolResult'&&message.content[0]?.text.includes('retained-action-reference')) as any;assert.equal(JSON.parse(old.content[0].text).evidenceId,'ev-old');assert.equal(JSON.parse(old.content[0].text).supersededBy,'ev-new');
  const ambiguous=SessionManager.create(root,join(root,'ambiguous-sessions')),one=observed(ambiguous,'reused','SAME_PUBLIC_SOURCE '+('X'.repeat(1500)));observed(ambiguous,'reused','SAME_PUBLIC_SOURCE '+('X'.repeat(1500)));
  assert.equal(retainSelectedHistory(ambiguous,[{id:'ev-only-one',toolCallId:'reused',tool:'read',contentHash:one.contentHash,subject:'main.nf',after:{sourceHash:'same'}}]).replacements,0);
 }finally{await rm(root,{recursive:true,force:true});}
});

test('older reads compact while active evidence and different verification revisions survive',async()=>{
 const root=await mkdtemp(join(tmpdir(),'izs-retention-active-'));
 try{
  const manager=SessionManager.create(root,join(root,'sessions'));
  const long='Public workflow detail from the candidate. '.repeat(60);
  const items=[
   ['active','workflow_context','active','old'],
   ['ordinary','workflow_context','old-source','old'],
   ['first-verification','verify_workflow','verification','old'],
   ['second-verification','verify_workflow','verification','new'],
   ['recent-read-a','read','first-helper','new'],
   ['recent-read-b','read','second-helper','new'],
  ];
  const refs=items.map(([id,tool,subject,executionKey])=>{
   const event=observed(manager,id,long+subject,tool);
   return{id,toolCallId:id,tool,subject,contentHash:event.contentHash,reportedStatus:'PASS',after:{executionKey,sourceHash:executionKey}};
  });
  const result=retainSelectedHistory(manager,refs,{compactOlderInspections:true,activeEvidenceIds:['active']});
  assert.deepEqual(result.omittedEvidenceIds,['ordinary']);
  assert.ok(result.removedToolResultBytes>1000);
  for(const id of ['active','first-verification','second-verification']){
   const message=manager.buildSessionProjection().messages.find((m:any)=>m.role==='toolResult'&&m.toolCallId===id) as any;
   assert.equal(message.content[0].text,long+(id==='active'?'active':'verification'));
  }
 }finally{await rm(root,{recursive:true,force:true});}
});

test('a fresh multi-read batch keeps the entry visible before the next model request',async()=>{
 const root=await mkdtemp(join(tmpdir(),'izs-retention-batch-'));
 try{
  const manager=SessionManager.create(root,join(root,'sessions'));
  const paths=['main.nf','producer.nf','parameters.nf','helpers.nf','params.json'];
  manager.appendMessage({role:'assistant',content:paths.map((path,index)=>({type:'toolCall',id:String(index),name:'read',arguments:{path}})),
   api:'openai-completions',provider:'controlled-retention',model:'controlled-model',usage,stopReason:'toolUse',timestamp:Date.now()});
  const refs=paths.map((path,i)=>{
   const content=[{type:'text' as const,text:path+' '+String(i).repeat(1000)}];
   manager.appendMessage({role:'toolResult',toolCallId:String(i),toolName:'read',content,isError:false,timestamp:Date.now()});
   return {id:'ev-'+i,toolCallId:String(i),tool:'read',contentHash:digestContext({content,isError:false}),
    subject:JSON.stringify(['read',path,null,'26.04.6','v1']),after:{sourceHash:'current'}};
  });
  assert.equal(retainSelectedHistory(manager,refs,{compactOlderInspections:true}).replacements,0);
  const extra=observed(manager,'next','A precise lookup after the model receives the first batch. '.repeat(30));
  assert.equal(retainSelectedHistory(manager,[...refs,{id:'next',toolCallId:'next',tool:'read',contentHash:extra.contentHash,after:{sourceHash:'current'}}],
   {compactOlderInspections:true}).replacements,3);
  const main=manager.buildSessionProjection().messages.find(msg=>msg.role==='toolResult'&&msg.toolCallId==='0');
  assert.match((main as any).content[0].text,/^main\.nf 0000/);
 }finally{await rm(root,{recursive:true,force:true});}
});

test('Pi retains queued work and current failure across a rejected summary and complete retry',{timeout:30000},async()=>{
 const root=await mkdtemp(join(tmpdir(),'izs-queued-checkpoint-')),cwd=join(root,'project'),state=join(root,'state');await mkdir(cwd);
 const manager=SessionManager.create(cwd,join(state,'sessions'));
 const requirement='Preserve both delivery owners A and B in their original order.';
 const queued='Add an audit count and preserve the original owner order.';
 const diagnostic='Missing workflow output parameter: result';
 const incomplete='REJECTED_SUMMARY_MUST_STAY_OUT_OF_CODING';
 manager.appendMessage({role:'user',content:requirement,timestamp:1});
 observed(manager,'earlier-large','Pinned public source '.repeat(450));
 manager.appendMessage({role:'user',content:'Check the current workflow.',timestamp:2});
 observed(manager,'current-tool',diagnostic,'verify_workflow');
 const packets:any[]=[];
 const runtime=await ModelRuntime.create({authPath:join(root,'auth.json'),modelsPath:null,allowModelNetwork:false,refreshOnCreate:false});
 runtime.registerProvider('controlled-retention',{baseUrl:'http://controlled.invalid/v1',api:'openai-completions',apiKey:'local-mock',models:[{id:'controlled-model',name:'controlled-model',reasoning:false,input:['text'],cost:{input:0,output:0,cacheRead:0,cacheWrite:0},contextWindow:64000,maxTokens:2048}]});
 const settings=SettingsManager.inMemory({compaction:{enabled:true,reserveTokens:2000,keepRecentTokens:1000},retry:{enabled:false,maxRetries:0},providerRetry:{maxRetries:0}} as any);
 const loader=new DefaultResourceLoader({cwd,agentDir:state,settingsManager:settings,systemPrompt:'Complete the public edit.',noExtensions:true,noSkills:true,noPromptTemplates:true,noThemes:true,noContextFiles:true});await loader.reload();
 const {session}=await createAgentSession({cwd,agentDir:state,model:runtime.getModel('controlled-retention','controlled-model')!,modelRuntime:runtime,thinkingLevel:'off',resourceLoader:loader,settingsManager:settings,sessionManager:manager});
 session.setActiveToolsByName(['read']);let rejected=false;
 const mockFetch:typeof fetch=async(_input,init)=>{
  const p=JSON.parse(String(init?.body));packets.push(p);const summary=!p.tools?.length,truncate=summary&&!rejected;
  if(truncate){rejected=true;assert.equal(await session.followUp(queued),'queued');}
  const text=truncate?incomplete:summary?'The previous source investigation is complete.':'Finished.';
  return new Response('data: '+JSON.stringify({choices:[{index:0,delta:{role:'assistant',content:text},finish_reason:null}]})+'\n\n'+'data: '+JSON.stringify({choices:[{index:0,delta:{},finish_reason:truncate?'length':'stop'}],usage:{prompt_tokens:120,completion_tokens:10}})+'\n\n'+'data: [DONE]\n\n',{headers:{'content-type':'text/event-stream'}});
 };
 const original=runtime.streamSimple.bind(runtime);runtime.streamSimple=((model:any,context:any,options:any)=>original(model,context,{...options,fetch:mockFetch})) as typeof runtime.streamSimple;
 const focus={id:'open-failure',version:'26.04.6',parser:'v1',diagnostic:{message:diagnostic,receiptId:'native-check'},facts:[],evidenceIds:['native-check'],unresolvedQuestion:'Which declared output is unbound?'};
 const ledger={view:()=>({revision:{},entries:[],totalRecords:0})} as any;
 const context=session.agent.transformContext;
 session.agent.transformContext=async(messages,signal)=>[...(context?await context(messages,signal):messages),...evidenceContext(ledger,{} as any,[requirement],undefined,'stub',true,{focus,sourceUnchanged:true},manager.getBranch().some(e=>e.type==='compaction')?[requirement]:undefined).messages];
 try{
  await assert.rejects(session.compact(),/incomplete|token cap/i);
  assert.deepEqual(session.getFollowUpMessages(),[queued]);
  assert.ok(!manager.getBranch().some(entry=>entry.type==='compaction'));
  await session.compact();
  assert.ok(manager.getBranch().some(entry=>entry.type==='compaction'&&!entry.summary.includes(incomplete)));
  await session.prompt('Continue the retained public turn.');
  const coding=packets.filter(p=>p.tools?.length);assert.ok(coding.length>=1);
  assert.equal(session.pendingMessageCount,0);
  const latest=coding.at(-1).messages;
  assert.equal(latest.filter((m:any)=>m.role==='user'&&JSON.stringify(m.content).includes(queued)).length,1);
  for(const p of coding){
   const wire=JSON.stringify(p.messages);assert.ok(wire.includes(diagnostic));assert.ok(wire.includes(requirement));assert.ok(!wire.includes(incomplete));
   const calls=p.messages.flatMap((m:any)=>m.tool_calls??[]).map((tc:any)=>tc.id),results=p.messages.filter((m:any)=>m.role==='tool').map((m:any)=>m.tool_call_id);
   assert.deepEqual([...calls].sort(),[...results].sort());
  }
  assert.ok(coding.some(p=>p.messages.some((m:any)=>m.role==='tool'&&m.tool_call_id==='current-tool')));
 }finally{session.dispose();await rm(root,{recursive:true,force:true});}
});
