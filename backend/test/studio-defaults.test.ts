import {strict as assert} from 'node:assert';
import {mkdtemp, mkdir, rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import test from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {createStudioServer} from '../studio/server.ts';
import {config} from '../src/config.ts';

test('new Studio projects use real execution and respect explicit overrides', async t=>{
  const runtime=await mkdtemp(join(tmpdir(),'studio-profile-'));
  const before={...config}, launches:any[]=[];
  Object.assign(config,{localWorker:true,inferenceProfile:{id:'qwen4-dflash2-low'},thinking:true});
  t.after(async()=>{Object.assign(config,before);await rm(runtime,{force:true,recursive:true});});
  const {app,store}=await createStudioServer({runtime,launch:async(req,emit)=>{
    launches.push(req.options);
    emit('assistant',{text:'Done'});
    return {calls:1};
  }});
  t.after(()=>app.close());
  const credentials={username:'scientist',password:'long-synthetic-password'};
  store.addUser(credentials.username,credentials.password);
  const auth=await app.inject({method:'POST',url:'/api/auth/login',payload:credentials});
  assert.equal(auth.json().newProjectGoal,'functional');
  const headers={cookie:String(auth.headers['set-cookie']).split(';')[0],'x-csrf-token':auth.json().csrf};
  const old=store.addProject(auth.json().user.id,'Old');
  await mkdir(join(runtime,'projects',old.id));
  const read=async(id:string)=>(await app.inject({url:'/api/projects/'+id+'/artifacts',headers})).json();
  assert.equal((await read(old.id)).defaultGoal,'functional');
  assert.equal(store.artifact(old.id,'runtime'),null);
  const project=(await app.inject({method:'POST',url:'/api/projects',headers,payload:{name:'New'}})).json();
  const profile=await read(project.id);
  assert.deepEqual(profile.runtime,{version:config.nextflow,parser:config.parser});
  assert.equal(profile.defaultGoal,'functional');
  const session=store.addSession(project.id);
  const submit=async(goal:string)=>{
    const posted=await app.inject({method:'POST',url:'/api/sessions/'+session.id+'/messages',headers,
      payload:{text:'Build a local Nextflow workflow in main.nf.',controllerMode:'auto',goal}});
    assert.equal(posted.statusCode,200,posted.body);
    const status=()=>store.db.prepare('select status from jobs where id=?').get(posted.json().id)?.status;
    for(let i=0;i<500&&['running','queued'].includes(String(status()));i++)await delay(5);
    assert.equal(status(),'done');
    return launches.at(-1);
  };
  const initial=await submit(profile.defaultGoal);
  for(const [key,value] of Object.entries({version:config.nextflow,parser:config.parser,graphExecution:'functional',
    requireWorkflowEntry:true,firstEntryDraft:true,fixedResponseAllowance:true,reasoning:'low',
    focusedFileBatch:true,knowledgeMode:'hybrid',controllerMode:'staged',engineMode:'durable',
    recoveryReasoning:'preserve'}))assert.equal(initial[key],value,key);
  const change=await app.inject({method:'PUT',url:'/api/projects/'+project.id+'/runtime',headers,
    payload:{version:'26.04.6',parser:'v1'}});
  assert.equal(change.statusCode,200,change.body);
  const real=await submit('stub');
  assert.equal(real.graphExecution,'stub');
  assert.equal(real.version,'26.04.6');
  assert.equal(real.parser,'v1');
});
