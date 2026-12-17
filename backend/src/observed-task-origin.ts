import {createHash} from 'node:crypto';
import {lstat,readdir,readFile,realpath} from 'node:fs/promises';
import {dirname,relative,resolve,sep} from 'node:path';
import {inspectNextflow} from './cst.ts';
import {readText} from './files.ts';

const digest=(bytes:string|Buffer)=>createHash('sha256').update(bytes).digest('hex');
const identifier=/^[A-Za-z_]\w*$/;

export interface ObservedExecution {
 status:string;directory?:string;candidateSourceSha256?:string;probeSourceSha256?:string;
 execution?:{id:string;status:string;entry:string;entrySourceSha256?:string};
 observationCoverage?:{complete:boolean};
 traceModifiedModules?:Array<{path:string;sourceSha256:string;probeSha256:string}>;
}

export async function observedModuleMatches(copy:string,path:string,sourceSha256:string,observation:ObservedExecution){
 const current=await readText(copy,path).then(digest,()=>undefined);
 if(current===sourceSha256)return true;
 const matches=observation.traceModifiedModules?.filter(item=>item.path===path)??[];
 return !!current&&matches.length===1&&matches[0].sourceSha256===sourceSha256&&matches[0].probeSha256===current;
}

function usableTaskOwnerTree(tree:Awaited<ReturnType<typeof inspectNextflow>>,sourceSha256:string){
 if(tree.sourceSha256!==sourceSha256)return false;
 if(tree.status==='ANALYSED')return true;
 if(tree.status!=='PARTIAL'||!tree.errors?.length||tree.errors.length!==tree.errorCount||
    tree.includes.some((include:any)=>include.hasError)||
    tree.definitions.some((owner:any)=>owner.hasError&&owner.type!=='function_definition'))return false;
 // Task ownership uses the workflow/process call path. The untouched helper
 // body is irrelevant when the same-run native receipt and these boundaries match.
 return tree.errors.every((error:any)=>!error.missing&&error.context?.type==='call_expression'&&
  tree.definitions.some((owner:any)=>owner.type==='function_definition'&&owner.hasError&&
   owner.startLine<error.context.startLine&&error.context.endLine<owner.endLine&&
   owner.startByte<error.context.startByte&&error.context.endByte<owner.endByte));
}

/** Qualify the current source, controlled probe and completed task trace once.
 * The returned lookup resolves aliases against the same source snapshot. */
