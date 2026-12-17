import {createHash} from 'node:crypto';
import {lstat} from 'node:fs/promises';
import {posix} from 'node:path';
import {inspectNextflowText} from './cst.ts';
import {readText,safePath} from './files.ts';

type Copy = {source:string;path:string;sha256:string};
const digest = (text:string) => createHash('sha256').update(text).digest('hex');
const modulePaths = (caller:string,literal:string) => {
 const base=posix.join(posix.dirname(caller),literal);
 return [base,base+'.nf',posix.join(base,'main.nf')];
};

async function regularModules(root:string,paths:string[],approved=false){
 const result:string[]=[];
 for(const path of paths){
  if(approved&&path.split('/').some(part=>part.startsWith('.')))return;
  if(result.some(file=>path.startsWith(file+'/')))continue;
  try{
   const stat=await lstat(await safePath(root,path));
   if(stat.isFile())result.push(path);
   else if(!stat.isDirectory())return;
  }catch(error){
   if((error as NodeJS.ErrnoException).code!=='ENOENT')return;
  }
 }
 return result;
}

/** Match a copied caller and dependency back to the same approved literals.
 * The receipt is about one direct include, and the copy remains byte-exact. */
export async function copiedIncludeLayout(cwd:string,publicSources:string,copies:Copy[],signal?:AbortSignal){
 const nextflow=copies.filter(copy=>copy.source.endsWith('.nf')&&copy.path.endsWith('.nf'));
 if(nextflow.length<2||nextflow.length>6)return;
 const moved=nextflow.filter(caller=>nextflow.some(dependency=>
  posix.relative(posix.dirname(caller.source),dependency.source)!==posix.relative(posix.dirname(caller.path),dependency.path)));
 for(const caller of moved){
  if(signal?.aborted)return;
  const text=await readText(cwd,caller.path,64_000).catch(()=>undefined);
  if(!text?.includes('include')||digest(text)!==caller.sha256)continue;
  const syntax=await inspectNextflowText(cwd,text,caller.path).catch(()=>undefined);
  if(signal?.aborted)return;
  if(syntax?.status!=='ANALYSED'||syntax.sourceSha256!==caller.sha256||syntax.includes?.length>8)continue;
  const original=await readText(publicSources,caller.source,64_000).catch(()=>undefined);
  if(original===undefined||digest(original)!==caller.sha256)continue;
  for(const include of syntax.includes??[]){
   const literal=include.module;
   if(include.hasError||typeof literal!=='string'||!/^\.\.?\/[\w./-]+$/.test(literal))continue;
   const approvedPaths=modulePaths(caller.source,literal);
   const copied=nextflow.filter(copy=>approvedPaths.includes(copy.source));
   if(copied.length!==1)continue;
   const [dependency]=copied;
   const approved=await regularModules(publicSources,approvedPaths,true);
   if(approved?.length!==1||approved[0]!==dependency.source)continue;
   const candidates=modulePaths(caller.path,literal);
   const expected=candidates[approvedPaths.indexOf(dependency.source)];
   const reachable=await regularModules(cwd,candidates);
   if(!reachable||reachable.length!==0||dependency.path===expected)continue;
   const [staged,current]=await Promise.all([
    readText(cwd,dependency.path,64_000).catch(()=>undefined),
    readText(publicSources,dependency.source,64_000).catch(()=>undefined),
   ]);
   const currentCaller=await readText(cwd,caller.path,64_000).catch(()=>undefined);
   if(signal?.aborted||staged===undefined||current===undefined||currentCaller!==text||
      digest(staged)!==dependency.sha256||digest(current)!==dependency.sha256)continue;
   return{code:'COPIED_INCLUDE_LAYOUT_MISMATCH',caller:caller.path,line:include.startLine,literal,
    sourceSha256:caller.sha256,dependency:{source:dependency.source,stagedAt:dependency.path,expectedAt:expected,sha256:dependency.sha256},
    nextAction:`At ${caller.path}:${include.startLine}, the unchanged include '${literal}' cannot reach the staged copy at ${dependency.path}. Stage '${dependency.source}' at '${expected}' to preserve the relative include.`};
  }
 }
}
