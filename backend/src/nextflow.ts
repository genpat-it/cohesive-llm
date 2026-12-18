import { access, mkdir, open,readFile,realpath,writeFile,unlink } from 'node:fs/promises';
import { resolve, join,relative,isAbsolute,dirname } from 'node:path';
import { homedir } from 'node:os';
import { randomUUID,createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { config,ROOT } from './config.ts';
import { command } from './process.ts';
import { safePath,sourceHash } from './files.ts';
import { forcedStubRunLine } from './execution-analysis.ts';
import { auditPublicationLog } from './publication-audit.ts';
import type {Validation,Finding,SyntaxParser} from '../../shared/types.ts';
export function nextflowScratchEnvironment(path:string){
 return {IZS_SCRATCH:path,TMPDIR:path,TMP:path,TEMP:path,NXF_TEMP:path};
}

// Shared by the local launcher and the API's independent receipt remeasurement.
// Session state is assigned by Studio. Never use a command or path from a receipt.
export function localExecutionEnvironment(state:string,base:NodeJS.ProcessEnv){
 const PATH=[resolve(ROOT,'scripts'),resolve(ROOT,'.tools/bin'),dirname(process.execPath),resolve(ROOT,'.tools/bio/bin'),base.PATH].join(':');
 return {PATH,...(process.platform==='darwin'?nextflowScratchEnvironment(resolve(state,'scratch')):{})};
}

export function localNextflowConfig(scratch=process.env.IZS_SCRATCH){
 const localOnly="docker.enabled = false\nconda.enabled = false\nsingularity.enabled = false\napptainer.enabled = false\npodman.enabled = false\ncharliecloud.enabled = false\nprocess.executor = 'local'\n";
 if(!scratch)return localOnly;
 const quoted="'"+scratch.replace(/\\/g,'\\\\').replace(/'/g,"\\'")+"'";
 return localOnly+['TMPDIR','TMP','TEMP'].map(name=>'env.'+name+' = '+quoted+'\n').join('');
}

export function nativeScratchFailure(output:string){
 const lines=output.split('\n');
 const denied=/(?:operation not permitted|permission denied|accessdeniedexception|eacces|eperm)/i;
 const heredoc=lines.find(line=>/cannot create temp file for here.document/i.test(line)&&denied.test(line));
 if(heredoc)return heredoc.trim();
 const imageCache=lines.find(line=>/java\.io\.FileNotFoundException: \/(?:private\/)?(?:var\/folders\/[^\n]+\/T|(?:var\/)?tmp)\/imageio\d+\.tmp \(Operation not permitted\)/.test(line));
 if(imageCache)return imageCache.trim();
 return lines.find(line=>denied.test(line)&&/\/data\/CURRENT\b/.test(line)&&
  (/(?:\.nxf-|nxf-|collectFile)/i.test(line)||lines.some(detail=>/SortFileCollector|nextflow\.file\.FileCollector|CollectFileOp/.test(detail))))?.trim();
}

export function nativeResourceFailure(output:string){
 if(!/^ERROR ~ Error executing process\b/m.test(output))return;
 return /^Caused by:[ \t]*\r?\n[ \t]+(Process requirement exceeds available (?:memory|CPUs?)\s*--\s*req:\s*[^;\r\n]+;\s*avail:\s*[^\r\n]+)\r?$/mi.exec(output)?.[1];
}

function scratchJavaOptions(path:string){
 return ['-Djava.io.tmpdir='+path,'-Djna.tmpdir='+path];
}

export function taskJavaScratch(scratch:string,options?:string){
 const quote=scratch.includes('"')?"'":'"';
 if(scratch.includes(quote)||/[\r\n]/.test(scratch))return;
 return [options,quote+'-Djava.io.tmpdir='+scratch+quote].filter(Boolean).join(' ');
}

export function nativeTimeoutProgress(log:string){
 const report='[SIGTERM handler] DEBUG nextflow.Session - The following nodes are still active:\n';
 const boundary=log.lastIndexOf(report);
 if(boundary<0)return;
 const [nodes, ...shutdown]=log.slice(boundary+report.length).split('\n\n');
 const stats=/\[SIGTERM handler\] DEBUG n\.trace\.WorkflowStatsObserver - Workflow completed > WorkflowStats\[([^\r\n]*?)\]/.exec(shutdown.join('\n\n'))?.[1];
 if(!stats)return;
 const counter=(name:string)=>new RegExp(`\\b${name}Count=(\\d+)\\b`).exec(stats)?.[1];
 const awaitingStart=counter('submitted');
 if(awaitingStart===undefined)return;
 // submittedCount is an instantaneous queue size. Tasks that finished or
 // are running have already left that queue.
 const submitted=Number(awaitingStart)+Number(counter('running')??0)+Number(counter('succeeded')??0);
 const waiting=[];
 for(const section of nodes.split(/\n(?=\[process\] )/)){
  const owner=/^\[process\] ([\w:]+)\s*$/m.exec(section);
  if(!owner||!/^\s*status=ACTIVE\s*$/m.test(section))continue;
  const openInputs=[...section.matchAll(/^\s*port (\d+): \(queue\) OPEN\s*;/gm)].map(match=>Number(match[1]));
  if(openInputs.length)waiting.push({process:owner[1],openInputs});
 }
 return {submitted,waiting:waiting.slice(0,4)};
}

async function timeoutLogTail(path:string){
 const handle=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
 try{
  const info=await handle.stat();if(!info.isFile())return '';
  const size=info.size,buffer=Buffer.alloc(Math.min(size,64_000));
  const {bytesRead}=await handle.read({buffer,position:size-buffer.length});
  return buffer.toString('utf8',0,bytesRead);
 }finally{await handle.close();}
}

/** Use the first script frame of the matching native cause, rather than its outer caller. */
export function nativePipeFailureLine(log:string,entryPath:string){
 const cause=/^Caused by: groovy\.lang\.MissingMethodException: No signature of method: groovyx\.gpars\.dataflow\.Dataflow(?:Broadcast|Queue|Variable)\.or\(\) is applicable for argument types: \(ArrayList\)/m.exec(log);
 if(!cause)return;
 const stack=log.slice(cause.index,cause.index+8000);
 const frame=/^\s*at (_nf_script_[a-f0-9]+)\$[^\r\n(]+\(\1:(\d+)\)/m.exec(stack);
 if(!frame)return;
 const scripts=[...log.slice(0,cause.index).matchAll(/^\s+(_nf_script_[a-f0-9]+): ([^\r\n]+)$/gm)];
 const matching=scripts.filter(item=>item[1]===frame[1]);
 const line=Number(frame[2]);
 if(matching.length===1&&matching[0][2]===entryPath&&Number.isSafeInteger(line)&&line>0)return line;
}

export async function nextflowCommand(version=config.nextflow,scratch=process.env.IZS_SCRATCH,allowHome=true){
 try{const dist=resolve(ROOT,`.tools/nextflow-${version}-dist`);await access(dist);return {exe:dist,args:[]};}catch{}
 const candidates=[process.env.NEXTFLOW_JAR,resolve(ROOT,`.tools/nextflow-${version}.jar`),allowHome&&join(homedir(),`.nextflow/framework/${version}/nextflow-${version}-one.jar`)];
 for(const jar of candidates){if(!jar)continue;try{await access(jar);return {exe:process.env.JAVA_BIN??'java',args:[...(scratch?scratchJavaOptions(scratch):[]),'--add-opens=java.base/java.lang=ALL-UNNAMED','--add-opens=java.base/java.nio=ALL-UNNAMED','--add-opens=java.base/java.io=ALL-UNNAMED','--add-opens=java.base/java.util=ALL-UNNAMED','-jar',jar]};}catch{}}
 throw new Error(`Nextflow ${version} is not installed. Run scripts/install-tools.py.`);
}
 export async function validate(cwd:string,mode:Validation['mode']='lint',options:{entry?:string;version?:string;parser?:SyntaxParser;paramsFile?:string;parameters?:Record<string,unknown>;signal?:AbortSignal;timeout?:number;runtimeHome?:string;auditPublication?:boolean}={}):Promise<Validation>{
 const started=Date.now(),id=randomUUID(),hash=await sourceHash(cwd),version=options.version??config.nextflow,parser=options.parser??config.parser;
 if(mode==='lint'&&parser==='v1')return{id,sourceHash:hash,entry:options.entry??'main.nf',version,parser,mode,status:'BLOCKED',findings:[{kind:'compatibility',status:'BLOCKED',detail:'nextflow lint and the language server analyse strict syntax only. Use preview to compile this legacy DSL2 project with its selected v1 parser. No strict-syntax pass is inferred.'}],stdout:'',stderr:'',elapsedMs:Date.now()-started};
 try{
  if(mode==='functional'){
   const path='nextflow.config';
   const source=await readFile(await safePath(cwd,path),'utf8').catch(error=>{if(error.code==='ENOENT')return '';throw error;});
   const line=forcedStubRunLine(source);
   if(line!==undefined)return{id,sourceHash:hash,entry:options.entry??'main.nf',version,parser,mode,status:'BLOCKED',findings:[{
    kind:'forced_stub_run',status:'BLOCKED',path,line,
    detail:'nextflow.config enables stubRun = true. Nextflow would run process stubs. Choose Stub or disable stubRun for a functional run.'
   }],stdout:'',stderr:'',elapsedMs:Date.now()-started};
  }
  const scratch=process.env.IZS_SCRATCH;
  if(scratch){
   const probe=join(scratch,'native-write-'+id);
   try{await writeFile(probe,'native scratch probe',{flag:'wx'});await unlink(probe);}
   catch(error:any){return{id,sourceHash:hash,entry:options.entry??'main.nf',version,parser,mode,status:'BLOCKED',findings:[{kind:'native_scratch',status:'BLOCKED',detail:'Case-owned native scratch is unavailable: '+error.message}],stdout:'',stderr:'',elapsedMs:Date.now()-started};}
  }
  const local=(path:string)=>isAbsolute(path)?relative(cwd,path):path;
  const entry=local(options.entry??'main.nf'),entryPath=await safePath(cwd,entry),entryBefore=createHash('sha256').update(await readFile(entryPath)).digest('hex');const nf=await nextflowCommand(version);const logDir=resolve(cwd,'.izs/validation',id);await mkdir(logDir,{recursive:true});
  let paramsFile=options.paramsFile?await safePath(cwd,local(options.paramsFile)):undefined;
  if(options.parameters){const {writeFile}=await import('node:fs/promises');paramsFile=join(logDir,'params.json');await writeFile(paramsFile,JSON.stringify(options.parameters));}
  const localConfig=join(logDir,'local-only.config');
  if(config.localWorker)await writeFile(localConfig,localNextflowConfig(scratch));
  const audit=options.auditPublication&&(mode==='functional'||mode==='stub'),nativeLog=join(logDir,'nextflow.log'),workDir=join(logDir,'work');
  const args=mode==='lint'?['lint','-o','json',entry]:[...(config.localWorker?['-c',localConfig]:[]),...(audit?['-trace','nextflow.processor.PublishDir,nextflow.file.FilePublisher']:[]),'-log',nativeLog,'run',entry,...(mode==='preview'?['-preview']:mode==='stub'?['-stub-run']:[]),'-ansi-log','false','-work-dir',workDir,'-with-trace',join(logDir,'trace.tsv'),'-with-dag',join(logDir,'dag.mmd'),...(paramsFile?['-params-file',paramsFile]:[])];
  const taskJavaOptions=scratch&&config.localWorker?taskJavaScratch(scratch,process.env.JAVA_TOOL_OPTIONS):undefined;
  const result=await command(nf.exe,[...nf.args,...args],{cwd,timeout:options.timeout??90000,signal:options.signal,env:{...process.env,...(taskJavaOptions?{JAVA_TOOL_OPTIONS:taskJavaOptions}:{}),NXF_SYNTAX_PARSER:parser,NXF_HOME:options.runtimeHome??process.env.NXF_HOME??resolve(ROOT,'.runtime/nextflow'),NXF_ANSI_LOG:'false',NXF_DISABLE_CHECK_LATEST:'true',NXF_OFFLINE:process.env.NXF_OFFLINE??'true'}});
  const findings:Finding[]=[];
  if(result.code!==0){
   const scratchIssue=scratch&&nativeScratchFailure(result.stderr+'\n'+result.stdout);
   if(scratchIssue)findings.push({kind:'native_scratch',status:'BLOCKED',detail:scratchIssue});
  }
  if(mode==='lint'){
   try{const parsed=JSON.parse(result.stdout);const entries=Array.isArray(parsed)?parsed:(parsed.diagnostics??[...(parsed.errors??[]),...(parsed.warnings??[]).map((w:any)=>({...w,severity:'warning'}))]);for(const item of entries){let path=item.path??item.file??item.filename??entry;if(isAbsolute(path))path=relative(await realpath(cwd),await realpath(path).catch(()=>path));const line=item.line??item.startLine??(item.range?.start?.line!==undefined?item.range.start.line+1:undefined);let detail=item.message??item.msg??JSON.stringify(item);if(line&&!path.startsWith('..')){try{const lines=(await readFile(await safePath(cwd,path),'utf8')).split('\n');detail+='\n'+lines.slice(Math.max(0,line-2),line+1).map((text,i)=>`${Math.max(1,line-1)+i}: ${text}`).join('\n');}catch{}}findings.push({kind:'compiler',status:item.severity==='warning'||item.severity===2?'NOT_RUN':'FAIL',detail,path,line});}}catch{if(result.code!==0)findings.push({kind:'compiler',status:'FAIL',detail:(result.stderr||result.stdout).slice(-6000),path:entry});}
  }
  if(result.timedOut){
   const progress=nativeTimeoutProgress(await timeoutLogTail(nativeLog).catch(()=>''));
   const queue=progress?.waiting[0];
   const detail='Validation exceeded its execution limit.'+(progress?(progress.submitted?
    ' Nextflow recorded at least '+progress.submitted+' task submissions before cancellation.':
    ' The shutdown counters show no submitted, running, or successfully completed tasks.'):'')+
    (queue?' '+queue.process+' was still active with queue input '+queue.openInputs[0]+' open.':'');
   findings.push({kind:'timeout',status:'BLOCKED',detail,...(progress?{observed:progress}:{})});
  }
  if(result.truncated)findings.push({kind:'incomplete_evidence',status:'BLOCKED',detail:'Execution output exceeded the capture limit.'});
  if(result.code!==0&&!findings.length){
   const output=result.stdout+'\n'+result.stderr,resources=nativeResourceFailure(output);
   if(resources)findings.push({kind:'native_resources',status:'BLOCKED',detail:resources});
   else{
    const location=/-- Check script '([^']+)' at line: (\d+)/.exec(output);
    findings.push({kind:'runtime',status:'FAIL',detail:output.slice(-9000),path:location?.[1]??entry,line:location?Number(location[2]):undefined});
   }
  }
  if(options.signal?.aborted)findings.push({kind:'cancelled',status:'BLOCKED',detail:'Validation was cancelled.'});
  const status=findings.some(f=>f.status==='BLOCKED')?'BLOCKED':result.code!==0||findings.some(f=>f.status==='FAIL')?'FAIL':'PASS';
  if(status==='PASS')findings.push({kind:mode,status:'PASS',detail:mode==='lint'?'Nextflow parsed and analysed the source.':mode==='stub'?'Source-owned stubs completed. Biological analysis was not evaluated.':mode==='preview'?'Workflow construction completed without running processes.':'Controlled execution completed; behavioural assertions are scored separately.'});
  if(scratch)findings.push({kind:'native_scratch_route',status:'NOT_RUN',detail:'Case-owned temporary path: '+scratch});
  const entryAfter=await readFile(entryPath).then(bytes=>createHash('sha256').update(bytes).digest('hex')).catch(()=>undefined);
  const publication=audit&&status==='PASS'?await auditPublicationLog(nativeLog,cwd):undefined;
  if(status==='FAIL'&&parser==='v1'&&entryAfter===entryBefore&&
     /(?:^|\n)Missing process or function or\(/.test(result.stdout+'\n'+result.stderr)){
   const canonical=await realpath(entryPath).catch(()=>undefined);
   const line=canonical?nativePipeFailureLine(await timeoutLogTail(nativeLog).catch(()=>''),canonical):undefined;
   const failure=findings.find(finding=>finding.kind==='runtime'&&finding.status==='FAIL');
   if(line&&failure)failure.observed={kind:'dataflow_pipe_failure',path:entry,line};
  }
  return{id,sourceHash:hash,entry,...(entryAfter===entryBefore?{entrySourceSha256:entryBefore}:{}),version,parser,mode,status,findings,stdout:result.stdout,stderr:result.stderr,elapsedMs:Date.now()-started,...(publication?{publication}:{})};
 }catch(e:any){return{id,sourceHash:hash,entry:options.entry??'main.nf',version,parser,mode,status:'BLOCKED',findings:[{kind:'environment',status:'BLOCKED',detail:e.message}],stdout:'',stderr:'',elapsedMs:Date.now()-started};}
}
