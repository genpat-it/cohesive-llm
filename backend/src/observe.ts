import {mkdir,readFile,writeFile,copyFile,readdir,lstat,stat,unlink} from 'node:fs/promises';
import {createReadStream} from 'node:fs';
import {resolve,dirname,relative,isAbsolute,matchesGlob} from 'node:path';
import {randomUUID,createHash} from 'node:crypto';
import {files,safePath,readText} from './files.ts';
import {inspectNextflow,inspectNextflowText} from './cst.ts';
import {launchWorker} from './runner.ts';
import type {SyntaxParser,Validation} from '../../shared/types.ts';
import type {WorkerRequest} from './worker.ts';
import {groovyStringLiteral,instrumentRuntimeTrace} from './runtime-trace.ts';
import {readWorkflowTable} from './workflow-table.ts';
import {isOutputDirectoryParameter} from './execution-analysis.ts';

export interface BlockingIssue {category:'infrastructure'|'unsupported'|'cancelled';phase:'preparation'|'native'|'artifacts'|'observation';code:string;owner:string;detail:string}
export interface ObserverFixturePin {path:string;sha256:string}
export interface ControlledInputAudit {
 version:1;sourceRoot:string;copiedRoot:string;status:'MATCH'|'PARTIAL'|'MISMATCH';
 parameters:{original:Record<string,unknown>;relocated:Record<string,unknown>;originalSha256:string;relocatedSha256:string;scope:string};
 inputs:Array<{path:string;roles:Array<'declared'|'referenced'>;originalPath:string;copiedPath:string;kind?:'file'|'directory';originalSha256?:string;copiedSha256?:string;status:'MATCH'|'MISSING_SOURCE'|'MISSING_COPY'|'DIFFERENT'|'UNAVAILABLE';detail?:string}>;unknowns:string[];
}
const digest=(bytes:string|Buffer)=>createHash('sha256').update(bytes).digest('hex');
const defaultCopyFileBytes=10_000_000,pinnedCopyFileBytes=32_000_000,pinnedLargeCopyTotalBytes=64_000_000;
async function digestFile(path:string,limit=Infinity,signal?:AbortSignal){
 const hash=createHash('sha256');let bytes=0;
 for await(const chunk of createReadStream(path,{signal})){
  bytes+=chunk.length;
  if(bytes>limit)throw Error('Pinned fixture exceeds the observation copy byte limit');
  hash.update(chunk);
 }
 return hash.digest('hex');
}
const canonical=(value:any):any=>Array.isArray(value)?value.map(canonical):value&&typeof value==='object'?Object.fromEntries(Object.entries(value).sort(([a],[b])=>a.localeCompare(b)).map(([k,v])=>[k,canonical(v)])):value;
export const observationParametersSha256=(parameters:unknown)=>digest(JSON.stringify(canonical(parameters)));
export function relocatePublicParameters(value:any,sourceRoot:string,copiedRoot:string):any{return Array.isArray(value)?value.map(v=>relocatePublicParameters(v,sourceRoot,copiedRoot)):value&&typeof value==='object'?Object.fromEntries(Object.entries(value).map(([k,v])=>[k,relocatePublicParameters(v,sourceRoot,copiedRoot)])):typeof value==='string'&&isAbsolute(value)&&(value===resolve(sourceRoot)||value.startsWith(resolve(sourceRoot)+'/'))?resolve(copiedRoot,relative(sourceRoot,value)):value;}
async function controlledInputDigest(root:string,path:string){
 const input=await safePath(root,path),info=await lstat(input);
 if(info.isFile())return {sha256:await digestFile(input),kind:'file' as const};
 if(!info.isDirectory())throw Error('Declared input is neither a regular file nor a directory');
 const members:Array<[string,string]>=[];
 let entries=0,bytes=0;
 const visit=async(directory:string,depth:number)=>{
  if(depth>14)throw Error('Declared input directory exceeds inspection depth');
  const files=(await readdir(directory,{withFileTypes:true})).sort((a,b)=>a.name.localeCompare(b.name));
  if(!files.length)throw Error('Declared input directory has an empty subtree without a retained file witness');
  for(const entry of files){
   if(++entries>2000)throw Error('Declared input directory exceeds inspection limits');
   const child=await safePath(root,relative(root,resolve(directory,entry.name))),info=await lstat(child);
   if(info.isDirectory())await visit(child,depth+1);
   else if(info.isFile()){
    bytes+=info.size;
    if(bytes>pinnedLargeCopyTotalBytes)throw Error('Declared input directory exceeds the byte inspection limit');
    members.push([relative(input,child),await digestFile(child,info.size)]);
   }else throw Error('Declared input directory contains an unsupported member');
  }
 };
 await visit(input,0);
 return {sha256:digest(JSON.stringify(members)),kind:'directory' as const};
}

/** Probe copies can relocate the same inputs to different absolute paths. */
export function controlledObservationInputIdentity(observation:{inputAudit?:ControlledInputAudit;probeParametersSha256?:string}){
 const audit=observation.inputAudit;
 if(audit?.status!=='MATCH'||audit.version!==1||!Array.isArray(audit.unknowns)||audit.unknowns.length||
    !Array.isArray(audit.inputs)||!audit.parameters||typeof audit.sourceRoot!=='string'||typeof audit.copiedRoot!=='string')return;
 const {original,relocated,originalSha256,relocatedSha256}=audit.parameters;
 if(observationParametersSha256(original)!==originalSha256||observationParametersSha256(relocated)!==relocatedSha256||
    observation.probeParametersSha256!==relocatedSha256||
    observationParametersSha256(relocatePublicParameters(original,audit.sourceRoot,audit.copiedRoot))!==relocatedSha256)return;
 if(audit.inputs.some(item=>item.status!=='MATCH'||!item.originalSha256||item.copiedSha256!==item.originalSha256))return;
 const files=audit.inputs.map(item=>[item.path,item.kind??'file',item.originalSha256] as const).sort(([a],[b])=>a.localeCompare(b));
 return digest(JSON.stringify([originalSha256,files]));
}
export function ownedBlockingIssue(error:any,phase:BlockingIssue['phase'],owner:string,code:string,signal?:AbortSignal):BlockingIssue{return{category:signal?.aborted?'cancelled':'infrastructure',phase,owner,code:signal?.aborted?'CANCELLED':code,detail:error?.message??String(error)};}
export function nativeBlockingIssue(validation:Validation,owner='nextflow-executor'):BlockingIssue|undefined{
 if(validation.status!=='BLOCKED')return;
 const kinds=new Set(validation.findings.map(f=>f.kind)),cancelled=kinds.has('cancelled'),unsupported=kinds.has('compatibility')||kinds.has('forced_stub_run');
 const code=cancelled?'CANCELLED':unsupported?'NATIVE_MODE_UNSUPPORTED':kinds.has('native_scratch')?'NATIVE_SCRATCH_UNAVAILABLE':
  kinds.has('native_resources')?'NATIVE_RESOURCES_UNAVAILABLE':'NATIVE_EXECUTION_BLOCKED';
 return{category:cancelled?'cancelled':unsupported?'unsupported':'infrastructure',phase:'native',owner,code,
  detail:validation.findings.map(f=>f.detail).join('\n')||'Native execution did not produce a completed validation result'};
}
export async function preflightOwnedWorkspace(root:string,signal?:AbortSignal){
 if(signal?.aborted)throw Error('Cancelled');await mkdir(root,{recursive:true});const probe=resolve(root,'.write-probe-'+randomUUID());
 try{await writeFile(probe,'workspace-writeability-control\n',{flag:'wx'});if(signal?.aborted)throw Error('Cancelled');}finally{await unlink(probe).catch((e:any)=>{if(e.code!=='ENOENT')throw e;});}
}
/** Audits transport of public files; it does not infer that every table member
 * must be consumed or that an intentionally absent input is a workflow defect. */
