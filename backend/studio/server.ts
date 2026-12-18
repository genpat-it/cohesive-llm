import {AsyncLocalStorage} from 'node:async_hooks';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import type {FastifyRequest} from 'fastify';
import {config,ROOT} from '../src/config.ts';
import {readText} from '../src/files.ts';
import {groovyLexicalProjection} from '../src/execution-analysis.ts';
import {assertWorkflowEntry,createServer} from '../src/server.ts';
import type {WorkerRequest} from '../src/worker.ts';
import {readdir} from 'node:fs/promises';
import {readdirSync} from 'node:fs';
import {localIntentModel} from './semantic-router.ts';
import {routeStudioTurn, targetsMainEntry, type ScientistRoute} from './intent.ts';

type Turn = {
  sessionId:string;
  projectId:string;
  text:string;
  decision:ScientistRoute;
  jobId?:string;
  manual?:boolean;
  entry?:string;
  studioNewEntry?:boolean;
};

function routeInfo({decision,manual,entry}:Turn) {
  return {...(!manual?{route:decision.mode,reason:decision.reason}:{}),...(entry?{workflowEntry:entry}:{})};
}

// Never replace an imported entry simply because the user asks for a new
// workflow. This chooses a destination only. The worker must create it exclusively.
async function draftDestination(cwd:string){
  const files=await readdir(cwd).catch(error=>{if(error.code==='ENOENT')return [];throw error;});
  const names=new Set(files.map(name=>name.toLowerCase()));
  if(!names.has('main.nf'))return 'main.nf';
  let name='workflow.nf';
  for(let n=2;names.has(name);n++)name='workflow-'+n+'.nf';
  return name;
}

/**
 * Studio-only adapter. Keep the existing authenticated message handler, project
 * queue, cancellation and worker. The evaluation pins the original server and
 * worker, so attach at the point where the queue saves its dispatch payload.
 * Request-local scope matters when different conversations post concurrently.
 */
