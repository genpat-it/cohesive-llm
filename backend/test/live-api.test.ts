import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir,mkdtemp,writeFile,rm} from 'node:fs/promises';
import {createHash,randomUUID} from 'node:crypto';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer} from '../src/server.ts';
import {sourceHash} from '../src/files.ts';
import type {WorkerRequest} from '../src/worker.ts';

async function until(check:()=>boolean){const deadline=Date.now()+4000;while(!check()){if(Date.now()>deadline)throw Error('Live API control did not settle');await new Promise(resolve=>setTimeout(resolve,5));}}
async function login(app:any){const response=await app.inject({method:'POST',url:'/api/auth/login',payload:{username:'owner',password:'owner-example-password'}});return{cookie:String(response.headers['set-cookie']).split(';')[0],'x-csrf-token':response.json().csrf};}

test('staged edits refresh the interactive graph without starting an LSP job, and explicit diagram requests survive reconnect',async()=>{
 const runtime=await mkdtemp(join(tmpdir(),'izs-live-api-')),requests:WorkerRequest[]=[];let analyzed=0;
 const {app,store}=await createServer({runtime,diagramDebounceMs:10,analyzeDiagram:async cwd=>{analyzed++;const hash=await sourceHash(cwd);return{sourceHash:hash,revisionHash:hash,origin:'language-server',mermaid:'flowchart LR\nA["ACTUAL"]',links:{},stale:false};},launch:async(request,emit,signal)=>{
  requests.push(request);await writeFile(join(request.cwd,'main.nf'),'workflow {\n  rows = channel.of(1,2).filter { it > 1 }\n}\n');emit('files_changed',{sourceHash:await sourceHash(request.cwd),paths:['main.nf']});
  await new Promise((_,reject)=>signal!.addEventListener('abort',()=>reject(Error('Cancelled')),{once:true}));
 }});
 try{
  store.addUser('owner','owner-example-password');const headers=await login(app),project=(await app.inject({method:'POST',url:'/api/projects',headers,payload:{name:'Live controls'}})).json(),session=(await app.inject({method:'POST',url:`/api/projects/${project.id}/sessions`,headers,payload:{}})).json();
  const sent=await app.inject({method:'POST',url:`/api/sessions/${session.id}/messages`,headers,payload:{text:'Build a workflow',controllerMode:'staged'}});assert.equal(sent.statusCode,200);await until(()=>store.events(session.id).some(event=>event.kind==='files_changed'));
  assert.equal(requests[0].options.liveUpdates,true);
  const before=(await app.inject({url:`/api/sessions/${session.id}`,headers})).json(),chat=before.jobs.find((job:any)=>job.kind==='chat');assert.equal(chat.status,'running');assert.ok(chat.startedAt);assert.equal(chat.controllerMode,'staged');
  const files=(await app.inject({url:`/api/projects/${project.id}/files`,headers})).json();assert.ok(files.files.some((file:any)=>file.path==='main.nf'));assert.equal(files.sourceHash,(before.events.find((event:any)=>event.kind==='files_changed').data.sourceHash));
  const editor=await app.inject({url:'/api/projects/'+project.id+'/workflow-editor?entry=main.nf',headers});
  assert.equal(editor.statusCode,200,editor.body);
  assert.ok(editor.json().nodes.some((n:any)=>n.kind==='operator'&&n.symbol==='filter'));
  assert.equal(analyzed,0);
  assert.equal(store.artifact(project.id,'diagram'),null);
  assert.ok(!store.events(session.id).some(event=>event.kind==='diagram'));
  const graph=await app.inject({method:'POST',url:`/api/sessions/${session.id}/diagram`,headers,payload:{path:'main.nf'}});assert.equal(graph.statusCode,200);
  await until(()=>store.db.prepare('SELECT status FROM jobs WHERE id=?').get(graph.json().id)?.status==='done');
  assert.equal(analyzed,1);assert.equal(requests.length,1,'graph work must bypass the inference worker queue');
  const reconnect=(await app.inject({url:`/api/sessions/${session.id}`,headers})).json();assert.equal(reconnect.jobs.find((job:any)=>job.kind==='chat').status,'running');assert.equal(reconnect.jobs.find((job:any)=>job.kind==='diagram').status,'done');assert.equal(reconnect.jobs.find((job:any)=>job.kind==='chat').startedAt,chat.startedAt);assert.ok(reconnect.events.some((event:any)=>event.kind==='diagram'));
  for(let index=0;index<25;index++){const id=store.job(session.id,'diagram',{});store.jobStatus(id,'done');}
  const crowded=(await app.inject({url:`/api/sessions/${session.id}`,headers})).json();assert.equal(crowded.jobs[0].id,chat.id,'analysis history must not hide the still-running inference job on reconnect');
  await app.inject({method:'POST',url:`/api/sessions/${session.id}/cancel`,headers,payload:{}});await until(()=>store.db.prepare('SELECT status FROM jobs WHERE id=?').get(sent.json().id)?.status==='cancelled');
  const artifacts=(await app.inject({url:`/api/projects/${project.id}/artifacts`,headers})).json();assert.equal(artifacts.diagram.stale,false);assert.equal(artifacts.diagram.sourceHash,files.sourceHash);
 }finally{await app.close();await rm(runtime,{recursive:true,force:true});}
});

