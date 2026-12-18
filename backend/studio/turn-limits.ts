import {createHash} from 'node:crypto';
import {resolve} from 'node:path';
import type {EvidenceEntry} from '../src/tool-evidence.ts';

// This check reports missing context. It neither retrieves source nor
// treats a filename or preview as proof of successful component reuse.
export function draftContext(paths:readonly string[], previews:readonly {path:string}[], request:string){
 const sources=paths.filter(path=>path.endsWith('.nf'));
 const prepared=new Set(previews.map(p=>p.path));
 const visible=sources.filter(path=>prepared.has(path));
 const stats={projectFiles:paths.length,sourceFiles:sources.length,localPreviews:visible.length};
 // Avoid treating "steps" as a reference to existing code in a blank project.
 // Keep unrelated projects, negative instructions and public libraries out.
 const text=request.toLowerCase().replace(/[‘’]/g,"'");
 const phrase=/\b(?:using|use|reuse|reusing|import|importing|from)\s+((?:(?:the|my|our|its|these|existing|local|project|provided|available|imported)\s+)*)(steps|modules)\b/g;
 for(const match of text.matchAll(phrase)){
  const [whole,qualifier,folder]=match;
  const before=text.slice(0,match.index),after=text.slice(match.index+whole.length);
  if(/\b(?:don't|do not|avoid|without|skip|never|not)\s+(?:\w+\s+){0,2}$/.test(before))continue;
  if(/^\s+(?:from|of|like|such)\b/.test(after)&&!/^\s+from\s+(?:(?:this|the|my|our|imported|existing|local)\s+)*(?:project|folder|repository|repo)\b/.test(after))continue;
  if(!qualifier&&/^\s+(?:to|for)\b/.test(after))continue;
  const here=sources.filter(path=>path.toLowerCase().startsWith(folder+'/'));
  if(here.length&&!here.some(path=>prepared.has(path))){
   return {...stats,missing:folder,files:here.length,
    detail:'Studio stopped before drafting. It found '+here.length+' Nextflow '+(here.length===1?'file':'files')+' in '+folder+
      '/ but prepared no source code from that folder. The coding model was never called. No workflow was written or checked.'};
  }
 }
 return stats;
}

// Track outcomes over one Studio request, including internal Pi restarts.
// Call IDs, elapsed time and the spelling of a command aren't evidence.
type Observation=Pick<EvidenceEntry,'tool'|'isError'|'contentHash'|'summary'>&{
 before:Pick<EvidenceEntry['before'],'progressHash'|'workspaceIssue'>;
 after:Pick<EvidenceEntry['after'],'progressHash'|'workspaceIssue'>;
};
const digest=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');

const normalized=(text:string)=>text.replace(/\x1b\[[\d;]*m/g,'')
 .replace(/\b\d{4}-\d\d-\d\d[T ]\d\d:\d\d:\d\d(?:\.\d+)?Z?\b/g,'<time>')
 .replace(/\b[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\b/gi,'<id>')
 .replace(/\b\d+(?:\.\d+)?\s*(ms|seconds?)\b/g,'<duration>').trim();

function observationKey(root:string,e:Observation,args:any,data:any){
 if(e.isError||data?.executed===false||data?.status==='RETAINED'||data?.evidenceUse==='last_observed')return;
 if(e.tool==='verify_workflow'){
  // New receipts for an unchanged result don't constitute progress.
  if(!data?.execution)return;
  return digest([e.tool,data.execution.mode,data.executionStatus,data.status,data.coverageStatus,
   data.execution.findings?.map((f:any)=>[f.kind,f.status,f.path,f.line,normalized(String(f.detail))]),
   data.checks?.map((c:any)=>[c.kind,c.path,c.certified,c.status,c.expected,c.observed,c.issues]),
   data.outputStructure?.status,data.outputStructure?.checks?.map((check:any)=>[check.output,check.status,check.issues]),
   data.repairFindings?.map((f:any)=>[f.code,f.status,f.output,f.observed])]);
 }
 if(e.tool==='bash'){
  const output=normalized(e.summary);
  if(!output||output==='(no output)')return;
  return digest([e.tool,output]);
 }
 if(e.tool==='read'){
  if(!e.summary.trim())return;
  return digest([e.tool,resolve(root,args?.path??''),args?.offset??1,e.contentHash]);
 }
 if(e.tool==='read_tool_evidence'){
  // Search indexes may contain the identifiers of the searches themselves.
  if(Array.isArray(data?.records)){
   const records=data.records.filter((row:any)=>row.tool!=='read_tool_evidence')
    .map((row:any)=>[row.tool,row.summary,row.reportedStatus]);
   if(!records.length)return;
   return digest([e.tool,records]);
  }
  if(typeof data?.text!=='string'||!data.text.trim())return;
  return digest([e.tool,args?.part,data.offset??0,data.text]);
 }
 if(e.tool==='workflow_context'){
  const facts=data?.items;
  if(data?.status==='BLOCKED')return;
  if(!Array.isArray(facts)||!facts.length)return;
  return digest([e.tool,facts]);
 }
 // No-op edits, unchanged copies and bookkeeping alone are not progress.
}

export class StudioProgress{
 private seen=new Set<string>();
 private revisions=new Set<string>();
 private idle=0;
 private shellSince?:number;
 private paused=false;
 private halted?:{reason:string;detail:string};
 constructor(private root:string=process.cwd(),private now:()=>number=Date.now){}
 private fresh(){
  this.idle=0;
  this.shellSince=undefined;
  this.paused=false;
  this.halted=undefined;
 }
 observe(entry:Observation,args:any,data:any){
  const {before,after,tool}=entry;
  // Inspect the tracked revision, not temporary files or unrelated project writes.
  if(!before.workspaceIssue&&!after.workspaceIssue){
   this.revisions.add(before.progressHash);
   if(before.progressHash!==after.progressHash){
    if(!this.revisions.has(after.progressHash)){
     this.revisions.add(after.progressHash);
     this.fresh();
     return;
    }
    // Returning to a previous revision is not a blank slate.
    this.idle++;
    return;
   }
   const key=observationKey(this.root,entry,args,data);
   if(key){
    const identity=after.progressHash+':'+key;
    if(!this.seen.has(identity)){
     this.seen.add(identity);
     if(tool!=='bash')this.fresh();
     else this.idle=0; // New shell text is provisional, not a saved revision.
     return;
    }
   }
  }
  if(!data?.studioDeferred)this.idle++;
 }
 // Pause only shell probes. Other tools and final answers stay available.
 // A stream of changing stdout cannot hold the worker indefinitely.
 defer(name:string){
  if(name!=='bash')return;
  const now=this.now();
  this.shellSince??=now;
  if(!this.paused&&now-this.shellSince<60_000)return;
  const reason='shell_only';
  const detail='A minute has passed since shell inspection began without new project evidence.';
  if(this.paused)this.halted={reason,detail};
  this.paused=true;
  return {reason,detail,executed:false,studioDeferred:true,
   nextAction:'Shell inspection is paused. Report unresolved work if the available evidence is insufficient.'};
 }
 get stop(){
  if(this.halted)return this.halted;
  if(this.idle>=5)return {reason:'no_progress',detail:'Repeated inspections or unsuccessful changes produced no new evidence.'};
 }
}
