import { mkdir,stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { config,ROOT } from './config.ts';
import { command } from './process.ts';
import { localSandbox } from './local-sandbox.ts';
import { localExecutionEnvironment } from './nextflow.ts';
import type {WorkerRequest} from './worker.ts';
export async function launchWorker(request:WorkerRequest,emit:(kind:string,data:any)=>void,signal?:AbortSignal,workerRoot=ROOT){
 const started=Date.now();
 if(request.kind==='chat')emit('worker_start',{kind:'chat',controllerMode:request.options?.controllerMode??'legacy',workerRoot:resolve(workerRoot)});
 await mkdir(request.state,{recursive:true});await mkdir(config.publicSources,{recursive:true});
 let exe:string,args:string[],env={...process.env};let result:any,workerError:string|undefined;
 if(config.localWorker){
  if(process.platform==='darwin'&&request.options?.studyIsolation===true){
   // The controller may hold scorer paths, credentials and experiment metadata.
   // Preserve only variables used for inference, public tooling and native execution.
   const keys=['PATH','LANG','LC_ALL','LC_CTYPE','TZ','JAVA_HOME','JAVA_BIN','NEXTFLOW_JAR','NEXTFLOW_LSP_JAR','NXF_OFFLINE','RG_BINARY','GRAPH_PYTHON','GRAPHIFY_CHECKOUT','GRAPH_DEPENDENCIES',
    'HOST','IZS_CONTROLLER_MODE','IZS_LOCAL_WORKER','IZS_TRUSTED_LOCAL_WORKER','IZS_PI_INFERENCE_PROFILE','IZS_KEV_URL','LLM_BASE_URL','LLM_MODEL','LLM_API_KEY','LLM_OUTPUT_TOKENS','LLM_CONTEXT_TOKENS','LLM_REQUEST_PROFILE','LLM_TOKEN_LIMIT_FIELD','LLM_ENABLE_THINKING','MAX_MODEL_CALLS','JOB_TIMEOUT_MS'];
   env={};
   for(const key of keys)if(process.env[key]!==undefined)env[key]=process.env[key];
   env.IZS_ISOLATED_STUDY_WORKER='1';
   env.PUBLIC_SOURCES_DIR=config.publicSources;
  }
  env.NEXTFLOW_VERSION=request.options?.version??config.nextflow;
  env.NXF_SYNTAX_PARSER=request.options?.parser??config.parser;
  Object.assign(env,localExecutionEnvironment(request.state,env));
  if(process.platform==='darwin'){
   const sandbox=await localSandbox(request.cwd,request.state,config.publicSources,process.env.IZS_READONLY_ORIGIN,resolve(workerRoot)!==resolve(ROOT)?workerRoot:undefined,request.options?.studyIsolation===true);
   exe='/usr/bin/sandbox-exec';args=['-f',sandbox.path,process.execPath,'--import','tsx',resolve(workerRoot,'backend/src/worker.ts')];
   env.HOME=request.state;env.NXF_HOME=resolve(request.state,'nextflow');env.XDG_CONFIG_HOME=resolve(request.state,'config');env.XDG_CACHE_HOME=resolve(request.state,'cache');
  }else{exe=process.execPath;args=['--import','tsx',resolve(workerRoot,'backend/src/worker.ts')];}
 }
 else{
  exe='docker';const id=`izs-${request.sessionId}-${Date.now()}`;
  const owner=await stat(request.cwd);
  args=['run','--rm','-i','--name',id,'--init','--user',`${owner.uid}:${owner.gid}`,'--cap-drop','ALL','--security-opt','no-new-privileges','--pids-limit','160','--cpus','2','--memory','4g','--read-only','--tmpfs','/tmp:rw,nosuid,size=512m','--add-host','host.docker.internal:host-gateway','--mount',`type=bind,source=${request.cwd},target=/workspace`,'--mount',`type=bind,source=${request.state},target=/state`,'--mount',`type=bind,source=${config.publicSources},target=/references,readonly`,'--env','LLM_BASE_URL','--env','LLM_MODEL','--env','LLM_API_KEY','--env','LLM_ENABLE_THINKING','--env','LLM_OUTPUT_TOKENS','--env','LLM_CONTEXT_TOKENS','--env','LLM_REQUEST_PROFILE','--env','LLM_TOKEN_LIMIT_FIELD','--env','IZS_PI_INFERENCE_PROFILE','--env','NXF_SYNTAX_PARSER','--env','NEXTFLOW_VERSION','--env','MAX_MODEL_CALLS',config.workerImage];
  if(config.workerNetwork)args.splice(1,0,'--network',config.workerNetwork);
  env.LLM_BASE_URL=config.modelUrl.replace(/\/\/(localhost|127\.0\.0\.1)(?=[:/])/,'//host.docker.internal');env.LLM_MODEL=config.model;env.LLM_API_KEY=config.modelKey;env.NEXTFLOW_VERSION=request.options?.version??config.nextflow;env.MAX_MODEL_CALLS=String(config.maxCalls);
  env.LLM_ENABLE_THINKING=String(config.thinking);
  env.LLM_OUTPUT_TOKENS=String(config.outputTokens);
  env.LLM_CONTEXT_TOKENS=String(config.context);
  env.LLM_REQUEST_PROFILE=config.requestProfile;
  if(config.tokenLimitField)env.LLM_TOKEN_LIMIT_FIELD=config.tokenLimitField;
  if(config.inferenceProfile)env.IZS_PI_INFERENCE_PROFILE=JSON.stringify(config.inferenceProfile);
  env.NXF_SYNTAX_PARSER=request.options?.parser??config.parser;
  request={...request,cwd:'/workspace',state:'/state'};
  const stop=()=>{void command('docker',['stop','--time','2',id],{cwd:ROOT,timeout:10000}).catch(()=>{});};signal?.addEventListener('abort',stop,{once:true});
  try{return await trackedRun();}finally{signal?.removeEventListener('abort',stop);await command('docker',['rm','--force',id],{cwd:ROOT,timeout:10000}).catch(()=>{});}
 }
 return trackedRun();
 async function trackedRun(){try{return await run();}finally{if(request.kind==='chat')emit('worker_end',{kind:'chat',elapsedMs:Date.now()-started,cancelled:!!signal?.aborted});}}
 async function run(){
  const r=await command(exe,args,{cwd:ROOT,env,stdin:JSON.stringify(request),signal,timeout:config.timeoutMs,onLine:line=>{if(!line.startsWith('IZS_EVENT '))return;try{const event=JSON.parse(line.slice(10));emit(event.kind,event.data);if(event.kind==='result')result=event.data;if(event.kind==='error')workerError=event.data.message;}catch{emit('error',{message:'Worker emitted an invalid event'});}}});
  if(signal?.aborted)throw new Error('Cancelled');
  if(r.code!==0||r.timedOut)throw new Error(r.timedOut?'Worker exceeded its execution deadline':(workerError||r.stderr||'Worker failed').slice(-2500));
  if(result===undefined)throw new Error('Worker exited without a result');return result;
 }
}
