import assert from 'node:assert/strict';
import {mkdir,mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {SessionManager} from '@earendil-works/pi-coding-agent';
import {config} from '../src/config.ts';
import {runAgent} from '../src/agent.ts';

test('Pi delivers the answer after a preamble, preserves tool pairs and retires only previous-turn deliberation',async t=>{
 const home=await mkdtemp(join(tmpdir(),'discussion-session-'));
 const cwd=join(home,'project'),state=join(home,'state'),root=join(home,'public');
 const old={modelUrl:config.modelUrl,publicSources:config.publicSources,model:config.model};
 t.after(async()=>{Object.assign(config,old);await rm(home,{recursive:true,force:true});});
 await mkdir(cwd);
 await mkdir(join(root,'lab'),{recursive:true});
 await writeFile(join(root,'lab','info.md'),'Use version X.');
 Object.assign(config,{model:'qwen4-local-test',modelUrl:'http://mock.invalid/v1',publicSources:root});
 const sent:any[]=[],events:any[]=[];
 const marker='synthetic-internal-marker';
 t.mock.method(globalThis,'fetch',async (_url:unknown,init:RequestInit)=>{
  const call=sent.push(JSON.parse(String(init.body)));
  const delta=call===1?{tool_calls:[{index:0,id:'call-info',type:'function',function:{name:'inspect_sources',
    arguments:JSON.stringify({library:'lab',path:'info.md',maxChars:620})}}]}:
   {content:call===2?'Let me read the source.':call===3?'Use version X.':'Your preference is speed.'};
  const chunk=(delta:unknown,finish_reason:string|null)=>'data: '+JSON.stringify({id:'chatcmpl-test',choices:[{index:0,delta,finish_reason}]})+'\n\n';
  return new Response(chunk({role:'assistant',reasoning_content:marker},null)+chunk(delta,null)+chunk({},call===1?'tool_calls':'stop')+'data: [DONE]\n\n',{headers:{'content-type':'text/event-stream'}});
 });
 const run=(history:string[])=>runAgent({cwd,state,controllerMode:'legacy',taskMode:'discussion',engineMode:'durable',
  reasoning:'low',knowledgeMode:'off',discussionHistory:history,prompt:history.at(-1)!,emit:(kind,data)=>events.push({kind,data})});
 const request='My preference is speed. What version should I use?';
 assert.equal((await run([request])).text,'Use version X.');
 assert.equal(sent.length,3);
 assert.ok(JSON.stringify(sent[1].messages).includes(marker));
 assert.ok(sent[2].messages[0].content.includes('stopped before answering'));
 assert.ok(events.some(e=>e.kind==='discussion_draft'&&e.data.finding.code==='ANSWER_PENDING'));
 assert.deepEqual(events.filter(e=>e.kind==='assistant').map(e=>e.data.text),['Use version X.']);
 await run([request,'What is my preference?']);
 assert.equal(sent.length,4);
 const next=sent[3].messages;
 assert.ok(events.some(e=>e.kind==='discussion_history_projection'&&e.data.count===2));
 assert.ok(!JSON.stringify(next).includes(marker));
 assert.ok(next.some((m:any)=>m.role==='tool'&&m.tool_call_id==='call-info'&&m.content.includes('Use version X.')));
 assert.ok(next.some((m:any)=>m.role==='assistant'&&m.tool_calls?.[0]?.id==='call-info'));
 assert.ok(next.some((m:any)=>m.role==='assistant'&&m.content==='Use version X.'));
 assert.ok(next.some((m:any)=>m.role==='user'&&JSON.stringify(m.content).includes(request)));
 const stored=SessionManager.continueRecent(cwd,join(state,'sessions')).getBranch();
 assert.ok(JSON.stringify(stored.filter(m=>m.type==='message')).includes(marker));
});


test('different literal searches with empty results each reach the next Pi request in full',async t=>{
 const home=await mkdtemp(join(tmpdir(),'discussion-search-misses-'));
 const cwd=join(home,'project'),root=join(home,'public');
 const old={modelUrl:config.modelUrl,publicSources:config.publicSources};
 t.after(async()=>{Object.assign(config,old);await rm(home,{recursive:true,force:true});});
 await mkdir(cwd);
 await mkdir(join(root,'lab'),{recursive:true});
 await writeFile(join(root,'lab','info.md'),'One literal.');
 Object.assign(config,{modelUrl:'http://mock.invalid/v1',publicSources:root});
 const sent:any[]=[];
 const queries=['red','green','yellow','blue'];
 t.mock.method(globalThis,'fetch',async (_url:unknown,init:RequestInit)=>{
  const call=sent.push(JSON.parse(String(init.body)));
  const delta=call===1?{tool_calls:queries.map((query,index)=>({index,id:'call-'+index,type:'function',function:{name:'inspect_sources',
    arguments:JSON.stringify({library:'lab',query})}}))}:{content:'The limited searches found nothing.'};
  const chunk=(delta:unknown,finish_reason:string|null)=>'data: '+JSON.stringify({id:'chatcmpl-test',choices:[{index:0,delta,finish_reason}]})+'\n\n';
  return new Response(chunk({role:'assistant',...delta},null)+chunk({},call===1?'tool_calls':'stop')+'data: [DONE]\n\n',{headers:{'content-type':'text/event-stream'}});
 });
 await runAgent({cwd,state:join(home,'state'),controllerMode:'legacy',taskMode:'discussion',engineMode:'durable',
  reasoning:'off',knowledgeMode:'off',prompt:'Look for color names.',emit:()=>{}});
 for(const [index,query] of queries.entries()){
  const m=sent[1].messages.find((m:any)=>m.role==='tool'&&m.tool_call_id==='call-'+index);
  const page=JSON.parse(m.content);
  assert.equal(page.searched.query,query);
  assert.deepEqual(page.matches,[]);
 }
});
