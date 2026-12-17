import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdir,mkdtemp,readdir,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {runAgent} from '../src/agent.ts';
import {config} from '../src/config.ts';

test('hybrid discussion sends public workflow relationships through Pi without exposing execution tools',async t=>{
 const home=await mkdtemp(join(tmpdir(),'discussion-graph-wire-'));
 const cwd=join(home,'project'),root=join(home,'public'),path='catalog/steps/step_example.nf';
 const before={modelUrl:config.modelUrl,publicSources:config.publicSources};
 t.after(async()=>{Object.assign(config,before);await rm(home,{recursive:true,force:true});});
 await mkdir(join(root,'catalog/steps'),{recursive:true});
 await mkdir(cwd);
 const source=`process BUILD_CARD {
    input:
    path document
    output:
    path 'card.txt', emit: card
    script:
    """
    cat $document > card.txt
    """
}

workflow step_example {
    take:
    documents
    main:
    result = BUILD_CARD(documents).card
    emit:
    summary = result
}
`;
 const prompt='Explain the input and result of step_example in '+path+'. Discussion only.';
 await writeFile(join(root,path),source);
 await writeFile(join(cwd,'public-inputs.json'),JSON.stringify({request:prompt,public_context:{catalog_record:{
  source_file:path,source_sha256:createHash('sha256').update(source).digest('hex'),
 }}}));
 // A similarly named project entry must not supply facts about the reference.
 await writeFile(join(cwd,'main.nf'),'workflow PROJECT_ONLY { }\n');
 const requests:any[]=[],events:string[]=[];
 Object.assign(config,{modelUrl:'http://mock.invalid/v1',publicSources:root});
 t.mock.method(globalThis,'fetch',async (_url:unknown,init:RequestInit)=>{
  const first=requests.push(JSON.parse(String(init.body)))===1;
  const delta=first?{role:'assistant',tool_calls:[{index:0,id:'public-step',type:'function',function:{
   name:'inspect_sources',arguments:JSON.stringify({reference:true,path}),
  }}]}:{role:'assistant',content:'The workflow takes documents and exposes the card as summary.'};
  const chunk=(part:unknown,reason:string|null)=>'data: '+JSON.stringify({id:'chatcmpl-mock',choices:[{index:0,delta:part,finish_reason:reason}]})+'\n\n';
  return new Response(chunk(delta,null)+chunk({},first?'tool_calls':'stop')+'data: [DONE]\n\n',
   {headers:{'content-type':'text/event-stream'}});
 });
 const result=await runAgent({cwd,state:join(home,'state'),controllerMode:'legacy',taskMode:'discussion',
  engineMode:'durable',knowledgeMode:'hybrid',reasoning:'off',prompt,emit:kind=>events.push(kind)});
 assert.equal(result.controllerStatus,'completed');
 assert.equal(requests.length,2);
 for(const request of requests){
  assert.deepEqual(request.tools.map((t:any)=>t.function.name).sort(),['inspect_sources','read_tool_evidence']);
 }
 const next=requests[1].messages;
 const page=next.find((m:any)=>m.role==='tool'&&m.tool_call_id==='public-step');
 assert.ok(page);
 assert.match(page.content,/BUILD_CARD/);
 const system=next.find((m:any)=>m.role==='system'||m.role==='developer');
 const frame=JSON.parse(system.content.split('Current read-only evidence (JSON):\n')[1].split('\n')[0]);
 const graph=frame.referenceGraph;
 assert.ok(graph,'the serialized system message must carry graph evidence separately from raw source text');
 assert.match(graph.status,/^(INDEXED|PARTIAL)$/);
 const facts=JSON.stringify(graph);
 assert.match(facts,/step_example/);
 assert.match(facts,/BUILD_CARD/);
 assert.match(facts,/step_example\.nf/);
 assert.doesNotMatch(facts,/PROJECT_ONLY/);
 assert.ok(!events.some(kind=>['native_launch','validation','observation'].includes(kind)));
 assert.deepEqual((await readdir(cwd)).sort(),['main.nf','public-inputs.json']);
});
