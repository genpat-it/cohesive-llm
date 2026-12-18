import {createHash} from 'node:crypto';
import {resolve} from 'node:path';

function invokesNextflow(command:string){
 if(/(?:\bnextflow\s+run\b|\bjava\b[^\n]*nextflow[^\n]*\brun\b)/.test(command))return true;
 // A literal local JAR assignment is still visible when the invocation uses
 // java -jar $NF. Do not guess the contents of arbitrary environment variables.
 for(const binding of command.matchAll(/(?:^|\n)\s*(?:export\s+)?([A-Za-z_]\w*)=(?:'[^'\n]*nextflow[^'\n]*\.jar'|"[^"\n]*nextflow[^"\n]*\.jar"|[^\s;'"\n]*nextflow[^\s;'"\n]*\.jar)(?=\s*(?:\n|;|$))/g)){
  if(new RegExp('\\bjava\\s+-jar\\s+["\']?\\$(?:'+binding[1]+'|\\{'+binding[1]+'\\})["\']?\\s+run\\b').test(command))return true;
 }
 return false;
}

// A quoted heredoc is literal source. Renaming that source file and Nextflow's
// random run name does not make an otherwise identical probe new evidence.
// Keep the source bytes, run arguments, revision and scientific output intact.
function literalProbeObservation(call:any,result:any,includeFilteredSuccess=false){
 if(call.name!=='bash'||typeof call.arguments?.command!=='string')return;
 const command=call.arguments.command,paths=new Map<string,string>();
 const blocks=/(^|\n|&&|\|\||;)[ \t]*cat[ \t]+>[ \t]*([^\s'"<>|;&]+\.nf)[ \t]+<<'([A-Za-z_][A-Za-z0-9_]*)'[ \t]*\r?\n([\s\S]*?)\r?\n\3(?=\r?\n|$)/g;
 const masked=command.replace(blocks,(_block:string,separator:string,path:string,_delimiter:string,source:string)=>{
  // Different directories can change relative includes; retain that distinction.
  const name=path.slice(0,path.lastIndexOf('/')+1)+`<literal-probe-${paths.size}>`;paths.set(path,name);
  return separator+'\n'+name+':'+createHash('sha256').update(source).digest('hex')+'\n';
 });
 if(!paths.size||!invokesNextflow(command))return;
 const launched=new Set<string>();
 const content=(result.content??[]).map((block:any)=>block.type!=='text'?block:{...block,text:block.text.replace(/^Launching `([^`]+)` \[[^\]\r\n]+\] - revision: ([a-f0-9]+)$/gm,(_line:string,path:string,revision:string)=>{
  const name=paths.get(path);if(!name)return _line;launched.add(path);
  return `Launching ${name} - revision: ${revision}`;
 })});
 // A pipeline may remove Launching from successful or failed output. The
 // literal launch still identifies the probe; unchanged filtered output is
 // not new evidence just because the filename changed. This is a repetition
 // check, never an inference of execution success. Search after removing
 // heredoc bodies in durable mode so an embedded command cannot establish a
 // launch. Legacy keeps its original launch-line/empty-failure criteria.
 const emptyFailure=result.isError&&content.length>0&&content.every((block:any)=>block.type==='text'&&/^\(no output\)\s+Command exited with code [1-9]\d*\s*$/.test(block.text));
 if(includeFilteredSuccess||emptyFailure)for(const path of paths.keys()){
  const escaped=path.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
  if(new RegExp('\\brun\\s+["\']?'+escaped+'["\']?(?=\\s|$)').test(includeFilteredSuccess?masked:command))launched.add(path);
 }
 if(launched.size!==paths.size)return;
 let normalized=masked;
 for(const [path,name]of [...paths].sort(([a],[b])=>b.length-a.length))normalized=normalized.replaceAll(path,name);
 return{args:{...call.arguments,command:normalized},content};
}

export function nativeCliFailure(turn:any){
 for(const call of turn.message.content??[]){
  if(call.type!=='toolCall'||call.name!=='bash')continue;
  const command=String(call.arguments?.command??'');
  if(!/(?:^|[\s;&|])(?:\S*\/)?nextflow\s+(?:-[^\n]+?\s+)?run\b|\bjava\b[^\n]*nextflow[^\n]*\brun\b/.test(command))continue;
  const result=turn.toolResults.find((r:any)=>r.toolCallId===call.id),text=(result?.content??[]).filter((c:any)=>c.type==='text').map((c:any)=>c.text).join('\n');
  if(/Missing (?:workflow output parameter|process or function)|ERROR\s*~/.test(text))return{command,detail:text,toolCallId:call.id};
 }
}

// Conservative identity for literal text captures in explicit temporary
// scratch directories. Keep the directory, program, input arguments and
// visible output; only new capture basenames are interchangeable. This does
// not establish the contents or correctness of unobserved captured files.
function transientCaptureArgs(call:any){
 const command=call.arguments?.command;
 if(call.name!=='bash'||typeof command!=='string'||command.includes('<<')||!/^\s*cd\s+\/(?:private\/)?tmp(?:\/[A-Za-z0-9_.-]+)*\s*&&/.test(command))return;
 const targets=[...new Set([...command.matchAll(/(?<![>])>\s*([A-Za-z_][A-Za-z0-9_.-]*\.(?:txt|log|out|dump))(?=\s|[;&|]|$)/g)].map(m=>m[1]))];
 if(!targets.length)return;
 let normalized=command;
 for(const [i,path]of targets.entries()){
  const escaped=path.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
  normalized=normalized.replace(new RegExp('(?<![\\w./-])'+escaped+'(?![\\w./-])','g'),`<temporary-capture-${i}>`);
 }
 return{...call.arguments,command:normalized};
}

// Repeated observations with unchanged source, rather than elapsed calls.
export class ToolProgress {
 private source='';private seen=new Map<string,number>();
 private lastRead?:string;
 constructor(private cwd?:string,private studio=false){}
 observe(sourceHash:string,turn:any){
  const unchanged=sourceHash===this.source;
  // Only short-circuit consecutive, identical single reads in Studio.
  // Multi-tool batches and the benchmark retain the three-observation guard.
  const previousRead=unchanged?this.lastRead:undefined;
  this.lastRead=undefined;
  if(!unchanged){this.source=sourceHash;this.seen.clear();}
  const observations=new Set(['read','bash','inspect_sources','inspect_nextflow','read_nextflow_docs','search_nextflow_docs','inspect_workflow_context',...(this.cwd?['workflow_context','verify_workflow']:[]),...(unchanged?['write','edit']:[])]);
  for(const call of turn.message.content??[]){
   if(call.type!=='toolCall')continue;
   const draftEvidenceTool=this.cwd&&call.name==='read_tool_evidence';
   if(!draftEvidenceTool&&!observations.has(call.name))continue;
   const result=turn.toolResults.find((r:any)=>r.toolCallId===call.id);if(!result)continue;
   const repeatedDraftEvidence=draftEvidenceTool&&result.details?.workflowDraftEvidenceRepeatKey;
   if(draftEvidenceTool&&!repeatedDraftEvidence)continue;
   const probe=literalProbeObservation(call,result,!!this.cwd);
   const read=this.cwd&&call.name==='read'&&typeof call.arguments?.path==='string'?{
    path:resolve(this.cwd,call.arguments.path),...(this.studio?{offset:call.arguments.offset??1}:{}),
   }:undefined;
   const capture=this.cwd?transientCaptureArgs(call):undefined;
   const graphEvidence=call.name==='inspect_workflow_context'?result.details?.sourceEvidenceIdentity:undefined;
   const coordinated=call.name==='verify_workflow'?{status:result.details?.status,execution:result.details?.execution&&{status:result.details.execution.status,mode:result.details.execution.mode,findings:result.details.execution.findings},checks:result.details?.checks,coverage:result.details?.coverage}:undefined;
   const exactRead=this.cwd&&call.name==='read'?result.details?.workflowReadKey:undefined;
   const signature=createHash('sha256').update(JSON.stringify(repeatedDraftEvidence?[call.name,repeatedDraftEvidence]:
    [call.name,read??probe?.args??capture??call.arguments,exactRead??coordinated??graphEvidence??probe?.content??result.content,result.isError])).digest('hex');
   const repeats=(this.seen.get(signature)??0)+1;this.seen.set(signature,repeats);
   if(this.seen.size>512)this.seen.delete(this.seen.keys().next().value!);
   if(this.studio&&turn.toolResults.length===1&&!result.isError&&['read','workflow_context','read_tool_evidence'].includes(call.name)){
    if(previousRead===signature){
     this.seen.delete(signature);
     return{tool:call.name,args:call.arguments,result:result.content,repeats,signature,sourceHash,detail:'Two consecutive inspections returned the same evidence for the same revision. Use the existing result or identify the missing information.'};
    }
    this.lastRead=signature;
   }
   if(repeats%3===0)return{tool:call.name,args:call.arguments,result:result.content,repeats,signature,sourceHash,detail:'The same tool action or literal Nextflow probe returned the same observation three times with unchanged source. Renaming an unchanged probe is not new evidence. Use the existing observations to change approach; do not continue the identical observation cycle.'};
  }
 }
}
