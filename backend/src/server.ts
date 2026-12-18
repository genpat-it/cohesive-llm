import Fastify from 'fastify';
import { lstat,mkdir,readFile,writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { config, ROOT } from './config.ts';
import { Store } from './store.ts';
import { files,readText,saveText,sourceHash,safePath,projectHash } from './files.ts';
import { launchWorker } from './runner.ts';
import { importGit,importZip,exportZip } from './imports.ts';
import {controllerMode} from './controller-mode.ts';
import {WorkflowVerifier} from './workflow-verification.ts';
import {evidenceMatches} from './tool-evidence.ts';
import {LiveDiagrams} from './live-diagrams.ts';
import {readNextflowRunDiagram,retainedRunDiagram} from './run-diagram.ts';
import {WorkflowEditor} from './workflow-editor.ts';
import {editorConflict,editorObservation,verificationRevision} from './workflow-editor-model.ts';
import {editorHistory,historyKind} from './workflow-editor-history.ts';
import type {StudioEvent,Diagram} from '../../shared/types.ts';
const rejectTrustedChecks=(body:any)=>{for(const key of ['trustedChecks','independentChecks','trustIndependentChecks'])if(Object.hasOwn(body??{},key))throw Error('Trusted independent checks are available only to an explicit local caller, not the public API');};
// The entry also becomes a positional argument to Nextflow. Accept only
// canonical project-relative source files, never flags, aliases or symlinks.
export async function assertWorkflowEntry(cwd:string,entry:unknown){
 if(typeof entry!=='string'||!/^\w[\w .-]*(?:\/\w[\w .-]*)*\.nf$/.test(entry))
  throw Error('Select an existing .nf file in this project');
 const path=await safePath(cwd,entry);
 if(!await lstat(path).then(stat=>stat.isFile(),()=>false))throw Error('The selected workflow file is unavailable. Select another .nf file.');
}
async function publicVerifyOptions(body:any,cwd:string){
 if(!body||typeof body!=='object'||Array.isArray(body))throw Error('Provide verification options as a JSON object');
 rejectTrustedChecks(body);
 const allowed=new Set(['goal','entry','paramsFile','parameters','compileOnly','channelObservation','checks','forceRun']);
 if(Object.keys(body).some(key=>!allowed.has(key)))throw Error('Unsupported public verification option');
 if(body.goal!==undefined&&!['stub','functional'].includes(body.goal))throw Error('Verification goal must be stub or functional');
 for(const key of ['compileOnly','channelObservation','forceRun'])if(body[key]!==undefined&&typeof body[key]!=='boolean')throw Error(`${key} must be boolean`);
 if(body.entry!==undefined)await assertWorkflowEntry(cwd,body.entry);
 if(body.paramsFile!==undefined){if(typeof body.paramsFile!=='string')throw Error('paramsFile must be a relative project path');await safePath(cwd,body.paramsFile);}
 if(body.parameters!==undefined&&(!body.parameters||typeof body.parameters!=='object'||Array.isArray(body.parameters)))throw Error('parameters must be an object');
 if(body.checks!==undefined){
  if(!Array.isArray(body.checks)||body.checks.length>50)throw Error('checks must contain at most 50 exploratory checks');
  for(const check of body.checks){
   if(!check||typeof check!=='object'||!['table','json','fasta-summary','group-summary','pairing'].includes(check.kind)||typeof check.id!=='string'||!check.id.trim()||typeof check.path!=='string')throw Error('Every exploratory check needs a supported kind, id and relative artifact path');
   await safePath(cwd,check.path);
   for(const key of ['samplesheet','deliveries','receipts','reference'])if(check[key]!==undefined){if(typeof check[key]!=='string')throw Error(`${key} must be a relative project path`);await safePath(cwd,check[key]);}
  }
 }
 return{...body,goal:body.goal??'functional'};
}
export async function createServer(options:{runtime?:string;localDemo?:boolean;launch?:typeof launchWorker;analyzeDiagram?:(cwd:string,path?:string)=>Promise<Diagram>;diagramDebounceMs?:number;diagramIdleMs?:number}={}){
 const defaultControllerMode=controllerMode(process.env.IZS_STUDIO_CONTROLLER_MODE??'staged');
 if(options.localDemo && (config.host!=='127.0.0.1' || config.secureCookies || !config.localWorker))throw new Error('The local demo requires the local worker and a loopback API.');
 const runtime=options.localDemo ? resolve(ROOT,'.runtime/demo') : options.runtime??config.runtime;
 await mkdir(resolve(runtime,'projects'),{recursive:true});
 const store=new Store(resolve(runtime,'studio.sqlite'));
 try{store.openAccountMode(options.localDemo===true);}catch(error){store.close();throw error;}
 const app=Fastify({logger:false,bodyLimit:2_000_000});const launch=options.launch??launchWorker;
 const workflowEditor=new WorkflowEditor(store,resolve(runtime,'workflow-editor'),launch);
 const interrupted=store.db.prepare("SELECT id,sessionId,kind FROM jobs WHERE status IN ('running','queued')").all() as Array<{id:string;sessionId:string;kind:string}>;
 store.db.prepare("UPDATE jobs SET status='interrupted' WHERE status IN ('running','queued')").run();
 for(const job of interrupted)store.event(job.sessionId,'job',{id:job.id,kind:job.kind,status:'interrupted',message:'The server restarted before this operation finished. You can run it again.'});
 const listeners=new Map<string,Set<(event:StudioEvent)=>void>>();const connections=new Set<any>();const tasks:Array<{id:string;projectId:string;sessionId:string;request:any;abort:AbortController}>=[];let active:typeof tasks[number]|undefined,closing=false;let activeDone=Promise.resolve();
 const publish=(sessionId:string,kind:string,data:any)=>{const e=store.event(sessionId,kind,data);for(const listener of listeners.get(sessionId)??[])listener(e);};
 const workspace=(id:string)=>resolve(runtime,'projects',id);
 // Rebuild local launcher settings from the session stamped at job dispatch.
 // Custom launchers and container workers retain their own runtime checks.
 const localWorkerState=(projectId:string,sessionId?:string)=>{
  if(launch!==launchWorker||!config.localWorker||!sessionId)return;
  const session=store.sessions(projectId).find(row=>row.id===sessionId);
  if(session)return resolve(runtime,'agent-state',session.id);
 };
 const publishProject=(projectId:string,kind:string,data:unknown)=>{for(const session of store.sessions(projectId))publish(session.id,kind,data);};
 const diagramJobs=(jobs:Map<string,string>,status:string)=>{for(const [id,sessionId]of jobs){store.jobStatus(id,status);publish(sessionId,'job',{id,kind:'diagram',status,analysis:true,...(status==='running'?{startedAt:new Date().toISOString()}:{})});}};
 const runtimeFor=(id:string)=>store.artifact(id,'runtime')??{version:config.nextflow,parser:config.parser};
 const runMatches=async(id:string,path:string,hash:string,diagram:Diagram)=>{
  const profile=runtimeFor(id),run=diagram.run;
  return !!run&&run.entry===path&&run.version===profile.version&&run.parser===profile.parser&&diagram.sourceHash===hash&&
   run.projectHash===await projectHash(workspace(id)).catch(()=>undefined);
 };
 const liveDiagrams=new LiveDiagrams({workspace,state:id=>resolve(runtime,'diagram-state',id),previous:id=>store.artifact(id,'diagram'),
  // The compatibility endpoint is the only Studio consumer of native DAG files.
  // Read them only when explicitly requested and the language server had no preview.
  runDiagram:async(id,path,hash,sessionId)=>{
   const cwd=workspace(id),profile=runtimeFor(id),identity={sourceHash:hash,projectHash:await projectHash(cwd)};
   const prior=store.artifact(id,'validation_input'),validation=store.artifact(id,'validation');
   if(validation&&prior?.id===validation.id&&prior?.projectHash===identity.projectHash&&
      validation.version===profile.version&&validation.parser===profile.parser){
    const result=await readNextflowRunDiagram(cwd,validation,identity,path);
    if(result)return result;
   }
   const retained=await retainedRunDiagram(resolve(runtime,'agent-state',sessionId),identity,profile,path);
   if(retained)return retained;
   const saved=store.artifact(id,'run_diagram') as Diagram|null;
   if(saved&&await runMatches(id,path,hash,saved))return saved;
  },
  publish:(id,data)=>{store.saveArtifact(id,'diagram',data);publishProject(id,'diagram',data);},started:jobs=>diagramJobs(jobs,'running'),finished:jobs=>diagramJobs(jobs,'done'),cancelled:jobs=>diagramJobs(jobs,'cancelled'),...(options.analyzeDiagram?{session:(cwd:string)=>({diagram:(path?:string)=>options.analyzeDiagram!(cwd,path),close:()=>{}})}:{}),debounceMs:options.diagramDebounceMs,idleMs:options.diagramIdleMs});
 const changed=(projectId:string,data:{sourceHash:string;paths:string[]})=>{
  store.saveArtifact(projectId,'source_revision',{...data,updatedAt:new Date().toISOString()});
  publishProject(projectId,'files_changed',data);
 };
 const reservations=new Map<string,Promise<unknown>>();
 const busy=(id:string)=>reservations.has(id)||active?.projectId===id||tasks.some(t=>t.projectId===id);
 async function withProjectWrite<T>(id:string,action:()=>Promise<T>){
  if(closing||busy(id))throw editorConflict('Wait for the current project operation to finish.');
  const pending=Promise.resolve().then(async()=>{await workflowEditor.recover(id,workspace(id));return action();});
  reservations.set(id,pending);
  try{return await pending;}finally{reservations.delete(id);}
 }
 async function drain(){if(active||closing)return;const task=tasks.shift();if(!task)return;let complete!:()=>void;activeDone=new Promise(r=>complete=r);active=task;store.jobStatus(task.id,'running');publish(task.sessionId,'job',{id:task.id,status:'running',kind:task.request.kind,startedAt:new Date().toISOString(),controllerMode:task.request.options?.controllerMode??'legacy'});
  try{
   const priorProjectHash=task.request.kind==='validate'&&task.request.options?.mode!=='lint'?await projectHash(task.request.cwd).catch(()=>undefined):undefined;
   const result=await launch(task.request,(kind,data)=>{if(kind==='files_changed'){if(task.request.options?.liveUpdates&&typeof data?.sourceHash==='string')changed(task.projectId,{sourceHash:data.sourceHash,paths:Array.isArray(data.paths)?data.paths:[]});return;}if(kind==='workflow_requirements'){const previous=store.artifact(task.projectId,'workflow_verification');if(previous)store.saveArtifact(task.projectId,'workflow_verification',{...previous,stale:true,status:'BLOCKED',complete:false});}if(['validation','diagram','witness','requirements','knowledge_completion','controller_progress','workflow_requirements','workflow_verification'].includes(kind)){if(kind==='diagram'&&data.stale){const previous=store.artifact(task.projectId,'diagram');if(previous?.mermaid)data={...previous,stale:true,error:data.error};}if(kind==='workflow_verification')data={...data,sessionId:task.sessionId};store.saveArtifact(task.projectId,kind,data);}if(kind==='assistant')store.message(task.sessionId,'assistant',data.text);publish(task.sessionId,kind,data);},task.abort.signal);store.touch(task.projectId);store.jobStatus(task.id,'done');publish(task.sessionId,'job',{id:task.id,status:'done',kind:task.request.kind,controllerMode:task.request.options?.controllerMode??'legacy',result:task.request.kind==='chat'?{calls:result.calls}:undefined});
   if(priorProjectHash&&result?.status==='PASS'&&!task.abort.signal.aborted){
    store.saveArtifact(task.projectId,'validation_input',{id:result.id,projectHash:priorProjectHash});
   }
  }
  catch(e:any){const status=task.abort.signal.aborted?'cancelled':'error';store.jobStatus(task.id,status);publish(task.sessionId,'job',{id:task.id,status,message:e.message,kind:task.request.kind,controllerMode:task.request.options?.controllerMode??'legacy'});}
  finally{active=undefined;complete();void drain();}
 }
 function enqueue(session:any,kind:string,payload:any){if(reservations.has(session.projectId))throw editorConflict('Wait for the current project edit or check to finish.');payload={...payload,options:{...runtimeFor(session.projectId),...payload.options}};const id=store.job(session.id,kind,payload);const task={id,projectId:session.projectId,sessionId:session.id,request:{kind,cwd:workspace(session.projectId),state:resolve(runtime,'agent-state',session.id),sessionId:session.id,...payload},abort:new AbortController()};tasks.push(task);publish(session.id,'job',{id,status:'queued',kind});void drain();return{id,status:'queued'};}
 app.addContentTypeParser('application/zip',{parseAs:'buffer',bodyLimit:25_000_000},(_req,body,done)=>done(null,body));
 app.addHook('onRequest',async(req,reply)=>{const origin=req.headers.origin;if(origin&&!config.origins.includes(origin))return reply.code(403).send({error:'Origin is not allowed'});if(origin){reply.header('Access-Control-Allow-Origin',origin).header('Access-Control-Allow-Credentials','true').header('Vary','Origin');}reply.header('X-Content-Type-Options','nosniff').header('Cache-Control','no-store');
  if(req.method==='OPTIONS')return reply.header('Access-Control-Allow-Methods','GET,POST,PUT,DELETE,OPTIONS').header('Access-Control-Allow-Headers','content-type,x-csrf-token,last-event-id').code(204).send();
  if(req.url.split('?')[0]==='/api/health'||req.url==='/api/auth/login')return;
  const token=req.headers.cookie?.match(/(?:^|;\s*)izs_session=([^;]+)/)?.[1]??'';const user=store.authenticate(token);if(!user)return reply.code(401).send({error:'Sign in to continue'});(req as any).user=user;(req as any).token=token;
  if(!['GET','HEAD'].includes(req.method)&&req.headers['x-csrf-token']!==user.csrf)return reply.code(403).send({error:'Session verification failed; reload and try again'});
 });
 app.setErrorHandler((error,req,reply)=>{reply.code((error as any).statusCode??400).send({error:(error as Error).message});});
 const user=(req:any)=>req.user as {id:string;username:string;csrf:string};
 const project=(req:any)=>{const p=store.project(user(req).id,req.params.id??req.params.projectId);if(!p)throw Object.assign(new Error('Project not found'),{statusCode:404});return p;};
 const session=(req:any)=>{const s=store.session(user(req).id,req.params.id);if(!s)throw Object.assign(new Error('Conversation not found'),{statusCode:404});return s;};
 app.get('/api/health',async()=>({ok:true,model:config.model,worker:config.localWorker?(process.platform==='darwin'?'local-sandbox':'trusted-local-development'):'container',nextflow:config.nextflow}));
 const attempts=new Map<string,{count:number;reset:number}>();
 app.post('/api/auth/login',async(req,reply)=>{const ip=req.ip;let attempt=attempts.get(ip);if(!attempt||attempt.reset<Date.now()){attempt={count:0,reset:Date.now()+60000};attempts.set(ip,attempt);}if(++attempt.count>10)return reply.code(429).send({error:'Too many sign-in attempts; try again in a minute'});if(attempts.size>1000)attempts.delete(attempts.keys().next().value!);const b=req.body as any;if(typeof b?.username!=='string'||typeof b?.password!=='string'||b.password.length>256)return reply.code(400).send({error:'Username and password are required'});const auth=store.login(b.username,b.password);if(!auth)return reply.code(401).send({error:'Incorrect username or password'});reply.header('Set-Cookie',`izs_session=${auth.token}; Path=/api; HttpOnly; SameSite=Lax; Max-Age=604800${config.secureCookies?'; Secure':''}`);return{user:auth.user,csrf:auth.csrf,defaultControllerMode};});
 app.get('/api/auth/me',async req=>({user:{id:user(req).id,username:user(req).username},csrf:user(req).csrf,defaultControllerMode}));
 app.post('/api/auth/logout',async(req,reply)=>{store.logout((req as any).token);reply.header('Set-Cookie','izs_session=; Path=/api; HttpOnly; SameSite=Lax; Max-Age=0');return{ok:true};});
 app.get('/api/projects',async req=>({projects:store.projects(user(req).id)}));
 app.post('/api/projects',async req=>{const b=req.body as any;if(typeof b?.name!=='string')throw new Error('A project name is required');const p=store.addProject(user(req).id,b.name);await mkdir(workspace(p.id),{recursive:true});return p;});
 app.post('/api/projects/:id/import',async req=>{const p=project(req);return withProjectWrite(p.id,async()=>{if((await files(workspace(p.id))).length)throw new Error('Import into an empty project to preserve existing files');if(req.headers['content-type']?.startsWith('application/zip'))await importZip(workspace(p.id),req.body as Buffer);else{const b=req.body as any;if(typeof b?.url!=='string')throw new Error('A repository URL is required');await importGit(workspace(p.id),b.url);}store.touch(p.id);return{files:await files(workspace(p.id))};});});
 app.get('/api/projects/:id/export',async(req,reply)=>{const p=project(req);return reply.header('Content-Type','application/zip').header('Content-Disposition','attachment; filename="nextflow-project.zip"').send(await exportZip(workspace(p.id)));});
 app.get('/api/projects/:id/files',async req=>{const p=project(req);return{files:await files(workspace(p.id)),sourceHash:await sourceHash(workspace(p.id))};});
 app.get('/api/projects/:id/file',async req=>{const p=project(req),q=req.query as any;return{text:await readText(workspace(p.id),String(q.path??''))};});
 app.put('/api/projects/:id/file',async req=>{const p=project(req),b=req.body as any;return withProjectWrite(p.id,async()=>{if(typeof b?.path!=='string'||typeof b?.text!=='string')throw new Error('File path and text are required');await saveText(workspace(p.id),b.path,b.text);store.touch(p.id);if(store.sessions(p.id).length)changed(p.id,{sourceHash:await sourceHash(workspace(p.id)),paths:[b.path]});return{ok:true};});});
 app.get('/api/projects/:id/workflow-editor',async req=>{
  const p=project(req),entry=(req.query as {entry?:string}).entry??'main.nf';
  const verification=editorObservation(store.artifact(p.id,'workflow_verification'),
    (session,id)=>store.observedCheck(p.id,session,id));
  const model=await workflowEditor.inspect(p.id,workspace(p.id),entry,runtimeFor(p.id),verification,localWorkerState(p.id,verification?.sessionId));
  if(!model.evidence){
   const history=store.artifact(p.id,historyKind);
   if(history?.revision===model.revision)model.evidence=history.evidence;
  }
  return model;
 });
 app.post('/api/projects/:id/workflow-editor/history',async req=>{
  const p=project(req),entry=(req.query as {entry?:string}).entry;
  return withProjectWrite(p.id,async()=>{
   const history=await editorHistory(workspace(p.id),runtimeFor(p.id),req.body,entry);
   if(verificationRevision(store.artifact(p.id,'workflow_verification'))===history.revision)
    throw editorConflict('Studio has already checked this workflow revision. Its records take priority.');
   store.saveArtifact(p.id,historyKind,history);
   return {ok:true};
  });
 });
 app.post('/api/projects/:id/workflow-editor/drafts',async req=>{
  const p=project(req),b=req.body as any;
  if(typeof b?.entry!=='string'||typeof b.revision!=='string')throw Error('Open a saved diagram revision before editing.');
  return withProjectWrite(p.id,()=>workflowEditor.draft(p.id,workspace(p.id),b.entry,runtimeFor(p.id),b.revision,b.operation));
 });
 app.get('/api/projects/:id/workflow-editor/drafts/:draft',async req=>workflowEditor.readDraft(project(req).id,(req.params as {draft:string}).draft));
 app.post('/api/projects/:id/workflow-editor/drafts/:draft/check',async req=>{
  const p=project(req),goal=(req.body as any)?.goal;
  if(goal!=='stub'&&goal!=='functional')throw Error('Choose a stub or functional check.');
  return withProjectWrite(p.id,()=>workflowEditor.check(p.id,workspace(p.id),(req.params as {draft:string}).draft,runtimeFor(p.id),goal));
 });
 app.post('/api/projects/:id/workflow-editor/cancel',async req=>{workflowEditor.cancel(project(req).id);return{ok:true};});
 for(const action of ['apply','undo'] as const)app.post('/api/projects/:id/workflow-editor/drafts/:draft/'+action,async req=>{
  const p=project(req);
  return withProjectWrite(p.id,async()=>{
   const result=await workflowEditor.apply(p.id,workspace(p.id),(req.params as {draft:string}).draft,runtimeFor(p.id),action==='undo');
   store.touch(p.id);
   if(store.sessions(p.id).length)changed(p.id,{sourceHash:await sourceHash(workspace(p.id)),paths:[result.path]});
   return result;
  });
 });
 app.get('/api/projects/:id/artifacts',async req=>{
  const p=project(req),cwd=workspace(p.id),profile=runtimeFor(p.id),current=await sourceHash(cwd);const d=store.artifact(p.id,'diagram') as Diagram|null;if(d&&(d.sourceHash!==current||d.run&&!await runMatches(p.id,d.run.entry,current,d))){d.stale=true;d.revisionHash=current;}
  const knowledge=store.artifact(p.id,'knowledge_completion');if(knowledge&&(knowledge.sourceHash!==current||knowledge.projectHash!==await projectHash(cwd)||knowledge.version!==profile.version||knowledge.parser!==profile.parser)){knowledge.stale=true;knowledge.status='BLOCKED';knowledge.detail='Source or inputs changed after this check. Run the workflow again to obtain current evidence.';}
  const verification=store.artifact(p.id,'workflow_verification');
  if(verification){
   let fresh=false;
   try{
    const identityRequest=verification.identityRequest;
    if(!verification.stale&&verification.identity&&identityRequest){
     const verifier=new WorkflowVerifier({cwd,state:resolve(runtime,'agent-state',verification.sessionId??''),localWorkerState:localWorkerState(p.id,verification.sessionId),version:profile.version,parser:profile.parser,goal:identityRequest.goal,paramsFile:identityRequest.paramsFile,entry:identityRequest.entry,runtime:identityRequest.runtime});
     const identity=await verifier.captureIdentity(identityRequest.mode,identityRequest.parameters,identityRequest.instrumentation,identityRequest.checks);fresh=evidenceMatches(verification.identity,identity);
    }
   }catch{}
   if(!fresh){verification.stale=true;verification.complete=false;verification.status='BLOCKED';verification.detail='Source, inputs, runtime or scientist request changed, or dependency coverage is incomplete. Verify the current workflow to obtain fresh evidence.';}
  }
  return{sourceHash:current,diagram:d,validation:store.artifact(p.id,'validation'),witness:store.artifact(p.id,'witness'),requirements:store.artifact(p.id,'requirements'),knowledge,runtime:profile,controllerProgress:store.artifact(p.id,'controller_progress'),workflowRequirements:store.artifact(p.id,'workflow_requirements'),workflowVerification:verification};
 });
 app.put('/api/projects/:id/runtime',async req=>{const p=project(req),b=req.body as any;return withProjectWrite(p.id,async()=>{if(!['26.04.6','26.10.5'].includes(b?.version)||!['v1','v2'].includes(b?.parser))throw new Error('Select an installed Nextflow version and v1/v2 syntax parser');const profile={version:b.version,parser:b.parser};store.saveArtifact(p.id,'runtime',profile);return profile;});});
 app.get('/api/projects/:id/sessions',async req=>({sessions:store.sessions(project(req).id)}));
 app.post('/api/projects/:id/sessions',async req=>store.addSession(project(req).id,String((req.body as any)?.title??'New conversation').slice(0,100)));
 app.get('/api/sessions/:id',async req=>{const s=session(req);const events=(store.db.prepare('SELECT * FROM events WHERE sessionId=? ORDER BY id DESC LIMIT 200').all(s.id) as any[]).reverse().map(e=>({...e,data:JSON.parse(e.data)}));const jobs=(store.db.prepare("SELECT id,kind,status,createdAt,payload FROM jobs WHERE sessionId=? ORDER BY CASE WHEN status IN ('running','queued') AND kind!='diagram' THEN 0 ELSE 1 END,createdAt DESC LIMIT 20").all(s.id) as any[]).map(({payload,...job})=>({...job,controllerMode:JSON.parse(payload).options?.controllerMode??'legacy',startedAt:(store.db.prepare("SELECT createdAt FROM events WHERE sessionId=? AND kind='job' AND json_extract(data,'$.id')=? AND json_extract(data,'$.status')='running' ORDER BY id LIMIT 1").get(s.id,job.id) as any)?.createdAt}));return{session:s,messages:store.messages(s.id),events,lastEventId:events.at(-1)?.id??0,jobs};});
 app.post('/api/sessions/:id/messages',async req=>{
  const s=session(req),b=req.body as any;
  if(typeof b?.text!=='string'||!b.text.trim()||b.text.length>30000)throw new Error('Provide a request of 1..30,000 characters');
  rejectTrustedChecks(b);
  const mode=controllerMode(b.controllerMode===undefined?defaultControllerMode:b.controllerMode);
  if(b.goal!==undefined&&(mode!=='staged'||!['functional','stub'].includes(b.goal)))throw Error('Choose project tools or source stubs for workflow assistant checks');
  if(b.draftFirst!==undefined&&typeof b.draftFirst!=='boolean')throw Error('draftFirst must be a boolean');
  if(b.draftFirst&&mode!=='staged')throw Error('Draft-first creation requires the workflow assistant');
  if(busy(s.projectId))throw new Error('Wait for the current operation or stop it first');
  let prompt=b.text;
  if(b.node?.path){await safePath(workspace(s.projectId),b.node.path);prompt+=`\nSelected source location: ${b.node.path}:${Number(b.node.line)||1}.`;}
  store.message(s.id,'user',b.text);
  const previous=store.artifact(s.projectId,'workflow_verification');
  if(previous)store.saveArtifact(s.projectId,'workflow_verification',{...previous,stale:true,status:'BLOCKED',complete:false});
  const stagedOptions=mode==='staged'?{
   ...(b.goal===undefined?{}:{graphExecution:b.goal}),
   liveUpdates:true,
   focusedFileBatch:true,
   firstEntryDraft:true,
   requireWorkflowEntry:b.draftFirst===true,
   reasoning:config.thinking?'low':'off',
  }:{};
  return enqueue(s,'chat',{prompt,scientistRequest:b.text,options:{controllerMode:mode,...stagedOptions}});
 });
 app.post('/api/sessions/:id/verify',async req=>{const s=session(req);if(busy(s.projectId))throw Error('Wait for the current operation or stop it first');return enqueue(s,'verify',{options:await publicVerifyOptions(req.body??{},workspace(s.projectId))});});
 app.post('/api/sessions/:id/validate',async req=>{
  const s=session(req),b=req.body as any,cwd=workspace(s.projectId);
  if(!['lint','preview','stub','functional'].includes(b?.mode))throw new Error('Select lint, preview, stub, or functional execution');
  if(b.entry!==undefined)await assertWorkflowEntry(cwd,b.entry);
  const paramsFile=b.useProjectInputs===true&&(await files(cwd)).some(file=>file.path==='params.json')?'params.json':undefined;
  return enqueue(s,'validate',{options:{mode:b.mode,paramsFile,...(b.entry?{entry:b.entry}:{})}});
 });
 app.post('/api/sessions/:id/diagram',async req=>{const s=session(req),b=req.body as any,path=String(b?.path??'main.nf');await safePath(workspace(s.projectId),path);const id=store.job(s.id,'diagram',{options:{path}});publish(s.id,'job',{id,status:'queued',kind:'diagram',analysis:true});liveDiagrams.request({projectId:s.projectId,sessionId:s.id,path,jobId:id});return{id,status:'queued'};});
 app.post('/api/sessions/:id/cancel',async req=>{const s=session(req);if(active?.sessionId===s.id)active.abort.abort();for(let i=tasks.length-1;i>=0;i--)if(tasks[i].sessionId===s.id){const[t]=tasks.splice(i,1);store.jobStatus(t.id,'cancelled');publish(s.id,'job',{id:t.id,status:'cancelled',kind:t.request.kind});}liveDiagrams.cancelSession(s.id);return{ok:true};});
 app.get('/api/sessions/:id/events',async(req,reply)=>{const s=session(req),q=req.query as any;let after=Number(req.headers['last-event-id']??q.after??0);if(!Number.isSafeInteger(after)||after<0)after=0;reply.hijack();reply.raw.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-cache','Connection':'keep-alive',...(req.headers.origin?{'Access-Control-Allow-Origin':req.headers.origin,'Access-Control-Allow-Credentials':'true'}:{})});reply.raw.flushHeaders();connections.add(reply.raw);
  const send=(e:StudioEvent)=>{if(e.id<=after)return;after=e.id;reply.raw.write(`id: ${e.id}\ndata: ${JSON.stringify(e)}\n\n`);};
  const set=listeners.get(s.id)??new Set();listeners.set(s.id,set);set.add(send);for(const e of store.events(s.id,after))send(e);const heartbeat=setInterval(()=>reply.raw.write(': heartbeat\n\n'),15000);reply.raw.on('close',()=>{connections.delete(reply.raw);clearInterval(heartbeat);set.delete(send);if(!set.size)listeners.delete(s.id);});
 });
 app.addHook('preClose',async()=>{closing=true;liveDiagrams.close();workflowEditor.close();active?.abort.abort();for(const connection of connections)connection.end();});
 app.addHook('onClose',async()=>{await Promise.allSettled([activeDone,...reservations.values()]);for(const set of listeners.values())set.clear();store.close();});
 return{app,store};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){const{app}=await createServer();await app.listen({host:config.host,port:config.port});console.log(`IZS API listening at http://${config.host}:${config.port}`);for(const signal of ['SIGINT','SIGTERM'] as const)process.once(signal,()=>{void app.close().then(()=>process.exit(0));});}
