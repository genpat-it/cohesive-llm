import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';
import {mkdtemp,mkdir,readdir,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {runAgent} from '../src/agent.ts';
import {config} from '../src/config.ts';
import {ModelAvailabilityError} from '../src/model-availability.ts';

for(const variant of ['dropped_socket','http_400'])test(`provider ${variant} records its failure layer without retries or request contents`,async()=>{
 const root=await mkdtemp(join(tmpdir(),'izs-transport-')),cwd=join(root,'project'),state=join(root,'state');await mkdir(cwd);
 let requests=0;const events:any[]=[];
 const server=createServer(async(req,res)=>{for await(const chunk of req){}requests++;if(variant==='dropped_socket')req.socket.destroy();else{res.writeHead(400,{'content-type':'application/json'});res.end(JSON.stringify({error:{message:'Controlled client rejection',type:'BadRequestError'}}));}});
 await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));const before=config.modelUrl;config.modelUrl=`http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
 try{
  await assert.rejects(runAgent({cwd,state,prompt:'Private fixture text must not appear in transport diagnostics.',reasoning:'off',recoverLoops:false,maxCalls:0,emit:(kind,data)=>events.push({kind,data})}),variant==='dropped_socket'?{name:'ModelAvailabilityError'}:/Controlled client rejection/i);
  assert.equal(requests,1);const error=events.find(e=>e.kind==='model_transport_error');
  if(variant==='dropped_socket'){assert.ok(error);assert.ok(error.data.errorCodes.includes('UND_ERR_SOCKET'));assert.ok(!JSON.stringify(error.data).includes('Private fixture text'));assert.ok(!events.some(e=>e.kind==='model_http_response'));}
  else{assert.ok(!error);assert.equal(events.find(e=>e.kind==='model_http_response').data.status,400);}
  assert.equal(events.find(e=>e.kind==='usage').data.calls,1);
 }finally{config.modelUrl=before;server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));await rm(root,{recursive:true,force:true});}
});

const interruptedStreams=[
 {variant:'http_503',phase:'inference',code:'MODEL_HTTP_ERROR',retryable:true},
 {variant:'body_closed',phase:'stream',code:'STREAM_TERMINATED',retryable:true},
 {variant:'partial_tool_eof',phase:'stream',code:'STREAM_INCOMPLETE',retryable:true},
 {variant:'complete_args_eof',phase:'stream',code:'STREAM_INCOMPLETE',retryable:true},
 {variant:'sse_error',phase:'stream',code:'STREAM_RESPONSE_ERROR',retryable:false},
 {variant:'sse_error_after_tool_finish',phase:'stream',code:'STREAM_RESPONSE_ERROR',retryable:false},
 {variant:'network_error',phase:'stream',code:'STREAM_NETWORK_ERROR',retryable:true},
 {variant:'abort',phase:'stream',code:'STREAM_PROVIDER_ABORT',retryable:true},
 {variant:'content_filter'},
] as const;
for(const expected of interruptedStreams)test(`staged ${expected.variant} stops before tool execution, completion or repair`,async()=>{
 const {variant}=expected;
 const root=await mkdtemp(join(tmpdir(),'izs-staged-transport-')),cwd=join(root,'project'),state=join(root,'state');await mkdir(cwd);
 // Completion against this draft would launch native verification.
 await writeFile(join(cwd,'main.nf'),'workflow {}\n');
 let requests=0;const events:any[]=[];
 const server=createServer(async(req,res)=>{
  for await(const chunk of req){}requests++;
  if(variant==='http_503'){
   res.writeHead(503,{'content-type':'application/json'});res.end(JSON.stringify({error:{message:'Service temporarily unavailable'}}));return;
  }
  res.writeHead(200,{'content-type':'text/event-stream'});res.flushHeaders();
  const frame=(value:unknown)=>res.write('data: '+JSON.stringify(value)+'\n\n');
  frame({id:'partial',choices:[{index:0,delta:{role:'assistant',content:'Partial answer'},finish_reason:null}]});
  frame({id:'partial',choices:[{index:0,delta:{role:'assistant',tool_calls:[{index:0,id:'call_partial',type:'function',function:{name:'write',arguments:variant==='partial_tool_eof'?'{"path":"partial.txt",':JSON.stringify({path:'partial.txt',content:'Candidate scratch text'})}}]},finish_reason:null}]});
  if(variant==='body_closed'){setTimeout(()=>res.destroy(),40);return;}
  if(variant==='complete_args_eof'||variant==='partial_tool_eof'){res.end();return;}
  if(variant==='sse_error'||variant==='sse_error_after_tool_finish'){
   if(variant==='sse_error_after_tool_finish')frame({choices:[{index:0,delta:{},finish_reason:'tool_calls'}]});
   frame({error:{message:'Controlled streaming server rejection',type:'InternalServerError',code:500}});
  }else frame({choices:[{index:0,delta:{},finish_reason:variant}]});
  res.end('data: [DONE]\n\n');
 });
 await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));const before=config.modelUrl;config.modelUrl=`http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
 try{
  await assert.rejects(runAgent({cwd,state,prompt:'Complete the workflow.',controllerMode:'staged',reasoning:'medium',maxCalls:0,emit:(kind,data)=>events.push({kind,data})}),(error:unknown)=>{
   if(variant==='content_filter'){assert.match(String(error),/finish_reason: content_filter/);return true;}
   assert.ok(error instanceof ModelAvailabilityError);
   assert.equal(error.issue.phase,expected.phase);assert.equal(error.issue.code,expected.code);
   assert.equal(error.issue.retryable,expected.retryable);return true;
  });
  assert.equal(requests,1);assert.equal(events.filter(e=>e.kind==='model_availability_issue').length,variant==='content_filter'?0:1);
  assert.equal(events.find(e=>e.kind==='model_http_response').data.status,variant==='http_503'?503:200);
  assert.ok(!events.some(e=>['assistant','tool_start','native_launch','reasoning_recovery','controller_outcome'].includes(e.kind)));
  assert.deepEqual(await readdir(cwd),['main.nf']);
  assert.equal(events.find(e=>e.kind==='model_response').data.providerUsageReported,false);
  assert.equal(events.find(e=>e.kind==='usage').data.calls,1);
 }finally{config.modelUrl=before;server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));await rm(root,{recursive:true,force:true});}
});

test('a stream with a terminal stop can close without a [DONE] sentinel',async()=>{
 const root=await mkdtemp(join(tmpdir(),'izs-finished-stream-')),cwd=join(root,'project'),state=join(root,'state');await mkdir(cwd);
 let requests=0;const events:any[]=[];
 const server=createServer(async(req,res)=>{
  for await(const chunk of req){}requests++;
  res.writeHead(200,{'content-type':'text/event-stream'});
  res.end('data: '+JSON.stringify({id:'complete',choices:[{index:0,delta:{role:'assistant',content:'A complete answer.'},finish_reason:'stop'}]})+'\n\n');
 });
 await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));const before=config.modelUrl;config.modelUrl=`http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
 try{
  const result=await runAgent({cwd,state,prompt:'Explain this synthetic example.',taskMode:'discussion',reasoning:'off',emit:(kind,data)=>events.push({kind,data})});
  assert.equal(result.text,'A complete answer.');assert.equal(result.calls,1);assert.equal(requests,1);
  assert.equal(result.controllerStatus,'completed');assert.ok(!events.some(e=>e.kind==='model_availability_issue'));
 }finally{config.modelUrl=before;server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));await rm(root,{recursive:true,force:true});}
});
