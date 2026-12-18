import {strict as assert} from 'node:assert';
import {mkdtemp, mkdir, readFile, rm, symlink, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test, {type TestContext} from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {createStudioServer} from '../studio/server.ts';
import {targetsMainEntry} from '../studio/intent.ts';
import type {WorkerRequest} from '../src/worker.ts';

const original="workflow { channel.of('original').view() }\n";
const draft="workflow { channel.of('New York', 'Leeds').view() }\n";
const request='Create a new workflow using steps already in this project for a city report.';

async function setup(t:TestContext,worker?:(job:WorkerRequest)=>Promise<void>){
  const runtime=await mkdtemp(join(tmpdir(),'studio-entry-dispatch-'));
  const jobs:WorkerRequest[]=[];
  const {app,store}=await createStudioServer({runtime,launch:async(job)=>{
    jobs.push(job);
    if(worker)await worker(job);
    else if(job.options?.studioNewEntry)await writeFile(join(job.cwd,job.options.entry),draft,{flag:'wx'});
    return {calls:1};
  }});
  t.after(async()=>{await app.close();await rm(runtime,{recursive:true,force:true});});
  const credentials={username:'reader',password:'unique test password'};
  store.addUser(credentials.username,credentials.password);
  const auth=await app.inject({method:'POST',url:'/api/auth/login',payload:credentials});
  const headers={cookie:String(auth.headers['set-cookie']).split(';')[0],'x-csrf-token':auth.json().csrf};
  const project=(await app.inject({method:'POST',url:'/api/projects',headers,payload:{name:'Weather'}})).json();
  const cwd=join(runtime,'projects',project.id);
  const session=store.addSession(project.id);
  const base='/api/sessions/'+session.id;
  const post=async(path:string,payload:object,expected=200)=>{
    const response=await app.inject({method:'POST',url:base+'/'+path,headers,payload});
    assert.equal(response.statusCode,expected,response.body);
    return response.json();
  };
  const chat=(text:string,options:object={})=>post('messages',{text,controllerMode:'auto',...options});
  const wait=async()=>{
    for(let i=0;i<200;i++){
      if(!store.db.prepare("SELECT id FROM jobs WHERE status IN ('queued','running')").get())return;
      await delay(5);
    }
    assert.fail('Fixture worker still busy');
  };
  const history=async(id=session.id)=>(await app.inject({url:'/api/sessions/'+id,headers})).json();
  return {app,store,headers,project,session,jobs,cwd,post,chat,wait,history};
}

test('A creation beside an imported workflow follows its own entry across chat, checks and reopen',async t=>{
  const f=await setup(t);
  await writeFile(join(f.cwd,'main.nf'),original);
  const job=await f.chat(request,{workflowEntry:'main.nf'});
  await f.wait();
  assert.equal(job.workflowEntry,'workflow.nf');
  assert.equal(job.route,'coding');
  assert.equal(f.jobs[0].scientistRequest,request);
  assert.equal(f.jobs[0].options.entry,job.workflowEntry);
  assert.equal(f.jobs[0].options.studioNewEntry,true);
  assert.equal(f.jobs[0].options.firstEntryDraft,true);
  assert.equal(f.jobs[0].options.requireWorkflowEntry,true);
  const history=await f.history();
  assert.equal(history.workflowEntry,'workflow.nf');
  assert.deepEqual(history.events.filter((e:any)=>e.kind==='job').map((e:any)=>e.data.workflowEntry),Array(3).fill('workflow.nf'));
  assert.equal(history.jobs[0].workflowEntry,'workflow.nf');
  const other=f.store.addSession(f.project.id);
  assert.equal((await f.history(other.id)).workflowEntry,undefined);

  await f.chat('What did the workflow change?');await f.wait();
  assert.equal(f.jobs.at(-1)?.options.taskMode,'discussion');
  assert.equal(f.jobs.at(-1)?.options.entry,undefined);
  assert.equal((await f.history()).workflowEntry,'workflow.nf');
  await f.chat('Change the output format to TSV.');await f.wait();
  assert.equal(f.jobs.at(-1)?.options.entry,'workflow.nf');
  assert.equal(f.jobs.at(-1)?.options.requireWorkflowEntry,true);
  assert.equal(f.jobs.at(-1)?.options.studioNewEntry,undefined);
  await f.post('verify',{});await f.wait();
  assert.equal(f.jobs.at(-1)?.options.entry,'workflow.nf');
  await f.post('validate',{mode:'preview'});await f.wait();
  assert.equal(f.jobs.at(-1)?.options.entry,'workflow.nf');
  await f.post('validate',{mode:'lint',entry:'main.nf'});await f.wait();
  assert.equal(f.jobs.at(-1)?.options.entry,'main.nf');
  await f.post('verify',{entry:'main.nf'});await f.wait();
  assert.equal(f.jobs.at(-1)?.options.entry,'main.nf');

  const next=await f.chat(request,{controllerMode:'staged'});await f.wait();
  assert.equal(next.route,undefined);
  assert.equal(next.workflowEntry,'workflow-2.nf');
  assert.equal(f.jobs.at(-1)?.options.studioNewEntry,true);
  assert.equal((await f.history()).workflowEntry,'workflow-2.nf');
  const main=await f.chat('Edit main.nf to include a heading.');await f.wait();
  assert.equal(main.workflowEntry,'main.nf');
  assert.equal(f.jobs.at(-1)?.options.studioNewEntry,undefined);
  assert.equal(await readFile(join(f.cwd,'main.nf'),'utf8'),original);
  assert.equal(await readFile(join(f.cwd,'workflow.nf'),'utf8'),draft);
});

test('Pending entries appear immediately and an unwritten candidate does not displace a saved draft',async t=>{
  let finish!:()=>void;
  const pending=new Promise<void>(resolve=>{finish=resolve;});
  const f=await setup(t,async job=>{if(job.options.studioNewEntry)await pending;});
  await writeFile(join(f.cwd,'main.nf'),original);
  await mkdir(join(f.cwd,'reports'));
  await writeFile(join(f.cwd,'reports/city.nf'),draft);
  await f.chat('Update the workflow.',{workflowEntry:'reports/city.nf'});await f.wait();
  assert.equal(f.jobs[0].options.entry,'reports/city.nf');
  assert.equal(f.jobs[0].options.requireWorkflowEntry,true);
  try{
    await f.chat(request);
    assert.equal((await f.history()).workflowEntry,'workflow.nf');
  }finally{finish();}
  await f.wait();
  assert.equal((await f.history()).workflowEntry,'reports/city.nf');
  await f.chat('Run the workflow.',{workflowEntry:'main.nf'});await f.wait();
  assert.equal((await f.history()).workflowEntry,'main.nf');
});

test('Explicit file, draft, copy and module choices override automatic creation',async t=>{
  const f=await setup(t);
  await f.chat(request);await f.wait();
  assert.equal(f.jobs.at(-1)?.options.entry,'main.nf');
  assert.equal(f.jobs.at(-1)?.options.studioNewEntry,undefined);
  await writeFile(join(f.cwd,'main.nf'),original);
  await f.chat('Create a workflow in main.nf to count cities.');await f.wait();
  assert.equal(f.jobs.at(-1)?.options.entry,'main.nf');
  assert.equal(f.jobs.at(-1)?.options.studioNewEntry,undefined);
  await f.chat('Create a workflow.',{controllerMode:'staged',draftFirst:false});await f.wait();
  assert.equal(f.jobs.at(-1)?.options.requireWorkflowEntry,false);
  assert.equal(f.jobs.at(-1)?.options.studioNewEntry,undefined);
  for(const text of ['Write a module in lib/cities.nf for the workflow.','Write the existing workflow to cities.nf unchanged.']){
    await f.chat(text);await f.wait();
    assert.equal(f.jobs.at(-1)?.options.requireWorkflowEntry,false);
    assert.equal(f.jobs.at(-1)?.options.studioNewEntry,undefined);
  }
  await f.chat('Copy the existing workflow to cities.nf unchanged.',{controllerMode:'staged'});await f.wait();
  assert.equal(f.jobs.at(-1)?.options.requireWorkflowEntry,false);
  assert.equal(f.jobs.at(-1)?.options.studioNewEntry,undefined);
  await f.chat('Build a workflow.',{controllerMode:'discussion'});await f.wait();
  assert.equal(f.jobs.at(-1)?.options.taskMode,'discussion');
  assert.equal(f.jobs.at(-1)?.options.studioNewEntry,undefined);
  await mkdir(join(f.cwd,'workflow.nf'));
  await writeFile(join(f.cwd,'WORKFLOW-2.NF'),original);
  const req=await f.chat(request,{controllerMode:'staged',draftFirst:true});await f.wait();
  assert.equal(req.workflowEntry,'workflow-3.nf');
  assert.equal(f.jobs.at(-1)?.options.requireWorkflowEntry,true);
});

test('Only explicit root destinations override the imported entry safeguard',()=>{
  for(const s of ['Write `main.nf`.','Build a workflow in ./main.nf.','Edit main.nf.','Run the existing main.nf.'])
    assert.equal(targetsMainEntry(s),true,s);
  for(const s of ['Create a workflow using main.nf.', 'Use modules/a/main.nf to create a workflow.', 'Create a workflow using steps in main.nf.', 'Create a workflow in main.nf.bak.', 'Build a workflow. Here is an example: "write main.nf".'])
    assert.equal(targetsMainEntry(s),false,s);
});

test('Selected entries cannot target foreign, invalid, missing, reserved or symbolic files',async t=>{
  const f=await setup(t);
  await writeFile(join(f.cwd,'main.nf'),original);
  await symlink('main.nf',join(f.cwd,'link.nf'));
  await mkdir(join(f.cwd,'folder.nf'));
  for(const entry of [false,null,{},'missing.nf','folder.nf','../other/main.nf','/tmp/main.nf','.git/index.nf','-flag.nf','a\n.nf','link.nf','nextflow.config']){
    await f.post('messages',{text:'Change the workflow.',controllerMode:'auto',workflowEntry:entry},400);
    await f.post('validate',{mode:'functional',entry},400);
    await f.post('verify',{entry},400);
  }
  await f.post('messages',{text:request,controllerMode:'staged',draftFirst:'no'},400);
  assert.equal(f.jobs.length,0);
  assert.equal((await f.history()).messages.length,0);
});
