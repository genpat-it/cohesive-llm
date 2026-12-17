import {readFile,realpath,access,mkdtemp,rm,stat} from 'node:fs/promises';
import {constants,createReadStream} from 'node:fs';
import {resolve,dirname,join,isAbsolute} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import {nextflowCommand,localExecutionEnvironment} from './nextflow.ts';
import {command} from './process.ts';
import {config} from './config.ts';

export interface RuntimeBinary {path:string;sha256:string;version:string;launcher?:{path:string;sha256:string}}
export interface ExecutionRuntime {protocol:'execution-runtime-v1';binaries:Record<string,RuntimeBinary>;configuration:Record<string,unknown>;unknowns:string[];measured:true}
const versions=new Map<string,Promise<string>>(),javaHomes=new Map<string,Promise<string|undefined>>(),binaryHashes=new Map<string,Promise<string>>();
const digest=(value:string)=>createHash('sha256').update(value).digest('hex');
async function hash(path:string){const signature=async()=>{const s=await stat(path,{bigint:true});return[path,s.dev,s.ino,s.size,s.mtimeNs,s.ctimeNs].join(':');},key=await signature();let observed=binaryHashes.get(key);if(!observed){observed=(async()=>{const h=createHash('sha256');for await(const bytes of createReadStream(path))h.update(bytes);if(await signature()!==key)throw Error('Runtime changed while fingerprinting: '+path);return h.digest('hex');})();binaryHashes.set(key,observed);observed.catch(()=>binaryHashes.delete(key));}return observed;}
async function findExecutable(name:string,cwd:string,path:string|undefined){
 const choices=isAbsolute(name)?[name]:name.includes('/')?[resolve(cwd,name)]:(path??'').split(':').map(p=>resolve(p||cwd,name));
 for(const path of choices)try{await access(path,constants.X_OK);return await realpath(path);}catch{}throw Error('Executable is unavailable: '+name);
}
function environment(){const env={...process.env};for(const name of ['JAVA_TOOL_OPTIONS','JDK_JAVA_OPTIONS','_JAVA_OPTIONS','PYTHONPATH','PYTHONHOME','PYTHONSTARTUP'])delete env[name];return env;}
async function version(key:string,exe:string,args:string[],cwd:string,env:NodeJS.ProcessEnv){
 let observed=versions.get(key);if(!observed){observed=command(exe,args,{cwd,env,timeout:15000}).then(r=>{if(r.code!==0||r.timedOut||r.truncated)throw Error('Runtime version probe did not complete: '+exe);return(r.stdout+'\n'+r.stderr).trim().slice(0,5000);});versions.set(key,observed);observed.catch(()=>versions.delete(key));}return observed;
}
/** Actual executable bytes/configuration, never a model-supplied runtime claim.
 * Version probes run outside the project with isolated temporary Nextflow state. */