export async function createStudioServer(options:Parameters<typeof createServer>[0]={}) {
  const server=await createServer(options);
  const {app,store}=server;
  // An explicit null means the existing client selected a legacy/staged mode.
  // An absent context must never give a discussion turn legacy write tools.
  const dispatch=new AsyncLocalStorage<Turn|null>();
  const byRequest=new WeakMap<FastifyRequest,Turn>();
  const scientistTurns=(sessionId:string)=>store.messages(sessionId).filter(m=>m.role==='user').map(m=>m.text);

  const runtime=options.localDemo?resolve(ROOT,'.runtime/demo'):options.runtime??config.runtime;
  const projectPath=(projectId:string)=>resolve(runtime,'projects',projectId);
  // A cancelled creation may never have written its entry. On reopening, use
  // the latest saved target, or the pending destination while a job is active.
  const entries=store.db.prepare("SELECT json_extract(payload,'$.options.entry') AS entry,status FROM jobs WHERE sessionId=? AND kind='chat' AND json_type(payload,'$.options.entry')='text' ORDER BY rowid DESC");
  async function sessionEntry(id:string,cwd:string,includePending=false){
    const checked=new Set<string>();
    for(const {entry,status} of entries.all(id)){
      if(typeof entry!=='string'||checked.has(entry))continue;
      if(includePending&&(status==='queued'||status==='running'))return entry;
      checked.add(entry);
      if(await assertWorkflowEntry(cwd,entry).then(()=>true,()=>false))return entry;
    }
  }

  // Checks launched outside the diagram also follow the current conversation.
  // An explicit file picked in the UI is validated by the authenticated handler.
  app.addHook('preHandler',async(req)=>{
    if(req.method!=='POST'||!['/api/sessions/:id/verify','/api/sessions/:id/validate'].includes(req.routeOptions.url??''))return;
    const body=req.body??{};
    if(typeof body!=='object'||Array.isArray(body)||'entry' in body)return;
    const {id}=req.params as {id:string};
    const owner=(req as FastifyRequest & {user:{id:string}}).user;
    const session=store.session(owner.id,id);
    if(!session)return;
    const entry=await sessionEntry(id,projectPath(session.projectId));
    if(entry)req.body={...body,entry};
  });

  const classifier=localIntentModel();
  app.addHook('onClose',async()=>classifier.close());
  let libraries:string[]=[];
  try{libraries=readdirSync(config.publicSources,{withFileTypes:true}).filter(d=>d.isDirectory()&&!d.name.startsWith('.')).map(d=>d.name);}
  catch{/* No configured reference library. */}

  app.addHook('preHandler',(req,reply,done)=>{
    if(req.method!=='POST'||req.routeOptions.url!=='/api/sessions/:id/messages')return done();
    const body=req.body as {controllerMode?:string;text?:string;goal?:string;draftFirst?:boolean;workflowEntry?:string;node?:{path?:string}}|null;
    // A manually selected workflow turn still needs the same entry decision.
    // Keep an explicit draft-first choice and the selected mode authoritative.
    const manual=body?.controllerMode==='staged';
    if(!manual&&body?.controllerMode!=='auto'&&body?.controllerMode!=='discussion')return dispatch.run(null,done);
    const {id} = req.params as {id:string};
    const owner=(req as FastifyRequest & {user:{id:string}}).user;
    const session=store.session(owner.id,id);
    if(!session)return reply.code(404).send({error:'Conversation not found'});
    if(typeof body.text!=='string'||!body.text.trim()||body.text.length>30000)
      return done(new Error('Provide a request of 1..30,000 characters'));
    if(body.draftFirst!==undefined&&typeof body.draftFirst!=='boolean')return done(new Error('draftFirst must be a boolean'));
    if(!manual&&body.draftFirst!==undefined)return done(new Error('Choose draft-first explicitly to require an entry workflow'));
    if(body.node?.path!==undefined&&(typeof body.node.path!=='string'||/[\r\n]/.test(body.node.path)))
      return done(new Error('Select one project file'));
    if(body.goal!==undefined&&((!manual&&body.controllerMode!=='auto')||!['functional','stub'].includes(body.goal)))
      return done(new Error('Choose a workflow check goal only in Auto or coding mode'));
    const text=body.text,prior=scientistTurns(id),cwd=projectPath(session.projectId);
    const accept=async(decision:ScientistRoute)=>{
      if(manual&&decision.mode!=='coding')decision={mode:'coding',reason:'Workflow mode selected'};
      const turn:Turn={sessionId:id,projectId:session.projectId,text,decision,manual};
      if(decision.mode==='discussion'){
        body.controllerMode='legacy';
        delete body.goal;
      }else{
        body.controllerMode='staged';
        if(body.workflowEntry!==undefined)await assertWorkflowEntry(cwd,body.workflowEntry);
        const explicitMain=targetsMainEntry(text);
        if(decision.entry==='create'&&body.draftFirst!==false){
          turn.entry=explicitMain?'main.nf':await draftDestination(cwd);
          turn.studioNewEntry=turn.entry!=='main.nf';
          body.draftFirst=true;
        }else{
          turn.entry=explicitMain?'main.nf':body.workflowEntry??await sessionEntry(id,cwd);
          // On an edit or check, protect an existing unnamed workflow. Never
          // require a new executable entry for modules, comments or missing files.
          if(decision.entry==='preserve'&&body.draftFirst===undefined){
            const entry=turn.entry??'main.nf';
            const source=await readText(cwd,entry).catch(()=>undefined);
            if(source!==undefined)turn.entry=entry;
            body.draftFirst=!!source&&/^\s*workflow\s*\{/m.test(groovyLexicalProjection(source,true).text);
          }
        }
      }
      if(req.raw.aborted||reply.sent)return;
      if(scientistTurns(id).length!==prior.length)throw Error('Conversation changed before dispatch');
      byRequest.set(req,turn);
      dispatch.run(turn,done);
    };
    if(body.controllerMode==='discussion')void accept({mode:'discussion',reason:'Read-only discussion selected'}).catch(done);
    else void routeStudioTurn(text,prior,classifier.score,libraries).then(accept).catch(done);
  });

  // One object is persisted and then enqueued. Do not patch the worker or
  // substitute a second launching path (local receipt checks use launch identity).
  // Only consecutive discussion turns in this session can supply source
  // hints. Earlier coding requests already live in the worker ledger.
  const recent=store.db.prepare(`SELECT json_extract(payload,'$.route') AS route,
    json_extract(payload,'$.scientistRequest') AS text FROM jobs
    WHERE sessionId=? AND kind='chat' ORDER BY rowid DESC LIMIT 6`);
  const authoringContext=(sessionId:string)=>{
    const discussion:string[]=[];
    for(const job of recent.all(sessionId)){
      if(job.route!=='discussion'||typeof job.text!=='string'||job.text.length>2000)break;
      discussion.unshift(job.text);
    }
    return {discussion};
  };
  const workflowProfile=(sessionId:string)=>({
    studioAuthoringContext:authoringContext(sessionId),knowledgeMode:'hybrid',engineMode:'durable',
    recoveryReasoning:'preserve',fixedResponseAllowance:true,
  } as const);
  const saveJob=store.job.bind(store);
  store.job=(sessionId,kind,payload)=>{
    const turn=dispatch.getStore();
    if(kind!=='chat')return saveJob(sessionId,kind,payload);
    const job=payload as Pick<WorkerRequest,'scientistRequest'|'options'|'prompt'>;
    if(turn===null){
      if(job.options.controllerMode==='staged')Object.assign(job.options,workflowProfile(sessionId));
      return saveJob(sessionId,kind,payload);
    }
    if(!turn||turn.jobId||turn.sessionId!==sessionId)throw Error('Missing or inconsistent Studio routing decision');
    if(job.scientistRequest!==turn.text)throw Error('Conversation changed before dispatch');
    // Keep the original question in the session and dispatch record. Pi's
    // discussion prompt uses scientistRequest directly, unlike staged coding.
    const history=turn.decision.mode==='discussion'?scientistTurns(sessionId):undefined;
    if(history&&history.at(-1)!==turn.text)throw Error('Conversation changed before dispatch');
    if(turn.decision.mode==='discussion'){
      const {version,parser}=job.options;
      job.options={
        version,parser,controllerMode:'legacy',taskMode:'discussion',
        discussionGrounding:'grounded',
        // Bound read-only searches even when worker calls are otherwise unlimited.
        maxCalls:Math.min(config.maxCalls || 16,16),studioDiscussionLimit:true,
        knowledgeMode:'hybrid',engineMode:'durable',recoveryReasoning:'preserve',
        reasoning:config.thinking?'low':'off',fixedResponseAllowance:true,
      };
    }else{
      // Reuse the staged workflow profile, keeping Studio's chosen execution
      // goal, runtime, live updates and authenticated conversation.
      Object.assign(job.options,workflowProfile(sessionId));
      if(turn.entry)job.options.entry=turn.entry;
      if(turn.studioNewEntry)job.options.studioNewEntry=true;
    }
    // Routing metadata belongs in the Studio record only, never the model prompt.
    const id=saveJob(sessionId,kind,{...job,...routeInfo(turn)});
    if(history){
      job.scientistRequest=job.prompt??turn.text;
      history[history.length-1]=job.scientistRequest;
      job.options.discussionHistory=history;
    }
    turn.jobId=id;
    return id;
  };

  // The original chat path invalidates the last verification before queueing.
  // Read-only discussion changes neither files nor the staged contract. Runtime,
  // dependency and source freshness checks on the artifacts endpoint still apply.
  const saveArtifact=store.saveArtifact.bind(store);
  store.saveArtifact=(projectId,kind,data)=>{
    const turn=dispatch.getStore();
    if(turn&&!turn.jobId&&turn.projectId===projectId&&turn.decision.mode==='discussion'
        &&kind==='workflow_verification'&&(data as {stale?:boolean})?.stale===true)return;
    saveArtifact(projectId,kind,data);
  };

  const savedRoute=store.db.prepare("SELECT json_extract(payload,'$.route') AS route,json_extract(payload,'$.reason') AS reason,json_extract(payload,'$.options.entry') AS workflowEntry FROM jobs WHERE sessionId=? AND id=?");
  const routeFields=(session:string,id:string)=>{
    const row=savedRoute.get(session,id);
    return {...(row?.route?{route:row.route,reason:row.reason}:{}),...(row?.workflowEntry?{workflowEntry:row.workflowEntry}:{})};
  };
  const event=store.event.bind(store);
  store.event=(sessionId,kind,data)=>{
    // Queued work can drain under a different HTTP request's async context.
    if(kind==='job'&&typeof data==='object'&&data&&'kind' in data&&data.kind==='chat'
      &&'id' in data&&typeof data.id==='string'){
      return event(sessionId,kind,{...data,...routeFields(sessionId,data.id)});
    }
    return event(sessionId,kind,data);
  };

  app.addHook('preSerialization',async(req,reply,payload)=>{
    if(reply.statusCode>=400||!payload||typeof payload!=='object')return payload;
    const path=req.routeOptions.url;
    if(path==='/api/auth/login'||path==='/api/auth/me')return {...payload,assistantRouting:true,newProjectGoal:'functional'};
    if(path==='/api/projects/:id/artifacts'){
      const {id}=req.params as {id:string};
      return {...payload,defaultGoal:store.artifact(id,'studio_default_goal')??'functional'};
    }
    const turn=byRequest.get(req);
    if(turn?.jobId&&'id' in payload&&payload.id===turn.jobId)return {...payload,...routeInfo(turn)};
    if(path==='/api/sessions/:id'&&'jobs' in payload&&Array.isArray(payload.jobs)&&'session' in payload){
      const {id}=req.params as {id:string};
      for(const job of payload.jobs){
        if(job.kind!=='chat')continue;
        Object.assign(job,routeFields(id,job.id));
      }
      const session=payload.session as {projectId:string};
      const workflowEntry=await sessionEntry(id,projectPath(session.projectId),true);
      if(workflowEntry)return {...payload,workflowEntry};
    }
    return payload;
  });
  return server;
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const demo = process.argv.includes('--demo');
  if (demo && (!config.localWorker || config.host !== '127.0.0.1' || config.secureCookies)) {
    throw new Error('The local demo needs HOST=127.0.0.1, IZS_LOCAL_WORKER=1 and COOKIE_SECURE=false.');
  }
  const {app}=await createStudioServer(demo ? {localDemo:true} : {});
  await app.listen({host:config.host,port:config.port});
  console.log(`IZS API listening at http://${config.host}:${config.port}`);
  for(const signal of ['SIGINT','SIGTERM'] as const)process.once(signal,()=>{void app.close().then(()=>process.exit(0));});
}
