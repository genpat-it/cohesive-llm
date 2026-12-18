import {firstEntryTool} from './first-entry-tool.ts';
import {appendFile,copyFile,mkdir,readFile,writeFile,lstat,readdir} from 'node:fs/promises';
import {createReadStream,constants} from 'node:fs';
import {createHash,randomUUID} from 'node:crypto';
import {dirname,relative,resolve,matchesGlob} from 'node:path';
import {files,safePath,sourceHash,projectHash,excluded,openProjectFile,isWorkspaceChange,retryWorkspaceRead,ProjectSymlink} from './files.ts';
import {requiredValidationMode,type ExecutionGoal} from './execution-scope.ts';
import {executionRuntime,type ExecutionRuntime} from './execution-runtime.ts';
import {pythonIO,pythonBindings,groovyLexicalProjection,forcedStubRunLine,withoutPureGroovyTypeReferences,groovyFileIO,isOutputDirectoryParameter,type PythonBinding} from './execution-analysis.ts';
import {selectEvidence,type EvidenceSelector} from './evidence-selector.ts';
import {boundedJsonText} from './bounded-json.ts';
import {parseWorkflowIntent} from './workflow-intent.ts';

const hash=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)??'null').digest('hex');
const excerpt=(text:string,limit:number)=>text.length<=limit?text:text.slice(0,Math.floor(limit*0.65))+'\n[excerpt; retrieve full evidence]\n'+text.slice(-Math.floor(limit*0.25));
export type EvidenceKind='inspection'|'execution'|'validation'|'observation'|'behavior'|'mutation'|'control';
export interface ExecutionRevisionOptions {
 localWorkerState?:string;
 entry?:string;parameters?:Record<string,unknown>;executionConfig?:Record<string,unknown>;runtime?:Record<string,unknown>|false;helperBindings?:PythonBinding[];
 mode?:string;instrumentation?:string;inputPaths?:string[];dependencyPaths?:string[];
}
export interface ExecutionCoverage {entry:string;dependencies:string[];inputs:string[];unknowns:string[];reusable:boolean}
export interface EvidenceRevision {sourceHash:string;projectHash:string;progressHash:string;inputHash:string;version:string;parser:string;dependencies:string[];workspaceIssue?:string;executionKey?:string;repairEnvironmentHash?:string;executionCoverage?:ExecutionCoverage;executionRuntime?:ExecutionRuntime}
/** Extended execution identities are reusable only with a known dependency closure.
 * Legacy callers retain their historical source/input comparison. */
export function evidenceMatches(a:EvidenceRevision,b:EvidenceRevision){
 if(a.workspaceIssue||b.workspaceIssue)return false;
 if(a.executionCoverage||b.executionCoverage)return !!a.executionCoverage?.reusable&&!!b.executionCoverage?.reusable&&!!a.executionKey&&a.executionKey===b.executionKey;
 return a.sourceHash===b.sourceHash&&a.inputHash===b.inputHash&&a.version===b.version&&a.parser===b.parser;
}
const canonical=(value:unknown):unknown=>Array.isArray(value)?value.map(canonical):value&&typeof value==='object'?Object.fromEntries(Object.entries(value).sort(([a],[b])=>a.localeCompare(b)).map(([key,item])=>[key,canonical(item)])):value;
export interface EvidenceEntry {
 version:1;id:string;session:string;toolCallId:string;tool:string;kind:EvidenceKind;at:string;
 before:EvidenceRevision;after:EvidenceRevision;isError:boolean;reportedStatus?:string;mode?:string;entryPath?:string;
 summary:string;input:string;artifact:string;sha256:string;subject:string;contentHash:string;semanticHash?:string;
 fullOutput?:{artifact:string;sha256:string;bytes:number};
 nativeOutputs?:Array<{nativeId:string;artifact:string;sha256:string;bytes:number}>;
}
const kindOf=(name:string):EvidenceKind=>['validate_nextflow','verify_workflow'].includes(name)?'validation':name==='observe_nextflow'?'observation':['test_behavior','run_nf_tests'].includes(name)?'behavior':['bash','native_capture'].includes(name)?'execution':['write','edit','copy_reference',firstEntryTool].includes(name)?'mutation':name==='engine_recovery'?'control':'inspection';

/** Dependency/input identity for progress, separate from the complete audit hashes.
 * Literal includes are followed conservatively. This is not a syntax/semantic validator.
 * Unrelated renamed scratch programs cannot reset a repeated main-workflow failure.
 */
