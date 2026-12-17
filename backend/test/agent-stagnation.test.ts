import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {runAgent} from '../src/agent.ts';
import {config} from '../src/config.ts';

test('repeated native API failures reopen with official guidance while calls remain uncapped',{skip:process.env.RUN_NATIVE!=='1',timeout:60000},async()=>{
 const root=await mkdtemp(join(tmpdir(),'izs-stagnation-')),cwd=join(root,'project'),state=join(root,'state');await mkdir(cwd);await writeFile(join(cwd,'main.nf'),"workflow { channel.of(1).get() }\n");
 const requests:any[]=[],events:any[]=[];
 const server=createServer(async(req,res)=>{
  let body='';for await(const chunk of req)body+=chunk;requests.push(JSON.parse(body));const call=requests.length;
  const delta=call<=3?{role:'assistant',tool_calls:[{index:0,id:'validate-'+call,type:'function',function:{name:'validate_nextflow',arguments:JSON.stringify({mode:'preview'})}}]}:{role:'assistant',content:'Received the documented diagnostic redirect.'};
  res.writeHead(200,{'content-type':'text/event-stream'});res.write('data: '+JSON.stringify({id:'test',choices:[{index:0,delta,finish_reason:null}]})+'\n\n');res.write('data: '+JSON.stringify({choices:[{index:0,delta:{},finish_reason:call<=3?'tool_calls':'stop'}],usage:{prompt_tokens:10,completion_tokens:2}})+'\n\n');res.end('data: [DONE]\n\n');
 });
 await new Promise<void>(r=>server.listen(0,'127.0.0.1',()=>r()));const before=config.modelUrl;config.modelUrl=`http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
 try{
  const result=await runAgent({cwd,state,prompt:'Preserve all sample identities. Diagnose the saved workflow.',engineMode:'legacy',version:'26.10.5',parser:'v2',reasoning:'medium',maxCalls:0,emit:(kind,data)=>events.push({kind,data})});
  assert.equal(requests.length,4);assert.equal(result.calls,4);assert.equal(result.recoveries,1);assert.equal(requests[3].chat_template_kwargs.enable_thinking,false);
  assert.ok(JSON.stringify(requests[3]).includes('diagnostic_stagnation'));assert.ok(JSON.stringify(requests[3]).includes('Preserve all sample identities.'));assert.ok(JSON.stringify(requests[3]).includes('collect'));
  assert.equal(events.filter(e=>e.kind==='repair_redirect').length,1);assert.ok(events.filter(e=>e.kind==='model_call').every(e=>e.data.limit===null));
 }finally{config.modelUrl=before;server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));await rm(root,{recursive:true,force:true});}
});
