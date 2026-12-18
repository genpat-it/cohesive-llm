import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtemp, mkdir, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {routeStudioTurn} from '../studio/intent.ts';
import {createStudioServer} from '../studio/server.ts';
import {localIntentModel} from '../studio/semantic-router.ts';
import {config} from '../src/config.ts';
import type {WorkerRequest} from '../src/worker.ts';

const earlier = 'We have a few files, create a workflow to summarize them.';
const question = 'Can it use IZS steps instead?';
const create = 'so create it using izs';

test('An unavailable or uncertain classifier keeps ambiguous commands read-only',async()=>{
  for(const score of [null, 0.1, 0.57]) {
    const route = await routeStudioTurn(create,[earlier,question],async () => score,['izs']);
    assert.equal(route.mode,'discussion');
  }
  const offline = localIntentModel('off');
  assert.equal(offline.enabled,false);
  assert.equal(await offline.score(create),null);
  assert.equal((await routeStudioTurn('Build a workflow',[],offline.score)).mode,'coding');
  assert.equal((await routeStudioTurn('Okay, create it',[earlier],offline.score)).entry,'create');
});

test('Even a confident classifier may not override read-only instructions or quotes',async()=>{
  for(const text of [
    question, 'can it use izs steps instad?', 'Only explain what the changes would be. No edits.',
    'Build it after I approve.', 'Could we create it using the library?',
    'Build the report workflow later. For today I only need a quick outline.',
    'What if I create the workflow?', 'My question is “so create it using izs”',
    'So create it using IZS, but leave the project unchanged.',
    'Suppose we build the workflow. Would it work?',
    'Tell me whether, create a workflow. I am asking a question.',
    'Use these files, create a workflow. But do not make changes and tell me why.',
    'I have a table, create a workflow. Discuss first and tell me your plan.',
    'Create a workflow. Wait for my confirmation.',
  ]) {
    const result = await routeStudioTurn(text,[earlier],async () => assert.fail(text),['izs']);
    assert.equal(result.mode,'discussion',text);
  }
  assert.equal((await routeStudioTurn('ok create it',[],async () => 1)).mode,'discussion');
});

test('A local semantic decision receives only the current normalized text',async()=>{
  const scored:string[]=[];
  const result = await routeStudioTurn(create,[earlier,question],async text => {scored.push(text);return 1;},['izs']);
  assert.deepEqual(scored,['so create it using the shared library']);
  assert.equal(result.entry,'create');
});

const available = localIntentModel().enabled;
test('Installed MiniLM handles five example messages offline and in parallel',{skip:!available},async t=>{
  const model=localIntentModel();
  t.after(()=>model.close());
  const inputs = [
    ['Let us use generated input files, create a workflow that makes a report from these tables.',[],'coding'],
    ['ok create it',[earlier],'coding'],
    ['can it use izs steps instad?',[earlier],'discussion'],
    [create,[earlier,question],'coding'],
    ['Only explain what the changes would be. No edits.',[earlier],'discussion']
  ] as const;
  await Promise.all(inputs.map(async ([text,history,expected]) => {
    const route = await routeStudioTurn(text,history,model.score,['izs']);
    assert.equal(route.mode,expected,text);
    if(expected==='coding')assert.equal(route.entry,'create');
  }));
  assert.equal(await model.score('word '.repeat(350)),null);
});

test('Studio queues source discovery only for coding, keeping user words and session boundaries',{skip:!available},async t=>{
  const runtime=await mkdtemp(join(tmpdir(),'studio-dispatch-'));
  const original=config.publicSources;
  config.publicSources=join(runtime,'public');
  await mkdir(join(config.publicSources,'izs'),{recursive:true});
  const launches:WorkerRequest[]=[];
  const {app,store}=await createStudioServer({runtime,launch:async (job,emit)=>{
    launches.push(job);
    emit('assistant',{text:'Done'});
    return {calls:1};
  }});
  t.after(async()=>{config.publicSources=original;await app.close();await rm(runtime,{recursive:true,force:true});});
  const credentials={username:'reader',password:'isolated-test-account'};
  store.addUser(credentials.username,credentials.password);
  const auth=await app.inject({method:'POST',url:'/api/auth/login',payload:credentials});
  const headers={cookie:String(auth.headers['set-cookie']).split(';')[0],'x-csrf-token':auth.json().csrf};
  const project=(await app.inject({method:'POST',url:'/api/projects',headers,payload:{name:'Example'}})).json();
  const id=store.addSession(project.id).id;
  async function send(text:string,controllerMode='auto',session=id,draftFirst?:boolean){
    const res=await app.inject({method:'POST',url:'/api/sessions/'+session+'/messages',headers,payload:{text,controllerMode,draftFirst,...(controllerMode==='staged'?{goal:'functional'}:{})}});
    assert.equal(res.statusCode,200,res.body);
    const job=res.json();
    const status=()=>store.db.prepare('select status from jobs where id=?').get(job.id)?.status;
    for(let i=0;i<200 && status()!=='done';i++)await delay(5);
    assert.equal(status(),'done');
    assert.equal(launches.at(-1)?.scientistRequest,text);
    return job;
  }
  const subject='Can a workflow organize my report?';
  for(const text of [subject,question]){
    assert.equal((await send(text)).route,'discussion');
    assert.equal(launches.at(-1)?.options.studioAuthoringContext,undefined);
    assert.equal(launches.at(-1)?.options.studioDiscussionLimit,true);
  }
  const coding=await send(create);
  assert.equal(coding.route,'coding');
  assert.match(coding.reason,/MiniLM/);
  assert.deepEqual(launches.at(-1)?.options.studioAuthoringContext,{discussion:[subject,question]});
  assert.equal(launches.at(-1)?.options.requireWorkflowEntry,true);
  assert.equal((await send('Create it now.','discussion')).route,'discussion');
  await send('Implement it.','staged');
  assert.deepEqual(launches.at(-1)?.options.studioAuthoringContext,{discussion:['Create it now.']});
  await send('Build a report.','staged',store.addSession(project.id).id);
  assert.deepEqual(launches.at(-1)?.options.studioAuthoringContext,{discussion:[]});
  for(const [text,override,required] of [
    ['Create a workflow to sort my table.',undefined,true],
    ['Use the lab modules to create a workflow.',undefined,true],
    ['Create a workflow to sort my table.',false,false],
    ['Import the report module.',undefined,false],
    ['Explain the report.',undefined,false],
    ['Check my existing workflow.',undefined,false],
  ] as const){
    const job=await send(text,'staged',store.addSession(project.id).id,override);
    assert.equal(job.route,undefined);
    const o=launches.at(-1)!.options;
    assert.equal(o.controllerMode,'staged');
    assert.equal(o.requireWorkflowEntry,required,text);
    assert.equal(o.fixedResponseAllowance,true);
    assert.equal(o.focusedFileBatch,true);
    assert.equal(o.engineMode,'durable');
    assert.equal(o.recoveryReasoning,'preserve');
    assert.equal(o.knowledgeMode,'hybrid');
    assert.equal(o.firstEntryDraft,true);
    assert.equal(o.graphExecution,'functional');
  }
});

test('Reporting after an explicit creation is different from asking how to build',async()=>{
  const text='Let us use a few test files, create a workflow to read the tables. Please combine the rows, keep their original keys, and tell me how many rows remain.';
  const result=await routeStudioTurn(text,[],async input=>{
    assert.equal(input,text.toLowerCase().split('.')[0]);
    return 0.9;
  });
  assert.equal(result.entry,'create');
});
