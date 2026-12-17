import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';
import {mkdtemp,mkdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {runAgent} from '../src/agent.ts';
import {config} from '../src/config.ts';
import {SessionManager} from '@earendil-works/pi-coding-agent';
for(const model of ['qwen36-test','qwen4-test'])for(const withHistory of [false,true])test(model+' agent continues uncapped responses and accounts for '+(withHistory?'compaction plus coding':'coding requests'),{timeout:15000},async t=>{
 const previousModel=config.model;config.model=model;t.after(()=>{config.model=previousModel;});
 const root=await mkdtemp(join(tmpdir(),'izs-agent-continuation-')),cwd=join(root,'project'),state=join(root,'state');await mkdir(cwd);
 if(withHistory){
  const manager=SessionManager.create(cwd,join(state,'sessions'));
  for(let i=0;i<2;i++){
   manager.appendMessage({role:'user',content:'Public history fixture '.repeat(6000),timestamp:Date.now()});
   manager.appendMessage({role:'assistant',content:[{type:'text',text:'Recorded public context'}],api:'openai-completions',provider:'izs-local',model:config.model,stopReason:'stop',timestamp:Date.now(),usage:{input:10,output:2,cacheRead:0,cacheWrite:0,totalTokens:12,cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}}});
  }
 }
 const requests:any[]=[],events:any[]=[];
 let codingCalls=0;
 const server=createServer(async(req,res)=>{
  let body='';for await(const chunk of req)body+=chunk;const payload=JSON.parse(body);requests.push(payload);
  const summary=!payload.tools?.length,limited=!summary&&++codingCalls===1;
  res.writeHead(200,{'Content-Type':'text/event-stream'});
  res.write('data: '+JSON.stringify({id:'test',object:'chat.completion.chunk',choices:[{index:0,delta:{role:'assistant',content:summary?'Saved public context':limited?'Partial response':'Completed response'},finish_reason:null}]})+'\n\n');
  res.write('data: '+JSON.stringify({choices:[{index:0,delta:{},finish_reason:limited?'length':'stop'}],usage:{prompt_tokens:10,completion_tokens:2}})+'\n\n');res.end('data: [DONE]\n\n');
 });
 await new Promise<void>(r=>server.listen(0,'127.0.0.1',()=>r()));
 const before={modelUrl:config.modelUrl,outputTokens:config.outputTokens};
 config.modelUrl=`http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;config.outputTokens=16;
 try{
  const result=await runAgent({cwd,state,prompt:'Controlled provider continuation check',maxCalls:0,emit:(kind,data)=>events.push({kind,data})});
  assert.match(result.text,/Completed response/);assert.ok(requests.length>=2);assert.equal(result.calls,requests.length);
  assert.equal(requests[0].max_completion_tokens??requests[0].max_tokens,16);
  // With a long history Pi can compact and continue inside the initial prompt;
  // the short-session condition exercises our explicit response-space recovery.
  if(!withHistory){assert.ok(requests.slice(1).some(r=>(r.max_completion_tokens??r.max_tokens)>16));assert.ok(events.some(e=>e.kind==='response_budget'));}
  assert.ok(events.filter(e=>e.kind==='model_call').every(e=>e.data.limit===null));
  const responses=events.filter(e=>e.kind==='model_response');assert.equal(responses.length,requests.length);
  if(withHistory)assert.ok(responses.some(e=>e.data.purpose==='summary'),'Internal compaction requests must be included');
  assert.ok(requests.filter(r=>!r.tools?.length).every(r=>r.chat_template_kwargs.enable_thinking===false&&r.reasoning_effort===(model==='qwen4-test'?'none':undefined)),'Checkpoint summaries must not start another reasoning loop');
  assert.ok(responses.some(e=>e.data.purpose==='agent'),'Coding requests must not be mislabeled as summaries');
  assert.equal(result.inputTokens,requests.length*10);assert.equal(result.outputTokens,requests.length*2);
  assert.equal(events.find(e=>e.kind==='usage').data.inputTokens,result.inputTokens);
  assert.ok(responses.every(e=>!('content' in e.data)&&!('thinking' in e.data)),'Usage tracing must not expose response or reasoning content');
 }finally{Object.assign(config,before);server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));await rm(root,{recursive:true,force:true});}
});
