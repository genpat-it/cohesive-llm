import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';
import {mkdtemp,mkdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {SessionManager,type SessionEntry} from '@earendil-works/pi-coding-agent';
import {runAgent} from '../src/agent.ts';
import {config} from '../src/config.ts';
import {inferenceProfile,applyThinkingBudget,reportedCacheRead,conciseSummaryInstruction,type PiInferenceProfile} from '../src/inference-profile.ts';

test('profiles are opt-in, reject unknown controls, and reserve answer/tool output',()=>{
 assert.equal(inferenceProfile(undefined),undefined);
 assert.throws(()=>inferenceProfile({id:'test',maxCalls:1}),/Unknown/);
 assert.throws(()=>inferenceProfile({id:'test',thinkingBudgets:{medium:0}}),/positive/);
 assert.throws(()=>inferenceProfile({id:'test',thinkingBudgets:{high:2000}}),/Only low and medium/);
 const profile=inferenceProfile({id:'test',thinkingBudgets:{medium:6000}})!;
 const body={max_tokens:4096,thinking_token_budget:8000};applyThinkingBudget(body,profile,'medium');assert.equal(body.thinking_token_budget,3072);
 applyThinkingBudget(body,profile,'off');assert.ok(!('thinking_token_budget' in body));
 assert.throws(()=>applyThinkingBudget({max_tokens:1000},profile,'medium'),/1024/);
 assert.equal(reportedCacheRead({}),undefined);assert.equal(reportedCacheRead({prompt_tokens_details:{cached_tokens:0}}),0);
 assert.equal(reportedCacheRead({cached_tokens:25}),25);assert.equal(reportedCacheRead({cached_tokens:null}),undefined);
});

interface FakeCapture {packets:any[];events:any[];sessionEntries:SessionEntry[]}
async function runFake(options:{reasoning:'off'|'low'|'medium'|'xhigh';profile?:PiInferenceProfile;seed?:boolean;seedContract?:string;compactBeforePrompt?:boolean;inspect?:(capture:FakeCapture)=>void},handler:(packet:any,call:number)=>any){
 const root=await mkdtemp(join(tmpdir(),'izs-inference-profile-')),cwd=join(root,'project'),state=join(root,'state');await mkdir(cwd);
 const packets:any[]=[],events:any[]=[],server=createServer(async(req,res)=>{
  let body='';for await(const chunk of req)body+=chunk;const packet=JSON.parse(body);packets.push(packet);const response=handler(packet,packets.length);
  res.writeHead(200,{'content-type':'text/event-stream'});
  res.write('data: '+JSON.stringify({choices:[{index:0,delta:response.delta??{role:'assistant',content:'Finished the requested public task.'},finish_reason:null}]})+'\n\n');
  res.write('data: '+JSON.stringify({choices:[{index:0,delta:{},finish_reason:response.finish??(response.delta?.tool_calls?'tool_calls':'stop')}],usage:response.usage??{prompt_tokens:100,completion_tokens:2}})+'\n\n');res.end('data: [DONE]\n\n');
 });
 await new Promise<void>(done=>server.listen(0,'127.0.0.1',done));
 const before={modelUrl:config.modelUrl,model:config.model,outputTokens:config.outputTokens,inferenceProfile:config.inferenceProfile};
 config.modelUrl=`http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;config.model='RedHatAI/Qwen3.8-27B-INT4';config.outputTokens=4096;config.inferenceProfile=undefined;
 let seededSession:SessionManager|undefined;
 if(options.seed){const manager=seededSession=SessionManager.create(cwd,join(state,'sessions'));for(let i=0;i<2;i++){
  manager.appendMessage({role:'user',content:(i===0&&options.seedContract?options.seedContract+'\n':'')+'Earlier public instruction. '.repeat(3000),timestamp:Date.now()});
  manager.appendMessage({role:'assistant',content:[{type:'text',text:'Acknowledged.'}],api:'openai-completions',provider:'izs-local',model:config.model,stopReason:'stop',timestamp:Date.now(),usage:{input:10,output:2,cacheRead:0,cacheWrite:0,totalTokens:12,cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}}});
 }}
 try{
  const result=await runAgent({cwd,state,prompt:'Retain sample-B and report the public task outcome.',reasoning:options.reasoning,knowledgeMode:'off',engineMode:'legacy',maxCalls:0,inferenceProfile:options.profile,compactBeforePrompt:options.compactBeforePrompt,emit:(kind,data)=>events.push({kind,data})});
  return{result,packets,events};
 }finally{
  try{const path=seededSession?.getSessionFile();options.inspect?.({packets,events,sessionEntries:path?SessionManager.open(path).getEntries():[]});}
  finally{Object.assign(config,before);server.closeAllConnections();await new Promise<void>(done=>server.close(()=>done()));await rm(root,{recursive:true,force:true});}
 }
}

const profile:PiInferenceProfile={id:'qwen38-wire-control',reasoningCapability:true,thinkingBudgets:{low:2000,medium:6000}};
for(const reasoning of ['off','low','medium','xhigh'] as const)test('real SDK preserves explicit '+reasoning+' mode and cache-report availability',async()=>{
 const rawCache=reasoning==='off'?undefined:reasoning==='low'?0:25;
 const {result,packets,events}=await runFake({reasoning,profile},()=>({usage:{prompt_tokens:100,completion_tokens:2,...(rawCache!==undefined?{prompt_tokens_details:{cached_tokens:rawCache}}:{})}}));
 assert.equal(packets.length,1);assert.equal(result.calls,1);
 const p=packets[0];assert.equal(p.messages[0].role,'system');assert.equal(p.chat_template_kwargs.enable_thinking,reasoning!=='off');
 assert.equal(p.reasoning_effort,reasoning==='off'?undefined:reasoning);assert.equal(p.thinking_token_budget,reasoning==='low'?2000:reasoning==='medium'?3072:undefined);
 assert.equal(events.find(e=>e.kind==='reasoning_configuration').data.sdk,reasoning);assert.equal(result.finalReasoning,reasoning);
 assert.ok(JSON.stringify(p.messages).includes('Retain sample-B'));
 const request=events.find(e=>e.kind==='model_request').data,response=events.find(e=>e.kind==='model_response').data;
 assert.equal(request.effectiveReasoning,reasoning);assert.equal(request.reasoningCapability,true);assert.equal(request.profileId,profile.id);assert.match(request.toolSchemaSha256,/^[a-f0-9]{64}$/);
 assert.equal(response.cacheReadReported,rawCache!==undefined);assert.equal(response.reportedCacheReadTokens,rawCache??null);assert.equal(typeof response.firstOutputEventMs,'number');
 assert.ok(events.filter(e=>e.kind==='model_call').every(e=>e.data.limit===null));
});

test('real SDK adaptive off-to-medium recovery applies the opt-in allowance without changing instruction role',async()=>{
 const {result,packets,events}=await runFake({reasoning:'off',profile},(_packet,call)=>call<=3?{delta:{role:'assistant',tool_calls:[{index:0,id:'repeat-'+call,type:'function',function:{name:'bash',arguments:JSON.stringify({command:'printf unchanged-public-observation'})}}]}}:{});
 assert.equal(packets.length,4);assert.equal(result.finalReasoning,'medium');assert.equal(result.recoveries,1);
 assert.ok(packets.slice(0,3).every(p=>p.thinking_token_budget===undefined&&p.chat_template_kwargs.enable_thinking===false));
 assert.equal(packets[3].reasoning_effort,'medium');assert.equal(packets[3].thinking_token_budget,3072);assert.ok(packets.every(p=>p.messages[0].role==='system'));
 assert.ok(JSON.stringify(packets[3].messages).includes('Retain sample-B'));assert.ok(events.some(e=>e.kind==='reasoning_intervention'&&e.data.from==='off'&&e.data.to==='medium'));
});

test('real SDK reasoning-failure fallback removes the previous medium allowance',async()=>{
 const {packets,events}=await runFake({reasoning:'off',profile},(_packet,call)=>call<=3?{delta:{role:'assistant',tool_calls:[{index:0,id:'repeat-'+call,type:'function',function:{name:'bash',arguments:JSON.stringify({command:'printf unchanged-public-observation'})}}]}}:call===4?{delta:{role:'assistant',reasoning:'SYNTHETIC_FAILED_THINKING'}}:{});
 assert.equal(packets.length,5);assert.equal(packets[3].reasoning_effort,'medium');assert.equal(packets[3].thinking_token_budget,3072);
 const last=packets[4];assert.equal(last.chat_template_kwargs.enable_thinking,false);assert.equal(last.reasoning_effort,undefined);assert.equal(last.thinking_token_budget,undefined);
 assert.ok(!JSON.stringify(last.messages).includes('SYNTHETIC_FAILED_THINKING'));assert.ok(events.some(e=>e.kind==='reasoning_intervention'&&e.data.from==='medium'&&e.data.to==='off'));
});

test('legacy SDK compaction uses the separate summary allowance with thinking disabled and complete accounting',async()=>{
 let coding=0;
 const {result,packets,events}=await runFake({reasoning:'low',profile:{...profile,summaryOutputTokens:512},seed:true},packet=>packet.tools?.length?{finish:++coding===1?'length':'stop'}:{delta:{role:'assistant',content:'Retain sample-B. Finish the public task.'}});
 const summaries=packets.filter(p=>!p.tools?.length);assert.ok(summaries.length>0,'The actual SDK must issue a summary request');
 assert.ok(summaries.every(p=>(p.max_tokens??p.max_completion_tokens)===512&&!p.chat_template_kwargs.enable_thinking&&p.reasoning_effort===undefined&&p.thinking_token_budget===undefined));
 assert.ok(packets.filter(p=>p.tools?.length).every(p=>p.reasoning_effort==='low'&&p.thinking_token_budget===2000));
 assert.equal(result.calls,packets.length);assert.equal(result.inputTokens,100*packets.length);assert.equal(result.outputTokens,2*packets.length);
 assert.ok(events.some(e=>e.kind==='context_compaction'&&e.data.type==='compaction_start'));assert.ok(events.some(e=>e.kind==='context_compaction'&&e.data.type==='compaction_end'));
 assert.ok(events.filter(e=>e.kind==='context_compaction').every(e=>!e.data.usageCreditInvalidated));
});

test('absent profile retains the historical Qwen registration and no explicit reasoning allowance',async()=>{
 const {packets,events}=await runFake({reasoning:'off'},()=>({}));
 assert.equal(packets[0].chat_template_kwargs.enable_thinking,false);assert.equal(packets[0].thinking_token_budget,undefined);assert.ok(!events.some(e=>e.kind==='inference_profile'));
 assert.equal(events.find(e=>e.kind==='model_request').data.reasoningCapability,false);
});

test('xhigh stays selected across real SDK compaction while summaries remain non-thinking and unbudgeted',async()=>{
 const marker='PUBLIC_XHIGH_CONTRACT: preserve sample IDs and the original summary.tsv.';
 const {result,packets,events}=await runFake({reasoning:'xhigh',profile:{id:'xhigh-summary-control',reasoningCapability:true,summaryOutputTokens:2048,summaryStyle:'concise'},seed:true,seedContract:marker,compactBeforePrompt:true},p=>p.tools?.length?{}:{delta:{role:'assistant',content:marker}});
 const summaries=packets.filter(p=>!p.tools?.length),coding=packets.filter(p=>p.tools?.length);
 assert.ok(summaries.length>0);assert.equal(coding.length,1);
 assert.ok(summaries.every(p=>p.chat_template_kwargs.enable_thinking===false&&p.reasoning_effort===undefined&&p.thinking_token_budget===undefined));
 assert.equal(coding[0].reasoning_effort,'xhigh');assert.equal(coding[0].chat_template_kwargs.enable_thinking,true);assert.equal(coding[0].thinking_token_budget,undefined);
 assert.ok(JSON.stringify(coding[0].messages).includes(marker));assert.equal(result.finalReasoning,'xhigh');
 assert.ok(events.filter(e=>e.kind==='reasoning_configuration').every(e=>e.data.sdk==='xhigh'));
 assert.equal(result.calls,packets.length);assert.ok(events.filter(e=>e.kind==='model_call').every(e=>e.data.limit===null));
});

test('an excessive summary allowance is rejected before any provider request',async()=>{
 let calls=0;
 await assert.rejects(()=>runFake({reasoning:'off',profile:{id:'invalid-output',summaryOutputTokens:65536}},()=>{calls++;return{};}),/Summary output allowance exceeds/);
 assert.equal(calls,0);
});

test('forced SDK compaction uses concise 1024 summaries, preserves the public contract and accounts for unbudgeted coding',async()=>{
 const marker='PUBLIC_SCIENTIST_CONTRACT: retain sample-B; preserve summary.tsv and --input/--outdir.';
 let retained:FakeCapture|undefined;
 const unbudgeted:PiInferenceProfile={id:'concise-summary-control',reasoningCapability:true,summaryOutputTokens:1024,summaryStyle:'concise'};
 const {result,packets,events}=await runFake({reasoning:'low',profile:unbudgeted,seed:true,seedContract:marker,compactBeforePrompt:true,inspect:capture=>{retained=capture;}},packet=>packet.tools?.length?{}:{delta:{role:'assistant',content:marker+' Checks: public control only. Next: fulfill the requested edit.'}});
 const summaries=packets.filter(p=>!p.tools?.length),coding=packets.filter(p=>p.tools?.length);
 assert.ok(summaries.length>0,'Manual compaction must exercise the actual SDK summary path');assert.equal(coding.length,1);
 assert.ok(summaries.every(p=>(p.max_tokens??p.max_completion_tokens)===1024));
 assert.ok(summaries.every(p=>p.chat_template_kwargs.enable_thinking===false&&p.reasoning_effort===undefined&&p.thinking_token_budget===undefined));
 assert.ok(summaries.every(p=>p.messages.at(-1).content===conciseSummaryInstruction()));
 assert.ok(summaries.some(p=>JSON.stringify(p.messages).includes(marker)),'The old public requirement must enter compaction');
 assert.ok(coding.every(p=>p.reasoning_effort==='low'&&p.chat_template_kwargs.enable_thinking===true&&p.thinking_token_budget===undefined));
 assert.ok(JSON.stringify(coding[0].messages).includes(marker),'The checkpoint must carry the old requirement into the edit');
 assert.ok(JSON.stringify(coding[0].messages).includes('Retain sample-B and report the public task outcome.'));
 assert.ok(!JSON.stringify(coding[0].messages).includes(conciseSummaryInstruction()),'Summary-only instructions must not enter ordinary coding');
 assert.ok(retained?.sessionEntries.some(entry=>entry.type==='compaction'&&entry.summary.includes(marker)),'A complete checkpoint must actually be persisted');
 assert.deepEqual(events.filter(e=>e.kind==='compaction_control').map(e=>e.data.status),['STARTED','PASS']);
 assert.equal(result.calls,packets.length);assert.equal(result.inputTokens,100*packets.length);assert.equal(result.outputTokens,2*packets.length);
 assert.equal(events.filter(e=>e.kind==='model_response').length,packets.length);
 assert.ok(events.filter(e=>e.kind==='model_call').every(e=>e.data.limit===null));
});

test('fixed-allowance SDK compaction rejects a length-limited summary without persisting it or continuing coding',async()=>{
 const incomplete='INCOMPLETE_PUBLIC_CHECKPOINT';let retained:FakeCapture|undefined;
 await assert.rejects(()=>runFake({reasoning:'low',profile:{id:'truncated-summary-control',reasoningCapability:true,summaryOutputTokens:1024},seed:true,seedContract:'PUBLIC_REQUIREMENT: retain paired samples.',compactBeforePrompt:true,inspect:capture=>{retained=capture;}},()=>({delta:{role:'assistant',content:incomplete},finish:'length'})),/summary is incomplete|hit the token cap/i);
 assert.ok(retained);assert.ok(retained.packets.length>0,'The actual provider must receive a summary request');
 assert.ok(retained.packets.every(p=>!p.tools?.length),'A failed summary must prevent the subsequent coding request');
 assert.ok(retained.packets.every(p=>(p.max_tokens??p.max_completion_tokens)===1024&&p.thinking_token_budget===undefined&&!p.chat_template_kwargs.enable_thinking));
 assert.ok(!retained.sessionEntries.some(entry=>entry.type==='compaction'),'The partial response must not become a valid checkpoint');
 assert.ok(!retained.sessionEntries.some(entry=>entry.type==='message'&&JSON.stringify(entry.message).includes(incomplete)));
 assert.deepEqual(retained.events.filter(e=>e.kind==='compaction_control').map(e=>e.data.status),['STARTED','FAIL']);
 assert.equal(retained.events.filter(e=>e.kind==='model_response').length,retained.packets.length,'Failed-summary usage must still be accounted');
 assert.ok(!retained.events.some(e=>e.kind==='agent_start'),'Generation must not start after rejected compaction');
});

test('concise SDK compaction grows only a truncated summary allowance, then persists the complete public checkpoint',async()=>{
 const marker='PUBLIC_SCIENTIST_PRESERVATION: keep sample-B, paired reads and summary.tsv.';
 const incomplete='INCOMPLETE_CHECKPOINT_MUST_NOT_REPLAY';let retained:FakeCapture|undefined,summaryCalls=0;
 const {result,packets,events}=await runFake({reasoning:'low',profile:{id:'growing-summary-control',reasoningCapability:true,summaryOutputTokens:1024,summaryStyle:'concise'},seed:true,seedContract:marker,compactBeforePrompt:true,inspect:capture=>{retained=capture;}},packet=>packet.tools?.length?{}:++summaryCalls===1?{delta:{role:'assistant',content:incomplete},finish:'length'}:{delta:{role:'assistant',content:marker+' Next: implement the public edit and verify outputs.'}});
 const summaries=packets.filter(p=>!p.tools?.length),coding=packets.filter(p=>p.tools?.length);
 assert.ok(summaries.length>=2,'The rejected response must be followed by another actual SDK summary request');
 assert.equal(summaries[0].max_tokens??summaries[0].max_completion_tokens,1024);
 assert.ok(summaries.slice(1).every(p=>(p.max_tokens??p.max_completion_tokens)===2048));
 assert.ok(summaries.every(p=>!p.chat_template_kwargs.enable_thinking&&p.reasoning_effort===undefined&&p.thinking_token_budget===undefined));
 assert.ok(summaries.every(p=>p.messages.at(-1).content===conciseSummaryInstruction()));
 assert.ok(summaries.slice(1).some(p=>JSON.stringify(p.messages).includes(marker)),'Retry must preserve the original conversation');
 assert.equal(coding.length,1);assert.equal(coding[0].max_tokens??coding[0].max_completion_tokens,4096,'Summary growth must not alter the coding output allowance');
 assert.equal(coding[0].reasoning_effort,'low');assert.equal(coding[0].thinking_token_budget,undefined);
 assert.ok(JSON.stringify(coding[0].messages).includes(marker));
 assert.ok(!JSON.stringify(coding[0].messages).includes(incomplete),'A partial summary must not enter resumed coding');
 const checkpoints=retained?.sessionEntries.filter(entry=>entry.type==='compaction')??[];
 assert.ok(checkpoints.length>0);assert.ok(checkpoints.every(entry=>entry.type==='compaction'&&entry.summary.includes(marker)&&!entry.summary.includes(incomplete)));
 assert.deepEqual(events.filter(e=>e.kind==='summary_allowance').map(e=>[e.data.from,e.data.to]),[[1024,2048]]);
 assert.ok(events.some(e=>e.kind==='compaction_control'&&e.data.status==='PASS'));
 assert.equal(result.calls,packets.length);assert.equal(result.inputTokens,100*packets.length);assert.equal(result.outputTokens,2*packets.length);
 assert.equal(events.filter(e=>e.kind==='model_response').length,packets.length);assert.ok(events.some(e=>e.kind==='model_response'&&e.data.purpose==='summary'&&e.data.stopReason==='length'));
 assert.ok(events.filter(e=>e.kind==='model_call').every(e=>e.data.limit===null));
});

test('concise SDK summary growth stops at the coding allowance when every checkpoint is incomplete',async()=>{
 let retained:FakeCapture|undefined;
 await assert.rejects(()=>runFake({reasoning:'low',profile:{id:'exhausted-summary-control',reasoningCapability:true,summaryOutputTokens:1024,summaryStyle:'concise'},seed:true,seedContract:'PUBLIC_REQUIREMENT: preserve sample-B.',compactBeforePrompt:true,inspect:capture=>{retained=capture;}},()=>({delta:{role:'assistant',content:'INCOMPLETE_CHECKPOINT_AT_EVERY_ALLOWANCE'},finish:'length'})),/summary is incomplete|hit the token cap/i);
 assert.ok(retained);assert.deepEqual(retained.packets.map(p=>p.max_tokens??p.max_completion_tokens),[1024,2048,4096]);
 assert.ok(retained.packets.every(p=>!p.tools?.length&&p.thinking_token_budget===undefined&&!p.chat_template_kwargs.enable_thinking));
 assert.deepEqual(retained.events.filter(e=>e.kind==='summary_allowance').map(e=>[e.data.from,e.data.to]),[[1024,2048],[2048,4096]]);
 assert.ok(!retained.sessionEntries.some(entry=>entry.type==='compaction'),'Exhaustion must preserve the original conversation without accepting a partial checkpoint');
 assert.ok(!retained.events.some(e=>e.kind==='agent_start'));
 assert.equal(retained.events.filter(e=>e.kind==='model_response').length,retained.packets.length);
});