export async function auditControlledInputs(sourceRoot:string,copiedRoot:string,parameters:Record<string,unknown>,relocated:Record<string,unknown>,options:{declaredPaths?:string[];paramsFile?:string}={}):Promise<ControlledInputAudit>{
 const visible=await files(sourceRoot),known=new Set(visible.map(f=>f.path)),roles=new Map<string,Set<'declared'|'referenced'>>(),unknowns=new Set<string>();
 const add=(value:string,role:'declared'|'referenced',required=false)=>{
  if(/^[a-z][a-z0-9+.-]*:\/\//i.test(value)){if(required)unknowns.add('External public input was not copied: '+value);return;}
  const path=relative(sourceRoot,resolve(sourceRoot,value));if(!path||path==='..'||path.startsWith('../')){if(required)unknowns.add('Public input is outside the controlled project: '+value);return;}
  if(/[*?{[]/.test(path)){const matched=visible.filter(f=>matchesGlob(f.path,path));if(!matched.length)unknowns.add('Input glob has no visible source members: '+path);for(const file of matched)add(file.path,role,true);return;}
  if(known.has(path)||required){const set=roles.get(path)??new Set();set.add(role);roles.set(path,set);}
 };
 const walk=(value:unknown,key='',role:'declared'|'referenced'='declared')=>{if(isOutputDirectoryParameter(key)||/^outputs?$/i.test(key))return;if(typeof value==='string')add(value,role,/input|reads|fasta|fastq|samplesheet|reference|genome|file|path/i.test(key));else if(Array.isArray(value))for(const item of value)walk(item,key,role);else if(value&&typeof value==='object')for(const [name,item]of Object.entries(value))walk(item,name,role);};
 walk(parameters);for(const path of options.declaredPaths??[])add(path,'declared',true);if(options.paramsFile)add(options.paramsFile,'declared',true);
 let visited=0;for(const [path]of roles){if(++visited>2000){unknowns.add('Public input reference audit reached its bounded file limit');break;}
  if(!known.has(path)||! /\.(?:json|csv|tsv)$/i.test(path))continue;
  try{const bytes=await readFile(await safePath(sourceRoot,path));if(bytes.length>2_000_000){unknowns.add('Public input reference document exceeds the audit limit: '+path);continue;}
   if(path.endsWith('.json'))walk(JSON.parse(bytes.toString()),'','referenced');else for(const row of readWorkflowTable(bytes.toString(),path.endsWith('.csv')?',':'\t'))for(const [column,value]of Object.entries(row))add(value,'referenced',/^(?:file|path|fasta|fastq|reads?|r[12]|read[12]|reference)$|_(?:file|path)$/i.test(column));
  }catch(e:any){unknowns.add('Public input references could not be decoded: '+path+' ('+e.message+')');}
 }
 const inputs:ControlledInputAudit['inputs']=[];for(const [path,set]of roles){const row:ControlledInputAudit['inputs'][number]={path,roles:[...set].sort(),originalPath:resolve(sourceRoot,path),copiedPath:resolve(copiedRoot,path),status:'UNAVAILABLE'};
  try{const source=await controlledInputDigest(sourceRoot,path);row.originalSha256=source.sha256;row.kind=source.kind;}
  catch(e:any){row.status=e.code==='ENOENT'?'MISSING_SOURCE':'UNAVAILABLE';row.detail=e.message;inputs.push(row);continue;}
  try{const copy=await controlledInputDigest(copiedRoot,path);row.copiedSha256=copy.sha256;
   row.status=row.kind===copy.kind&&row.originalSha256===row.copiedSha256?'MATCH':'DIFFERENT';}
  catch(e:any){row.status=e.code==='ENOENT'?'MISSING_COPY':'UNAVAILABLE';row.detail=e.message;}inputs.push(row);
 }
 const mismatch=inputs.some(i=>i.originalSha256&&i.status!=='MATCH'),partial=unknowns.size>0||inputs.some(i=>i.status!=='MATCH');
 return{version:1,sourceRoot:resolve(sourceRoot),copiedRoot:resolve(copiedRoot),status:mismatch?'MISMATCH':partial?'PARTIAL':'MATCH',parameters:{original:structuredClone(parameters),relocated:structuredClone(relocated),originalSha256:digest(JSON.stringify(canonical(parameters))),relocatedSha256:digest(JSON.stringify(canonical(relocated))),scope:'Effective public request overrides passed to execution; source-owned defaults and unresolved dynamic references remain source evidence.'},inputs,unknowns:[...unknowns].sort()};
}

// Observe actual named-workflow emissions in a disposable copy. No expected answers
// are inserted and the original candidate is never edited by this test adapter.
async function observationModulePath(project:string,entry:string,module:string){
 const base=relative(resolve(project),resolve(project,dirname(entry),module));
 for(const candidate of [base,base+'.nf',base+'/main.nf']){
  try{if((await stat(await safePath(project,candidate))).isFile())return candidate;}catch{}
 }
}

export async function inspectObservedWorkflows(project:string,entry='main.nf',observationSource?:string,deliveryFlow=false){
 const source=observationSource??await readText(project,entry);
 const tree:any=await inspectNextflowText(project,source,entry,false,{deliveryFlow});
 if(tree.status==='BLOCKED')return tree;
 const entries=tree.definitions.filter((d:any)=>d.type==='workflow_definition'&&!d.name);
 const entryNode=entries.length===1?entries[0]:undefined;
 const sourceTrees=new Map<string,any>([[entry,tree]]);
 const named=tree.definitions.filter((d:any)=>d.type==='workflow_definition'&&d.name);
 const directlyCalled=(name:string)=>tree.calls.some((c:any)=>c.inWorkflow&&c.workflow===null&&c.function===name);
 const imports=(tree.includes??[]).flatMap((include:any)=>include.items);
 const piped=(name:string,owner:any,imported=false)=>tree.status==='ANALYSED'&&
  entryNode?.controlFlow?.calls.filter((call:any)=>call.function===name&&call.entryPipe).length===1&&
  !entryNode.bindings?.some((binding:any)=>binding.name===name)&&
  tree.definitions.filter((definition:any)=>definition.name===name).length===(imported?0:1)&&
  imports.filter((item:any)=>(item.alias??item.name)===name).length===(imported?1:0)&&
  owner.sections.filter((section:any)=>section.type==='take_section').flatMap((section:any)=>section.entries)
   .filter((entry:any)=>entry?.type==='workflow_take').length===1;
 const invoked=named.filter((d:any)=>directlyCalled(d.name)||piped(d.name,d)).map((d:any)=>({...d,sourcePath:entry,sourceSha256:tree.sourceSha256,calls:tree.calls.filter((c:any)=>c.inWorkflow&&c.workflow===d.name)}));
 for(const include of tree.includes??[]){
  if(!include.module||!include.module.startsWith('.'))continue;
  for(const item of include.items){
   const name=item.alias??item.name;if(!directlyCalled(name)&&!entryNode?.controlFlow?.calls.some((call:any)=>call.function===name&&call.entryPipe))continue;
   const modulePath=await observationModulePath(project,entry,include.module);
   if(!modulePath)continue;
   const module=sourceTrees.get(modulePath)??(deliveryFlow?
    await inspectNextflowText(project,await readText(project,modulePath),modulePath,false,{deliveryFlow:true}):await inspectNextflow(project,modulePath));
   if(module.status==='BLOCKED')continue;
   sourceTrees.set(modulePath,module);
   const definition=module.definitions.find((d:any)=>d.type==='workflow_definition'&&d.name===item.name);
   if(definition&&(directlyCalled(name)||module.status==='ANALYSED'&&piped(name,definition,true)))invoked.push({...definition,name,sourcePath:modulePath,sourceSha256:module.sourceSha256,exportedName:item.name,calls:module.calls.filter((c:any)=>c.inWorkflow&&c.workflow===item.name)});
  }
 }
 const targets=invoked.filter((d:any)=>d.sections.some((s:any)=>s.type==='emit_section'));
 return{source,tree,entryNode,targets,invoked,sourceTrees};
}

/** Subscribe at the unique local call site of the exact public owner. An
 * internal emit observed this way never becomes an outer workflow output. */
async function nestedPublicObservation(project:string,analysis:any,entry:string,publicOwner:string|undefined){
 if(!publicOwner||analysis.tree.status!=='ANALYSED'||analysis.invoked.length!==1)return;
 const [outer]=analysis.invoked;
 if(outer.sourcePath!==entry||outer.name===publicOwner)return;
 const bytes=Buffer.from(analysis.source);
 const workflows=analysis.tree.definitions.filter((owner:any)=>owner.type==='workflow_definition');
 const matches=workflows.filter((owner:any)=>owner.name===publicOwner);
 const imports=analysis.tree.includes.flatMap((include:any)=>include.items.filter((item:any)=>(item.alias??item.name)===publicOwner)
  .map((item:any)=>({include,item})));
 if(matches.length+imports.length!==1)return;
 let owner=matches[0],sourcePath=entry,ownerTree=analysis.tree;
 if(imports.length){
  const [{include,item}]=imports;
  if(include.hasError||!include.module?.startsWith('.')||item.name!==publicOwner)return;
  const modulePath=await observationModulePath(project,entry,include.module);
  if(!modulePath||modulePath===entry)return;
  ownerTree=analysis.sourceTrees.get(modulePath)??await inspectNextflow(project,modulePath);
  if(ownerTree.status!=='ANALYSED')return;
  const definitions=ownerTree.definitions.filter((definition:any)=>definition.name===publicOwner);
  if(definitions.length!==1||definitions[0].type!=='workflow_definition')return;
  owner=definitions[0];sourcePath=modulePath;
  analysis.sourceTrees.set(sourcePath,ownerTree);
 }
 if(owner.hasError||!owner.sections.some((section:any)=>section.type==='emit_section'))return;
 const direct=(owner:any,name:string)=>{
  const flow=owner?.controlFlow;
  if(!flow||flow.unknown.length||flow.returns.length)return false;
  const matches=flow.calls.filter((call:any)=>call.function===name);
  if(matches.length!==1||!matches[0].unconditional||
     !analysis.tree.calls.some((call:any)=>call.startByte===matches[0].startByte&&call.endByte===matches[0].endByte&&!call.possibleLocalBinding))return false;
  const [call]=matches;
  return flow.statements.some((statement:any)=>{
   if(statement.endByte===call.endByte)return statement.type==='expression_statement'&&statement.startByte===call.startByte||
    ['assignment','variable_declaration'].includes(statement.type)&&statement.startByte===call.statementStartByte&&
     /^\s*(?:def\s+)?[A-Za-z_]\w*\s*=\s*$/.test(bytes.subarray(statement.startByte,call.startByte).toString());
   if(name!==publicOwner||statement.type!=='expression_statement'||statement.startByte!==call.startByte||statement.endByte<call.endByte)return false;
   // A selected port may already be consumed through a channel binding. The
   // capture still subscribes to the original port without invoking it again.
   const selected=/^\s*\.\s*([A-Za-z_]\w*)\s*\.\s*set\s*\{\s*([A-Za-z_]\w*)\s*\}\s*$/.exec(bytes.subarray(call.endByte,statement.endByte).toString());
   if(!selected||selected[2]===name)return false;
   const ports=publicDefinition.sections.find((section:any)=>section.type==='emit_section')?.entries??[];
   return ports.some((port:any)=>port.type==='workflow_emit'&&port.name===selected[1]&&!port.hasError);
  });
 };
 const publicDefinition=owner;
 const visited=new Set<string>();
 let name=publicOwner,wrapper:any;
 while(!visited.has(name)){
  visited.add(name);
  const importedOwner=name===publicOwner&&sourcePath!==entry;
  if(!importedOwner&&analysis.tree.includes.some((include:any)=>include.items.some((item:any)=>(item.alias??item.name)===name)))return;
  if(analysis.tree.definitions.filter((item:any)=>item.name===name).length!==(importedOwner?0:1)||
     analysis.tree.calls.filter((call:any)=>call.function===name).length!==1)return;
  const callers=workflows.filter((caller:any)=>direct(caller,name));
  if(callers.length!==1)return;
  const [caller]=callers;
  wrapper??=caller;
  if(caller===analysis.entryNode){
   if(name!==outer.name) return;
   break;
  }
  name=caller.name;
 }
 if(!wrapper||!direct(analysis.entryNode,name)||name!==outer.name)return;
 if(analysis.targets.length){
  // Follow an exact, same-name forwarding wrapper. Keep the existing outer
  // observer if the wrapper exposes an independent port or changes any value.
  if(wrapper.name!==outer.name)return;
  const outputs=(decl:any)=>decl.sections.find((section:any)=>section.type==='emit_section')?.entries.filter((port:any)=>port.type==='workflow_emit')??[];
  const inner=outputs(owner),ports=outputs(wrapper);
  if(!ports.length||ports.length!==inner.length||ports.some((port:any)=>!inner.some((other:any)=>other.name===port.name)))return;
  for(const port of ports){
   if(port.value?.trim()===`${publicOwner}.out.${port.name}`)continue;
   if(port.value||inner.length!==1||!/^[A-Za-z_]\w*$/.test(port.name??''))return;
   const call=wrapper.controlFlow.calls.find((item:any)=>item.function===publicOwner);
   const assignment=new RegExp('^\\s*'+port.name+'\\s*=\\s*$');
   const written=new RegExp('\\b'+port.name+'\\s*=(?!=)','g');
   const writes=[...bytes.subarray(wrapper.startByte,wrapper.endByte).toString().matchAll(written)];
   if(!call||writes.length!==1||!assignment.test(bytes.subarray(call.statementStartByte,call.startByte).toString()))return;
  }
 }
 return{wrapper,target:{...publicDefinition,sourcePath,sourceSha256:ownerTree.sourceSha256,
  calls:ownerTree.calls.filter((call:any)=>call.inWorkflow&&call.workflow===publicOwner)}};
}

/** An explicit output can identify a local owner only if the direct entry
 * has no observable outputs and there is a single declaration of that port.
 * The existing nested admission still has to verify the whole call path. */
export async function nestedObservationForOutput(project:string,analysis:any,entry:string,output?:string){
 if(!/^[A-Za-z_]\w*$/.test(output??'')||analysis.targets?.length!==0||analysis.tree?.status!=='ANALYSED')return;
 const owners=analysis.tree.definitions.filter((owner:any)=>owner.type==='workflow_definition'&&owner.name&&!owner.hasError&&
  owner.sections.some((section:any)=>section.type==='emit_section'&&section.entries?.some((port:any)=>port.type==='workflow_emit'&&port.name===output&&!port.hasError)));
 if(owners.length!==1)return;
 return nestedPublicObservation(project,analysis,entry,owners[0].name);
}

/** Localize a logged inner port without making it an outer delivery claim. */
function viewedNestedPort(analysis:any,entry:string){
 if(analysis.tree.status!=='ANALYSED'||analysis.tree.sourceSha256!==digest(analysis.source)||
    analysis.invoked.length!==1||!analysis.entryNode||analysis.entryNode.hasError)return;
 const [outer]=analysis.invoked;
 if(outer.hasError||outer.sourcePath!==entry||outer.controlFlow?.unknown?.length||outer.sections.some((section:any)=>section.type==='emit_section')||
    analysis.entryNode.controlFlow?.calls.filter((call:any)=>call.unconditional&&call.function===outer.name).length!==1)return;
 const viewed=outer.calls.flatMap((call:any)=>{
  if(call.hasError||call.possibleLocalBinding||call.callee?.name!=='view')return [];
  const member=/^([A-Za-z_]\w*)\s*\.\s*out\s*\.\s*([A-Za-z_]\w*)$/.exec(call.receiver?.text??'');
  if(!member)return [];
  const [,inner,port]=member;
  const invoked=outer.controlFlow?.calls.filter((site:any)=>site.function===inner&&site.unconditional);
  const declarations=analysis.tree.definitions.filter((owner:any)=>owner.type==='workflow_definition'&&owner.name===inner&&!owner.hasError);
  if(invoked?.length!==1||invoked[0].endByte>call.startByte||declarations.length!==1||
     !declarations[0].sections.some((section:any)=>section.type==='emit_section'&&section.entries?.some((emit:any)=>emit.type==='workflow_emit'&&emit.name===port&&!emit.hasError)))return [];
  return [{port,inner,line:call.callee.startLine}];
 });
 if(viewed.length!==1)return;
 const [{port,inner,line}]=viewed;
 return {detail:`${entry}:${line} in ${outer.name} logs ${inner}.out.${port}. The invoked outer workflow does not emit this port. Printed paths do not establish channel delivery.`,
  nextAction:`If the request needs a returned channel, forward ${inner}.out.${port} from ${outer.name} without changing its records. If it only needs a published artifact, verify the existing publication.`};
}

/** Localize known inner ports on the direct entry path. This is source
 * guidance only. Inner ports are not captured outputs of the wrapper. */
async function unforwardedNestedPort(project:string,analysis:any,entry:string,requiredOutput?:string){
 if(analysis.tree.status!=='ANALYSED'||analysis.tree.sourceSha256!==digest(analysis.source)||analysis.invoked.length!==1)return;
 const [outer]=analysis.invoked;
 if(outer.hasError||outer.sourcePath!==entry||outer.controlFlow?.unknown?.length||outer.sections.some((section:any)=>section.type==='emit_section'))return;
 const names=new Set<string>(outer.controlFlow?.calls.filter((call:any)=>call.unconditional).map((call:any)=>call.function));
 const candidates=analysis.tree.definitions.filter((owner:any)=>owner.type==='workflow_definition'&&names.has(owner.name)&&
  owner.sections.some((section:any)=>section.type==='emit_section'));
 if(candidates.length!==1)return;
 const [owner]=candidates;
 const ports=owner.sections.filter((section:any)=>section.type==='emit_section').flatMap((section:any)=>section.entries);
 if(!ports.length||ports.some((port:any)=>port.type!=='workflow_emit'||port.hasError||!/^[A-Za-z_]\w*$/.test(port.name??''))||
    new Set(ports.map((port:any)=>port.name)).size!==ports.length)return;
 const resolved=await nestedPublicObservation(project,analysis,entry,owner.name);
 if(resolved?.wrapper.name!==outer.name||await readText(project,entry).then(digest,()=>undefined)!==analysis.tree.sourceSha256)return;
 if(ports.length>1){
  const names=ports.slice(0,8).map((port:any)=>port.name).join(', ')+(ports.length>8?', …':'');
  return {detail:`${entry}:${owner.startLine} defines ${owner.name} with inner ports ${names}. The invoked wrapper ${outer.name} has no emit section.`,
   nextAction:`If the returned channel belongs on ${outer.name}, identify which ${owner.name} port satisfies the request and forward it under a named emit. Verify requested publication separately.`};
 }
 const [port]=ports,reference=`${owner.name}.out.${port.name}`;
 if(port.name===requiredOutput)return {
  detail:`${reference} exists, but the invoked ${outer.name} does not export the requested ${port.name} channel.`,
  nextAction:`Add emit: ${port.name} = ${reference} to ${outer.name}. Keep the existing caller and records.`,
  repairSite:{path:entry,line:outer.startLine,sha256:analysis.tree.sourceSha256,expression:reference}};
 return {detail:`${entry}:${port.startLine} defines ${reference}, but the invoked wrapper ${outer.name} has no emit section.`,
  nextAction:`If the returned channel belongs on ${outer.name}, forward ${reference} under a named emit there. Verify published artifacts separately when publication is the requested delivery.`};
}

/** A uniquely assigned named delivery inside the unnamed workflow is not an
 * exported channel. Localize the edit without trying to observe the binding. */
export function unexportedEntryBinding(analysis:any,entry:string,output?:string){
 const {source,tree,entryNode}=analysis;
 if(!output||!/^[A-Za-z_]\w*$/.test(output)||tree.status!=='ANALYSED'||tree.sourceSha256!==digest(source)||
    !entryNode||entryNode.hasError||entryNode.controlFlow?.unknown?.length)return;
 const bytes=Buffer.from(source);
 const writes=entryNode.controlFlow?.statements?.flatMap((node:any)=>{
  const expression=bytes.subarray(node.startByte,node.endByte).toString().trim();
  return new RegExp(`^(?:def\\s+)?${output}\\s*=(?!=)`).test(expression)?[{node,expression}]:[];
 })??[];
 if(writes.length!==1)return;
 const [{node,expression}]=writes;
 return {detail:`${entry}:${node.startLine} binds ${output} inside the unnamed entry, without exporting the requested channel.`,
  nextAction:`Put the existing computation in a named workflow and emit its ${output} binding. Keep a separate unnamed workflow that calls it with the existing inputs.`,
  repairSite:{path:entry,line:node.startLine,sha256:tree.sourceSha256,expression:expression.slice(0,240)}};
}

/** Replace only an empty header pair at the parser's exact error range.
 * Spaces preserve offsets, including every captured emit and source line. */
export function emptyObservedWorkflowHeader(source:string,tree:any,entryNode:any){
 if(tree.status!=='PARTIAL'||tree.errorCount!==1||tree.errors?.length!==1||!entryNode||entryNode.hasError||
    tree.includes?.some((include:any)=>include.hasError)||digest(source)!==tree.sourceSha256)return;
 const [error]=tree.errors;
 if(error.type!=='ERROR'||error.context?.type!=='call_expression'||!Number.isSafeInteger(error.startByte))return;
 const match=/^workflow[ \t]+([A-Za-z_]\w*)([ \t]*\([ \t]*\))([ \t]*\{)/.exec(error.context.text??'');
 if(!match||error.text!==match[1])return;
 const nameOffset=match[0].indexOf(match[1],8);
 if(error.context.startByte+nameOffset!==error.startByte)return;
 if(entryNode.controlFlow?.calls?.filter((call:any)=>call.function===match[1]&&call.unconditional).length!==1)return;
 const offset=error.context.startByte+nameOffset+match[1].length;
 const bytes=Buffer.from(source);
 if(bytes.subarray(offset,offset+match[2].length).toString()!==match[2])return;
 return {source:Buffer.concat([bytes.subarray(0,offset),Buffer.alloc(match[2].length,32),bytes.subarray(offset+match[2].length)]).toString(),
  name:match[1],line:error.startLine,sourceSha256:tree.sourceSha256};
}

const containsSpan=(outer:any,inner:any)=>outer.startByte<=inner.startByte&&inner.endByte<=outer.endByte;

/** A named-port subscription lives in the entry. A local expression error in
 * a target can be inert to that plan, provided every byte boundary is known. */
function partialObservationIssue(entryNode:any,targets:any[],tree:any,sources:Map<string,any>,entry:string):
 {detail:string;path?:string;line?:number;sha256?:string}|undefined{
 if(!entryNode.hasError&&!targets.some(target=>target.hasError))return;
 for(const [path,file] of sources){
  if(file.status==='ANALYSED')continue;
  if(file.errorCount!==file.errors?.length||file.includes?.some((include:any)=>include.hasError)||
   file.errors?.some((error:any)=>!file.definitions.some((definition:any)=>containsSpan(definition,error)))){
   return {detail:`${path}: parser diagnostics obscure the source or import boundary.`};
  }
 }
 if(entryNode.hasError){
  const entryErrors=tree.errors.filter((error:any)=>containsSpan(entryNode,error));
  const wiring=(entryNode.controlFlow?.calls??[]).filter((call:any)=>targets.some(target=>target.name===call.function));
  const outside=entryErrors.find((error:any)=>{
   // The existing legacy assertion form can leave its message separator as
   // a standalone CST error. The native preview still runs that assertion.
   const assertionSeparator=error.text===','&&entryNode.controlFlow?.statements?.some((statement:any)=>statement.type==='assert_statement'&&statement.endByte===error.startByte);
   return (!error.boundedExpression&&!assertionSeparator)||wiring.some((call:any)=>call.startByte<error.endByte&&call.endByte>error.startByte);
  });
  if(outside){
   return {detail:`Entry line ${outside.startLine}: parser diagnostics obscure a reachable invocation or insertion boundary.`,path:entry,line:outside.startLine,sha256:tree.sourceSha256};
  }
 }
 for(const target of targets){
  if(!target.hasError)continue;
  const main=target.sections.find((section:any)=>section.type==='main_section');
  const ports=target.sections.filter((section:any)=>section.type==='emit_section');
  const errors=sources.get(target.sourcePath)?.errors?.filter((error:any)=>containsSpan(target,error))??[];
  const outside=errors.find((error:any)=>{
   // A parser recovery hole after a postfix operator is confined to the
   // verified closure. Observation still requires untouched native success.
   const boundary=error.boundedExpression??error.boundedPostfixClosure;
   return !boundary||!main||!containsSpan(main,boundary)||!containsSpan(boundary,error);
  });
  if(!errors.length||outside||ports.length!==1||ports[0].hasError||target.controlFlow?.unknown?.length){
   return {detail:`${target.sourcePath}:${outside?.startLine??target.startLine}: parser diagnostics obscure the named workflow body, control flow, or its emit declarations.`,
    ...(outside?{path:target.sourcePath,line:outside.startLine,sha256:target.sourceSha256}:{})};
  }
 }
}

/** Plan against CST byte locations. Never append a subscription behind an exit,
 * execute a returned invocation twice, or guess which conditional path ran. */
export function planObservationEntry(source:string,entryNode:any,targets:any[],observers:string,returnBinding:string):{status:'SUPPORTED';at:number;end:number;text:string;strategy:string}|{status:'UNSUPPORTED';detail:string}{
 const flow=entryNode.controlFlow;
 if(!flow||flow.unknown?.length)return{status:'UNSUPPORTED',detail:'Entry control flow could not be resolved sufficiently to place reachable observation subscriptions.'};
 const returns=flow.returns??[];
 if(returns.some((r:any)=>!r.direct)){
  const firstExitStatement=Math.min(...returns.map((r:any)=>r.statementStartByte));
  // Capture genuine named ports only after every target has been invoked on
  // all paths, before the first top-level statement that can return early.
  if(!entryNode.hasError&&targets.length&&Number.isSafeInteger(firstExitStatement)&&targets.every(target=>flow.calls.some((call:any)=>call.function===target.name&&call.unconditional&&call.startByte===call.statementStartByte&&call.endByte<=firstExitStatement))){
   return{status:'SUPPORTED',at:firstExitStatement,end:firstExitStatement,text:'\n'+observers+'\n',strategy:'after-invocations-before-conditional-exit'};
  }
  // An input guard can return before the ordinary flow. Subscribe only on
  // the continuation where all the unique, direct invocations were reached.
  // A guard that fires leaves the subscription sentinel absent.
  if(!entryNode.hasError&&targets.length&&returns.every((r:any)=>!r.direct)){
   const statements=targets.map(target=>{
    const calls=flow.calls.filter((call:any)=>call.function===target.name);
    if(calls.length!==1||!calls[0].unconditional)return;
    const [call]=calls;
    return flow.statements.find((statement:any)=>statement.type==='expression_statement'&&statement.startByte===call.startByte&&statement.endByte===call.endByte);
   });
   if(statements.every(Boolean)){
    const afterCalls=Math.max(...statements.map((statement:any)=>statement.endByte));
    if(returns.every((r:any)=>r.statementStartByte<afterCalls)){
     return{status:'SUPPORTED',at:afterCalls,end:afterCalls,text:'\n'+observers+'\n',strategy:'observe-guard-continuation'};
    }
   }
  }
  return{status:'UNSUPPORTED',detail:'An entry return can precede a named workflow invocation. Required output delivery is unverified.'};
 }
 if(returns.length>1)return{status:'UNSUPPORTED',detail:'Multiple direct entry returns have no verified common continuation.'};
 const returned=returns[0],later=entryNode.sections.find((s:any)=>['publish_section','on_complete_section','on_error_section'].includes(s.type)),at=returned?.startByte??later?.startByte??entryNode.endByte-1;
 const limit=returned?.endByte??at;
 const unavailable=targets.filter(target=>!flow.calls.some((call:any)=>call.function===target.name&&call.unconditional&&call.startByte<limit));
 if(unavailable.length)return{status:'UNSUPPORTED',detail:'Observation cannot prove unconditional entry invocation of: '+unavailable.map(target=>target.name).join(', ')+'. Conditional/closure-owned invocation remains unobserved; no requirement result is inferred.'};
 if(!returned)return{status:'SUPPORTED',at,end:at,text:'\n'+observers+'\n',strategy:'reachable-entry-end'};
 if(!returned.expression)return{status:'SUPPORTED',at,end:at,text:'\n'+observers+'\n',strategy:'before-bare-return'};
 const raw=Buffer.from(source),expression=raw.subarray(returned.expression.startByte,returned.expression.endByte).toString();
 if(!expression.trim())return{status:'UNSUPPORTED',detail:'The entry return expression could not be located reliably.'};
 return{status:'SUPPORTED',at,end:returned.endByte,text:`def ${returnBinding} = (\n${expression}\n)\n${observers}\nreturn ${returnBinding}`,strategy:'evaluate-return-once-then-observe'};
}
export async function observeProject(project:string,options:{entry?:string;paramsFile?:string;parameters?:Record<string,unknown>;version?:string;parser?:SyntaxParser;signal?:AbortSignal;mode?:'stub'|'functional';trace?:boolean;traceOutputs?:readonly string[];traceOperator?:'splitFastq'|'arrivalSelection'|'fileInventory'|'fileBasenames'|'repeatedDelivery';publicOwner?:string;publicOutput?:string;requiredOutput?:string;evidenceRoot?:string;pinnedFixtures?:readonly ObserverFixturePin[];nativeEntryReceipt?:()=>Promise<Validation|undefined>;execute?:(request:WorkerRequest,signal?:AbortSignal)=>Promise<Validation>}={}):Promise<any>{
 let phase:BlockingIssue['phase']='preparation',owner='observer-source',code='OBSERVATION_SOURCE_UNAVAILABLE',execution:Validation|undefined,nativeEntryCheck:Validation|undefined,inputAudit:ControlledInputAudit|undefined,directory:string|undefined;
 const unsupported=(detail:string,structure?:unknown,nextAction?:string)=>({status:'BLOCKED',detail,structure,nextAction,blockingIssue:{category:'unsupported',phase:'observation',code:'OBSERVATION_ADAPTER_UNSUPPORTED',owner:'observer-adapter',detail} as BlockingIssue});
 try{
 if(options.signal?.aborted)throw Error('Cancelled');
 const entry=options.entry??'main.nf',analysis=await inspectObservedWorkflows(project,entry,undefined,options.trace===true);if(analysis.status==='BLOCKED')return unsupported(analysis.detail??'Source inspection is unavailable',analysis);
 const originalSha256=analysis.tree.sourceSha256;
 let resolved=analysis;
 const normalization=(options.parser??'v1')==='v1'&&!analysis.targets.length?emptyObservedWorkflowHeader(analysis.source,analysis.tree,analysis.entryNode):undefined;
 if(normalization){
  const parsed=await inspectObservedWorkflows(project,entry,normalization.source,options.trace===true);
  if(parsed.tree?.status==='ANALYSED'&&parsed.targets?.length===1&&parsed.targets[0].name===normalization.name&&parsed.targets[0].sourcePath===entry)resolved=parsed;
  else return unsupported(entry+':'+normalization.line+' has an empty named workflow header whose emits could not be resolved. Remove the empty parentheses and retain the takes, body and emits.',analysis.tree);
 }
 const {source,tree,entryNode,sourceTrees}=resolved;
 const nested=options.publicOwner?await nestedPublicObservation(project,resolved,entry,options.publicOwner):
  await nestedObservationForOutput(project,resolved,entry,options.publicOutput);
 const targets=nested?[nested.target]:resolved.targets;
 if(!entryNode||!targets.length){
  const nestedPort=!normalization&&entryNode&&await unforwardedNestedPort(project,resolved,entry,options.requiredOutput);
  const local=(nestedPort&&'repairSite' in nestedPort&&nestedPort)||
   unexportedEntryBinding(resolved,entry,options.requiredOutput)||viewedNestedPort(resolved,entry)||nestedPort;
  if(local)return {...unsupported(local.detail,tree,local.nextAction),...('repairSite' in local&&local.repairSite?{repairSite:local.repairSite}:{})};
  const error=tree.errors?.[0],at=error?.startLine?entry+':'+error.startLine+' — ':'';
  const owners=resolved.invoked.filter((owner:any)=>owner.sourcePath===entry&&owner.hasError&&error&&containsSpan(owner,error));
  // An error in a named body can hide the entire emit section from the CST.
  // Localize the limitation without inferring which ports ran or inventing a native failure.
  const line=error?.startLine,expression=line?source.split(/\r?\n/)[line-1]?.trim().slice(0,240):undefined;
  const interpolation=expression&&/\/[^\n]*\$\{/.test(expression);
  if(entryNode&&!entryNode.hasError&&owners.length===1&&tree.errorCount===tree.errors.length&&expression&&
     (interpolation||tree.errors.every((item:any)=>containsSpan(owners[0],item)&&item.startLine<=line+2))&&
     await readText(project,entry).then(digest,()=>undefined)===tree.sourceSha256){
   const advice=interpolation?
    'Move the interpolated expression into named local values or use an equivalent simpler condition.':
    'Simplify this expression so the observer can resolve the surrounding workflow and its ports.';
   return {...unsupported(`${entry}:${line} in ${owners[0].name} obscures the workflow output boundary for the observer.`,tree,
    `At ${entry}:${line}, revise ${expression}. ${advice} Preserve the predicate, producer, and requested output bindings.`),
    repairSite:{path:entry,line,sha256:tree.sourceSha256,expression}};
  }
  return unsupported(at+'This adapter needs identifiable entry boundaries and invoked named workflows with analysable explicit emits in the entry file or directly included local modules. No requirement pass or failure is inferred.',tree,
   'Check published files for a publication-only request. If a returned channel is required, use an observable port on the invoked workflow.');
 }
 if(createHash('sha256').update(source).digest('hex')!==tree.sourceSha256)return unsupported('The entry changed during structural inspection.',tree);
 const partialIssue=partialObservationIssue(entryNode,targets,tree,sourceTrees,entry);
 if(partialIssue){
  const {detail,path,line,sha256}=partialIssue;
  if(path&&line&&sha256){
   const current=await readText(project,path).catch(()=>undefined);
   const expression=current&&digest(current)===sha256?current.split(/\r?\n/)[line-1]?.trim().slice(0,240):undefined;
   if(expression){
    const assignedCall=/^[A-Za-z_]\w*\s*\(\s*[A-Za-z_]\w*\s*=(?!=)/.test(expression);
    const guidance=assignedCall?'Read the callable’s declared takes and pass the same values positionally.':
     'Inspect this expression and simplify its syntax if the observer cannot recover the boundary. Keep the existing semantics.';
    return {...unsupported(detail,tree,`At ${path}:${line}, inspect ${expression}. ${guidance}`),repairSite:{path,line,sha256,expression}};
   }
  }
  return unsupported(detail,tree);
 }
 const partial=entryNode.hasError||targets.some((target:any)=>target.hasError);
 const runtimeTrace=!!options.trace&&!partial&&!normalization&&!nested;
 const sourceBytes=Buffer.from(source);
 if(sourceBytes[entryNode.endByte-1]!==125)return unsupported('The entry boundary could not be verified.');
 // A legacy emit can declare a label before assigning its value in the same
 // section. Deduplicate names within each declaration, never across owners.
 const outputs=targets.flatMap((target:any)=>{
  const names=new Set<string>(target.sections.filter((section:any)=>section.type==='emit_section')
   .flatMap((section:any)=>section.entries.filter((entry:any)=>entry.type==='workflow_emit'&&entry.name).map((entry:any)=>entry.name)));
  return [...names].map(output=>({workflow:target.name,output}));
 });
 if(!outputs.length||outputs.some((o:any)=>!/^[$A-Za-z_][$A-Za-z0-9_]*$/.test(o.workflow)||!/^[$A-Za-z_][$A-Za-z0-9_]*$/.test(o.output))){
  const [target]=targets;
  if((options.parser??'v1')==='v1'&&!partial&&!normalization&&!nested&&tree.status==='ANALYSED'&&targets.length===1&&
     sourceTrees.get(target.sourcePath)?.status==='ANALYSED'){
   const emits=target.sections.filter((section:any)=>section.type==='emit_section');
   const ports=emits.length===1?emits[0].entries:undefined;
   const port=ports?.length===1?ports[0]:undefined;
   if(port?.type==='expression_statement'){
    const owner=target.sourcePath===entry?source:await readText(project,target.sourcePath);
    const bytes=Buffer.from(owner),text=bytes.subarray(port.startByte,port.endByte).toString().trim();
    const property=/^[A-Za-z_]\w*(?:\.[A-Za-z_]\w*){1,4}$/.test(text);
    const call=/^[A-Za-z_]\w*(?:\.[A-Za-z_]\w*){1,4}\(\s*(?:[A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*)?\s*\)$/.test(text);
    if(digest(bytes)===target.sourceSha256&&text.length<=140&&(property||call)){
     const label=options.requiredOutput&&/^[A-Za-z_]\w*$/.test(options.requiredOutput)?options.requiredOutput:undefined;
     const edit=label?`Use ${label} = ${text} in emit:.`:'Bind the complete expression to the requested output label in emit:.';
     return {...unsupported(`${target.sourcePath}:${port.startLine} in ${target.exportedName??target.name} emits the ${property?'property':'method call'} expression ${text} without a named port the observer can subscribe to.`,tree,
      `If a channel is required, ${edit} Keep the producer and transformation intact. If the request only needs published files, verify those artifacts instead.`),
      repairSite:{path:target.sourcePath,line:port.startLine,sha256:target.sourceSha256,expression:text}};
    }
   }
  }
  return unsupported('Named workflow emission labels could not be resolved safely.',tree);
 }
 if(new Set(outputs.map((output:any)=>JSON.stringify([output.workflow,output.output]))).size!==outputs.length){
  return unsupported('Several resolved declarations claim the same named workflow and port.');
 }
 const evidenceRoot=options.evidenceRoot??resolve(project,'.izs','observations');directory=resolve(evidenceRoot,randomUUID());const cwd=resolve(directory,'project'),state=resolve(directory,'state');
 owner='observer-workspace';code='OBSERVATION_WORKSPACE_UNWRITABLE';await preflightOwnedWorkspace(evidenceRoot,options.signal);await preflightOwnedWorkspace(cwd,options.signal);await preflightOwnedWorkspace(state,options.signal);
 const params={...(options.paramsFile?JSON.parse(await readText(project,options.paramsFile)):{}),...options.parameters};
 const previousOutput=typeof params.outdir==='string'&&!params.outdir.startsWith('/')?params.outdir.replace(/\/$/,''):null;
 // Only the controller can supply immutable public fixture pins. A filename
 // or checksum declared inside the candidate's project grants no exception.
 const pins=new Map((options.pinnedFixtures??[]).map(pin=>['fixtures/'+pin.path,pin.sha256]));
 let pinnedLargeBytes=0;
 owner='observer-copy';code='OBSERVATION_INPUT_COPY_FAILED';
 for(const file of await files(project)){
  if(options.signal?.aborted)throw Error('Cancelled');
  if(previousOutput&&(file.path===previousOutput||file.path.startsWith(previousOutput+'/')))continue;
  const sourcePath=await safePath(project,file.path),target=await safePath(cwd,file.path);
  let pin:string|undefined;
  if(file.size>defaultCopyFileBytes){
   pin=pins.get(file.path);
   if(!pin||!/^[a-f0-9]{64}$/.test(pin)||file.size>pinnedCopyFileBytes||pinnedLargeBytes+file.size>pinnedLargeCopyTotalBytes){
    const detail='Observation copy exceeds its public fixture size limit: '+file.path;
    return{status:'BLOCKED',detail,directory,blockingIssue:{category:'unsupported',phase:'preparation',code:'OBSERVATION_FIXTURE_SIZE_UNSUPPORTED',owner:'observer-copy',detail} as BlockingIssue};
   }
   pinnedLargeBytes+=file.size;
   if(await digestFile(sourcePath,file.size,options.signal)!==pin){
    const detail='Large public fixture bytes differ from the trusted pin: '+file.path;
    return{status:'BLOCKED',detail,directory,blockingIssue:{category:'infrastructure',phase:'preparation',code:'OBSERVATION_INPUT_COPY_MISMATCH',owner:'observer-copy',detail} as BlockingIssue};
   }
  }
  await mkdir(dirname(target),{recursive:true});await copyFile(sourcePath,target);
  if(pin&&await digestFile(target,file.size,options.signal)!==pin){
   const detail='Copied large public fixture bytes differ from the trusted pin: '+file.path;
   return{status:'BLOCKED',detail,directory,blockingIssue:{category:'infrastructure',phase:'preparation',code:'OBSERVATION_INPUT_COPY_MISMATCH',owner:'observer-copy',detail} as BlockingIssue};
  }
 }
 if(nested&&nested.target.sourcePath!==entry&&digest(await readText(cwd,nested.target.sourcePath))!==nested.target.sourceSha256){
  return unsupported('The imported workflow changed between source inspection and observation copy.',tree);
 }
 const relocated=relocatePublicParameters(params,project,cwd);
 inputAudit=await auditControlledInputs(project,cwd,params,relocated,{paramsFile:options.paramsFile,declaredPaths:[...source.matchAll(/\b(?:file|fromPath|fromFilePairs)\s*\(\s*(['"])([^'"$\r\n]+)\1\s*\)/g)].map(match=>match[2])});
 if(inputAudit.status==='MISMATCH'){const detail='A declared/referenced public input differs from the controlled copy';return{status:'BLOCKED',detail,directory,inputAudit,blockingIssue:{category:'infrastructure',phase:'preparation',code:'OBSERVATION_INPUT_COPY_MISMATCH',owner:'observer-copy',detail} as BlockingIssue};}
 if(normalization){
  const version=options.version??'26.04.6',parser=options.parser??'v1',mode=options.mode??'functional';
  const matchesOriginal=(receipt:Validation|undefined)=>receipt?.status==='PASS'&&receipt.entry===entry&&receipt.entrySourceSha256===originalSha256&&
   receipt.version===version&&receipt.parser===parser&&receipt.mode===mode;
  const originalMatches=async()=>digest(await readText(cwd,entry))===originalSha256;
  if(!await originalMatches())return unsupported('The copied workflow changed before observation header analysis.',analysis.tree);
  nativeEntryCheck=await options.nativeEntryReceipt?.();
  if(!matchesOriginal(nativeEntryCheck)){
   const paramsFile='probe-untouched-params.json';
   await writeFile(resolve(cwd,paramsFile),JSON.stringify(relocated));
   const request:WorkerRequest={kind:'validate',cwd,state,sessionId:'observe-original-header',options:{version,parser,mode,entry,paramsFile}};
   phase='native';owner='observer-native-executor';code='OBSERVATION_NATIVE_UNAVAILABLE';
   nativeEntryCheck=options.execute?await options.execute(request,options.signal):await launchWorker(request,()=>{},options.signal);
  }
  if(!matchesOriginal(nativeEntryCheck)||!await originalMatches()){
   const problem=unsupported(entry+':'+normalization.line+' needs a matching successful untouched execution before observing the empty workflow header.',analysis.tree);
   return {...problem,directory,inputAudit,nativeEntryCheck,blockingIssue:(nativeEntryCheck&&nativeBlockingIssue(nativeEntryCheck,'observer-native-executor'))??problem.blockingIssue};
  }
 }
 const token='__izs_'+randomUUID().replaceAll('-',''),normalise=token+'_normalise',capture=token+'_capture';
 const captureDirectory=groovyStringLiteral(resolve(cwd,'.izs/observed'));
 const observers=outputs.map((o:any)=>`${capture}('${o.workflow}', '${o.output}', ${o.workflow}.out.${o.output}, ${captureDirectory})`).join('\n');
 const entryPlan=planObservationEntry(source,nested?.wrapper??entryNode,targets,observers,token+'_return');
 if(entryPlan.status!=='SUPPORTED')return{...unsupported(entryPlan.detail,tree),directory,inputAudit};
 const insertion=entryPlan.at;
 const helper=`
def ${normalise}(value, unsupported) {
    if (value instanceof java.io.File) return ['__path': value.toPath().toAbsolutePath().normalize().toString()]
    if (value instanceof java.nio.file.Path) return ['__path': value.toAbsolutePath().normalize().toString()]
    if (value?.getClass()?.getName() == 'nextflow.extension.OpCall') { unsupported.add('nextflow.extension.OpCall'); return null }
    if (value instanceof Map) return value.collectEntries { key, item -> [(key.toString()): ${normalise}(item, unsupported)] }
    if (value instanceof Collection) return value.collect { item -> ${normalise}(item, unsupported) }
    return value
}
def ${capture}(scopeName, outputName, emitted, directory) {
    def started = new File(directory, '.started/' + scopeName + '__' + outputName + '.json')
    started.parentFile.mkdirs()
    started.text = groovy.json.JsonOutput.toJson([workflow: scopeName, output: outputName, subscribed: true])
    def row = { value ->
        def unsupported = []
        def normalized = ${normalise}(value, unsupported)
        ${runtimeTrace?'':'if (normalized == null && unsupported.isEmpty()) return null'}
        [value: normalized, unsupported: !unsupported.isEmpty(), deferred: value?.getClass()?.getName() == 'nextflow.extension.OpCall'${runtimeTrace?`, runtimeType: ${token}_traceType(value)`:''}]
    }
    def save = { items ->
        def result = [workflow: scopeName, output: outputName, values: items.collect { it.value }${runtimeTrace?', types: items.collect { it.runtimeType }':''}]
        if (items.any { it.unsupported }) {
            result.deferredOperator = true
            result.deferredOperatorRows = items.findIndexValues { it.deferred }
        }
        def target = new File(directory, scopeName + '__' + outputName + '.json')
        target.parentFile.mkdirs()
        target.text = groovy.json.JsonOutput.toJson(result)
    }
    if (emitted instanceof groovyx.gpars.dataflow.DataflowVariable) {
        // A no-match selector may leave a value channel unbound. Creating a
        // subscriber would wait for that value and can keep the run alive.
        def lifecycle = workflow
        lifecycle.onComplete {
            if (lifecycle.success) {
                def value = emitted.isBound() ? emitted.getVal() : nextflow.Channel.STOP
                def captured = value == nextflow.Channel.STOP ? null : row.call(value)
                save.call(captured == null ? [] : [captured])
            }
        }
    } else {
        emitted.map(row).toList().subscribe(save)
    }
}
`;
 let instrumented=Buffer.concat([sourceBytes.subarray(0,insertion),Buffer.from(entryPlan.text),sourceBytes.subarray(entryPlan.end),Buffer.from(helper)]);
 const probeParameters=relocated;await writeFile(resolve(cwd,'probe-params.json'),JSON.stringify(probeParameters));
 if(partial){
  const mismatchedSource=async()=>{
   for(const [path,file] of sourceTrees){
    const copied=await readText(cwd,path);
    if(createHash('sha256').update(copied).digest('hex')!==file.sourceSha256)return path;
   }
  };
  const before=await mismatchedSource();
  if(before)return {...unsupported(`${before}: copied source differs from the parsed source.`),directory,inputAudit};
  const check:WorkerRequest={kind:'validate',cwd,state,sessionId:'observe-entry',options:{mode:'preview',entry,paramsFile:'probe-params.json',version:options.version??'26.04.6',parser:options.parser??'v1'}};
  phase='native';owner='observer-native-executor';code='OBSERVATION_NATIVE_UNAVAILABLE';const checked:Validation=options.execute?await options.execute(check,options.signal):await launchWorker(check,()=>{},options.signal);
  nativeEntryCheck=checked;
  if(checked.status!=='PASS')return{...unsupported('Partial analysis requires a successful native check of the untouched copy before observation.',tree),nativeEntryCheck,directory,inputAudit,
   blockingIssue:nativeBlockingIssue(checked,'observer-native-executor')??unsupported('The untouched copy did not pass the native check.').blockingIssue};
  const after=await mismatchedSource();
  if(after)return {...unsupported(`${after}: source changed during the untouched native check.`),nativeEntryCheck,directory,inputAudit};
 }
 phase='observation';owner='observer-instrumentation';code='OBSERVATION_INSTRUMENTATION_UNAVAILABLE';
 let tracePlan:any[]=[];
 let traceModifiedModules:Awaited<ReturnType<typeof instrumentRuntimeTrace>>['modifiedModules']=[];
 if(runtimeTrace){
  const trace=await instrumentRuntimeTrace(project,cwd,targets,token,resolve(cwd,'.izs/observed-traces'),{path:entry,at:insertion,end:entryPlan.end,text:entryPlan.text},options.traceOutputs,options.traceOperator);
  tracePlan=trace.planned;traceModifiedModules=trace.modifiedModules;
  instrumented=Buffer.concat([await readFile(await safePath(cwd,entry)),Buffer.from(helper)]);
 }
 await writeFile(await safePath(cwd,entry),instrumented);
 const request:WorkerRequest={kind:'validate',cwd,state,sessionId:'observe',options:{mode:options.mode??'functional',entry,paramsFile:'probe-params.json',version:options.version??'26.04.6',parser:options.parser??'v1'}};
 // The controller can execute a trusted frozen reference in its private scoring
 // directory. This callback is never exposed as a coding-worker tool or API.
 phase='native';owner='observer-native-executor';code='OBSERVATION_NATIVE_UNAVAILABLE';execution=options.execute?await options.execute(request,options.signal):await launchWorker(request,()=>{},options.signal);if(options.signal?.aborted)throw Error('Cancelled');
 phase='observation';owner='observer-artifacts';code='OBSERVATION_ARTIFACTS_UNAVAILABLE';
 const capturedFiles=async(path:string)=>readdir(path).catch((e:any)=>{if(e.code==='ENOENT')return[];throw e;});
 const observations:any[]=[];
 for(const file of await capturedFiles(resolve(cwd,'.izs/observed')))if(file.endsWith('.json'))observations.push(JSON.parse(await readFile(resolve(cwd,'.izs/observed',file),'utf8')));
 const subscriptions:any[]=[];for(const file of await capturedFiles(resolve(cwd,'.izs/observed/.started')))if(file.endsWith('.json'))subscriptions.push(JSON.parse(await readFile(resolve(cwd,'.izs/observed/.started',file),'utf8')));
 const intermediates=[];
 if(runtimeTrace)for(const file of await capturedFiles(resolve(cwd,'.izs/observed-traces')))if(file.endsWith('.json'))intermediates.push(JSON.parse(await readFile(resolve(cwd,'.izs/observed-traces',file),'utf8')));
 const completed=execution as Validation;
 const coverage=outputs.map((output:any)=>({...output,subscribed:subscriptions.some(item=>item.workflow===output.workflow&&item.output===output.output&&item.subscribed===true),captured:observations.filter(item=>item.workflow===output.workflow&&item.output===output.output).length===1}));
 const deferred=observations.some(item=>item.deferredOperator===true);
 const complete=!deferred&&coverage.every((item:any)=>item.subscribed&&item.captured);
 const issue=nativeBlockingIssue(completed,'observer-native-executor')??(completed.status!=='PASS'?
  {category:'unsupported',phase:'observation',owner:'observer-adapter',code:'OBSERVATION_PROBE_FAILED',detail:'The instrumented copy failed before a qualified channel observation. See the probe execution receipt for its native diagnostic.'} as BlockingIssue:
  deferred?{category:'unsupported',phase:'observation',owner:'observer-adapter',code:'OBSERVATION_DEFERRED_OPERATOR',detail:'A captured channel contains a deferred Nextflow operator object. Those values were not serialized as data records.'} as BlockingIssue:
  !complete?{category:'unsupported',phase:'observation',owner:'observer-adapter',code:'OBSERVATION_RECORDS_UNAVAILABLE',detail:entryPlan.strategy==='observe-guard-continuation'&&coverage.every((item:any)=>!item.subscribed)?
   'Native execution completed without reaching the guarded observation point. The named channel was not observed.':
   'Native execution completed but some named emissions lack a reachable subscription or completed capture.'} as BlockingIssue:undefined);
 const result={status:completed.status==='PASS'&&complete?'OBSERVED':'BLOCKED',scope:'Actual workflow emissions in an instrumented copy; no scientific assertions are inferred from observation alone',candidateSourceSha256:originalSha256,probeSourceSha256:createHash('sha256').update(instrumented).digest('hex'),parser:tree.parser,sourceParserStatus:partial||normalization?'PARTIAL':tree.status,nativeEntryCheck,
  ...(normalization?{headerNormalization:{workflow:normalization.name,line:normalization.line,sourceSha256:originalSha256,observationSourceSha256:tree.sourceSha256}}:{}),
  targets:targets.map((d:any)=>d.name),interfaces:normalization?targets.map((target:any)=>target.sourcePath===entry?{...target,sourceSha256:originalSha256}:target):targets,directory,execution:completed,observations,observationCoverage:{strategy:nested?nested.target.sourcePath===entry?'explicit-nested-local-owner':'explicit-nested-imported-owner':entryPlan.strategy,outputs:coverage,complete},inputAudit,blockingIssue:issue,probeParametersSha256:observationParametersSha256(probeParameters),...(options.traceOperator?{traceSelection:{operator:options.traceOperator,outputs:options.traceOutputs}}:{}),...(runtimeTrace?{intermediates,tracePlan,traceModifiedModules,traceScope:'End-of-main snapshots of CST-linked output dependencies and takes in disposable copies; at most 20 records per binding, actual counts retained. Additional subscriptions can affect scheduling; finite-fixture preservation is tested separately.'}:options.trace?{traceScope:'Capture covers the verified named ports only. Intermediate tracing was unavailable for this source scope.'}:{})};
 await writeFile(resolve(directory,'observations.json'),JSON.stringify(result,null,2));return result;
 }catch(error:any){const blockingIssue=ownedBlockingIssue(error,phase,owner,code,options.signal);return{status:'BLOCKED',detail:blockingIssue.detail,blockingIssue,directory,execution,nativeEntryCheck,inputAudit};}
}
