import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';
import {mkdtemp,mkdir,writeFile,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {runAgent} from '../src/agent.ts';
import {config} from '../src/config.ts';

test('agent emission tool provides actual nested values without an expected answer or source edits',{skip:process.env.RUN_NATIVE!=='1',timeout:60000},async()=>{
 const root=await mkdtemp(join(tmpdir(),'izs-agent-observe-')),cwd=join(root,'project'),state=join(root,'state');await mkdir(cwd);
 const source="workflow BUILD { take: samples\n main: records = samples.map { [it.id, it.files] }\n emit: results = records\n}\nworkflow { BUILD(channel.of([id:'A', files:['one','two']])) }\n";
 await writeFile(join(cwd,'main.nf'),source);const requests:any[]=[],events:any[]=[];
 const server=createServer(async(req,res)=>{let body='';for await(const chunk of req)body+=chunk;requests.push(JSON.parse(body));const first=requests.length===1;
  const delta=first?{role:'assistant',tool_calls:[{index:0,id:'observe',type:'function',function:{name:'observe_nextflow',arguments:JSON.stringify({mode:'stub'})}}]}:{role:'assistant',content:'Observed the actual nested record.'};
  res.writeHead(200,{'content-type':'text/event-stream'});res.write('data: '+JSON.stringify({id:'test',choices:[{index:0,delta,finish_reason:null}]})+'\n\n');res.write('data: '+JSON.stringify({choices:[{index:0,delta:{},finish_reason:first?'tool_calls':'stop'}],usage:{prompt_tokens:10,completion_tokens:2}})+'\n\n');res.end('data: [DONE]\n\n');
 });await new Promise<void>(r=>server.listen(0,'127.0.0.1',()=>r()));const before=config.modelUrl;config.modelUrl=`http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
 try{
  await runAgent({cwd,state,prompt:'Inspect actual workflow records.',reasoning:'off',version:'26.04.6',parser:'v1',maxCalls:0,emit:(kind,data)=>events.push({kind,data})});
  assert.equal(requests.length,2);const observation=events.find(e=>e.kind==='observation').data;assert.equal(observation.status,'OBSERVED',JSON.stringify(observation));assert.deepEqual(observation.observations[0].values,[['A',['one','two']]]);assert.equal(observation.expected,undefined);assert.equal(await readFile(join(cwd,'main.nf'),'utf8'),source);
 }finally{config.modelUrl=before;server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));await rm(root,{recursive:true,force:true});}
});
