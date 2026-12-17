import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';
import {mkdtemp,mkdir,writeFile,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {launchWorker} from '../src/runner.ts';
import {config} from '../src/config.ts';

for(const unavailable of [false,true])test(unavailable?'sandboxed observation setup blocker retains native PASS and finishes without another model call':'actual staged Pi verify_workflow observes native channels inside the macOS coding-worker sandbox',{
 skip:process.env.RUN_NATIVE!=='1'||process.env.RUN_PARSER!=='1'||process.env.RUN_LOCAL_SANDBOX!=='1'||process.platform!=='darwin',timeout:90000,
},async()=>{
 const root=await mkdtemp(join(tmpdir(),'izs-staged-observe-worker-')),cwd=join(root,'project'),state=join(root,'state');await mkdir(cwd);
 const source="workflow PUBLIC {\n main:\n reads = channel.of(['sample-B', ['mate1', 'mate2']])\n emit:\n pairs = reads\n}\nworkflow { PUBLIC() }\n";await writeFile(join(cwd,'main.nf'),source);
 if(unavailable){await mkdir(join(state,'workflow'),{recursive:true});await writeFile(join(state,'workflow','observations'),'intentionally unavailable observation directory');}
 let calls=0;const packets:any[]=[],events:any[]=[];
 const server=createServer(async(req,res)=>{let raw='';for await(const chunk of req)raw+=chunk;packets.push(JSON.parse(raw));calls++;
  const delta=calls===1?{role:'assistant',tool_calls:[{index:0,id:'observe-public',type:'function',function:{name:'verify_workflow',arguments:'{"channelObservation":true}'}}]}:{role:'assistant',content:'Native channels observed; scientific obligations remain scoped.'};
  res.writeHead(200,{'content-type':'text/event-stream'});res.write('data: '+JSON.stringify({choices:[{index:0,delta,finish_reason:null}]})+'\n\n');res.end('data: '+JSON.stringify({choices:[{index:0,delta:{},finish_reason:calls===1?'tool_calls':'stop'}],usage:{prompt_tokens:100,completion_tokens:2}})+'\n\ndata: [DONE]\n\n');
 });await new Promise<void>(done=>server.listen(0,'127.0.0.1',done));
 const old={...process.env},local=config.localWorker;config.localWorker=true;
 Object.assign(process.env,{LLM_BASE_URL:`http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,LLM_MODEL:'qwen-mocked',IZS_LOCAL_WORKER:'1',JOB_TIMEOUT_MS:'0'});
 try{
  const result=await launchWorker({kind:'chat',cwd,state,sessionId:'owned-observation',prompt:'Preserve sample-B and its paired mates; inspect actual named pairs.',options:{controllerMode:'staged',knowledgeMode:'off',reasoning:'medium',version:'26.04.6',parser:'v1',graphExecution:'functional',maxCalls:0}},(kind,data)=>events.push({kind,data}),AbortSignal.timeout(80000));
  assert.equal(result.controllerStatus,unavailable?'blocked':'completed');assert.equal(calls,unavailable?1:2);assert.equal(await readFile(join(cwd,'main.nf'),'utf8'),source);
  const check=events.find(row=>row.kind==='workflow_verification'&&row.data.observation);assert.ok(check);assert.equal(check.data.executionStatus,'PASS');assert.equal(check.data.observation.status,unavailable?'BLOCKED':'OBSERVED');if(!unavailable)assert.ok(check.data.observation.directory.startsWith(join(state,'workflow','observations')));assert.equal(check.data.blockingIssue?.category,unavailable?'infrastructure':undefined);
  if(!unavailable)assert.ok(JSON.stringify(check.data.observation.observations).includes('sample-B'));assert.equal(events.filter(row=>row.kind==='native_launch').length,unavailable?1:2,'one untouched run plus one separately instrumented run; completion reuses native receipt');
  if(!unavailable)assert.equal(packets[1].messages.filter((message:any)=>message.role==='tool'&&message.tool_call_id==='observe-public').length,1);
 }finally{config.localWorker=local;for(const key of Object.keys(process.env))if(!(key in old))delete process.env[key];Object.assign(process.env,old);server.closeAllConnections();await new Promise<void>(done=>server.close(()=>done()));await rm(root,{recursive:true,force:true});}
});
