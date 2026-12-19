import assert from 'node:assert/strict';
import {mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {config} from '../src/config.ts';
import {execute, type WorkerRequest} from '../src/worker.ts';
import {createStudioServer} from '../studio/server.ts';

test('discussion respects the server call budget and reserves a final answer only when bounded', async t=>{
  const runtime=await mkdtemp(join(tmpdir(),'studio-limits-'));
  const before={...config}, root=join(runtime,'public');
  t.after(async()=>{Object.assign(config,before);await rm(runtime,{recursive:true,force:true});});
  await mkdir(join(root,'lab'),{recursive:true});
  await writeFile(join(root,'lab','info.md'),'The table lists ticket numbers.');
  Object.assign(config,{model:'qwen4-local-test',modelUrl:'http://mock.invalid/v1',publicSources:root,maxCalls:0});
  let ignoreStop=false, runWorker=false;
  const packets:any[]=[], launches:WorkerRequest[]=[];
  t.mock.method(globalThis,'fetch',async (_url:unknown,init:RequestInit)=>{
    const call=packets.push(JSON.parse(String(init.body)));
    const answer=call===18||(packets.at(-1).tool_choice==='none'&&!ignoreStop);
    const message=answer?{content:'The source does not establish a date.'}:
      {tool_calls:[{index:0,id:'lookup-'+call,type:'function',function:{name:'inspect_sources',
        arguments:JSON.stringify({library:'lab',query:'date'+call})}}]};
    const chunk=(delta:unknown,finish_reason:string|null)=>'data: '+JSON.stringify({id:'chatcmpl-test',choices:[{index:0,delta,finish_reason}]})+'\n\n';
    return new Response(chunk({role:'assistant',...message},null)+chunk({},answer?'stop':'tool_calls')+'data: [DONE]\n\n',
      {headers:{'content-type':'text/event-stream'}});
  });
  const {app,store}=await createStudioServer({runtime,launch:async(req,emit,signal)=>{
    launches.push(req);
    return runWorker?execute(req,emit,signal):{calls:1};
  }});
  t.after(()=>app.close());
  const credentials={username:'reader',password:'synthetic test password'};
  store.addUser(credentials.username,credentials.password);
  const auth=await app.inject({method:'POST',url:'/api/auth/login',payload:credentials});
  const headers={cookie:String(auth.headers['set-cookie']).split(';')[0],'x-csrf-token':auth.json().csrf};
  const project=(await app.inject({method:'POST',url:'/api/projects',headers,payload:{name:'Tickets'}})).json();
  const post=async(controllerMode:string,text:string,expected='done')=>{
    const id=store.addSession(project.id).id;
    const result=await app.inject({method:'POST',url:'/api/sessions/'+id+'/messages',headers,
      payload:{text,controllerMode,maxCalls:999}});
    assert.equal(result.statusCode,200,result.body);
    const status=()=>store.db.prepare('select status from jobs where id=?').get(result.json().id)?.status;
    for(let i=0;i<2000&&['queued','running'].includes(String(status()));i++)await delay(5);
    const events=store.events(id,0);
    assert.equal(status(),expected,JSON.stringify(events.at(-1)?.data));
    return {options:launches.at(-1)!.options,messages:store.messages(id),events};
  };

  const question='Is the date of the ticket recorded in the source?';
  runWorker=true;
  const uncapped=await post('auto',question);
  assert.equal(uncapped.options.maxCalls,0);
  assert.equal(packets.length,18);
  assert.equal(uncapped.events.filter(e=>e.kind==='tool_start').length,17);
  assert.equal(uncapped.events.some(e=>e.kind==='discussion_answer_limit'),false);
  assert.equal(uncapped.messages.at(-1)?.text,'The source does not establish a date.');
  packets.length=0;
  runWorker=false;
  config.maxCalls=50;
  assert.equal((await post('discussion',question)).options.maxCalls,50);
  const edit=await post('auto','Create a workflow to count tickets.');
  assert.equal(edit.options.studioDiscussionLimit,undefined);
  assert.equal(edit.options.maxCalls,undefined);

  // The actual worker uses the stricter operator setting. Only the provider is simulated.
  config.maxCalls=3;
  runWorker=true;
  const reply=await post('auto',question);
  assert.equal(packets.length,3);
  assert.equal(packets.at(-1).tool_choice,'none');
  assert.equal(packets.at(-1).chat_template_kwargs.enable_thinking,false);
  assert.match(JSON.stringify(packets.at(-1).messages),/final discussion call/);
  assert.equal(reply.events.filter(e=>e.kind==='discussion_answer_limit').length,1);
  assert.equal(reply.events.filter(e=>e.kind==='tool_start').length,2);
  assert.equal(reply.messages.at(-1)?.text,'The source does not establish a date.');
  assert.equal(reply.events.some(e=>['files_changed','native_launch','workflow_requirements'].includes(e.kind)),false);

  // Even an endpoint that ignores tool_choice cannot keep the worker searching.
  packets.length=0;
  ignoreStop=true;
  const stopped=await post('discussion',question,'error');
  assert.equal(packets.length,3);
  assert.equal(stopped.messages.some(m=>m.role==='assistant'),false);
  assert.match(JSON.stringify(stopped.events.at(-1)?.data),/Read-only discussion reached its limit of 3 model calls/);
});
