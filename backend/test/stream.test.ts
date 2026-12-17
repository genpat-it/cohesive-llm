import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer} from '../src/server.ts';
import {Store} from '../src/store.ts';

test('SSE flushes headers, delivers live cancellation, and reconnects without replaying old events',{timeout:15000},async()=>{
 const runtime=await mkdtemp(join(tmpdir(),'izs-stream-'));
 const {app,store}=await createServer({runtime,launch:async(_request,emit,signal)=>{
  emit('model_call',{call:1});
  await new Promise((_,reject)=>signal!.addEventListener('abort',()=>reject(new Error('Cancelled')),{once:true}));
 }});
 const controller=new AbortController();let reader:ReadableStreamDefaultReader<Uint8Array>|undefined;
 try{
  store.addUser('owner','stream-example-password');
  const auth=await app.inject({method:'POST',url:'/api/auth/login',payload:{username:'owner',password:'stream-example-password'}});
  const cookie=String(auth.headers['set-cookie']).split(';')[0],headers={cookie,'x-csrf-token':auth.json().csrf};
  const project=(await app.inject({method:'POST',url:'/api/projects',headers,payload:{name:'SSE test'}})).json();
  const session=(await app.inject({method:'POST',url:`/api/projects/${project.id}/sessions`,headers,payload:{}})).json();
  const previous=store.event(session.id,'past',{marker:'already seen'});
  const base=await app.listen({host:'127.0.0.1',port:0});
  const response=await fetch(`${base}/api/sessions/${session.id}/events`,{headers:{cookie,'last-event-id':String(previous.id)},signal:controller.signal});
  assert.equal(response.status,200);assert.match(response.headers.get('content-type')!,/text\/event-stream/);
  reader=response.body!.getReader();let buffer='';
  const next=async()=>{
   while(!buffer.includes('\n\n')){const chunk=await reader!.read();assert.equal(chunk.done,false);buffer+=new TextDecoder().decode(chunk.value);}
   const boundary=buffer.indexOf('\n\n'),frame=buffer.slice(0,boundary);buffer=buffer.slice(boundary+2);
   return JSON.parse(frame.split('\n').find(line=>line.startsWith('data: '))!.slice(6));
  };
  const request=await app.inject({method:'POST',url:`/api/sessions/${session.id}/messages`,headers,payload:{text:'Start a controlled cancellable operation'}});
  assert.equal(request.statusCode,200);
  const delivered:any[]=[];
  while(!delivered.some(e=>e.kind==='model_call'))delivered.push(await next());
  assert.ok(delivered.every(e=>e.id>previous.id));
  await app.inject({method:'POST',url:`/api/sessions/${session.id}/cancel`,headers,payload:{}});
  let cancelled;do{cancelled=await next();}while(cancelled.kind!=='job'||cancelled.data.status!=='cancelled');
  await reader.cancel();reader=undefined;
  const later=store.event(session.id,'later',{marker:'new'});
  const reconnected=await fetch(`${base}/api/sessions/${session.id}/events`,{headers:{cookie,'last-event-id':String(cancelled.id)},signal:controller.signal});
  reader=reconnected.body!.getReader();buffer='';
  assert.equal((await next()).id,later.id);
  const saved=(await app.inject({url:`/api/sessions/${session.id}`,headers})).json();
  assert.equal(saved.jobs[0].status,'cancelled');assert.equal(saved.lastEventId,later.id);
 }finally{await reader?.cancel().catch(()=>{});controller.abort();await app.close();await rm(runtime,{recursive:true,force:true});}
});

test('provider failure persists an error job instead of a successful completion',async()=>{
 const runtime=await mkdtemp(join(tmpdir(),'izs-provider-error-'));
 const {app,store}=await createServer({runtime,launch:async(_request,emit)=>{emit('model_error',{message:'Model-call budget (1) exhausted'});throw new Error('Model-call budget (1) exhausted');}});
 try{
  store.addUser('owner','provider-example-password');
  const login=await app.inject({method:'POST',url:'/api/auth/login',payload:{username:'owner',password:'provider-example-password'}});
  const headers={cookie:String(login.headers['set-cookie']).split(';')[0],'x-csrf-token':login.json().csrf};
  const project=(await app.inject({method:'POST',url:'/api/projects',headers,payload:{name:'Failure test'}})).json();
  const session=(await app.inject({method:'POST',url:`/api/projects/${project.id}/sessions`,headers,payload:{}})).json();
  await app.inject({method:'POST',url:`/api/sessions/${session.id}/messages`,headers,payload:{text:'Controlled failing request'}});
  await new Promise(r=>setImmediate(r));
  const saved=(await app.inject({url:`/api/sessions/${session.id}`,headers})).json();
  assert.equal(saved.jobs[0].status,'error');
  assert.ok(saved.events.some((e:any)=>e.kind==='job'&&e.data.status==='error'&&e.data.message.includes('budget')));
  assert.ok(!saved.events.some((e:any)=>e.kind==='job'&&e.data.status==='done'));
 }finally{await app.close();await rm(runtime,{recursive:true,force:true});}
});

test('restart persists a terminal event for interrupted jobs so reconnecting clients stop waiting',async()=>{
 const runtime=await mkdtemp(join(tmpdir(),'izs-restart-'));
 const previous=new Store(join(runtime,'studio.sqlite'));previous.addUser('owner','restart-example-password');
 const user=previous.login('owner','restart-example-password')!.user;
 const project=previous.addProject(user.id,'Restart test'),session=previous.addSession(project.id,'Interrupted work');
 const job=previous.job(session.id,'diagram',{});previous.jobStatus(job,'running');previous.close();
 const {app,store}=await createServer({runtime});
 try{
  assert.equal((store.db.prepare('SELECT status FROM jobs WHERE id=?').get(job) as any).status,'interrupted');
  const event=store.events(session.id,0).find(e=>e.kind==='job'&&(e.data as any).id===job);
  assert.equal((event?.data as any)?.status,'interrupted');
 }finally{await app.close();await rm(runtime,{recursive:true,force:true});}
});