export async function observedTaskOrigins(project:string,o:ObservedExecution){
 const run=o.execution;
 if(o.status!=='OBSERVED'||o.observationCoverage?.complete!==true||run?.status!=='PASS'||!o.directory||!/^[\w-]+$/.test(run.id))
  throw Error('Complete same-run observation and execution evidence is required.');
 const copy=resolve(o.directory,'project'),entry=run.entry;
 if(digest(await readText(project,entry))!==o.candidateSourceSha256||
    digest(await readText(copy,entry))!==o.probeSourceSha256||run.entrySourceSha256!==o.probeSourceSha256)
  throw Error('Observed and executed source identities could not be matched.');
 const state=resolve(copy,'.izs/validation',run.id);
 const work=await realpath(resolve(state,'work')),trace=resolve(state,'trace.tsv');
 const traceInfo=await lstat(trace);
 const realState=resolve(await realpath(copy),'.izs/validation',run.id);
 if(work!==resolve(realState,'work')||await realpath(trace)!==resolve(realState,'trace.tsv')||!traceInfo.isFile()||traceInfo.size>2_000_000)
  throw Error('The observation has no bounded, owned task trace.');
 const [header,...lines]=(await readFile(trace,'utf8')).trimEnd().split(/\r?\n/);
 const columns=header.split('\t');
 const [hash,name,status,exit]=['hash','name','status','exit'].map(column=>columns.indexOf(column));
 if([hash,name,status,exit].includes(-1))throw Error('The trace does not contain task identity and status.');
 const tasks=lines.map(line=>line.split('\t')).flatMap(row=>['COMPLETED','CACHED'].includes(row[status])&&row[exit]==='0'&&/^[a-f0-9]{2}\/[a-f0-9]{6,}$/i.test(row[hash])&&row[name]?
  [{hash:row[hash],name:row[name].split(' (')[0]}]:[]);
 type Tree=Awaited<ReturnType<typeof inspectNextflow>>;
 const sourceCache=new Map<string,Promise<{tree:Tree;bytes:Buffer}>>();
 function source(path:string){
  if(!sourceCache.has(path))sourceCache.set(path,(async()=>{
   const bytes=Buffer.from(await readText(project,path));
   if(path!==entry&&!await observedModuleMatches(copy,path,digest(bytes),o))throw Error('Changed component source.');
   const tree=await inspectNextflow(project,path);
   if(!usableTaskOwnerTree(tree,digest(bytes)))throw Error('Unresolved component source.');
   return{tree,bytes};
  })());
  return sourceCache.get(path)!;
 }
 async function resolveOwner(task:string){
  const names=task.split(':');
  if(names.length>12||!names.every(name=>identifier.test(name)))return;
  let path=entry,name:string|undefined;
  for(const alias of names){
   const {tree}=await source(path);
   const scopes=tree.definitions.filter((d:any)=>d.type==='workflow_definition'&&(d.name??undefined)===name);
   if(scopes.length!==1||!tree.calls.some((c:any)=>c.inWorkflow&&(c.workflow??undefined)===name&&!c.receiver&&!c.hasError&&
      !c.possibleLocalBinding&&c.callee?.name===alias))return;
   const included=tree.includes.flatMap((include:any)=>include.items.filter((item:any)=>(item.alias??item.name)===alias)
    .map((item:any)=>({module:include.module,name:item.name,hasError:include.hasError})));
   if(included.length>1)return;
   const importOwner=included[0];
   if(importOwner){
    if(importOwner.hasError||!importOwner.module.startsWith('.'))return;
    const base=relative(project,resolve(project,dirname(path),importOwner.module));
    const candidates=(await Promise.all([base,base+'.nf',base+'/main.nf'].map(async candidate=>{
     try{await readText(project,candidate);return candidate;}catch{return undefined;}
    }))).filter(Boolean);
    if(candidates.length!==1)return;
    path=candidates[0]!;
   }
   name=importOwner?.name??alias;
  }
  const {tree,bytes}=await source(path);
  const definitions=tree.definitions.filter((d:any)=>d.name===name&&d.type==='process_definition'&&!d.hasError);
  if(definitions.length!==1)return;
  const [decl]=definitions;
  return{task,path,name:decl.name,sourceSha256:tree.sourceSha256,sha256:digest(bytes.subarray(decl.startByte,decl.endByte)),line:decl.startLine};
 }
 const owners=new Map<string,ReturnType<typeof resolveOwner>>();
 function taskOwner(task:string){
  if(!tasks.some(row=>row.name===task))return;
  if(!owners.has(task))owners.set(task,resolveOwner(task).catch(()=>undefined));
  return owners.get(task);
 }
 async function find(path:string){
  const physical=await realpath(path).catch(()=>undefined);
  const taskHash=physical&&relative(work,dirname(physical)).replaceAll(sep,'/');
  if(!physical||!taskHash||!/^[a-f0-9]{2}\/[a-f0-9]{7,}$/i.test(taskHash)||!(await lstat(path).catch(()=>undefined))?.isFile())return;
  const matches=tasks.filter(task=>taskHash.startsWith(task.hash));
  if(matches.length!==1)return;
  return taskOwner(matches[0].name);
 }
 async function outputPaths(scope:string,accept:(filename:string)=>boolean){
  const completed=tasks.filter(task=>task.name===scope||task.name.endsWith(':'+scope));
  if(!completed.length||completed.length>32)return;
  const groups=[];
  for(const task of completed){
   const [prefix,suffix]=task.hash.split('/');
   const candidates=(await readdir(resolve(work,prefix),{withFileTypes:true}).catch(()=>[]))
    .filter(entry=>entry.isDirectory()&&/^[a-f0-9]{6,}$/i.test(entry.name)&&entry.name.startsWith(suffix));
   if(candidates.length!==1)return;
   const folder=resolve(work,prefix,candidates[0].name);
   if(await realpath(folder).catch(()=>undefined)!==folder)return;
   const files=(await readdir(folder,{withFileTypes:true})).filter(entry=>entry.isFile()&&accept(entry.name));
   if(!files.length||files.length>32)return;
   groups.push(files.map(entry=>resolve(folder,entry.name)));
  }
  return groups;
 }
 return {copy,find,taskOwner,outputPaths,traceRows:lines.length};
}
