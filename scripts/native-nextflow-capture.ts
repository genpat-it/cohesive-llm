/** Staged launcher transport. Legacy Nextflow invocations never enter this module. */
import {spawn} from 'node:child_process';
import {randomUUID,createHash} from 'node:crypto';
import {mkdir,writeFile,readFile,rename,stat,realpath} from 'node:fs/promises';
import {appendFileSync,createReadStream} from 'node:fs';
import {resolve,relative,dirname,join,isAbsolute} from 'node:path';
import {sourceHash} from '../backend/src/files.ts';
import {evidenceRevision} from '../backend/src/tool-evidence.ts';
import {localNextflowConfig} from '../backend/src/nextflow.ts';

const [version,parser,count,...rest]=process.argv.slice(2),prefix=rest.slice(0,Number(count)),requestedArgv=rest.slice(Number(count));
let argv=[...requestedArgv];
const root=process.env.IZS_NATIVE_CAPTURE_DIR;if(!root||!prefix.length)throw Error('Native capture requires a configured invocation directory');
const id=randomUUID(),directory=resolve(root,id),cwd=process.cwd(),sha=(value:Buffer|string)=>createHash('sha256').update(value).digest('hex');
await mkdir(directory,{recursive:true});
const artifacts={stdout:join(directory,'stdout.txt'),stderr:join(directory,'stderr.txt'),combined:join(directory,'combined.txt')};
for(const path of Object.values(artifacts))await writeFile(path,'');
let localOnlyConfig:undefined|{path:string;sha256:string};
if(process.env.IZS_NATIVE_LOCAL_ONLY==='1'&&argv.includes('run')){
 const text=localNextflowConfig();
 const path=join(directory,'local-only.config');await writeFile(path,text);localOnlyConfig={path,sha256:sha(text)};
 const at=argv.indexOf('run');argv.splice(at,0,'-c',path);
}
const commandAt=argv.findIndex(arg=>['run','lint'].includes(arg)),entryIndex=commandAt>=0?commandAt+1:-1,entryArgument=entryIndex>=0&&!argv[entryIndex]?.startsWith('-')?argv[entryIndex]:undefined;
const entry=entryArgument?resolve(cwd,entryArgument):undefined,mode=argv[commandAt]==='lint'?'lint':argv.includes('-preview')?'preview':argv.includes('-stub-run')?'stub':'functional';
const parametersAt=argv.findIndex(arg=>arg==='-params-file'),paramsFile=parametersAt>=0?argv[parametersAt+1]:undefined;
const issues:string[]=[],runtime:Record<string,unknown>={version,parser,nativePrefix:prefix};
for(const [name,path]of [['executable',prefix[0]],['jar',prefix.find(arg=>arg.endsWith('.jar'))]] as const){
 if(!path)continue;try{
  let actual=path;
  if(!isAbsolute(actual)){for(const folder of (process.env.PATH??'').split(':'))try{const candidate=resolve(folder,actual);if((await stat(candidate)).isFile()){actual=candidate;break;}}catch{}}
  actual=await realpath(actual);runtime[name]={path:actual,sha256:sha(await readFile(actual))};
 }catch{issues.push('Native runtime identity is incomplete: '+name);}
}
let entrySourceSha256:string|undefined,sourceIdentity:string|undefined,parametersIdentity:string|undefined;
try{if(entry){const bytes=await readFile(entry);entrySourceSha256=sha(bytes);if(bytes.length<=2_000_000)await writeFile(join(directory,'entry.nf'),bytes);else issues.push('Entry snapshot exceeds the controlled preview limit');}}catch{issues.push('Entry source snapshot unavailable');}
try{sourceIdentity=await sourceHash(cwd);}catch{issues.push('Project source identity unavailable');}
try{parametersIdentity=sha(JSON.stringify([argv,paramsFile?sha(await readFile(resolve(cwd,paramsFile))):null]));}catch{issues.push('Parameter-file identity unavailable');}
const configFiles=requestedArgv.flatMap((arg,index)=>['-c','-C'].includes(arg)&&requestedArgv[index+1]?[requestedArgv[index+1]]:[]);
const revisionOptions=entry?{entry:relative(cwd,entry),mode,instrumentation:'untouched',runtime,executionConfig:{configFiles,localOnlyConfigSha256:localOnlyConfig?.sha256}}:undefined;
const revision=entry?await evidenceRevision(cwd,version,parser,paramsFile,revisionOptions).catch(()=>undefined):undefined;
const receipt:any={protocol:'native-bash-capture-v1',id,cwd,argv,requestedArgv,localOnlyConfig,nativePrefix:prefix,entry:entryArgument,entryPath:entry,entrySourceSha256,sourceHash:sourceIdentity,parametersIdentity,paramsFile,revisionOptions,version,parser,mode,runtime,revision,artifacts,issues,startedAt:new Date().toISOString(),completed:false,launchStatus:'PENDING',exitCode:null,scope:'Actual native launch and raw streams before shell pipes; no fresh-artifact or scientific verdict.'};
const save=async()=>{const target=join(directory,'receipt.json'),temporary=target+'.tmp';await writeFile(temporary,JSON.stringify(receipt,null,2));await rename(temporary,target);};
await save();
if(localOnlyConfig&&requestedArgv.some(arg=>/^-with-(?:docker|singularity|apptainer|podman|charliecloud|conda)(?:=|$)/.test(arg))){receipt.completed=true;receipt.launchStatus='NOT_STARTED';receipt.error='Explicit container/environment activation is blocked by the selected native local-worker policy';receipt.finishedAt=new Date().toISOString();await save();console.error(receipt.error);process.exit(2);}
let signalReceived:string|undefined;
const child=spawn(prefix[0],[...prefix.slice(1),...argv],{cwd,env:{...process.env,IZS_NATIVE_CAPTURE_DIR:undefined},stdio:['inherit','pipe','pipe'],detached:false});
const forward=(stream:'stdout'|'stderr',chunk:Buffer)=>{
 appendFileSync(artifacts[stream],chunk);appendFileSync(artifacts.combined,chunk);
 const output=stream==='stdout'?process.stdout:process.stderr;output.write(chunk);
};
child.stdout.on('data',chunk=>forward('stdout',chunk));child.stderr.on('data',chunk=>forward('stderr',chunk));
let killTimer:ReturnType<typeof setTimeout>|undefined;
const stop=(signal:NodeJS.Signals)=>{try{child.kill(signal);}catch{}if(!killTimer){killTimer=setTimeout(()=>{try{child.kill('SIGKILL');}catch{}},1500);killTimer.unref();}};
for(const name of ['SIGTERM','SIGINT','SIGHUP'] as const)process.on(name,()=>{signalReceived=name;stop(name);});
process.on('exit',()=>{try{child.kill('SIGKILL');}catch{}});
for(const output of [process.stdout,process.stderr])output.on('error',(error:any)=>{if(error.code==='EPIPE'){signalReceived='SIGPIPE';stop('SIGPIPE');}else throw error;});
const exited=await new Promise<{code:number|null;signal:string|null;error?:string}>(done=>{child.on('error',error=>done({code:null,signal:null,error:error.message}));child.on('close',(code,signal)=>done({code,signal}));});
if(killTimer)clearTimeout(killTimer);
receipt.completed=true;receipt.launchStatus=exited.error?'NOT_STARTED':'STARTED';receipt.exitCode=exited.code;receipt.signal=exited.signal??signalReceived;receipt.error=exited.error;receipt.finishedAt=new Date().toISOString();
receipt.afterRevision=entry?await evidenceRevision(cwd,version,parser,paramsFile,revisionOptions).catch(()=>undefined):undefined;
try{if(entry)receipt.entryAfterSha256=sha(await readFile(entry));}catch{}
for(const [name,path]of Object.entries(artifacts)){try{const hash=createHash('sha256');for await(const bytes of createReadStream(path))hash.update(bytes);receipt[name+'Sha256']=hash.digest('hex');}catch{}}
await save();
const signalCodes:Record<string,number>={SIGINT:2,SIGTERM:15,SIGHUP:1,SIGPIPE:13};
process.exitCode=exited.code??(receipt.signal?128+(signalCodes[receipt.signal]??1):1);