export async function evidenceRevision(cwd:string,version:string,parser:string,paramsFile?:string,options?:ExecutionRevisionOptions):Promise<EvidenceRevision>{
 try{return await retryWorkspaceRead(()=>measureEvidenceRevision(cwd,version,parser,paramsFile,options));}catch(error){
  if(error instanceof ProjectSymlink)return unavailableWorkspaceRevision(version,parser,options?.entry,error.message);
  if(!isWorkspaceChange(error))throw error;
  return unavailableWorkspaceRevision(version,parser,options?.entry);
 }
}
export function unavailableWorkspaceRevision(version:string,parser:string,entry='main.nf',detail='Project files changed or could not be opened while retaining evidence.'):EvidenceRevision{
 const unavailable='unavailable-'+randomUUID(),workspaceIssue=detail.replace(/\.$/,'')+'. This revision cannot establish freshness.';
 return{sourceHash:unavailable,projectHash:unavailable,progressHash:unavailable,inputHash:unavailable,version,parser,dependencies:[],workspaceIssue,
  executionCoverage:{entry,dependencies:[],inputs:[],unknowns:[workspaceIssue],reusable:false}};
}
async function measureEvidenceRevision(cwd:string,version:string,parser:string,paramsFile?:string,options?:ExecutionRevisionOptions):Promise<EvidenceRevision>{
 const visible=await files(cwd),byPath=new Map(visible.map(f=>[f.path,f]));
 const dependencies=new Map<string,string>(),inputs=new Map<string,string>(),visited=new Set<string>();
 const bytes=async(path:string)=>{const {handle}=await openProjectFile(cwd,path);try{return await handle.readFile();}finally{await handle.close();}};
 const remember=async(path:string,target:Map<string,string>,executableMetadata=false)=>{
  if(!byPath.has(path))return;
  const {handle,info}=await openProjectFile(cwd,path);
  try{
   const digest=createHash('sha256');
   if(executableMetadata)digest.update(String(info.mode&0o111)+'\0');
   digest.update(await handle.readFile());
   const after=await handle.stat();
   if(info.ctimeMs!==after.ctimeMs||info.mtimeMs!==after.mtimeMs||info.size!==after.size)
    throw Object.assign(Error('Dependency changed while measuring execution evidence: '+path),{code:'ESTALE'});
   target.set(path,digest.digest('hex'));
  }finally{await handle.close();}
 };
 async function visit(path:string){
  if(visited.has(path)||!byPath.has(path))return;visited.add(path);await remember(path,dependencies);
  const source=(await bytes(path)).toString('utf8');
  // An extra conservative match in a comment can invalidate evidence, never grant a pass.
  for(const match of source.matchAll(/\b(?:from|includeConfig)\s*(['"])([^'"\r\n]+)\1/g)){
   const base=relative(cwd,resolve(cwd,dirname(path),match[2]));
   for(const candidate of [base,base+'.nf',base+'/main.nf'])if(byPath.has(candidate)){await visit(candidate);break;}
  }
 }
 await visit(options?.entry??'main.nf');await visit('nextflow.config');
 for(const f of visible)if(/^(bin|scripts|templates)\//.test(f.path))await remember(f.path,dependencies,true);
 const inputPaths=new Set(visible.filter(f=>f.path.startsWith('fixtures/')).map(f=>f.path));
 if(paramsFile&&byPath.has(paramsFile)){
  inputPaths.add(paramsFile);
  try{
   const walk=(value:any)=>{if(typeof value==='string'){const path=relative(cwd,resolve(cwd,value));if(byPath.has(path))inputPaths.add(path);}else if(Array.isArray(value))value.forEach(walk);else if(value&&typeof value==='object')Object.values(value).forEach(walk);};
   walk(JSON.parse((await bytes(paramsFile)).toString('utf8')));
  }catch{} // Raw parameter bytes below still invalidate the revision.
 }
 for(const path of [...inputPaths].sort())await remember(path,inputs);
 const inputHash=hash([...inputs].sort(([a],[b])=>a.localeCompare(b)));
 const [source,project]=await Promise.all([sourceHash(cwd),projectHash(cwd)]);
 const revision:EvidenceRevision={sourceHash:source,projectHash:project,progressHash:hash([version,parser,[...dependencies].sort(([a],[b])=>a.localeCompare(b)),inputHash]),inputHash,version,parser,dependencies:[...dependencies.keys()].sort()};
 if(!options)return revision;
 // Reuse the existing dependency/input maps. Audit hashes above remain complete;
 // the opt-in progress projection excludes unrelated programs and generated files.
 dependencies.clear();inputs.clear();visited.clear();
 const unknowns=new Set<string>(),sources=new Map<string,string>(),helpers=new Map<string,string>(),entry=options.entry??'main.nf';
 const configFiles=new Set(['nextflow.config']);
 let forcedStubRun=false;
 const local=(path:string,base='')=>relative(cwd,resolve(cwd,base,path));
 const unsafe=(path:string)=>path==='..'||path.startsWith('../')||path.startsWith('/')||path.split('/').some(part=>part.startsWith('.')&&part!=='.');
 async function dependency(path:string,required=true){
  if(visited.has(path))return;
  if(unsafe(path)||!byPath.has(path)){if(required)unknowns.add('unresolved dependency: '+path);return;}
  visited.add(path);await remember(path,dependencies,/^(bin|scripts|templates)\//.test(path));
  const rawText=(await bytes(path)).toString('utf8'),lexical=/\.(?:nf|config|groovy)$/.test(path)?groovyLexicalProjection(rawText):undefined,text=lexical?.text??rawText;
  if(path==='nextflow.config'&&(options!.mode??'functional')==='functional'&&forcedStubRunLine(rawText)!==undefined){
   forcedStubRun=true;
   unknowns.add('nextflow.config enables stubRun during functional validation');
  }
  for(const issue of lexical?.unknowns??[])unknowns.add(issue+' in '+path);
  if(!/\.(?:nf|config|groovy)$/.test(path)){
   helpers.set(path,text);
   if(!path.endsWith('.py')&&!['preview','lint'].includes(options!.mode??'functional')&&/\b(?:open|readFile|read_text|read_csv|loadtxt|source|require|import)\b/.test(text))unknowns.add('unresolved helper dependency or file access in '+path);
   return;
  }
  sources.set(path,text);
  for(const match of text.matchAll(/\b(?:include\s*\{[^}]*\}\s*from|includeConfig)\s*([^\r\n;]+)/g)){
   const literal=/^(['"])([^'"]+)\1\s*(.*)$/.exec(match[1].trim()),trailing=literal?.[3]??'';
   const isConfig=match[0].startsWith('includeConfig');
   const includeOptions=!isConfig&&/^(?:addParams|params)\s*\(/.test(trailing);
   if(!literal||/\$/.test(literal[2])||(!includeOptions&&!/^(?:\/\/.*|[}\s]*)$/.test(trailing))){
    unknowns.add('dynamic dependency in '+path);continue;
   }
   // The imported bytes still govern repair freshness even when their option
   // expressions cannot qualify a reusable execution receipt.
   if(includeOptions)unknowns.add('unanalysed include options in '+path);
   const base=local(literal[2],dirname(path)),found=[base,base+'.nf',base+'/main.nf'].find(candidate=>byPath.has(candidate));
   if(isConfig)configFiles.add(found??base);
   await dependency(found??base);
  }
  for(const match of text.matchAll(/\btemplate\s+([^\r\n;]+)/g)){
   const literal=/^(['"])([^'"]+)\1\s*$/.exec(match[1].trim());
   if(!literal||literal[2].includes('$')){unknowns.add('dynamic template in '+path);continue;}
   const candidates=[local('templates/'+literal[2],dirname(path)),local('templates/'+literal[2])];
   const found=candidates.filter(candidate=>byPath.has(candidate));if(!found.length)unknowns.add('unresolved template in '+path);for(const candidate of found)await dependency(candidate);
  }
  if(/\b(?:evaluate|GroovyShell|Class\.forName|System\.getenv|System\.getProperty|invokeMethod|execute|newInstance|toURL|toURI|getResourceAsStream)\s*\(|\benv\.|\bplugins\s*\{|\b(?:metaClass|classLoader)\b|\b(?:java|javax)\.nio\.|^\s*import\s+|\bnew\s+(?!File\b|java\.io\.File\b)[A-Za-z_]\w*(?:\.\w+)*\s*\(/m.test(withoutPureGroovyTypeReferences(text)))unknowns.add('dynamic code, unanalysed Java/Groovy class or plugin in '+path);
 }
 await dependency(entry);await dependency('nextflow.config',false);
 for(const path of options.dependencyPaths??[])await dependency(local(path));
 const configPaths=async(value:unknown):Promise<void>=>{if(typeof value==='string'){const path=local(value);configFiles.add(path);await dependency(path);}else if(Array.isArray(value))for(const item of value)await configPaths(item);else unknowns.add('unresolved execution config path');};
 for(const [name,value]of Object.entries(options.executionConfig??{}))if(/^(?:configFiles?|configs)$/i.test(name))await configPaths(value);
 for(const file of visible)if(/^(bin|scripts|templates)\//.test(file.path)&&!/(?:^|\/)__pycache__(?:\/|$)|\.pyc$/.test(file.path))await dependency(file.path);
 let parameters:Record<string,unknown>={};
 for(const text of sources.values())for(const match of text.matchAll(/\bparams\.([A-Za-z_]\w*)\s*=\s*(['"])([^'"\r\n]*)\2/g))if(!match[3].includes('$'))parameters[match[1]]=match[3];
 if(paramsFile){
  const path=local(paramsFile);
  if(byPath.has(path)){await remember(path,inputs);try{parameters={...parameters,...JSON.parse((await bytes(path)).toString('utf8'))};}catch{unknowns.add('unparsed parameter file: '+path);}}
  else unknowns.add('missing parameter file: '+path);
 }
 parameters={...parameters,...options.parameters};
 async function input(value:string,required=false){
  if(/^[a-z][a-z0-9+.-]*:\/\//i.test(value)||value.includes('$')){unknowns.add('external or dynamic input: '+value);return;}
  const path=local(value);
  if(unsafe(path)){unknowns.add('input outside project: '+value);return;}
  if(path===''){unknowns.add('project directory contents are not a closed input set');return;}
  const glob=/[*?{[]/.test(path);
  if(glob){
   // The safe project inventory excludes symlinks. Never silently reuse a
   // glob receipt when a newly matching symlink is absent from that inventory.
   const prefix=path.slice(0,path.search(/[*?{[]/)),base=prefix.slice(0,prefix.lastIndexOf('/'))||'.';
   const inspectLinks=async(directory:string,depth=0):Promise<void>=>{
    if(depth>14){unknowns.add('input glob directory depth is unresolved: '+value);return;}
    try{for(const item of await readdir(directory,{withFileTypes:true})){
     if(item.isSymbolicLink()){unknowns.add('input glob contains a symlink: '+value);continue;}
     if(excluded.has(item.name))continue;
     if(item.isDirectory())await inspectLinks(resolve(directory,item.name),depth+1);
    }}catch(e:any){if(e.code!=='ENOENT')unknowns.add('input glob traversal is unresolved: '+value);}
   };
   try{await inspectLinks(base==='.'?cwd:await safePath(cwd,base));}catch{unknowns.add('input glob root is unresolved: '+value);}
  }
  const selected=glob?visible.filter(file=>matchesGlob(file.path,path)).map(file=>file.path):byPath.has(path)?[path]:visible.filter(file=>file.path.startsWith(path+'/')).map(file=>file.path);
  if(!selected.length){if(required||glob)unknowns.add('unresolved input: '+value);return;}
  for(const file of selected)await remember(file,inputs);
 }
 const walk=async(value:unknown,key='')=>{
  if(isOutputDirectoryParameter(key)||/^outputs?$/i.test(key))return;
  if(typeof value==='string')await input(value,/input|reads|fasta|fastq|samplesheet|reference|genome|file|path/i.test(key)||/[\/.*?{[]/.test(value));
  else if(Array.isArray(value))for(const item of value)await walk(item,key);
  else if(value&&typeof value==='object')for(const [name,item]of Object.entries(value))await walk(item,name);
 };
 await walk(parameters);
 for(const path of options.inputPaths??[])await input(path,true);
 for(const [path,text]of sources){
  for(const match of text.matchAll(/\b(?:fromPath|fromFilePairs)\s*\(\s*([^,\r\n)]+)/g)){
   const expression=match[1].trim(),literal=/^(['"])([^'"]+)\1$/.exec(expression),parameter=/^params\.([A-Za-z_]\w*)$/.exec(expression);
   if(literal)await input(literal[2].replace(/\$(?:\{projectDir\}|projectDir\b)/g,'.'),true);
   else if(parameter&&Object.hasOwn(parameters,parameter[1]))await walk(parameters[parameter[1]],'input');
   else unknowns.add('dynamic input expression in '+path+': '+expression);
  }
  const fileIO=groovyFileIO(text,parameters);for(const value of fileIO.reads)await input(value,true);for(const issue of fileIO.unknowns)unknowns.add(issue+' in '+path);
 }
 const executionMode=!['preview','lint'].includes(options.mode??'functional');let needsPython=false,needsShell=false;
 const bindings:PythonBinding[]=[...options.helperBindings??[]];
 for(const [path,text]of sources){const detected=pythonBindings(text,parameters);needsPython ||=detected.python;for(const binding of detected.bindings){binding.path=local(binding.path);bindings.push(binding);await dependency(binding.path);}if(executionMode)for(const issue of detected.unknowns)unknowns.add(issue+' in '+path);if(/\bprocess\s+[A-Za-z_]\w*\s*\{/.test(text))needsShell=true;}
 for(const [path,text]of helpers)if(path.endsWith('.py')){
  needsPython=true;if(!executionMode)continue;const bound=bindings.filter(binding=>local(binding.path)===path);const analyses=(bound.length?bound:[undefined]).map(binding=>pythonIO(text,binding?.argv));
  for(const analysis of analyses){for(const value of analysis.reads)await input(value,true);for(const issue of analysis.unknowns)unknowns.add(issue+' in '+path);for(const module of analysis.imports)if(byPath.has(module+'.py')||byPath.has(module+'/__init__.py'))unknowns.add('project Python module shadows a standard import: '+module);}
 }
 if(executionMode&&needsShell){
  let sections=0;const bodies:Array<[string,string]>=[];for(const [path,text]of sources)for(const block of text.matchAll(/\b(?:script|shell|stub)\s*:\s*(?:"""([\s\S]*?)"""|'''([\s\S]*?)'''|"([^"\n]*)"|'([^'\n]*)')/g))bodies.push([path,block[1]??block[2]??block[3]??block[4]]);
  for(const [path,text]of helpers)if(path.includes('templates/')&&!path.endsWith('.py'))bodies.push([path,text]);
  for(const [path,body]of bodies){sections++;for(const line of body.split('\n').map(l=>l.trim()).filter(l=>l&&!l.startsWith('#')))if(!/^python(?:3(?:\.\d+)?)?\s+/.test(line)&&!(/^(?:echo|printf)\s+/.test(line)&&!/[\$`<|;&]/.test(line)))unknowns.add('process shell command is outside the bounded Python adapter in '+path);}
  if(!sections)unknowns.add('process shell command coverage is unresolved');
 }
 const measured=await executionRuntime({cwd,version,parser,localWorkerState:options.localWorkerState,python:needsPython&&executionMode,shell:needsShell&&executionMode,disabled:options.runtime===false});for(const issue of measured.unknowns)unknowns.add(issue);
 const sorted=(map:Map<string,string>)=>[...map].sort(([a],[b])=>a.localeCompare(b));
 const runtime=canonical({measured,extra:options.runtime||undefined,version,parser});
 // Invalidate pre-guard receipts, including the last-observed fallback, only for this conflict.
 const executionConfig=canonical(forcedStubRun?['forced-stub-run',options.executionConfig??{}]:options.executionConfig??{});
 const executionInputHash=hash([sorted(inputs),canonical(parameters)]);
 // Compare advisory evidence across edits to the candidate. A semantic
 // repair key still depends on the measured runtime and the actual bytes of
 // every resolved configuration, including CLI and includeConfig paths.
 const repairEnvironmentHash=hash([runtime,entry,executionConfig,[...configFiles].sort().map(path=>[path,dependencies.get(path)??null]),options.mode??'functional',options.instrumentation??'none']);
 const progressHash=hash([runtime,entry,sorted(dependencies),executionInputHash,executionConfig,options.mode??'functional',options.instrumentation??'none']);
 const executionCoverage:ExecutionCoverage={entry,dependencies:[...dependencies.keys()].sort(),inputs:[...inputs.keys()].sort(),unknowns:[...unknowns].sort(),reusable:unknowns.size===0};
 return{...revision,progressHash,repairEnvironmentHash,inputHash:executionInputHash,dependencies:executionCoverage.dependencies,executionCoverage,executionRuntime:measured,...(executionCoverage.reusable?{executionKey:progressHash}:{})};
}

/** Full records are immutable; context contains bounded views, never replacement gold. */
export class ToolEvidence {
 private entries:EvidenceEntry[]=[];
 private reserved=new Map<string,string>();
 private pending=new Map<string,{name:string;args:any;before:EvidenceRevision;session:string}>();
 private root:string;
 constructor(private state:string,private cwd:string,private revision:()=>Promise<EvidenceRevision>){this.root=resolve(state,'evidence');}
 async initialize(){
  await mkdir(resolve(this.root,'objects'),{recursive:true});
  try{const raw=await readFile(resolve(this.root,'index.jsonl'),'utf8');this.entries=raw.split('\n').filter(Boolean).map(line=>{const entry=JSON.parse(line);if(entry.version!==1||!/^ev-[a-f0-9-]+$/.test(entry.id))throw new Error('Invalid evidence index');return entry;});}catch(e:any){if(e.code!=='ENOENT')throw e;}
 }
 /** A tool can link to its own immutable record before returning its result.
  * Provider tool-call IDs can repeat after resumption. */
 reserveId(toolCallId:string){const id='ev-'+randomUUID();this.reserved.set(toolCallId,id);return id;}
 async start(id:string,name:string,args:any,session:string){this.pending.set(id,{name,args,before:await this.revision(),session});}
 async finish(id:string,name:string,result:any,isError:boolean,session:string){
  const pending=this.pending.get(id);this.pending.delete(id);
  const evidenceId=this.reserved.get(id)??'ev-'+randomUUID();this.reserved.delete(id);
  const after=await this.revision(),before=pending?.before??after,args=pending?.args??null;
  const kind=kindOf(name),details=result?.details;
  const reportedStatus=typeof details?.status==='string'?details.status:Array.isArray(details)&&details.length?details.some(d=>d.status==='FAIL')?'FAIL':details.every(d=>d.status==='PASS')?'PASS':'BLOCKED':undefined;
  const text=(result?.content??[]).filter((part:any)=>part.type==='text').map((part:any)=>part.text).join('\n');
  const entryPath=args?.entry??details?.entry??before.executionCoverage?.entry??'main.nf';
  const entry:EvidenceEntry={version:1,id:evidenceId,session:pending?.session??session,toolCallId:id,tool:name,kind,at:new Date().toISOString(),before,after,isError,reportedStatus,mode:details?.mode??details?.execution?.mode,entryPath,subject:JSON.stringify([name,name==='bash'?hash(args):args?.entry??args?.path??entryPath,args?.mode??null,before.version,before.parser]),summary:excerpt(text,1100),input:excerpt(JSON.stringify(args)??'null',350),contentHash:hash({content:result?.content,isError}),artifact:'',sha256:''};
  const fullPath=name==='bash'&&typeof details?.fullOutputPath==='string'?details.fullOutputPath:undefined;
  if(fullPath){
   const destination=resolve(this.root,'objects',entry.id+'-stdout.txt');
   await copyFile(fullPath,destination,constants.COPYFILE_EXCL);
   const digest=createHash('sha256');let size=0;for await(const chunk of createReadStream(destination)){digest.update(chunk);size+=chunk.length;}
   entry.fullOutput={artifact:relative(this.state,destination),sha256:digest.digest('hex'),bytes:size};
  }
  if(['bash','native_capture'].includes(name)&&Array.isArray(details?.nativeCaptures)){
   entry.nativeOutputs=[];
   for(const [index,capture]of details.nativeCaptures.entries()){
    if(typeof capture.id!=='string'||typeof capture.artifacts?.combined!=='string')continue;
    const source=resolve(capture.artifacts.combined),allowed=resolve(this.state,'native-bash')+'/';
    if(!source.startsWith(allowed))throw Error('Native capture is outside this owned state');
    const safe=await safePath(this.state,relative(this.state,source)),destination=resolve(this.root,'objects',entry.id+'-native-'+index+'.txt');
    await copyFile(safe,destination,constants.COPYFILE_EXCL);
    const digest=createHash('sha256');let size=0;for await(const chunk of createReadStream(destination)){digest.update(chunk);size+=chunk.length;}
    entry.nativeOutputs.push({nativeId:capture.id,artifact:relative(this.state,destination),sha256:digest.digest('hex'),bytes:size});
   }
  }
  // Only actual validation/observation values contribute to the recovery frontier.
  // IDs and scientific values remain intact; run directories are not scientific progress.
  if(['validation','observation','behavior'].includes(kind)){
   const normalize=(value:any):any=>Array.isArray(value)?value.map(normalize):value&&typeof value==='object'?Object.fromEntries(Object.entries(value).filter(([key])=>!['directory','elapsedMs','recordedAt','trace','log','stdout','stderr','sourceHash','projectHash','candidateSourceSha256','candidateProjectSha256'].includes(key)).map(([key,v])=>[key,normalize(v)])):typeof value==='string'?value.replaceAll(this.cwd,'<project>').replaceAll(this.state,'<state>').replace(/\/\.izs\/validation\/[^/]+\/work\/[a-f0-9]{2}\/[a-f0-9]+\//g,'/<work>/'):value;
   entry.semanticHash=hash(normalize({status:reportedStatus,isError,findings:details?.findings,observations:details?.observations,execution:details?.execution?.status,failures:details?.failures,checks:Array.isArray(details)?details.map(d=>({status:d.status,relation:d.relation,failures:d.failures})):Array.isArray(details?.checks)?details.checks.map((check:any)=>({id:check.id,status:check.status,failures:check.failures,issues:check.issues,expected:check.expected,observed:check.observed,counterexamples:check.counterexamples})):undefined,counterexamples:details?.counterexamples}));
  }
  const record=JSON.stringify({version:1,entry,args,result},null,2);
  entry.sha256=createHash('sha256').update(record).digest('hex');entry.artifact='evidence/objects/'+entry.sha256+'.json';
  try{await writeFile(resolve(this.state,entry.artifact),record,{flag:'wx'});}catch(e:any){if(e.code!=='EEXIST')throw e;}
  await appendFile(resolve(this.root,'index.jsonl'),JSON.stringify(entry)+'\n');this.entries.push(entry);
  return entry;
 }
 async control(data:unknown,session:string){const id='recovery-'+randomUUID();await this.start(id,'engine_recovery',data,session);return this.finish(id,'engine_recovery',{content:[{type:'text',text:JSON.stringify(data)}],details:data},false,session);}
 async recoveryHistory(){
  const states:Array<{progressHash:string;cause:string;reasoning:string;frontier:string;requirementsHash?:string;deliveryStateKey?:string}>=[];
  for(const entry of this.entries.filter(e=>e.tool==='engine_recovery')){
   let text='',offset=0;
   do{const page=await this.read({id:entry.id,offset,maxChars:12000});if(!('text' in page))throw new Error('Missing recovery evidence');text+=page.text;offset=page.nextOffset??0;}while(offset);
   const data=JSON.parse(text).result?.details;
   if(data&&['progressHash','cause','reasoning','frontier'].every(key=>typeof data[key]==='string'))states.push({progressHash:data.progressHash,cause:data.cause,reasoning:data.reasoning,frontier:data.frontier,...(typeof data.requirementsHash==='string'?{requirementsHash:data.requirementsHash}:{}),
    ...(typeof data.deliveryStateKey==='string'&&/^[a-f0-9]{64}$/.test(data.deliveryStateKey)?{deliveryStateKey:data.deliveryStateKey}:{})});
  }
  return states;
 }
 frontier(revision:EvidenceRevision){
  const latest=new Map<string,string>();for(const entry of this.entries){
   if(entry.before.progressHash!==revision.progressHash||!entry.semanticHash)continue;
   // A renamed, unreachable compiler probe is not a new workflow validation frontier.
   if(entry.kind==='validation'&&!revision.dependencies.includes(entry.entryPath??'main.nf'))continue;
   latest.set(entry.subject,entry.semanticHash);
  }
  return hash([...latest].sort(([a],[b])=>a.localeCompare(b)));
 }
 view(revision:EvidenceRevision,budget=5500,goal:ExecutionGoal='functional',focused=false){
  const current=(entry:EvidenceEntry)=>evidenceMatches(entry.before,revision)&&evidenceMatches(entry.after,revision);
  const latest=new Map<string,EvidenceEntry>();for(const entry of this.entries)latest.set(entry.subject,entry);
  const priority=(e:EvidenceEntry)=>requiredValidationMode(e.mode,goal)?e.isError||e.reportedStatus==='FAIL'?4:3:e.mode==='functional'&&goal==='stub'?0:e.isError?2:1;
  const ranked=[...latest.values()].sort((a,b)=>Number(current(b))-Number(current(a))||priority(b)-priority(a)||Number(['observation','validation','execution','behavior'].includes(b.kind))-Number(['observation','validation','execution','behavior'].includes(a.kind))||b.at.localeCompare(a.at));
  const {dependencies:_,...compactRevision}=revision;
  const focusedRevision={sourceHash:revision.sourceHash,projectHash:revision.projectHash,progressHash:revision.progressHash,inputHash:revision.inputHash,version:revision.version,parser:revision.parser,executionKey:revision.executionKey,executionCoverage:revision.executionCoverage?{reusable:revision.executionCoverage.reusable,unknownCount:revision.executionCoverage.unknowns.length}:undefined,runtimeIdentity:revision.executionRuntime?hash(revision.executionRuntime):undefined};
  const view:any={protocol:'pi-tool-evidence-v1',totalRecords:this.entries.length,revision:focused?focusedRevision:compactRevision,executionGoal:goal,entries:[],omitted:0,retrieval:'Use read_tool_evidence with an id for the full record, or without id to search/list records. part=output retrieves retained untruncated shell output. Offset pagination preserves the complete result. Status is tool-reported evidence, never a scientific pass by itself.'};
  for(const entry of ranked){const item=focused?{id:entry.id,tool:entry.tool,kind:entry.kind,validity:current(entry)?'CURRENT':'STALE',isError:entry.isError,reportedStatus:entry.reportedStatus,mode:entry.mode,additionalForThisGoal:entry.mode==='functional'&&goal==='stub',summary:excerpt(entry.summary,240)}:{id:entry.id,tool:entry.tool,kind:entry.kind,validity:current(entry)?'CURRENT':'STALE',isError:entry.isError,reportedStatus:entry.reportedStatus,mode:entry.mode,additionalForThisGoal:entry.mode==='functional'&&goal==='stub',sourceHash:entry.before.sourceHash,inputHash:entry.before.inputHash,input:entry.input,summary:entry.summary,artifact:entry.artifact,fullOutput:entry.fullOutput,...(entry.nativeOutputs?.length?{nativeOutputs:entry.nativeOutputs}: {})};view.entries.push(item);if(JSON.stringify(view).length>budget-100){view.entries.pop();continue;}}
  view.omitted=this.entries.length-view.entries.length;return view;
 }
 project(messages:any[],maxChars=6500){
  const key=(id:string,tool:string,contentHash:string)=>JSON.stringify([id,tool,contentHash]);
  const records=new Map(this.entries.map(entry=>[key(entry.toolCallId,entry.tool,entry.contentHash),entry]));
  return messages.map(message=>{
   if(message.role!=='toolResult')return message;
   // Most-recent matching call is safe across restored sessions with reused provider IDs.
   const entry=records.get(key(message.toolCallId,message.toolName,hash({content:message.content,isError:message.isError})));if(!entry)return message;
   return{...message,content:message.content.map((part:any)=>{
    if(part.type!=='text'||part.text.length<=maxChars&&!entry.fullOutput)return part;
    let observed:any;try{observed=JSON.parse(part.text);}catch{observed={text:part.text};}
    const readPart=entry.fullOutput?'output':'answer';
    const metadata={evidenceId:entry.id,isError:message.isError,read:`Full immutable result: read_tool_evidence id=${entry.id} part=${readPart}`,retrieval:{tool:'read_tool_evidence',id:entry.id,part:readPart}};
    // Reserve the exact retrieval pointer before compacting the tool payload.
    const observedBudget=maxChars-JSON.stringify({...metadata,observed:null}).length+4;
    const view=observedBudget>=512?JSON.parse(boundedJsonText(observed,observedBudget)):null;
    const text=JSON.stringify({...metadata,observed:view});
    return{...part,text:text.length<=maxChars?text:JSON.stringify(metadata)};
   })};
  });
 }
 /** Metadata only, for conservative controller-side history projections. */
 historyReferences({offset=0,limit=200}:{offset?:number;limit?:number}={}){
  if(!Number.isSafeInteger(offset)||offset<0||!Number.isSafeInteger(limit)||limit<1||limit>200)throw Error('Invalid evidence history page');
  const records=this.entries.slice(offset,offset+limit).map(entry=>({id:entry.id,toolCallId:entry.toolCallId,tool:entry.tool,contentHash:entry.contentHash,kind:entry.kind,isError:entry.isError,reportedStatus:entry.reportedStatus,mode:entry.mode,entryPath:entry.entryPath,subject:entry.subject,at:entry.at,sha256:entry.sha256,before:structuredClone(entry.before),after:structuredClone(entry.after)}));
  return{records,offset,nextOffset:offset+records.length<this.entries.length?offset+records.length:null,totalRecords:this.entries.length};
 }
 /** Search/list pages are bounded as complete serialized JSON, not per record.
  * Their offset counts matching records; raw ID pages still count characters. */
 references({query='',offset=0,maxChars=6000}:{query?:string;offset?:number;maxChars?:number}={}){
  maxChars=Math.min(maxChars,12000);
  if(typeof query!=='string'||!Number.isSafeInteger(offset)||offset<0||!Number.isSafeInteger(maxChars)||maxChars<512)throw Error('Evidence listings require maxChars from 512 to 12000 and a nonnegative record offset');
  const matches=this.entries.filter(entry=>!query||JSON.stringify(entry).toLowerCase().includes(query.toLowerCase())).reverse();
  const result:any={protocol:'pi-tool-evidence-v1',status:matches.length?'OBSERVED':'EMPTY',records:[],offset,nextOffset:null,totalRecords:this.entries.length,totalMatches:matches.length,omitted:matches.length,scope:'Compact observed evidence references; read an id for immutable full content. Listing offsets count records.'};
  for(let index=offset;index<matches.length;index++){
   const entry=matches[index],record:any={id:entry.id,tool:entry.tool.slice(0,80),kind:entry.kind,at:entry.at,isError:entry.isError,...(entry.reportedStatus?{reportedStatus:entry.reportedStatus.slice(0,40)}:{}),...(entry.mode?{mode:entry.mode.slice(0,40)}:{}),summary:excerpt(entry.summary,180)};
   result.records.push(record);result.nextOffset=index+1<matches.length?index+1:null;result.omitted=matches.length-result.records.length;
   if(JSON.stringify(result).length>maxChars){
    delete record.summary;
    if(JSON.stringify(result).length>maxChars)delete record.at;
    if(JSON.stringify(result).length<=maxChars)continue;
    if(result.records.length===1){
     result.records[0]={id:entry.id,tool:entry.tool.slice(0,40),isError:entry.isError,metadataOmitted:true};
     if(JSON.stringify(result).length<=maxChars)continue;
    }
    result.records.pop();result.nextOffset=index;result.omitted=matches.length-result.records.length;break;
   }
  }
  while(JSON.stringify(result).length>maxChars&&result.records.length>1){result.records.pop();result.nextOffset=offset+result.records.length;result.omitted=matches.length-result.records.length;}
  return result;
 }
 async read(args:{id?:string;query?:string;offset?:number;maxChars?:number;part?:'record'|'output'|'requirements'|'native'|'answer';nativeId?:string;selector?:EvidenceSelector}){
  const offset=args.offset??0,maxChars=Math.min(args.maxChars??6000,12000);
  if(!Number.isSafeInteger(offset)||offset<0||!Number.isSafeInteger(maxChars)||maxChars<1)throw new Error('Invalid evidence page');
  if(args.part==='requirements'){
   const text=await readFile(resolve(this.state,'scientist-requests.json'),'utf8');return args.selector?selectEvidence(text,args.selector,offset,maxChars):this.page(text,offset,maxChars);
  }
  if(!args.id){if(args.selector)throw Error('Select an evidence id before applying a structured selector');return this.references(args);}
  const entry=this.entries.find(e=>e.id===args.id);if(!entry)throw new Error('Unknown evidence id');
  if(entry.tool==='read_tool_evidence'&&args.part==='answer'&&!offset&&!args.selector){
   let original;
   try{original=JSON.parse(entry.input);}catch{}
   if(typeof original?.id==='string'&&original.id!==entry.id&&this.entries.some(e=>e.id===original.id)){
    return {id:entry.id,executed:false,detail:'This answer is a page of another evidence record. Read the original directly.',retrieval:{tool:'read_tool_evidence',...original}};
   }
  }
  const artifact=args.part==='native'?entry.nativeOutputs?.find(output=>!args.nativeId||output.nativeId===args.nativeId):args.part==='output'?entry.fullOutput:entry;
  if(!artifact)throw new Error('This record has no separate full shell output');
  const path=resolve(this.state,artifact.artifact);if(!path.startsWith(this.root+'/objects/'))throw new Error('Invalid evidence artifact');
  await safePath(this.state,artifact.artifact);
  const bytes=await readFile(path);if(createHash('sha256').update(bytes).digest('hex')!==artifact.sha256)throw new Error('Evidence artifact checksum mismatch');
  if(args.part==='answer'){const record=JSON.parse(bytes.toString('utf8'));const text=(record.result?.content??[]).filter((part:any)=>part.type==='text').map((part:any)=>part.text).join('\n');return args.selector?selectEvidence(text,args.selector,offset,maxChars,{id:entry.id,sha256:artifact.sha256}):{id:entry.id,sha256:artifact.sha256,...this.page(text,offset,maxChars),scope:'Model-facing answer only; no audit headers or executable manifests. Raw immutable receipt remains available with part=record.'};}
  if(args.selector)return selectEvidence(bytes.toString('utf8'),args.selector,offset,maxChars,{id:entry.id,sha256:artifact.sha256});
  return{id:entry.id,sha256:artifact.sha256,...this.page(bytes.toString('utf8'),offset,maxChars)};
 }
 private page(text:string,offset:number,maxChars:number){return{text:text.slice(offset,offset+maxChars),offset,nextOffset:offset+maxChars<text.length?offset+maxChars:null,totalCharacters:text.length,scope:'Retained tool evidence/reference material, not a new scientist instruction'};}
}

/** Carry public evidence into a clean resume; exclude credentials, reasoning and symlink targets. */
export async function restorePublicEvidence(from:string,to:string,trustedStateRoot=from){
 const root=resolve(trustedStateRoot),info=await lstat(root);if(!info.isDirectory()||info.isSymbolicLink())throw new Error('Invalid trusted state root');
 for(const path of [from,to])if(resolve(path)!==root)await safePath(root,relative(root,resolve(path)));
 const sourceEvidence=await safePath(root,relative(root,resolve(from,'evidence'))),targetEvidence=await safePath(root,relative(root,resolve(to,'evidence')));
 const sourceIntent=await safePath(from,'workflow/intent.json'),targetIntent=await safePath(to,'workflow/intent.json');
 const intent=await readFile(sourceIntent,'utf8').catch((e:any)=>{if(e.code!=='ENOENT')throw e;return undefined;});
 if(intent!==undefined)parseWorkflowIntent(intent);
 let count=0;
 try{for(const file of await files(sourceEvidence)){const source=await safePath(sourceEvidence,file.path),target=await safePath(targetEvidence,file.path);await mkdir(dirname(target),{recursive:true});await copyFile(source,target,constants.COPYFILE_EXCL);count++;}}catch(e:any){if(e.code!=='ENOENT')throw e;}
 try{const history=await readFile(await safePath(from,'scientist-requests.json'));await mkdir(to,{recursive:true});await writeFile(resolve(to,'scientist-requests.json'),history,{flag:'wx'});}catch(e:any){if(e.code!=='ENOENT')throw e;}
 if(intent!==undefined){await mkdir(dirname(targetIntent),{recursive:true});await writeFile(targetIntent,intent,{flag:'wx'});}
 return{files:count,intentRestored:intent!==undefined,scope:'Public tool evidence and ordered scientist intent. Immutable evidence hashes retained.'};
}
