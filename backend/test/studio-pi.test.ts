import {strict as assert} from 'node:assert';
import {mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import test from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {createStudioServer} from '../studio/server.ts';
import {execute} from '../src/worker.ts';
import {config} from '../src/config.ts';

const tool=(name:string,args:object)=>({name,args});
const inspect=tool('inspect_sources',{path:'main.nf',reference:false});
const draft="workflow {\n    channel.of('red', 'blue').view()\n}\n";
const turnList=[
  ['My study is Delta. What does the countcards workflow return?', 'discussion',tool('inspect_sources',{reference:true,path:'izs/steps/step_demo__countcards.nf'})],
  ['For a separate workflow could I display two labels, red and blue?', 'discussion'],
  ['Okay, implement it.', 'coding',tool('write_main_workflow',{content:draft})],
  ['What labels does my project use?', 'discussion',inspect],
  ['Change the second label in main.nf to green.', 'coding',tool('edit',{path:'main.nf',oldText:"'blue'",newText:"'green'"})],
  ['Explain the revised workflow without editing it.', 'discussion',inspect],
  ['Please run this workflow.', 'coding',tool('verify_workflow',{})],
  ['What does the previous check establish?', 'discussion'],
  ['Change the first label in main.nf to orange.', 'coding',tool('edit',{path:'main.nf',oldText:"'red'",newText:"'orange'"})],
  ['What are the final labels and the study name?', 'discussion',inspect],
] as const;

test('Studio Auto uses the actual Pi tool registry and shared history on ten successive turns',async t=>{
  // Only the provider stream and Java CLI are fixtures. Exercise the real
  // worker, tool calls, file writes, graph extraction and staged controller.
  const runtime=await mkdtemp(join(tmpdir(),'studio-pi-'));
  const root=join(runtime,'public'), java=join(runtime,'bin/java'), jar=join(runtime,'test.jar');
  const before={...config}, env={JAVA_BIN:process.env.JAVA_BIN,NEXTFLOW_JAR:process.env.NEXTFLOW_JAR,IZS_KEV_URL:process.env.IZS_KEV_URL};
  t.after(async()=>{
    Object.assign(config,before);
    for(const [key,value] of Object.entries(env))if(value===undefined)delete process.env[key];else process.env[key]=value;
    await rm(runtime,{recursive:true,force:true});
  });
  await mkdir(join(root,'izs/steps'),{recursive:true});
  await writeFile(join(root,'izs/steps/step_demo__countcards.nf'),`process BUILD_CARD {
    input:
    path document
    output:
    path 'card.txt', emit: card
    script:
    """
    cat $document > card.txt
    """
}
workflow step_demo__countcards {
    take:
    documents
    main:
    result = BUILD_CARD(documents).card
    emit:
    summary = result
}
`);
  await mkdir(join(runtime,'bin'));
  await writeFile(jar,'mock command');
  await writeFile(java,`#!/bin/sh
case "$*" in
  *-XshowSettings:properties*) echo "java.home = ${runtime}" ;;
  *-jar*version*) echo "N E X T F L O W ~ version 26.04.6" ;;
  -version) echo "openjdk version 25-test" ;;
  *) echo "test command" ;;
esac
`,{mode:0o755});
  process.env.JAVA_BIN=java;process.env.NEXTFLOW_JAR=jar;delete process.env.IZS_KEV_URL;
  Object.assign(config,{model:'qwen4-local-test',modelUrl:'http://mock.invalid/v1',modelKey:'test',
    thinking:true,localWorker:true,nextflow:'26.04.6',parser:'v1',publicSources:root,inferenceProfile:undefined});
  let index=0;
  let packets:any[]=[],events:{kind:string;data:any}[]=[];
  t.mock.method(globalThis,'fetch',async (_url:unknown,init:RequestInit)=>{
    const call=packets.push(JSON.parse(String(init.body)));
    const task=turnList[index][2];
    const invoke=task&&call===1;
    const message=invoke?{tool_calls:[{index:0,id:'interaction-'+index,type:'function',function:{name:task.name,arguments:JSON.stringify(task.args)}}]}:
      {content:'Answer for turn '+(index+1)+'.'};
    const chunk=(delta:unknown,finish_reason:string|null)=>'data: '+JSON.stringify({id:'chatcmpl-test',choices:[{index:0,delta,finish_reason}]})+'\n\n';
    return new Response(chunk({role:'assistant',...message},null)+chunk({},invoke?'tool_calls':'stop')+'data: [DONE]\n\n',{headers:{'content-type':'text/event-stream'}});
  });
  const {app,store}=await createStudioServer({runtime,launch:(req,emit,signal)=>execute(req,(kind,data)=>{
    events.push({kind,data});emit(kind,data);
  },signal)});
  t.after(()=>app.close());
  const credentials={username:'scientist',password:'long-synthetic-password'};
  store.addUser(credentials.username,credentials.password);
  const auth=await app.inject({method:'POST',url:'/api/auth/login',payload:credentials});
  const headers={cookie:String(auth.headers['set-cookie']).split(';')[0],'x-csrf-token':auth.json().csrf};
  const project=(await app.inject({method:'POST',url:'/api/projects',headers,payload:{name:'Delta'}})).json();
  const session=store.addSession(project.id);
  const main=join(runtime,'projects',project.id,'main.nf');
  for(const [text,mode,task] of turnList){
    const previous=await readFile(main,'utf8').catch(()=>undefined);
    packets=[];events=[];
    const post=await app.inject({method:'POST',url:'/api/sessions/'+session.id+'/messages',headers,
      payload:{text,controllerMode:'auto',goal:'stub',...(index===3?{node:{path:'main.nf',line:2}}:{})}});
    assert.equal(post.statusCode,200,post.body);
    const job=post.json();
    assert.equal(job.route,mode,text);
    const status=()=>store.db.prepare('SELECT status FROM jobs WHERE id=?').get(job.id)?.status;
    for(let i=0;i<3000&&['running','queued'].includes(String(status()));i++)await delay(10);
    assert.equal(status(),'done',JSON.stringify(store.events(session.id,0).at(-1)?.data));
    assert.ok(packets.length,'turn '+index);
    const messages=JSON.stringify(packets[0].messages);
    assert.ok(messages.includes(text),text);
    if(index===3)assert.match(messages,/Selected source location: main\.nf:2\./);
    if(index)assert.ok(messages.includes('Answer for turn '+index+'.'),'prior reply missing: '+text);
    const names=(packet:any)=>packet.tools.map((v:any)=>v.function.name).sort();
    if(mode==='discussion'){
      for(const packet of packets)assert.deepEqual(names(packet),['inspect_sources','read_tool_evidence']);
      assert.match(messages,/Current read-only evidence/);
      assert.match(messages,/Delta/);
      assert.equal(await readFile(main,'utf8').catch(()=>undefined),previous);
      assert.ok(!events.some(e=>['native_launch','workflow_requirements','workflow_verification'].includes(e.kind)));
      if(index===0){
        assert.ok(events.some(e=>e.kind==='discussion_grounding'&&e.data.referenceGraph.transmitted));
        assert.match(JSON.stringify(packets.at(-1).messages[0]),/BUILD_CARD/);
      }
    }else{
      if(index===2){
        assert.deepEqual(names(packets[0]),['write_main_workflow']);
        assert.deepEqual(packets[0].tool_choice,{type:'function',function:{name:'write_main_workflow'}});
        assert.equal(packets[0].parallel_tool_calls,false);
        assert.deepEqual(events.filter(e=>e.kind==='first_entry_contract').map(e=>e.data.phase),['REQUESTED','SAVED']);
        assert.equal(await readFile(main,'utf8'),draft);
      }
      for(const packet of packets.slice(index===2?1:0)){
        assert.deepEqual(names(packet),['bash','copy_reference','edit','read','read_tool_evidence','record_requirements','verify_workflow','workflow_context','write']);
        assert.notEqual(packet.tool_choice?.function?.name,'write_main_workflow');
      }
      assert.ok(!messages.includes('Current read-only evidence'));
      assert.ok(events.some(e=>e.kind==='agent_start'&&e.data.knowledgeMode==='hybrid'));
      assert.ok(events.some(e=>e.kind==='workflow_verification'));
    }
    if(task){
      const ended=events.find(e=>e.kind==='tool_end'&&e.data.name===task.name);
      assert.equal(ended?.data.isError,false,JSON.stringify(ended?.data.result?.content));
      const receipt=packets[1]?.messages.find((m:any)=>m.role==='tool'&&m.tool_call_id==='interaction-'+index);
      assert.ok(receipt?.content,'missing paired tool result at turn '+(index+1));
      if(index===9)assert.match(receipt.content,/orange.*green/);
    }
    index++;
  }
  assert.equal(await readFile(main,'utf8'),draft.replace('red','orange').replace('blue','green'));
  const ledger=JSON.parse(await readFile(join(runtime,'agent-state',session.id,'workflow/intent.json'),'utf8'));
  assert.deepEqual(ledger.requests.map((r:{text:string})=>r.text),turnList.filter(row=>row[1]==='coding').map(row=>row[0]));
  assert.equal(store.messages(session.id).filter(m=>m.role==='user').length,10);
});