test('legacy chat has no live side effects and explicit verification forceRun stays public but untrusted',async()=>{
 const runtime=await mkdtemp(join(tmpdir(),'izs-live-legacy-')),requests:WorkerRequest[]=[];let analyses=0;
 const {app,store}=await createServer({runtime,diagramDebounceMs:5,analyzeDiagram:async()=>{analyses++;throw Error('Legacy chat must not schedule analysis');},launch:async(request,emit)=>{requests.push(request);emit('files_changed',{sourceHash:'not-forwarded',paths:['main.nf']});return{calls:0};}});
 try{
  store.addUser('owner','owner-example-password');const headers=await login(app),project=(await app.inject({method:'POST',url:'/api/projects',headers,payload:{name:'Legacy controls'}})).json(),session=(await app.inject({method:'POST',url:`/api/projects/${project.id}/sessions`,headers,payload:{}})).json();
  await app.inject({method:'POST',url:`/api/sessions/${session.id}/messages`,headers,payload:{text:'Use the existing assistant',controllerMode:'legacy'}});await until(()=>store.db.prepare("SELECT status FROM jobs WHERE kind='chat'").get()?.status==='done');assert.equal(requests[0].options.liveUpdates,undefined);assert.ok(!store.events(session.id).some(event=>event.kind==='files_changed'||event.kind==='diagram'));assert.equal(analyses,0);
  assert.equal((await app.inject({method:'POST',url:`/api/sessions/${session.id}/verify`,headers,payload:{forceRun:'yes'}})).statusCode,400);
  assert.equal((await app.inject({method:'POST',url:`/api/sessions/${session.id}/verify`,headers,payload:{forceRun:true,independentChecks:[],trustIndependentChecks:true}})).statusCode,400);
  assert.equal((await app.inject({method:'POST',url:`/api/sessions/${session.id}/verify`,headers,payload:{forceRun:true}})).statusCode,200);await until(()=>requests.length===2);assert.equal(requests[1].options.forceRun,true);assert.equal(requests[1].options.trustedChecks,undefined);
 }finally{await app.close();await rm(runtime,{recursive:true,force:true});}
});

test('Studio defaults to staged checks and opts into forced drafting explicitly',async()=>{
 const configuredMode=process.env.IZS_STUDIO_CONTROLLER_MODE;
 delete process.env.IZS_STUDIO_CONTROLLER_MODE;
 const runtime=await mkdtemp(join(tmpdir(),'izs-studio-controller-'));
 const requests:WorkerRequest[]=[];
 const {app,store}=await createServer({runtime,launch:async request=>{requests.push(request);return{calls:0};}});
 try{
  store.addUser('owner','owner-example-password');
  const headers=await login(app);
  assert.equal((await app.inject({url:'/api/auth/me',headers})).json().defaultControllerMode,'staged');
  const project=(await app.inject({method:'POST',url:'/api/projects',headers,payload:{name:'Current assistant'}})).json();
  const session=(await app.inject({method:'POST',url:`/api/projects/${project.id}/sessions`,headers,payload:{}})).json();
  const runtimeUpdate=await app.inject({method:'PUT',url:`/api/projects/${project.id}/runtime`,headers,payload:{version:'26.04.6',parser:'v1'}});
  assert.equal(runtimeUpdate.statusCode,200);
  const url=`/api/sessions/${session.id}/messages`;
  for(const payload of [{text:'Explain the project',draftFirst:'yes'},{text:'Build a workflow',draftFirst:true,controllerMode:'legacy'}]){
   assert.equal((await app.inject({method:'POST',url,headers,payload})).statusCode,400);
  }
  assert.equal(requests.length,0);

  const review=await app.inject({method:'POST',url,headers,payload:{text:'Check how the output is produced'}});
  assert.equal(review.statusCode,200);
  await until(()=>store.db.prepare('SELECT status FROM jobs WHERE id=?').get(review.json().id)?.status==='done');
  assert.equal(requests[0].scientistRequest,'Check how the output is produced');
  const reviewOptions=requests[0].options;
  assert.equal(reviewOptions.controllerMode,'staged');
  assert.equal(reviewOptions.focusedFileBatch,true);
  assert.equal(reviewOptions.firstEntryDraft,true);
  assert.equal(reviewOptions.requireWorkflowEntry,false);
  assert.equal(reviewOptions.liveUpdates,true);

  const create=await app.inject({method:'POST',url,headers,payload:{text:'Build a two-sample report',draftFirst:true}});
  assert.equal(create.statusCode,200);
  await until(()=>store.db.prepare('SELECT status FROM jobs WHERE id=?').get(create.json().id)?.status==='done');
  const draftOptions=requests[1].options;
  assert.equal(draftOptions.requireWorkflowEntry,true);
  assert.equal(draftOptions.version,'26.04.6');
  assert.equal(draftOptions.parser,'v1');
  assert.equal(draftOptions.trustedChecks,undefined);
  assert.equal(draftOptions.graphExecution,undefined,'the app uses the normal project execution goal');
  assert.equal(requests[1].observerFixturePins,undefined);
 }finally{
  if(configuredMode===undefined)delete process.env.IZS_STUDIO_CONTROLLER_MODE;
  else process.env.IZS_STUDIO_CONTROLLER_MODE=configuredMode;
  await app.close();await rm(runtime,{recursive:true,force:true});
 }
});

