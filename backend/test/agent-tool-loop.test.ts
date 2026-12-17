import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';
import {mkdtemp,mkdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {runAgent} from '../src/agent.ts';
import {config} from '../src/config.ts';

for(const endless of [false,true])test(endless?'a recurrent unchanged recovery state ends as unresolved without a call-count cap':'an exact shell observation loop switches from off to thinking at a clean turn boundary',{timeout:15000},async()=>{
 const root=await mkdtemp(join(tmpdir(),'izs-tool-loop-')),cwd=join(root,'project'),state=join(root,'state');await mkdir(cwd);const requests:any[]=[],events:any[]=[];
 const server=createServer(async(req,res)=>{
  let body='';for await(const chunk of req)body+=chunk;requests.push(JSON.parse(body));const call=requests.length;
  const action=endless||call<=3;
  const delta=action?{role:'assistant',tool_calls:[{index:0,id:'read-'+call,type:'function',function:{name:'bash',arguments:JSON.stringify({command:'printf unchanged'})}}]}:{role:'assistant',content:'Changed approach after repeated evidence.'};
  res.writeHead(200,{'content-type':'text/event-stream'});res.write('data: '+JSON.stringify({id:'test',choices:[{index:0,delta,finish_reason:null}]})+'\n\n');res.write('data: '+JSON.stringify({choices:[{index:0,delta:{},finish_reason:action?'tool_calls':'stop'}],usage:{prompt_tokens:10,completion_tokens:2}})+'\n\n');res.end('data: [DONE]\n\n');
 });
 await new Promise<void>(r=>server.listen(0,'127.0.0.1',()=>r()));const before={modelUrl:config.modelUrl,model:config.model};config.modelUrl=`http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;config.model='qwen36-35b-a3b-awq';
 try{
  const job=runAgent({cwd,state,prompt:'Preserve the scientist requirement and change approach when evidence repeats.',reasoning:'off',maxCalls:0,emit:(kind,data)=>events.push({kind,data})});
  if(endless){await assert.rejects(()=>job,/Unresolved repeated/);assert.equal(events.filter(e=>e.kind==='unresolved_cycle').length,1);assert.equal(events.filter(e=>e.kind==='reasoning_recovery').length,2);assert.equal(requests.length,9);assert.ok(events.filter(e=>e.kind==='model_call').every(e=>e.data.limit===null));return;}
  const result=await job;
  assert.equal(requests.length,4);assert.equal(result.calls,4);assert.equal(result.recoveries,1);assert.equal(result.finalReasoning,'medium');assert.equal(result.engineMode,'legacy');assert.equal(result.recoveryReasoning,'adaptive');assert.equal(result.inputTokens,40);
  assert.equal(requests[3].chat_template_kwargs.enable_thinking,true);assert.equal(requests[3].temperature,0.6);assert.equal(requests[3].reasoning_effort,undefined);assert.ok(JSON.stringify(requests[3]).includes('repeated_tool_state'));assert.ok(JSON.stringify(requests[3]).includes('Preserve the scientist requirement'));
  assert.equal(events.filter(e=>e.kind==='reasoning_recovery').length,1);assert.ok(events.filter(e=>e.kind==='model_call').every(e=>e.data.limit===null));
 }finally{Object.assign(config,before);server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));await rm(root,{recursive:true,force:true});}
});
