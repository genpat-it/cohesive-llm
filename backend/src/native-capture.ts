import {createReadStream} from 'node:fs';
import {readdir,readFile,lstat} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {resolve,relative,dirname} from 'node:path';
import type {EvidenceRevision,ExecutionRevisionOptions} from './tool-evidence.ts';
import type {Validation} from '../../shared/types.ts';
import {nativeDiagnostic} from './repair-context.ts';
import {nativeScratchFailure} from './nextflow.ts';

export interface NativeCapture {
 protocol:'native-bash-capture-v1';id:string;cwd:string;argv:string[];nativePrefix:string[];entry?:string;entryPath?:string;
 entrySourceSha256?:string;entryAfterSha256?:string;entrySourcePreview?:string;parametersIdentity?:string;
 startedAt?:string;finishedAt?:string;launchStatus?:'PENDING'|'STARTED'|'NOT_STARTED';requestedArgv?:string[];localOnlyConfig?:{path:string;sha256:string};afterRevision?:EvidenceRevision;completed:boolean;exitCode:number|null;signal?:string;version:string;parser:'v1'|'v2';mode:Validation['mode'];
 artifacts:{stdout:string;stderr:string;combined:string};stdoutSha256?:string;stderrSha256?:string;combinedSha256?:string;
 paramsFile?:string;revisionOptions?:ExecutionRevisionOptions;revision?:EvidenceRevision;runtime:Record<string,unknown>;validation:Validation;evidenceHash?:string;probeIdentity?:string;repeated?:boolean;priorCaptureId?:string;issues:string[];
 probeEligibility?:{eligible:boolean;reasons:string[]};
 scope:string;
}
const fatal=/^\s*(?:ERROR\s*(?:~|:)|Error executing process\b|Script compilation error\b|Missing (?:process or function|workflow output parameter)\b|Caused by:)/i;
const sha=(value:unknown)=>createHash('sha256').update(typeof value==='string'?value:JSON.stringify(value)).digest('hex');
async function capturedText(path:string){
 let first='',tail='',pending='',diagnostic:string[]=[],remaining=0,total=0;const hash=createHash('sha256');
 for await(const raw of createReadStream(path)){
  const chunk=Buffer.from(raw),text=chunk.toString('utf8');hash.update(chunk);total+=chunk.length;first=(first+text).slice(0,32768);tail=(tail+text).slice(-8192);pending+=text;
  let end:number;while((end=pending.indexOf('\n'))>=0){const line=pending.slice(0,end);pending=pending.slice(end+1);if(!diagnostic.length&&fatal.test(line))remaining=18;if(remaining>0){diagnostic.push(line.slice(0,2000));remaining--;}}
  if(pending.length>262144){if(!diagnostic.length&&fatal.test(pending)){diagnostic.push(pending.slice(0,2000));remaining=17;}pending=pending.slice(-8192);}
 }
 if(!diagnostic.length&&fatal.test(pending))diagnostic.push(pending.slice(0,2000));
 return{text:total<=32768?first:first+'\n[Unfiltered native stream retained on disk; middle omitted here]\n'+diagnostic.join('\n')+'\n'+tail,sha256:hash.digest('hex'),bytes:total,truncated:total>32768};
}
/** Only immutable per-invocation files are read; shell commands themselves are never cached. */
export async function readNativeCaptures(root:string):Promise<NativeCapture[]>{
 const records:NativeCapture[]=[];
 for(const item of await readdir(root,{withFileTypes:true})){if(!item.isDirectory()||item.isSymbolicLink())continue;
  const directory=resolve(root,item.name),receipt=resolve(directory,'receipt.json');let record:any;try{const info=await lstat(receipt);if(info.isSymbolicLink()||info.size>2_000_000)throw Error('Invalid native receipt');record=JSON.parse(await readFile(receipt,'utf8'));}catch{continue;}
  if(record.protocol!=='native-bash-capture-v1'||record.id!==item.name||typeof record.id!=='string')continue;
  const issues:string[]=[...(record.issues??[])],artifacts={stdout:resolve(directory,'stdout.txt'),stderr:resolve(directory,'stderr.txt'),combined:resolve(directory,'combined.txt')};
  for(const key of ['stdout','stderr','combined'] as const){const info=await lstat(artifacts[key]);if(info.isSymbolicLink()||!info.isFile())throw Error('Native capture stream must be a regular non-symlink file');}
  const raw=await capturedText(artifacts.combined);
  if(record.completed&&record.combinedSha256&&record.combinedSha256!==raw.sha256)issues.push('Captured output changed after native completion');
  const scratchIssue=record.completed&&record.exitCode!==0&&record.localOnlyConfig?nativeScratchFailure(raw.text):undefined;
  const status:Validation['status']=!record.completed||record.signal||record.error||scratchIssue?'BLOCKED':record.exitCode===0?'PASS':'FAIL';
  const validation:Validation={id:record.id,sourceHash:record.sourceHash??'',version:record.version,parser:record.parser,mode:record.mode,entry:record.entry,status,
   ...(record.entrySourceSha256&&record.entrySourceSha256===record.entryAfterSha256?{entrySourceSha256:record.entrySourceSha256}:{}),
   findings:[{kind:scratchIssue?'native_scratch':status==='FAIL'?'runtime':status==='PASS'?'native_capture':'interrupted',status,detail:scratchIssue??(status==='FAIL'?raw.text:status==='PASS'?'The captured native command exited zero. Shell capture does not establish fresh requested artifacts or scientific correctness.':'The native capture is interrupted/incomplete or signal-terminated; retained partial output is not a pass.'),path:record.entry}],stdout:raw.text,stderr:'',elapsedMs:Math.max(0,Date.parse(record.finishedAt??new Date().toISOString())-Date.parse(record.startedAt))||0};
  let source='';try{const snapshot=resolve(directory,'entry.nf'),info=await lstat(snapshot);if(!info.isSymbolicLink()&&info.size<=2_000_000)source=await readFile(snapshot,'utf8');}catch{}
  const capture:NativeCapture={...record,artifacts,issues,validation,entrySourcePreview:source.slice(0,5000)};
  const diagnostic=nativeDiagnostic(validation),revision=capture.revision;
  if(revision?.executionCoverage?.reusable&&record.afterRevision?.progressHash===revision.progressHash&&record.completed&&!record.signal&&issues.length===0&&record.entrySourceSha256===record.entryAfterSha256){
   const local=record.entryPath?relative(record.cwd,record.entryPath):undefined;
   const renameSafe=revision.executionCoverage?.reusable&&revision.dependencies.length===1&&revision.dependencies[0]===local&&!/\b(?:workflow|System|this)\s*\.|\b(?:getClass|evaluate|GroovyShell)\s*\(/.test(source);
   const normalized=[...(capture.requestedArgv??capture.argv)];if(renameSafe){const index=normalized.indexOf('run');if(index>=0&&normalized[index+1]===record.entry)normalized[index+1]='<same-program>';}
   // Preserve scientific values in native evidence. Only Nextflow's generated
   // launch name and a proven interchangeable entry basename are normalized.
   let evidenceHash=raw.sha256;
   if(raw.bytes<=2_000_000){let observed=await readFile(artifacts.combined,'utf8');observed=observed.replace(/^(Launching `[^`]+`) \[[^\]\r\n]+\]( - revision: [a-f0-9]+)$/gm,'$1 [<run-name>]$2');if(renameSafe&&record.entry)observed=observed.replaceAll(record.entry,'<same-program>');evidenceHash=sha(observed);}
   capture.evidenceHash=evidenceHash;
   capture.probeIdentity=sha([record.cwd,renameSafe?dirname(record.entryPath):record.entryPath,renameSafe?record.entrySourceSha256:revision.progressHash,revision.inputHash,record.parametersIdentity&&renameSafe?normalized:record.parametersIdentity,record.runtime,normalized,diagnostic?.fingerprint??status,evidenceHash]);
  }
  capture.probeEligibility={eligible:!!capture.probeIdentity,reasons:capture.probeIdentity?[]:[
   ...(!revision?.executionCoverage?.reusable?['Dependency/input/runtime coverage is unresolved']:[]),
   ...(record.afterRevision?.progressHash!==revision?.progressHash?['Execution identity changed or after-identity unavailable']:[]),
   ...(!record.completed||record.signal?['Native invocation incomplete or interrupted']:[]),
   ...(record.entrySourceSha256!==record.entryAfterSha256?['Entry bytes changed during execution']:[]),
   ...(issues.length?['Native receipt has retained issues']:[])].slice(0,5)};
  records.push(capture);
 }
 return records.sort((a,b)=>(a.startedAt??'').localeCompare(b.startedAt??''));
}
export function nativeCaptureView(capture:NativeCapture){
 const {validation}=capture;
 return{id:capture.id,cwd:capture.cwd,entry:capture.entry,argv:capture.requestedArgv??capture.argv,version:capture.version,parser:capture.parser,mode:capture.mode,completed:capture.completed,exitCode:capture.exitCode,signal:capture.signal,repeated:capture.repeated,priorCaptureId:capture.priorCaptureId,probeIdentity:capture.probeIdentity,probeEligibility:capture.probeEligibility,
  validation:{id:validation.id,status:validation.status,mode:validation.mode,elapsedMs:validation.elapsedMs,findings:validation.findings.map(f=>({...f,detail:f.detail.slice(0,900)})),stdout:validation.stdout.slice(0,1400),stderr:validation.stderr.slice(0,500)},diagnostic:nativeDiagnostic(validation),rawStreamsRetained:true,scope:capture.scope};
}