test('a run saves execution status without generating a Standard diagram and an explicit request can still read its DAG',async()=>{
 const runtime=await mkdtemp(join(tmpdir(),'izs-run-diagram-api-')),requests:WorkerRequest[]=[];
 const source='nextflow.enable.dsl=2\nprocess TRIM {\n output:\n stdout\n script:\n "echo sample"\n}\nworkflow { TRIM() }\n';
 let analyzed=0;
 const {app,store}=await createServer({runtime,diagramDebounceMs:5,analyzeDiagram:async cwd=>{analyzed++;return {sourceHash:await sourceHash(cwd),
  stale:true,origin:'language-server',links:{},mermaid:'',error:'The editor could not preview this script.'};},launch:async(request,emit)=>{
  requests.push(request);
  const id=randomUUID(),artifact=join(request.cwd,'.izs/validation',id);await mkdir(artifact,{recursive:true});
  await writeFile(join(artifact,'dag.mmd'),'flowchart TB\n  v0["reads"]\n  v1(["TRIM"])\n  v0 --> v1\n');
  const validation={id,sourceHash:await sourceHash(request.cwd),entry:'main.nf',entrySourceSha256:createHash('sha256').update(source).digest('hex'),
   status:'PASS',mode:request.options.mode,version:request.options.version,parser:request.options.parser};
  emit('validation',validation);return validation;
 }});
 try{
  store.addUser('owner','owner-example-password');const headers=await login(app);
  const project=(await app.inject({method:'POST',url:'/api/projects',headers,payload:{name:'Legacy workflow'}})).json();
  const session=(await app.inject({method:'POST',url:`/api/projects/${project.id}/sessions`,headers,payload:{}})).json();
  const cwd=join(runtime,'projects',project.id);await writeFile(join(cwd,'main.nf'),source);await writeFile(join(cwd,'params.json'),'{}');
  await writeFile(join(cwd,'samples.csv'),'sample\nA\n');
  const check=await app.inject({method:'POST',url:`/api/sessions/${session.id}/validate`,headers,payload:{mode:'preview',useProjectInputs:true}});
  assert.equal(check.statusCode,200);
  await until(()=>store.db.prepare('SELECT status FROM jobs WHERE id=?').get(check.json().id)?.status==='done');
  assert.equal(store.artifact(project.id,'validation')?.status,'PASS');
  assert.equal(store.artifact(project.id,'diagram'),null);
  assert.equal(store.artifact(project.id,'run_diagram'),null);
  assert.equal(analyzed,0);
  const graph=await app.inject({method:'POST',url:'/api/sessions/'+session.id+'/diagram',headers,payload:{}});
  assert.equal(graph.statusCode,200,graph.body);
  await until(()=>store.artifact(project.id,'diagram')?.origin==='nextflow-run');
  assert.equal(analyzed,1);
  let diagram=(await app.inject({url:`/api/projects/${project.id}/artifacts`,headers})).json().diagram;
  assert.equal(diagram.stale,false);assert.equal(diagram.run.mode,'preview');assert.match(diagram.mermaid,/v0 --> v1/);
  assert.equal(requests[0].options.paramsFile,'params.json');assert.equal(requests.length,1);
  const previous=await sourceHash(cwd);
  await app.inject({method:'PUT',url:`/api/projects/${project.id}/file`,headers,payload:{path:'samples.csv',text:'sample\nB\n'}});
  diagram=(await app.inject({url:`/api/projects/${project.id}/artifacts`,headers})).json().diagram;
  assert.equal(diagram.sourceHash,previous);assert.equal(diagram.stale,true);assert.equal(requests.length,1);
  assert.ok(store.events(session.id).some(event=>event.kind==='files_changed'&&(event.data as any).paths.includes('samples.csv')));
  assert.equal(store.events(session.id).filter(event=>event.kind==='diagram').length,1);
  assert.equal(analyzed,1);
  // An unchanged source hash is insufficient to reuse a DAG for new inputs.
  const second=await app.inject({method:'POST',url:'/api/sessions/'+session.id+'/diagram',headers,payload:{}});
  await until(()=>store.db.prepare('SELECT status FROM jobs WHERE id=?').get(second.json().id)?.status==='done');
  assert.equal(analyzed,2);
  assert.equal(store.artifact(project.id,'diagram').stale,true);
  assert.equal(requests.length,1);
 }finally{await app.close();await rm(runtime,{recursive:true,force:true});}
});
