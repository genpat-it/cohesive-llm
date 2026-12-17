import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';
import {mkdtemp,mkdir,writeFile,readFile,readdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {SessionManager} from '@earendil-works/pi-coding-agent';
import {runAgent} from '../src/agent.ts';
import {config} from '../src/config.ts';
import {responseProblem} from '../src/model-policy.ts';

test('partial code and tool actions are distinct from reasoning-only overflow',()=>{
 assert.equal(responseProblem({stopReason:'length',content:[{type:'text',text:'process ANALYSE { ...'}]}),'output_limit');
 assert.equal(responseProblem({stopReason:'length',content:[{type:'thinking',thinking:'fixture'},{type:'toolCall',name:'write'}]}),undefined);
 assert.equal(responseProblem({stopReason:'stop',content:[{type:'text',text:'Completed.'}]}),undefined);
});

for(const model of ['qwen36-test','qwen4-test'])for(const finish of ['length','stop'])test(model+' uncapped recovery preserves source and scientist requests after thinking-only '+finish,{timeout:15000},async t=>{
 const previousModel=config.model;config.model=model;t.after(()=>{config.model=previousModel;});
 const root=await mkdtemp(join(tmpdir(),'izs-recovery-')),cwd=join(root,'project'),state=join(root,'state');await mkdir(cwd);await writeFile(join(cwd,'public.txt'),'unchanged public source');
 const manager=SessionManager.create(cwd,join(state,'sessions'));
 manager.appendMessage({role:'user',content:'Keep sample identities unchanged.',timestamp:Date.now()});
 manager.appendMessage({role:'assistant',content:[{type:'text',text:'Acknowledged.'}],api:'openai-completions',provider:'izs-local',model:config.model,stopReason:'stop',timestamp:Date.now(),usage:{input:1,output:1,cacheRead:0,cacheWrite:0,totalTokens:2,cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}}});
 const requests:any[]=[],events:any[]=[];
 const server=createServer(async(req,res)=>{
  let body='';for await(const chunk of req)body+=chunk;requests.push(JSON.parse(body));const call=requests.length;
  res.writeHead(200,{'content-type':'text/event-stream'});
  const delta=call===1?{role:'assistant',content:'Inspecting.',tool_calls:[{index:0,id:'public-read',type:'function',function:{name:'read',arguments:JSON.stringify({path:'public.txt'})}}]}:call===2?{role:'assistant',reasoning:'PRIVATE_FAILED_THINKING_FIXTURE'}:{role:'assistant',content:'Recovered and completed.'};
  res.write('data: '+JSON.stringify({id:'test',choices:[{index:0,delta,finish_reason:null}]})+'\n\n');
  res.write('data: '+JSON.stringify({choices:[{index:0,delta:{},finish_reason:call===1?'tool_calls':call===2?finish:'stop'}],usage:{prompt_tokens:10,completion_tokens:call===2?16:2,completion_tokens_details:{reasoning_tokens:call===2?16:0}}})+'\n\n');res.end('data: [DONE]\n\n');
 });
 await new Promise<void>(r=>server.listen(0,'127.0.0.1',()=>r()));const before={modelUrl:config.modelUrl,outputTokens:config.outputTokens};config.modelUrl=`http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;config.outputTokens=16;
 try{
  const result=await runAgent({engineMode:'durable',cwd,state,prompt:'Read public.txt and complete the repair.',maxCalls:0,reasoning:'low',emit:(kind,data)=>events.push({kind,data})});
  assert.equal(requests.length,3);assert.equal(result.calls,3);assert.equal(result.recoveries,1);assert.equal(result.finalReasoning,'off');assert.equal(result.text,'Recovered and completed.');
  assert.equal(requests[2].chat_template_kwargs.enable_thinking,false);assert.equal(requests[2].presence_penalty,1.5);assert.equal(requests[2].reasoning_effort,model==='qwen4-test'?'none':undefined);
  const recovery=JSON.stringify(requests[2]);assert.ok(recovery.includes('Keep sample identities unchanged.'));assert.ok(recovery.includes('Read public.txt and complete the repair.'));assert.ok(!recovery.includes('PRIVATE_FAILED_THINKING_FIXTURE'));
  assert.ok(recovery.includes('unchanged public source'),'Successful read content must survive the recovery, not just its tool name');
  assert.ok(recovery.includes('read_tool_evidence'));assert.equal(result.engineMode,'durable');assert.ok(events.some(e=>e.kind==='tool_evidence'));
  assert.equal(await readFile(join(cwd,'public.txt'),'utf8'),'unchanged public source');assert.ok((await readdir(join(state,'sessions'))).length>=2);
  assert.equal(result.inputTokens,30);assert.equal(result.outputTokens,20);assert.deepEqual(result.responseBudgets,[16]);assert.equal(events.filter(e=>e.kind==='reasoning_recovery').length,1);
  assert.ok(events.filter(e=>e.kind==='model_call').every(e=>e.data.limit===null));
 }finally{Object.assign(config,before);server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));await rm(root,{recursive:true,force:true});}
});
