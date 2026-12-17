import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';
import {mkdtemp,mkdir,writeFile,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {runAgent} from '../src/agent.ts';
import {config} from '../src/config.ts';
import {execute} from '../src/worker.ts';

test('the full engine automatically retrieves typed graph evidence after native tools and checks completion',{
 skip:process.env.RUN_GRAPH!=='1'||process.env.RUN_NATIVE!=='1'||process.env.RUN_PARSER!=='1',timeout:90000,
},async()=>{
 const root=await mkdtemp(join(tmpdir(),'izs-agent-knowledge-')),cwd=join(root,'project'),state=join(root,'state');await mkdir(cwd);
 const source='workflow DELIVER {\n take: records\n main: rows = records.map { n -> ["DS${n}", []] }\n emit: results = rows\n}\nworkflow { DELIVER(channel.fromList(params.records)) }\n';
 await writeFile(join(cwd,'main.nf'),source);await writeFile(join(cwd,'params.json'),JSON.stringify({records:['7']}));
 const requests:any[]=[],events:any[]=[];
 const server=createServer(async(req,res)=>{let body='';for await(const chunk of req)body+=chunk;requests.push(JSON.parse(body));const first=requests.length===1;
  const delta=first?{role:'assistant',tool_calls:[{index:0,id:'observe',type:'function',function:{name:'observe_nextflow',arguments:JSON.stringify({mode:'functional',paramsFile:'params.json'})}}]}:{role:'assistant',content:'Observed the requested output.'};
  res.writeHead(200,{'content-type':'text/event-stream'});res.write('data: '+JSON.stringify({choices:[{index:0,delta,finish_reason:null}]})+'\n\n');res.write('data: '+JSON.stringify({choices:[{index:0,delta:{},finish_reason:first?'tool_calls':'stop'}],usage:{prompt_tokens:10,completion_tokens:2}})+'\n\n');res.end('data: [DONE]\n\n');
 });await new Promise<void>(r=>server.listen(0,'127.0.0.1',()=>r()));const before=config.modelUrl;config.modelUrl=`http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
 try{
  const result=await runAgent({cwd,state,prompt:'Emit results for the supplied records.',knowledgeGraph:true,graphExecution:'functional',graphParamsFile:'params.json',version:'26.04.6',parser:'v1',reasoning:'off',maxCalls:0,emit:(kind,data)=>events.push({kind,data})});
  assert.equal(requests.length,2);assert.equal(result.knowledgeCompletion?.status,'PASS');
  assert.ok(JSON.stringify(requests[1].messages).includes('Automatically retrieved workflow knowledge graph'));assert.ok(JSON.stringify(requests[1].messages).includes('GStringImpl'));
  assert.ok(events.some(e=>e.kind==='knowledge_update'));assert.ok(events.some(e=>e.kind==='knowledge_completion'));
  assert.equal(events.filter(e=>e.kind==='model_http_response'&&e.data.status===200).length,2);assert.ok(!events.some(e=>e.kind==='model_transport_error'));
  assert.ok(requests[0].tools.some((t:any)=>t.function.name==='inspect_workflow_context'));assert.equal(await readFile(join(cwd,'main.nf'),'utf8'),source);
 }finally{config.modelUrl=before;server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));await rm(root,{recursive:true,force:true});}
});

test('the main chat worker defaults to hybrid and supplies native types without building a Graphify graph for a simple flow',{
 skip:process.env.RUN_GRAPH!=='1'||process.env.RUN_NATIVE!=='1'||process.env.RUN_PARSER!=='1',timeout:90000,
},async()=>{
 const root=await mkdtemp(join(tmpdir(),'izs-worker-hybrid-')),cwd=join(root,'project'),state=join(root,'state');await mkdir(cwd);
 const source='workflow DELIVER {\n take: records\n main: rows = records.map { n -> ["DS${n}", []] }\n emit: results = rows\n}\nworkflow { DELIVER(channel.fromList(params.records)) }\n';
 await writeFile(join(cwd,'main.nf'),source);await writeFile(join(cwd,'params.json'),JSON.stringify({records:['7']}));
 const requests:any[]=[],events:any[]=[];
 const server=createServer(async(req,res)=>{let body='';for await(const chunk of req)body+=chunk;requests.push(JSON.parse(body));const first=requests.length===1;
  const delta=first?{role:'assistant',tool_calls:[{index:0,id:'hybrid-observe',type:'function',function:{name:'observe_nextflow',arguments:JSON.stringify({mode:'functional',paramsFile:'params.json'})}}]}:{role:'assistant',content:'Observed the requested paired record.'};
  res.writeHead(200,{'content-type':'text/event-stream'});res.write('data: '+JSON.stringify({choices:[{index:0,delta,finish_reason:null}]})+'\n\n');res.write('data: '+JSON.stringify({choices:[{index:0,delta:{},finish_reason:first?'tool_calls':'stop'}],usage:{prompt_tokens:10,completion_tokens:2}})+'\n\n');res.end('data: [DONE]\n\n');
 });await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));
 const saved={url:config.modelUrl,mode:process.env.IZS_KNOWLEDGE_MODE,legacy:process.env.IZS_KNOWLEDGE_GRAPH};config.modelUrl=`http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;delete process.env.IZS_KNOWLEDGE_MODE;delete process.env.IZS_KNOWLEDGE_GRAPH;
 try{
  const result=await execute({kind:'chat',cwd,state,sessionId:'hybrid-control',prompt:'Emit [record ID, files] as results.',options:{version:'26.04.6',parser:'v1',reasoning:'off',maxCalls:0}},(kind,data)=>events.push({kind,data})) as Awaited<ReturnType<typeof runAgent>>;
  assert.equal(result.knowledgeMode,'hybrid');assert.equal(result.knowledgeCompletion?.status,'PASS');assert.equal(requests.length,2);
  assert.equal(result.engineMode,'legacy');assert.equal(result.recoveryReasoning,'adaptive');
  assert.ok(!events.some(e=>e.kind==='tool_evidence'||e.kind==='evidence_context'),'ordinary chat must not activate the experimental evidence controller');
  const marker='Automatically retrieved workflow knowledge graph.';
  const rendered=requests[1].messages.map((m:any)=>typeof m.content==='string'?m.content:(m.content??[]).filter((c:any)=>c.type==='text').map((c:any)=>c.text).join('\n')).findLast((text:string)=>text.includes(marker));
  assert.ok(rendered,'The restored default must retain the hybrid graph context');
  const frame=JSON.parse(rendered.slice(rendered.indexOf('\n',rendered.lastIndexOf(marker))+1));assert.equal(frame.protocol,'workflow-knowledge-hybrid-v1');assert.equal(frame.retrieval.backend,'structural');assert.ok(JSON.stringify(frame).length<=8000);assert.ok(JSON.stringify(frame).includes('GStringImpl'));
  const graph=JSON.parse(await readFile(join(state,'knowledge/graph.json'),'utf8'));assert.equal(graph.graphify_build_sha256,null);assert.equal(graph.retrieval.backend,'structural');assert.ok(events.some(e=>e.kind==='agent_start'&&e.data.knowledgeMode==='hybrid'));assert.equal(await readFile(join(cwd,'main.nf'),'utf8'),source);
 }finally{config.modelUrl=saved.url;if(saved.mode===undefined)delete process.env.IZS_KNOWLEDGE_MODE;else process.env.IZS_KNOWLEDGE_MODE=saved.mode;if(saved.legacy===undefined)delete process.env.IZS_KNOWLEDGE_GRAPH;else process.env.IZS_KNOWLEDGE_GRAPH=saved.legacy;server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));await rm(root,{recursive:true,force:true});}
});
