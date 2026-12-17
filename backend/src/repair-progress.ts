import type {Validation} from '../../shared/types.ts';
import {createHash} from 'node:crypto';
import type {RepairFocus} from './repair-probes.ts';
import {groovyLexicalProjection} from './execution-analysis.ts';
import {nativeDiagnostic} from './repair-context.ts';

export type ScopedRepairIdentity={path:string;declaration?:string;expression:string;inputHash:string;diagnostic:string;basis:'LOCATED'|'HYPOTHESIS';environment?:string;requirements?:string;findings?:string};

function normalizeExpression(text:string){
 const projection=groovyLexicalProjection(text);
 // Keep unfamiliar syntax and whitespace-sensitive multiline strings exact.
 if(projection.unknowns.length||/"{3}|'{3}|\$\//.test(text))return text;
 return projection.text.split('\n').map(line=>line.trimEnd()).join('\n').trim();
}


/** No line numbers or whole-project hash. Incidental file edits and spelling
 * variations of a tool action cannot advance an unchanged native failure. */
export function scopedRepairIdentity(focus:RepairFocus|undefined,diagnostic:string|undefined,inputHash:string,obligations?:{environment?:string;requirements?:string;findings?:string}):ScopedRepairIdentity|undefined{
 const source=focus?.source;
 if(!source||!diagnostic||!inputHash)return;
 const candidate=source.line?undefined:focus?.hypothesis;
 if(!source.line&&!candidate)return;
 const expression=normalizeExpression(candidate?.expression??source.expression.split('\n').map(line=>line.replace(/^\s*\d+: /,'')).join('\n'));
 if(!expression||expression.startsWith('No unique failing expression'))return;
 return{path:candidate?.path??source.path,declaration:source.declaration?.trim(),expression,inputHash,diagnostic,basis:candidate?'HYPOTHESIS':'LOCATED',...obligations};
}

/** An unchanged, uniquely located excerpt can still be recognised after lines
 * move. A changed or ambiguous expression is not labelled stagnant. */
export function repairExpressionUnchanged(source:string,focus:ScopedRepairIdentity){
 const normalized=normalizeExpression(source);
 const index=normalized.indexOf(focus.expression);
 return index>=0&&normalized.indexOf(focus.expression,index+1)<0;
}

// A diagnostic can stagnate even while an agent makes superficial source edits.
// This requests a change of approach; it never stops at a model-call count.
export class RepairProgress {
 private failures=new Map<string,Map<string,number>>();
 private entries=new Map<string,Map<string,{repeats:number;paths:Set<string>}>>();
 observe(result:Validation,scope?:ScopedRepairIdentity){
  const phase=JSON.stringify([result.version,result.parser,result.mode]);
  if(result.status==='PASS'){this.failures.delete(phase);this.entries.delete(phase);return;}
  if(result.status!=='FAIL')return;
  const finding=result.findings.find(f=>f.status==='FAIL');if(!finding)return;
  const lines=finding.detail.split('\n').map(line=>line.trim()).filter(Boolean);
  const causedAt=lines.indexOf('Caused by:');
  const message=lines.find(line=>/^(- cause:|Missing (?:process or function|workflow output parameter))/.test(line))
   ??(causedAt>=0?lines[causedAt+1]:undefined)
   ??lines.find(line=>/^(ERROR\s*~|Error\s+[^:]+:\d+)/.test(line))
   ??lines.find(line=>!/^N E X T F L O W|^Launching|^\* PREVIEW \*/.test(line))??'Unknown native failure';
  const causal=scope?nativeDiagnostic(result):undefined;
  const diagnostic=(causal?.cause??causal?.message??message).replace(/@[a-f\d]+/gi,'@object').replace(/:\d+(?::\d+)?/g,':line');
  const key=JSON.stringify(scope??[finding.kind,finding.path,diagnostic]);
  const counts=this.failures.get(phase)??new Map<string,number>();this.failures.set(phase,counts);
  const repeats=(counts.get(key)??0)+1;counts.set(key,repeats);
  if(counts.size>128)counts.delete(counts.keys().next().value!);
  // Split write/validate calls can repeatedly compile identical scratch programs
  // under new paths. Retain the existing per-file signal across edits, and add a
  // narrow compiler-only signal for unchanged entry bytes at different paths.
  let renamed:{repeats:number;entrySourceSha256:string}|undefined;
  if(result.entry&&result.entrySourceSha256&&result.entry===finding.path&&(finding.kind==='compiler'||/Script compilation error/.test(finding.detail))){
   const entries=this.entries.get(phase)??new Map();this.entries.set(phase,entries);
   const identity=JSON.stringify([finding.kind,result.entrySourceSha256,diagnostic]);
   const same=entries.get(identity)??{repeats:0,paths:new Set<string>()};same.repeats++;if(same.paths.size<2)same.paths.add(result.entry);entries.set(identity,same);
   if(entries.size>128)entries.delete(entries.keys().next().value!);
   if(same.paths.size>1&&same.repeats%3===0)renamed={repeats:same.repeats,entrySourceSha256:result.entrySourceSha256};
  }
  if(scope?repeats!==3:repeats%3!==0&&!renamed)return;
  const missing=/Missing process or function\s+(\w+)/.exec(message)?.[1];
  const detail=scope
   ? scope.basis==='HYPOTHESIS'?'The same locationless native diagnostic and inputs recur. Test the cited HYPOTHESIS with the bounded comparison before changing the workflow.':'The same native diagnostic, effective inputs, public obligation and affected expression recur. Change the cited expression or supply a new observation relevant to this failure.'
   : 'The same native diagnostic recurs within this validation stage, including across alternating errors, source edits or renamed identical compiler probes. Reconsider the approach using the pinned documentation; preserve the scientist requirements. A passing check in another stage does not resolve this failure. This is a diagnostic redirect, not a call cap.';
  return{diagnostic,repeats:renamed?.repeats??repeats,missingFunction:missing,
   ...(scope?{evidenceIdentity:createHash('sha256').update(JSON.stringify([phase,key])).digest('hex')}:{}),
   ...(renamed?{entrySourceSha256:renamed.entrySourceSha256,renamedEntry:true}:{}),detail};
 }
}

export const repairStateDigest=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');

/** A distinct result for the open question can advance investigation. An
 * arbitrary argv, UUID, or changed stdout from an unrelated command cannot. */
export function repairInvestigationEvidence(turn:any,focus:RepairFocus):string[]{
 const keys:string[]=[];
 for(const call of turn.message.content??[]){
  if(call.type!=='toolCall')continue;
  const result=turn.toolResults?.find((item:any)=>item.toolCallId===call.id);
  if(!result)continue;
  const args=call.arguments??{},details=result.details;
  if(call.name==='workflow_context'&&!result.isError){
   const wanted=new Set([focus.invocation?.callee,focus.source?.symbol,...(focus.contracts??[]).map(contract=>contract.calledAs)].filter(Boolean));
   for(const item of details?.items??[]){
    if(item.kind!=='interface'||item.status!=='ANALYSED'||!item.sha256||!wanted.has(item.symbol)||item.definitions?.length!==1)continue;
    if(focus.contracts?.some(contract=>contract.sha256===item.sha256&&(contract.symbol===item.symbol||contract.calledAs===item.symbol)))continue;
    keys.push(repairStateDigest(['exact-contract',item.reference===true,item.path,item.sha256,item.symbol]));
   }
  }
  if(call.name==='read_tool_evidence'&&!result.isError&&args.part==='native'&&args.nativeId===focus.diagnostic?.receiptId&&args.nativeId&&details?.text&&details.sha256){
   // Count a newly exposed causal line. Paging the banner, overlapping
   // windows, and another copy of the known exception add no information.
   const lines=String(details.text).split('\n');
   if(details.offset!==0)lines.shift();
   if(details.nextOffset!==null)lines.pop();
   const known=[focus.diagnostic?.message,focus.diagnostic?.cause].filter(Boolean);
   for(const line of lines.map(line=>line.trim())){
    if(/^Caused by:\s+\S+/.test(line)&&!known.some(value=>line.includes(value!)))keys.push(repairStateDigest(['native-cause',line]));
   }
  }
  if(call.name!=='bash'||args.investigationQuestion!==focus.unresolvedQuestion||!Array.isArray(args.evidenceIds)||!args.evidenceIds.includes(focus.diagnostic?.receiptId))continue;
  for(const capture of details?.nativeCaptures??[]){
   if(!capture.completed||!capture.probeIdentity||capture.repeated||!capture.evidenceHash||capture.version!==focus.version||capture.parser!==focus.parser)continue;
   const symbol=focus.hypothesis?.symbol??focus.contracts?.[0]?.calledAs;
   const identifiers:string[]=groovyLexicalProjection(capture.entrySourcePreview??'').text.match(/[A-Za-z_$][\w$]*/g)??[];
   if(symbol&&identifiers.includes(symbol))keys.push(repairStateDigest(['targeted-native',capture.mode,capture.evidenceHash]));
  }
 }
 return [...new Set(keys)];
}

export interface RepairInvestigation {
 key:string;identity:ScopedRepairIdentity;observations:number;observed:Set<string>;advisory?:string;
}

export function observedRepairIdentity(state:RepairInvestigation|undefined){
 if(!state||!state.observed.size)return state?.identity;
 return{...state.identity,findings:repairStateDigest([state.identity.findings,[...state.observed].sort()])};
}

/** Commands can differ while the actual question, expression and input stay
 * the same. This advisory does not suppress a tool or change a run status. */
export function recordRepairInvestigation(state:RepairInvestigation,focus:RepairFocus,turn:any,source:string|undefined){
 if(!source||!repairExpressionUnchanged(source,state.identity))return;
 const added=repairInvestigationEvidence(turn,focus).filter(key=>!state.observed.has(key));
 if(added.length){
  for(const key of added)state.observed.add(key);
  state.observations=0;state.advisory=undefined;return 'new-evidence';
 }
 if(state.advisory||++state.observations!==3)return;
 state.advisory=state.identity.basis==='HYPOTHESIS'
  ?'The native receipt has no line. Test the stated HYPOTHESIS with the bounded comparison, then check the candidate. A scratch success only describes that probe.'
  :'The same native failure remains open after several investigations. Use the cited expression and next action for one targeted edit and check. If information is still missing, identify the precise unresolved fact before probing again.';
 return 'advisory';
}