export async function executionRuntime(options:{cwd:string;version:string;parser:string;localWorkerState?:string;python?:boolean;shell?:boolean;disabled?:boolean;toolPaths?:{java?:string;python?:string}}):Promise<ExecutionRuntime>{
 const runtimeEnv=options.localWorkerState?{...process.env,...localExecutionEnvironment(options.localWorkerState,process.env)}:process.env;
 const executable=(name:string,cwd:string)=>findExecutable(name,cwd,runtimeEnv.PATH);
 const binaries:Record<string,RuntimeBinary>={},unknowns:string[]=[],configuration:Record<string,unknown>={parser:options.parser,nextflowRequested:options.version,localExecutor:config.localWorker};
 for(const name of ['JAVA_HOME','JAVA_BIN','JAVA_TOOL_OPTIONS','JDK_JAVA_OPTIONS','_JAVA_OPTIONS','PYTHONPATH','PYTHONHOME','VIRTUAL_ENV','NXF_OPTS','NXF_JVM_ARGS','NXF_PLUGINS_DIR','NXF_DISABLE_PLUGINS','IZS_SCRATCH'])if(runtimeEnv[name]!==undefined)configuration[name+'Sha256']=digest(runtimeEnv[name]!);
 for(const name of ['JAVA_TOOL_OPTIONS','JDK_JAVA_OPTIONS','_JAVA_OPTIONS','PYTHONPATH','PYTHONHOME','NXF_OPTS','NXF_JVM_ARGS'])if(runtimeEnv[name])unknowns.push('runtime has unanalysed '+name);
 if(options.disabled)return{protocol:'execution-runtime-v1',binaries,configuration,unknowns:['Automatic runtime identification is disabled'],measured:true};
 const root=await mkdtemp(join(tmpdir(),'izs-runtime-')),env={...environment(),PATH:runtimeEnv.PATH};
 try{
  let javaPath:string|undefined,javaHash:string|undefined;
  try{
   const launcher=await executable(options.toolPaths?.java??process.env.JAVA_BIN??'java',options.cwd),launcherHash=await hash(launcher),key=JSON.stringify([launcher,launcherHash,configuration.JAVA_HOMESha256]);
   let home=javaHomes.get(key);if(!home){home=command(launcher,['-XshowSettings:properties','-version'],{cwd:root,env,timeout:15000}).then(r=>{if(r.code!==0||r.timedOut)throw Error('Java runtime properties unavailable');return /^\s*java\.home\s*=\s*(.+)$/m.exec(r.stdout+'\n'+r.stderr)?.[1].trim();});javaHomes.set(key,home);home.catch(()=>javaHomes.delete(key));}
   const actualHome=await home;javaPath=actualHome?await executable(join(actualHome,'bin','java'),root):launcher;javaHash=await hash(javaPath);
   const observed=await version(javaPath+javaHash,javaPath,['-version'],root,env);binaries.java={path:javaPath,sha256:javaHash,version:observed,...(javaPath!==launcher?{launcher:{path:launcher,sha256:launcherHash}}:{})};
   if(actualHome){for(const candidate of ['lib/server/libjvm.dylib','lib/server/libjvm.so','bin/server/jvm.dll'])try{const path=await realpath(join(actualHome,candidate));binaries.jvmLibrary={path,sha256:await hash(path),version:observed};break;}catch{}try{configuration.javaReleaseSha256=await hash(join(actualHome,'release'));}catch{}}
   if(!actualHome)unknowns.push('Java runtime home could not be established');
  }catch(e:any){unknowns.push(e.message);}
  try{
   // The isolated worker has a different home. Never run a JAR from its
   // writable home in the API, or substitute one from the API user's home.
   const nf=await nextflowCommand(options.version,runtimeEnv.IZS_SCRATCH,!options.localWorkerState||process.platform!=='darwin'),jarIndex=nf.args.indexOf('-jar'),artifact=await realpath(jarIndex>=0?nf.args[jarIndex+1]:nf.exe),artifactHash=await hash(artifact);
   configuration.nextflowCommand={executable:nf.exe,args:nf.args};if(jarIndex<0)unknowns.push('Nextflow launcher Java binding is not a direct identified JAR command');
   const exe=jarIndex>=0?javaPath??await executable(nf.exe,root):artifact,args=jarIndex>=0?[...nf.args,'-version']:['-version'];
   // Keep the exact worker JVM flags in the identity. The version probe
   // itself uses private scratch outside the worker's writable directory.
   const probeArgs=options.localWorkerState?args.map(arg=>arg.replace(/^(-D(?:java\.io|jna)\.tmpdir=).*$/,'$1'+root)):args;
   const observed=await version(JSON.stringify([artifact,artifactHash,javaHash]),exe,probeArgs,root,{...env,NXF_HOME:join(root,'nextflow'),NXF_OFFLINE:'true',NXF_DISABLE_CHECK_LATEST:'true'});binaries.nextflow={path:artifact,sha256:artifactHash,version:observed};
   if(!observed.includes(options.version))unknowns.push('Actual Nextflow version differs from the requested version');
  }catch(e:any){unknowns.push(e.message);}
  if(options.python)try{
   const path=await executable(options.toolPaths?.python??'python3',options.cwd),sha256=await hash(path),probe=await version(path+sha256,path,['-I','-c',"import sys,sysconfig,json; print(json.dumps(dict(version=sys.version,executable=sys.executable,prefix=sys.prefix,base_prefix=sys.base_prefix,libdir=sysconfig.get_config_var('LIBDIR'),library=sysconfig.get_config_var('LDLIBRARY'))))"],root,env),info=JSON.parse(probe);
   binaries.python={path,sha256,version:String(info.version)};configuration.python={prefix:info.prefix,basePrefix:info.base_prefix};
   if(info.libdir&&info.library){const candidates=[join(info.libdir,info.library),join(info.prefix,'Python')];let found=false;for(const library of candidates)try{const actual=await realpath(library);binaries.pythonLibrary={path:actual,sha256:await hash(actual),version:String(info.version)};found=true;break;}catch{}if(!found)unknowns.push('Python shared runtime library is unavailable');}
  }catch(e:any){unknowns.push(e.message);}
  if(options.shell)try{const path=await executable('/bin/bash',root),sha256=await hash(path);binaries.bash={path,sha256,version:await version(path+sha256,path,['--version'],root,env)};}catch(e:any){unknowns.push(e.message);}
 }finally{await rm(root,{recursive:true,force:true});}
 return{protocol:'execution-runtime-v1',binaries,configuration,unknowns:[...new Set(unknowns)].sort(),measured:true};
}
