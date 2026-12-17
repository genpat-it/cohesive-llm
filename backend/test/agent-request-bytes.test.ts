import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdir,mkdtemp,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {runAgent} from '../src/agent.ts';
import {config} from '../src/config.ts';

test('records only the length and digest of the UTF-8 body supplied to fetch', async t=>{
 const root=await mkdtemp(join(tmpdir(),'izs-wire-metadata-')), cwd=join(root,'project');
 await mkdir(cwd);
 const expected:{call:number;bodyUtf8Bytes:number;bodySha256:string}[]=[];
 const recorded:unknown[]=[];
 const events:any[]=[];
 t.mock.method(globalThis,'fetch',async (_url:unknown,init:RequestInit)=>{
  assert.equal(typeof init.body,'string');
  const body=init.body as string;
  assert.ok(body.includes('caffè 🧬'));
  const bytes=new TextEncoder().encode(body);
  assert.ok(bytes.length>body.length);
  expected.push({call:expected.length+1,bodyUtf8Bytes:bytes.length,bodySha256:createHash('sha256').update(bytes).digest('hex')});
  const chunk=(delta:unknown,finish_reason:string|null)=>'data: '+JSON.stringify({id:'chatcmpl-mock',choices:[{index:0,delta,finish_reason}]})+'\n\n';
  const usage='data: '+JSON.stringify({choices:[],usage:{prompt_tokens:11,completion_tokens:2}})+'\n\n';
  return new Response(chunk({role:'assistant',content:'Done.'},null)+chunk({},'stop')+usage+'data: [DONE]\n\n',{headers:{'content-type':'text/event-stream','x-request-id':'mock-request-1','set-cookie':'session=mock-secret'}});
 });
 const url=config.modelUrl;
 config.modelUrl='http://mock.invalid/v1';
 try{
  await runAgent({cwd,state:join(root,'state'),prompt:'Describe caffè 🧬.',taskMode:'discussion',knowledgeMode:'off',emit:(kind,data)=>{
   if(kind==='model_http_request')recorded.push(data);
   if(kind==='model_http_response'||kind==='model_response')events.push({kind,data});
  }});
  assert.equal(expected.length,1);
  assert.deepEqual(recorded,expected);
  const headers=events.find(event=>event.kind==='model_http_response').data;
  const response=events.find(event=>event.kind==='model_response').data;
  assert.equal(headers.call,response.call);
  assert.equal(headers.providerRequestId,'mock-request-1');
  assert.equal(response.providerResponseId,'chatcmpl-mock');
  assert.equal(response.providerUsageReported,true);
  assert.equal(response.inputTokens,11);
  assert.equal(response.outputTokens,2);
  assert.ok(headers.elapsedToHeadersMs>=0&&headers.elapsedToHeadersMs<=response.firstOutputEventMs);
  assert.ok(!JSON.stringify(events).includes('mock-secret'));
 }finally{config.modelUrl=url;}
});

for (const {fixed,stalled} of [{fixed:false,stalled:false},{fixed:true,stalled:false},{fixed:true,stalled:true}]) test(
 'ordinary response allowance after a length stop, fixed='+fixed+', repeated='+stalled, async t=>{
 const root=await mkdtemp(join(tmpdir(),'izs-wire-allowance-')), cwd=join(root,'project');
 await mkdir(cwd);
 const requests:any[]=[], events:any[]=[];
 t.mock.method(globalThis,'fetch',async (_url:unknown,init:RequestInit)=>{
  const body=JSON.parse(String(init.body));
  const coding=!!body.tools?.length;
  requests.push({coding,allowance:body.max_completion_tokens??body.max_tokens,effort:body.reasoning_effort});
  const index=requests.filter(r=>r.coding).length;
  const delta=coding&&index===2&&!stalled
   ? {role:'assistant',tool_calls:[{index:0,id:'probe-public',type:'function',function:{name:'read',arguments:JSON.stringify({path:'note.txt'})}}]}
   : {role:'assistant',content:coding?(index===1?'Partial response':'Finished.'):'Saved public checkpoint.'};
  const reason=!coding?'stop':index===1||stalled?'length':index===2?'tool_calls':'stop';
  const chunk=(delta:unknown,finish_reason:string|null)=>'data: '+JSON.stringify({choices:[{index:0,delta,finish_reason}]})+'\n\n';
  return new Response(chunk(delta,null)+chunk({},reason)+'data: [DONE]\n\n',{headers:{'content-type':'text/event-stream'}});
 });
 await writeFile(join(cwd,'note.txt'),'Synthetic scope.');
 const before={modelUrl:config.modelUrl,model:config.model,outputTokens:config.outputTokens};
 Object.assign(config,{modelUrl:'http://mock.invalid/v1',model:'qwen3.8-27b',outputTokens:16384});
 try{
  const execution=runAgent({cwd,state:join(root,'state'),controllerMode:'staged',engineMode:'durable',knowledgeMode:'off',reasoning:'medium',
   version:'26.04.6',parser:'v1',prompt:'Inspect note.txt and report its contents.',fixedResponseAllowance:fixed,maxCalls:0,
   emit:(kind,data)=>events.push({kind,data})});
  if(stalled)await assert.rejects(execution,/Unresolved repeated source\/evidence recovery state/);
  else await execution;
  const coding=requests.filter(r=>r.coding);
  assert.deepEqual(coding.map(r=>r.allowance),stalled?[16384,16384]:fixed?[16384,16384,16384]:[16384,32768,32768]);
  assert.ok(coding.every(r=>r.effort==='medium'));
  assert.ok(events.filter(e=>e.kind==='model_call').every(e=>e.data.limit===null));
  assert.equal(events.filter(e=>e.kind==='reasoning_recovery'&&e.data.cause==='output_limit').length,fixed?1:0);
  assert.equal(events.some(e=>e.kind==='response_budget'),!fixed);
 }finally{Object.assign(config,before);}
});
