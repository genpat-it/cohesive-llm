import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';
import {mkdtemp,mkdir,writeFile,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {SessionManager} from '@earendil-works/pi-coding-agent';
import {runAgent} from '../src/agent.ts';
import {config} from '../src/config.ts';
import {ToolEvidence,evidenceRevision,restorePublicEvidence} from '../src/tool-evidence.ts';

async function provider(handler:(payload:any,call:number)=>any){
 const requests:any[]=[];
 const server=createServer(async(req,res)=>{let body='';for await(const part of req)body+=part;const packet=JSON.parse(body);requests.push(packet);const response=handler(packet,requests.length);
  res.writeHead(200,{'content-type':'text/event-stream'});res.write('data: '+JSON.stringify({choices:[{index:0,delta:response.delta,finish_reason:null}]})+'\n\n');res.write('data: '+JSON.stringify({choices:[{index:0,delta:{},finish_reason:response.finish??(response.delta.tool_calls?'tool_calls':'stop')}],usage:response.usage??{prompt_tokens:10,completion_tokens:2}})+'\n\n');res.end('data: [DONE]\n\n');
 });await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
 return{requests,url:`http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,close:async()=>{server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));}};
}
const tool=(name:string,id:string,args:any)=>({delta:{role:'assistant',tool_calls:[{index:0,id,type:'function',function:{name,arguments:JSON.stringify(args)}}]}});

test('Pi discussion receives scoped paged source and exposes only read-only tools',async()=>{
 const root=await mkdtemp(join(tmpdir(),'izs-dialogue-tools-')),cwd=join(root,'project'),state=join(root,'state'),publicSources=join(root,'public');
 await mkdir(cwd);await mkdir(join(publicSources,'library'),{recursive:true});
 await writeFile(join(cwd,'main.nf'),'workflow {}\n');
 await writeFile(join(publicSources,'library/info.nf'),'// public fixture intro\n'.repeat(2000));
 const fake=await provider((_p,call)=>call===1?tool('inspect_sources','public-source',{reference:true,path:'library/info.nf'}):call===2?tool('write','should-not-write',{path:'unsolicited.txt',content:'Unexpected edit'}):{delta:{role:'assistant',content:'The public source was checked.'}});
 const old={modelUrl:config.modelUrl,publicSources:config.publicSources},events:any[]=[];Object.assign(config,{modelUrl:fake.url,publicSources});
 try{
  await runAgent({cwd,state,taskMode:'discussion',controllerMode:'legacy',engineMode:'durable',knowledgeMode:'hybrid',reasoning:'off',prompt:'Explain the existing pipeline.',emit:(kind,data)=>events.push({kind,data})});
  assert.deepEqual(fake.requests[0].tools.map((t:any)=>t.function.name).sort(),['inspect_sources','read_tool_evidence']);
  const initial=JSON.stringify(fake.requests[0].messages);assert.match(initial,/Current read-only evidence/);
  assert.match(initial,/Answer the current question directly in prose/);
  assert.match(initial,/Explain the existing pipeline/);
  assert.doesNotMatch(initial,/Implement the scientist request|Execute it and inspect/);
  const sourceResult=fake.requests[1].messages.find((m:any)=>m.role==='tool'&&m.tool_call_id==='public-source');
  assert.ok(sourceResult.content.length<=2800);assert.ok(JSON.parse(sourceResult.content).page.nextOffset>0);
  await assert.rejects(()=>readFile(join(cwd,'unsolicited.txt')),/ENOENT/);
  assert.ok(!events.some(e=>['observation','validation','native_launch','native_run'].includes(e.kind)));
 }finally{Object.assign(config,old);await fake.close();await rm(root,{recursive:true,force:true});}
});

test('Pi source reuse can copy only an approved source artifact, retaining the original bytes',async()=>{
 const root=await mkdtemp(join(tmpdir(),'izs-exact-reuse-')),cwd=join(root,'project'),state=join(root,'state'),publicSources=join(root,'public');
 const source='// pinned public source\nworkflow {}\n';await mkdir(cwd);await mkdir(publicSources);await writeFile(join(publicSources,'approved.nf'),source);
 const fake=await provider((_p,call)=>call===1?tool('copy_reference','copy-exact',{source:'approved.nf',destination:'main.nf'}):{delta:{role:'assistant',content:'The requested source is copied.'}});
 const old={modelUrl:config.modelUrl,publicSources:config.publicSources},events:any[]=[];Object.assign(config,{modelUrl:fake.url,publicSources});
 try{
  await runAgent({cwd,state,taskMode:'source_reuse',controllerMode:'legacy',engineMode:'durable',knowledgeMode:'hybrid',reasoning:'off',prompt:'Copy approved.nf verbatim.',emit:(kind,data)=>events.push({kind,data})});
  assert.deepEqual(fake.requests[0].tools.map((t:any)=>t.function.name).sort(),['copy_reference','inspect_sources','read_tool_evidence']);
  const initial=JSON.stringify(fake.requests[0].messages);
  assert.match(initial,/inspect_sources with reference=true and the exact path/);
  assert.match(initial,/Inspect delivered copies in the project namespace/);
  assert.equal(await readFile(join(cwd,'main.nf'),'utf8'),source);
  assert.ok(!events.some(e=>['observation','validation','native_launch','native_run'].includes(e.kind)));
 }finally{Object.assign(config,old);await fake.close();await rm(root,{recursive:true,force:true});}
});

test('durable recovery retains successful shell evidence while preserving the selected thinking mode',async()=>{
 const root=await mkdtemp(join(tmpdir(),'izs-agent-evidence-')),cwd=join(root,'project'),state=join(root,'state');await mkdir(cwd);const events:any[]=[];
 const fake=await provider((_p,call)=>call<=3?tool('bash','shell-'+call,{command:"printf 'sample-B R1 R2'"}):{delta:{role:'assistant',content:'Used the retained paired-sample observation.'}});const old=config.modelUrl;config.modelUrl=fake.url;
 try{
  const result=await runAgent({engineMode:'durable',cwd,state,prompt:'Preserve sample-B and both mates.',reasoning:'off',maxCalls:0,emit:(kind,data)=>events.push({kind,data})});
  assert.equal(result.calls,4);assert.equal(result.recoveries,1);assert.equal(result.finalReasoning,'off');assert.equal(result.recoveryReasoning,'preserve');assert.equal(fake.requests[3].chat_template_kwargs.enable_thinking,false);
  assert.ok(JSON.stringify(fake.requests[3]).includes('sample-B R1 R2'));assert.ok(!events.some(e=>e.kind==='reasoning_intervention'));assert.ok(events.every(e=>e.kind!=='model_call'||e.data.limit===null));
  const index=(await readFile(join(state,'evidence/index.jsonl'),'utf8')).trim().split('\n').map(line=>JSON.parse(line));assert.equal(index.filter(e=>e.tool==='bash').length,3);assert.ok(index.some(e=>e.tool==='engine_recovery'));
 }finally{config.modelUrl=old;await fake.close();await rm(root,{recursive:true,force:true});}
});

test('different repeated inspections cannot manufacture a new recovery state',async()=>{
 const root=await mkdtemp(join(tmpdir(),'izs-evidence-progress-')),cwd=join(root,'project'),state=join(root,'state');await mkdir(cwd);
 const fake=await provider((_p,call)=>call<=6?tool('bash','inspection-'+call,{command:call<=3?'printf observation-A':'printf observation-B'}):{delta:{role:'assistant',content:'No execution progress was made.'}});const old=config.modelUrl;config.modelUrl=fake.url;const events:any[]=[];
 try{
  await assert.rejects(()=>runAgent({engineMode:'durable',cwd,state,prompt:'Investigate the same unchanged workflow.',knowledgeMode:'off',reasoning:'off',maxCalls:0,emit:(kind,data)=>events.push({kind,data})}),/Unresolved repeated source\/evidence recovery state/);
  assert.equal(fake.requests.length,6);assert.equal(events.filter(e=>e.kind==='reasoning_recovery').length,1);
  assert.ok(events.some(e=>e.kind==='unresolved_cycle'));
  const ledger=new ToolEvidence(state,cwd,()=>evidenceRevision(cwd,'26.10.5','v2'));await ledger.initialize();const records=await ledger.read({query:'bash'});assert.ok('totalRecords' in records);assert.equal(records.totalRecords,7);
  const resumed=join(state,'resumptions/clean');await restorePublicEvidence(state,resumed);
  const next=await provider((_p,call)=>call<=3?tool('bash','resumed-'+call,{command:'printf another-inspection'}):{delta:{role:'assistant',content:'No new runtime evidence.'}});
  try{config.modelUrl=next.url;const resumedEvents:any[]=[];
   await assert.rejects(()=>runAgent({engineMode:'durable',cwd,state:resumed,prompt:'Investigate the same unchanged workflow.',knowledgeMode:'off',reasoning:'off',maxCalls:0,emit:(kind,data)=>resumedEvents.push({kind,data})}),/Unresolved repeated source\/evidence recovery state/);
   assert.equal(next.requests.length,3);assert.ok(!resumedEvents.some(e=>e.kind==='reasoning_recovery'),'clean resume does not manufacture another recovery opportunity');
  }finally{await next.close();}
  const changed=await provider((_p,call)=>call<=3?tool('bash','new-requirement-'+call,{command:'printf new-contract-inspection'}):{delta:{role:'assistant',content:'Handled the changed scientist request.'}});
  try{config.modelUrl=changed.url;
   const result=await runAgent({engineMode:'durable',cwd,state:resumed,prompt:'Now investigate a different scientist requirement.',knowledgeMode:'off',reasoning:'off',maxCalls:0,emit:()=>{}});
   assert.equal(result.calls,4);assert.equal(result.recoveries,1,'a real scientist requirement change permits a fresh recovery state');
  }finally{await changed.close();}
 }finally{config.modelUrl=old;await fake.close();await rm(root,{recursive:true,force:true});}
});

test('actual SDK equivalent source reads trigger durable recovery across path aliases',async()=>{
 const root=await mkdtemp(join(tmpdir(),'izs-read-identity-')),cwd=join(root,'project'),state=join(root,'state');await mkdir(cwd);await writeFile(join(cwd,'main.nf'),'workflow {}\n');
 const fake=await provider((_p,call)=>call<=3?tool('read','alias-'+call,{path:call===2?join(cwd,'main.nf'):'main.nf',...(call===3?{offset:1,limit:100}:{})}):{delta:{role:'assistant',content:'Used the retained source observation.'}});const old=config.modelUrl;config.modelUrl=fake.url;
 try{const result=await runAgent({engineMode:'durable',cwd,state,prompt:'Inspect this same public source without changing it.',knowledgeMode:'off',reasoning:'off',maxCalls:0,emit:()=>{}});assert.equal(result.calls,4);assert.equal(result.recoveries,1);assert.equal(await readFile(join(cwd,'main.nf'),'utf8'),'workflow {}\n');}
 finally{config.modelUrl=old;await fake.close();await rm(root,{recursive:true,force:true});}
});

test('compaction summaries cannot erase durable observations or scientist requirements',async()=>{
 const root=await mkdtemp(join(tmpdir(),'izs-agent-evidence-compact-')),cwd=join(root,'project'),state=join(root,'state');await mkdir(cwd);
 const manager=SessionManager.create(cwd,join(state,'sessions'));for(let i=0;i<2;i++){manager.appendMessage({role:'user',content:'Prior public instruction '.repeat(6000),timestamp:Date.now()});manager.appendMessage({role:'assistant',content:[{type:'text',text:'Acknowledged.'}],api:'openai-completions',provider:'izs-local',model:config.model,stopReason:'stop',timestamp:Date.now(),usage:{input:10,output:2,cacheRead:0,cacheWrite:0,totalTokens:12,cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}}});}
 const ledger=new ToolEvidence(state,cwd,()=>evidenceRevision(cwd,'26.10.5','v2'));await ledger.initialize();await ledger.start('earlier','bash',{command:'observe public pairing'},'prior-session');await ledger.finish('earlier','bash',{content:[{type:'text',text:'EXACT_SAMPLE_B paired R1,R2; output table exists.'}]},false,'prior-session');
 let codingCalls=0;const events:any[]=[];const fake=await provider(packet=>({delta:{role:'assistant',content:packet.tools?.length?'Completed from retained evidence.':'A deliberately incomplete summary.'},finish:packet.tools?.length&&++codingCalls===1?'length':'stop'}));const old=config.modelUrl;config.modelUrl=fake.url;
 try{
  const result=await runAgent({engineMode:'durable',cwd,state,prompt:'Keep EXACT_SAMPLE_B paired and retain its table.',reasoning:'off',maxCalls:0,emit:(kind,data)=>events.push({kind,data})});
  assert.ok(fake.requests.some(p=>!p.tools?.length),'Actual SDK compaction must run');const coding=fake.requests.filter(p=>p.tools?.length);assert.ok(coding.length>0);assert.ok(coding.every(p=>JSON.stringify(p.messages).includes('EXACT_SAMPLE_B paired R1,R2')));assert.ok(coding.every(p=>JSON.stringify(p.messages).includes('Keep EXACT_SAMPLE_B paired and retain its table.')));assert.equal(result.calls,fake.requests.length);assert.equal(result.inputTokens,fake.requests.length*10);
  assert.ok(events.some(e=>e.kind==='context_compaction'&&e.data.usageCreditInvalidated),'successful actual SDK compaction invalidates pre-compaction usage credit');
 }finally{config.modelUrl=old;await fake.close();await rm(root,{recursive:true,force:true});}
});

test('usage-backed context does not reserve the already counted evidence frame twice',async()=>{
 const root=await mkdtemp(join(tmpdir(),'izs-evidence-budget-')),cwd=join(root,'project'),state=join(root,'state');await mkdir(cwd);
 const manager=SessionManager.create(cwd,join(state,'sessions'));
 manager.appendMessage({role:'user',content:'Prior public synthetic context. '.repeat(4000),timestamp:Date.now()});
 manager.appendMessage({role:'assistant',content:[{type:'text',text:'Acknowledged.'}],api:'openai-completions',provider:'izs-local',model:config.model,stopReason:'stop',timestamp:Date.now(),usage:{input:10,output:2,cacheRead:0,cacheWrite:0,totalTokens:12,cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}}});
 let coding=0;const events:any[]=[];
 const fake=await provider(packet=>{
  if(!packet.tools?.length)return{delta:{role:'assistant',content:'Compacted public history.'}};
  coding++;return{...(coding<=2?tool('bash','budget-'+coding,{command:'printf observation-'+coding}):{delta:{role:'assistant',content:'Finished the checks.'}}),usage:{prompt_tokens:47000,completion_tokens:2}};
 });const old={modelUrl:config.modelUrl,outputTokens:config.outputTokens};config.modelUrl=fake.url;config.outputTokens=16384;
 try{
  const result=await runAgent({engineMode:'durable',cwd,state,prompt:'Check two distinct public observations and finish.',knowledgeMode:'off',reasoning:'off',maxCalls:0,emit:(kind,data)=>events.push({kind,data})});
  assert.equal(fake.requests.filter(p=>!p.tools?.length).length,0,'47,002 usage tokens fit alongside the16,384 response reserve and2,000 safety tokens; evidence is already in usage');
  assert.equal(result.calls,3);assert.equal(result.inputTokens,141000);
  const frames=events.filter(e=>e.kind==='evidence_context').map(e=>e.data);
  assert.ok(frames.some(f=>f.reserveTokens>18384),'pure canonical estimates reserve the new frame');
  assert.ok(frames.some(f=>f.alreadyAccountedFrameTokens>0&&f.reserveTokens<18384+f.estimatedContextTokens),'usage-backed estimates reserve only frame growth');
 }finally{Object.assign(config,old);await fake.close();await rm(root,{recursive:true,force:true});}
});

test('invalid and unknown tools settle as errors with paired results and retained records',async()=>{
 const root=await mkdtemp(join(tmpdir(),'izs-agent-evidence-tools-')),cwd=join(root,'project'),state=join(root,'state');await mkdir(cwd);
 const fake=await provider((_p,call)=>call===1?tool('read','bad-input',{path:42}):call===2?tool('unknown_tool','missing',{}):{delta:{role:'assistant',content:'Reported unavailable actions.'}});const old=config.modelUrl;config.modelUrl=fake.url;
 try{
  const result=await runAgent({engineMode:'durable',cwd,state,prompt:'Inspect only valid available sources.',reasoning:'off',maxCalls:0,emit:()=>{}});assert.equal(result.calls,3);
  const messages=fake.requests[2].messages;for(const id of ['bad-input','missing'])assert.equal(messages.filter((m:any)=>m.role==='tool'&&m.tool_call_id===id).length,1);
  const index=(await readFile(join(state,'evidence/index.jsonl'),'utf8')).trim().split('\n').map(line=>JSON.parse(line));assert.ok(index.some(e=>e.toolCallId==='bad-input'&&e.isError));assert.ok(index.some(e=>e.toolCallId==='missing'&&e.isError));
 }finally{config.modelUrl=old;await fake.close();await rm(root,{recursive:true,force:true});}
});

test('cancellation settles tool evidence without presenting an interrupted shell as passed',{timeout:15000},async()=>{
 const root=await mkdtemp(join(tmpdir(),'izs-agent-evidence-cancel-')),cwd=join(root,'project'),state=join(root,'state');await mkdir(cwd);const abort=new AbortController();
 const fake=await provider(()=>tool('bash','cancel-shell',{command:'printf started; sleep 30'}));const old=config.modelUrl;config.modelUrl=fake.url;let timer:ReturnType<typeof setTimeout>|undefined;
 try{
  await assert.rejects(()=>runAgent({engineMode:'durable',cwd,state,prompt:'Run the public command.',reasoning:'off',maxCalls:0,signal:abort.signal,emit:(kind)=>{if(kind==='tool_start')timer=setTimeout(()=>abort.abort(),100);}}),/Cancelled/);
  const index=(await readFile(join(state,'evidence/index.jsonl'),'utf8')).trim().split('\n').map(line=>JSON.parse(line));const entry=index.find(e=>e.toolCallId==='cancel-shell');assert.ok(entry);assert.equal(entry.isError,true);assert.notEqual(entry.reportedStatus,'PASS');
 }finally{clearTimeout(timer);config.modelUrl=old;await fake.close();await rm(root,{recursive:true,force:true});}
});

test('actual Pi shell truncation retains its complete stdout in durable storage',async()=>{
 const root=await mkdtemp(join(tmpdir(),'izs-agent-full-stdout-')),cwd=join(root,'project'),state=join(root,'state');await mkdir(cwd);
 const fake=await provider((_p,call)=>call===1?tool('bash','large-shell',{command:`python3 -c 'print("EARLY_SAMPLE_B\\n" + "x"*80000 + "\\nLAST_LINE")'`}):{delta:{role:'assistant',content:'Retained the full public output.'}});const old=config.modelUrl;config.modelUrl=fake.url;
 try{
  await runAgent({engineMode:'durable',cwd,state,prompt:'Inspect the controlled shell observation.',reasoning:'off',maxCalls:0,emit:()=>{}});
  const index=(await readFile(join(state,'evidence/index.jsonl'),'utf8')).trim().split('\n').map(line=>JSON.parse(line));const entry=index.find(e=>e.toolCallId==='large-shell');assert.ok(entry.fullOutput);const text=await readFile(join(state,entry.fullOutput.artifact),'utf8');assert.ok(text.startsWith('EARLY_SAMPLE_B\n'));assert.ok(text.endsWith('LAST_LINE\n'));assert.equal(entry.fullOutput.bytes,Buffer.byteLength(text));assert.ok(JSON.stringify(fake.requests[1].messages).includes('Full immutable result: read_tool_evidence'),JSON.stringify(fake.requests[1].messages.map((m:any)=>({role:m.role,id:m.tool_call_id,type:typeof m.content,length:JSON.stringify(m.content)?.length,preview:JSON.stringify(m.content)?.slice(0,100)}))));
 }finally{config.modelUrl=old;await fake.close();await rm(root,{recursive:true,force:true});}
});

test('real native optional failure is scoped on the provider wire without turning it into a pass',{skip:process.env.RUN_NATIVE!=='1',timeout:60000},async()=>{
 const root=await mkdtemp(join(tmpdir(),'izs-agent-mode-scope-')),cwd=join(root,'project'),state=join(root,'state');await mkdir(cwd);
 await writeFile(join(cwd,'main.nf'),`process PUBLIC_SCOPE {\n output: path 'out.txt'\n script: '/scripts/IZS_PUBLIC_SCOPE_HELPER_DOES_NOT_EXIST.sh > out.txt'\n stub: 'echo public > out.txt'\n}\nworkflow { PUBLIC_SCOPE() }\n`);
 const fake=await provider((_p,call)=>call===1?tool('validate_nextflow','stub-check',{mode:'stub'}):call===2?tool('validate_nextflow','functional-check',{mode:'functional'}):{delta:{role:'assistant',content:'Stub execution verified; functional helper unavailable.'}});const old=config.modelUrl;config.modelUrl=fake.url;
 try{
  await runAgent({engineMode:'durable',cwd,state,prompt:'Verify the public workflow using the selected stub mode and report other limitations.',version:'26.04.6',parser:'v1',graphExecution:'stub',knowledgeMode:'off',reasoning:'off',maxCalls:0,emit:()=>{}});
  const results=fake.requests[2].messages.filter((m:any)=>m.role==='tool').map((m:any)=>JSON.parse(m.content));assert.equal(results[0].status,'PASS');assert.equal(results[1].status,'FAIL');assert.equal(results[1].executionScope.optionalForThisGoal,true);assert.equal(results[1].executionScope.limitation.path,'/scripts/IZS_PUBLIC_SCOPE_HELPER_DOES_NOT_EXIST.sh');assert.ok(JSON.stringify(fake.requests[2].messages).includes('selected verification goal is stub'));
 }finally{config.modelUrl=old;await fake.close();await rm(root,{recursive:true,force:true});}
});

test('a standard Chat Completions endpoint can return a tool call without Qwen request fields',async()=>{
 const root=await mkdtemp(join(tmpdir(),'studio-compatible-model-')),cwd=join(root,'project'),state=join(root,'state');
 await mkdir(cwd);
 await writeFile(join(cwd,'main.nf'),'// studio tool response fixture\nworkflow {}\n');
 const fake=await provider((_payload,call)=>call===1
  ?tool('inspect_sources','project-read',{path:'main.nf'})
  :{delta:{role:'assistant',content:'I inspected the workflow.'}});
 const before={model:config.model,modelUrl:config.modelUrl,requestProfile:config.requestProfile,tokenLimitField:config.tokenLimitField};
 Object.assign(config,{model:'custom-chat',modelUrl:fake.url,requestProfile:'auto',tokenLimitField:'max_tokens'});
 try{
  const result=await runAgent({cwd,state,taskMode:'discussion',prompt:'Explain main.nf',emit:()=>{}});
  assert.match(result.text,/I inspected/);
  assert.equal(fake.requests.length,2);
  for(const payload of fake.requests){
   assert.equal(payload.model,'custom-chat');
   assert.ok(payload.max_tokens>0);
   for(const name of ['chat_template_kwargs','reasoning_effort','thinking_token_budget','top_k','min_p','repetition_penalty'])
    assert.ok(!(name in payload),name);
  }
  const observation=fake.requests[1].messages.find((m:any)=>m.role==='tool'&&m.tool_call_id==='project-read');
  assert.match(observation.content,/studio tool response fixture/);
 }finally{Object.assign(config,before);await fake.close();await rm(root,{recursive:true,force:true});}
});
