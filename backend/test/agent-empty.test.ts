import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {runAgent} from '../src/agent.ts';
import {config} from '../src/config.ts';

test('a thinking-only empty stop cannot recycle earlier progress as a successful answer',async()=>{
 const root=await mkdtemp(join(tmpdir(),'izs-empty-stop-')),cwd=join(root,'project'),state=join(root,'state');await mkdir(cwd);await writeFile(join(cwd,'public.txt'),'public fixture');
 let calls=0;const events:any[]=[];
 const server=createServer(async(req,res)=>{
  for await(const chunk of req){}calls++;res.writeHead(200,{'content-type':'text/event-stream'});
  const delta=calls===1?{role:'assistant',content:'Inspecting the input.',tool_calls:[{index:0,id:'fixture-read',type:'function',function:{name:'read',arguments:JSON.stringify({path:'public.txt'})}}]}:{role:'assistant',reasoning:'Controlled private reasoning fixture'};
  res.write('data: '+JSON.stringify({id:'test',choices:[{index:0,delta,finish_reason:null}]})+'\n\n');
  res.write('data: '+JSON.stringify({choices:[{index:0,delta:{},finish_reason:calls===1?'tool_calls':'stop'}],usage:{prompt_tokens:10,completion_tokens:5}})+'\n\n');res.end('data: [DONE]\n\n');
 });
 await new Promise<void>(r=>server.listen(0,'127.0.0.1',()=>r()));const before=config.modelUrl;config.modelUrl=`http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
 try{await assert.rejects(()=>runAgent({cwd,state,prompt:'Read public.txt and answer.',maxCalls:0,recoverLoops:false,emit:(kind,data)=>events.push({kind,data})}),/stopped without an answer or tool call/);assert.equal(calls,2);assert.ok(events.some(e=>e.kind==='model_error'&&e.data.kind==='empty_final'));assert.equal(events.find(e=>e.kind==='usage').data.calls,2);}
 finally{config.modelUrl=before;server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));await rm(root,{recursive:true,force:true});}
});
