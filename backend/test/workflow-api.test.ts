import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createServer} from '../src/server.ts';
import {WorkflowVerifier} from '../src/workflow-verification.ts';
import type {WorkerRequest} from '../src/worker.ts';

async function setup(){
 const runtime=await mkdtemp(join(tmpdir(),'izs-workflow-api-')),requests:WorkerRequest[]=[];let requirementsOnly=false;
 const {app,store}=await createServer({runtime,launch:async(request,emit)=>{
  requests.push(request);
  const identityRequest={goal:'functional' as const,mode:'preview' as const,entry:'main.nf',parameters:{},checks:request.options?.checks??[],instrumentation:'untouched' as const};
  const verifier=new WorkflowVerifier({cwd:request.cwd,state:request.state,version:request.options?.version,parser:request.options?.parser,goal:'functional'});
  const identity=await verifier.captureIdentity('preview',{},'untouched',identityRequest.checks);
  emit('controller_progress',{mode:'staged',stage:'verify',detail:'Checking requested outputs'});
  emit('workflow_requirements',{version:1,id:'intent',requests:[],requirements:[],assumptions:[],scope:'Exact requests'});
  if(requirementsOnly)throw Error('Control interruption after requirements were recorded');
  emit('workflow_verification',{status:'PASS',complete:true,scope:'Mocked independent fixture control',checks:identityRequest.checks.map((check:any)=>({...check,status:'PASS',certified:false,detail:'Exploratory control'})),coverage:{verified:['fixture'],unverified:[]},execution:{id:'validation',sourceHash:identity.sourceHash,version:request.options.version,parser:request.options.parser,mode:'preview',status:'PASS',findings:[],stdout:'',stderr:'',elapsedMs:1},receiptIds:['receipt'],reused:false,limitations:[],identity,identityRequest});
  return{calls:0};
 }});
 store.addUser('owner','owner-example-password');store.addUser('other','other-example-password');
 const auth=(await app.inject({method:'POST',url:'/api/auth/login',payload:{username:'owner',password:'owner-example-password'}}));
 const headers={cookie:String(auth.headers['set-cookie']).split(';')[0],'x-csrf-token':auth.json().csrf};
 const project=(await app.inject({method:'POST',url:'/api/projects',headers,payload:{name:'Workflow controls'}})).json();
 const session=(await app.inject({method:'POST',url:`/api/projects/${project.id}/sessions`,headers,payload:{}})).json();
 const cwd=join(runtime,'projects',project.id);await writeFile(join(cwd,'main.nf'),'workflow {}\n');
 await app.inject({method:'PUT',url:`/api/projects/${project.id}/runtime`,headers,payload:{version:'26.04.6',parser:'v1'}});
 // The verifier measures the installed runtime on a cold process. This wait is
 // a deadlock guard, independent of the sub-second live source refresh control.
 const wait=async()=>{const deadline=Date.now()+30_000;while(store.db.prepare("SELECT id FROM jobs WHERE status IN ('queued','running')").get()){if(Date.now()>deadline)throw Error('Mock worker did not finish');await new Promise(resolve=>setTimeout(resolve,5));}};
 return{app,store,headers,project,session,cwd,requests,wait,interruptAfterRequirements:()=>{requirementsOnly=true;},close:async()=>{await app.close();await rm(runtime,{recursive:true,force:true});}};
}

for(const configured of [undefined,'legacy'] as const)test('chat respects the '+(configured??'default staged')+' controller, validates overrides, and preserves scientist text',async t=>{
 const previous=process.env.IZS_STUDIO_CONTROLLER_MODE;
 if(configured)process.env.IZS_STUDIO_CONTROLLER_MODE=configured;else delete process.env.IZS_STUDIO_CONTROLLER_MODE;
 t.after(()=>{if(previous===undefined)delete process.env.IZS_STUDIO_CONTROLLER_MODE;else process.env.IZS_STUDIO_CONTROLLER_MODE=previous;});
 const f=await setup();
 try{
  const endpoint=`/api/sessions/${f.session.id}/messages`;
  assert.equal((await f.app.inject({method:'POST',url:endpoint,headers:f.headers,payload:{text:'Create an ordinary workflow.'}})).statusCode,200);await f.wait();
  assert.equal(f.requests[0].options.controllerMode,configured??'staged');
  const text='Preserve sample β.\nChange only the requested output.';
  assert.equal((await f.app.inject({method:'POST',url:endpoint,headers:f.headers,payload:{text,controllerMode:'staged',node:{path:'main.nf',line:2}}})).statusCode,200);await f.wait();
  assert.equal(f.requests[1].options.controllerMode,'staged');assert.equal(f.requests[1].scientistRequest,text);assert.equal(f.requests[1].prompt,text+'\nSelected source location: main.nf:2.');
  const count=f.requests.length;
  for(const controllerMode of ['guess',false,{},null])assert.equal((await f.app.inject({method:'POST',url:endpoint,headers:f.headers,payload:{text:'Do not enqueue',controllerMode}})).statusCode,400);
  for(const key of ['trustedChecks','independentChecks','trustIndependentChecks'])assert.equal((await f.app.inject({method:'POST',url:endpoint,headers:f.headers,payload:{text:'Do not admit private checks',[key]:[]}})).statusCode,400);
  assert.equal(f.requests.length,count);
  const history=(await f.app.inject({url:`/api/sessions/${f.session.id}`,headers:f.headers})).json();
  assert.equal(history.messages[1].text,text);assert.ok(history.events.some((event:any)=>event.kind==='controller_progress'));assert.ok(history.events.some((event:any)=>event.kind==='workflow_requirements'));assert.ok(history.events.some((event:any)=>event.kind==='workflow_verification'));
 }finally{await f.close();}
});

test('manual verify requires authentication, project ownership and CSRF, and rejects trusted checks',async()=>{
 const f=await setup();
 try{
  const endpoint=`/api/sessions/${f.session.id}/verify`;
  assert.equal((await f.app.inject({method:'POST',url:endpoint,payload:{}})).statusCode,401);
  assert.equal((await f.app.inject({method:'POST',url:endpoint,headers:{cookie:f.headers.cookie},payload:{}})).statusCode,403);
  const other=await f.app.inject({method:'POST',url:'/api/auth/login',payload:{username:'other',password:'other-example-password'}});
  assert.equal((await f.app.inject({method:'POST',url:endpoint,headers:{cookie:String(other.headers['set-cookie']).split(';')[0],'x-csrf-token':other.json().csrf},payload:{}})).statusCode,404);
  for(const payload of [{trustedChecks:[]},{independentChecks:[],trustIndependentChecks:true},{options:{trustedChecks:[]}},{goal:'biological'},{entry:'../outside.nf'},{parameters:[]},{checks:[{id:'bad',kind:'json',path:'../gold.json'}]}])assert.equal((await f.app.inject({method:'POST',url:endpoint,headers:f.headers,payload})).statusCode,400);
  const check={id:'public-output',kind:'json',path:'results/output.json',expected:{value:2}};
  assert.equal((await f.app.inject({method:'POST',url:endpoint,headers:f.headers,payload:{goal:'stub',checks:[check]}})).statusCode,200);await f.wait();
  assert.equal(f.requests[0].kind,'verify');assert.equal(f.requests[0].options.goal,'stub');assert.deepEqual(f.requests[0].options.checks,[check]);assert.equal(f.requests[0].options.trustedChecks,undefined);assert.equal(f.requests[0].options.independentChecks,undefined);
  const artifacts=(await f.app.inject({url:`/api/projects/${f.project.id}/artifacts`,headers:f.headers})).json();
  assert.equal(artifacts.workflowVerification.checks[0].certified,false);assert.equal(artifacts.controllerProgress.stage,'verify');assert.equal(artifacts.workflowRequirements.id,'intent');
 }finally{await f.close();}
});

test('verification artifact freshness follows checker-referenced input bytes, runtime and new requests',async()=>{
 const f=await setup();
 try{
  await mkdir(join(f.cwd,'inputs'));await writeFile(join(f.cwd,'inputs','samples.tsv'),'sample\tfasta\nA\tinputs/A.fa\n');await writeFile(join(f.cwd,'inputs','A.fa'),'>A\nAC\n');
  const check={id:'counts',kind:'fasta-summary',path:'results/summary.tsv',samplesheet:'inputs/samples.tsv'};
  const verify=async()=>{assert.equal((await f.app.inject({method:'POST',url:`/api/sessions/${f.session.id}/verify`,headers:f.headers,payload:{compileOnly:true,checks:[check]}})).statusCode,200);await f.wait();};
  const get=async()=>(await f.app.inject({url:`/api/projects/${f.project.id}/artifacts`,headers:f.headers})).json().workflowVerification;
  await verify();assert.equal((await get()).stale,undefined);assert.equal((await get()).complete,true);
  await writeFile(join(f.cwd,'unrelated.nf'),'workflow UNUSED {}\n');assert.equal((await get()).stale,undefined);
  await writeFile(join(f.cwd,'inputs','A.fa'),'>A\nACGT\n');assert.equal((await get()).stale,true);assert.equal((await get()).complete,false);assert.equal((await get()).status,'BLOCKED');
  await verify();assert.equal((await get()).stale,undefined);
  await f.app.inject({method:'PUT',url:`/api/projects/${f.project.id}/runtime`,headers:f.headers,payload:{version:'26.10.5',parser:'v2'}});assert.equal((await get()).stale,true);
  await verify();
  // A launcher whose Java binding is not identified remains unknown even
  // when the mocked worker reports PASS. Do not weaken that runtime guard.
  const current=f.store.artifact(f.project.id,'workflow_verification'),closed=current.identity.executionCoverage.reusable;
  assert.equal((await get()).stale,closed?undefined:true);assert.equal((await get()).complete,closed);
  if(!closed)assert.ok(current.identity.executionCoverage.unknowns.length);
  await f.app.inject({method:'PUT',url:`/api/projects/${f.project.id}/runtime`,headers:f.headers,payload:{version:'26.04.6',parser:'v1'}});await verify();assert.equal((await get()).stale,undefined);
  const sent=await f.app.inject({method:'POST',url:`/api/sessions/${f.session.id}/messages`,headers:f.headers,payload:{text:'A new scientific requirement.'}});assert.equal(sent.statusCode,200);
  // The previous receipt is invalidated before the worker starts its next check.
  const saved=f.store.artifact(f.project.id,'workflow_verification');assert.equal(saved.stale,true);await f.wait();
 }finally{await f.close();}
});

test('a requirements event invalidates old completion even if execution stops before replacement verification',async()=>{
 const f=await setup();
 try{
  const endpoint=`/api/sessions/${f.session.id}/verify`,artifacts=`/api/projects/${f.project.id}/artifacts`;
  await f.app.inject({method:'POST',url:endpoint,headers:f.headers,payload:{compileOnly:true}});await f.wait();
  assert.equal((await f.app.inject({url:artifacts,headers:f.headers})).json().workflowVerification.complete,true);
  f.interruptAfterRequirements();await f.app.inject({method:'POST',url:endpoint,headers:f.headers,payload:{compileOnly:true}});await f.wait();
  const verification=(await f.app.inject({url:artifacts,headers:f.headers})).json().workflowVerification;
  assert.equal(verification.complete,false);assert.equal(verification.status,'BLOCKED');assert.equal(verification.stale,true);
 }finally{await f.close();}
});

test('chat honors an explicit verification goal and rejects unsupported checks before enqueue',async()=>{
 const f=await setup();
 try{
  const url='/api/sessions/'+f.session.id+'/messages';
  const chat=(goal:unknown,controllerMode='staged')=>f.app.inject({method:'POST',url,headers:f.headers,payload:{text:'Group my records',goal,controllerMode}});
  for(const goal of ['stub','functional']){
   assert.equal((await chat(goal)).statusCode,200);await f.wait();
   assert.equal(f.requests.at(-1)?.options.graphExecution,goal);
   assert.equal(f.requests.at(-1)?.scientistRequest,'Group my records');
  }
  assert.equal((await chat('unknown')).statusCode,400);
  assert.equal((await chat('stub','legacy')).statusCode,400);
  assert.equal(f.requests.length,2);
 }finally{await f.close();}
});
