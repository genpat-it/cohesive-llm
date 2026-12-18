import {createHash} from 'node:crypto';
import type {WorkflowVerification, WorkflowVerifyOptions} from '../src/workflow-verification.ts';
import type {WorkflowIntent} from '../src/workflow-intent.ts';
import type {EvidenceRevision} from '../src/tool-evidence.ts';
import {inspectObservedWorkflows} from '../src/observe.ts';

const digest=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const multiRun=/\b(?:twice|thrice|multiple runs|repeatedly|reproduc\w*|determinism|second (?:time|run)|several (?:times|runs)|(?:\d+|two|three|four|five) (?:more )?(?:times|runs|executions)|run (?:it )?again (?:and|to) compare)\b/i;
const newExecution=/\b(?:fresh (?:run|execution|output)|(?:re)?run (?:it |this |the |the saved )?(?:workflow )?(?:once|now|again)|(?:re)?run (?:the |this |my |the saved )?(?:workflow|main\.nf)\b)/i;
const explicitPort=/\b(?:emits?|emitted|emissions?|ports?|publish\w*|channel (?:observation|contents?|values?|items?|records?|rows?)|observ\w* (?:\w+ ){0,3}channels?|instrument\w*|artifacts?|reports? on disk)\b/i;
const consoleWords=/\b(?:stdout|standard output|console|print(?:ed|ing|s)?|println)\b|\.view\s*\(/i;

export function consoleRequest(intent:WorkflowIntent){
  return intent.requests.some(r=>consoleWords.test(r.text)) &&
    !intent.requests.some(r=>explicitPort.test(r.text)) &&
    !intent.requirements.some(r=>r.required);
}

// Only exclude the model's optional instrumented pass when there is positively
// a console sink and no possible named target. The verifier still derives all
// mandatory observation checks from the complete, unchanged intent.
export async function consoleEntry(cwd:string,intent:WorkflowIntent,entry='main.nf'){
  if(!consoleRequest(intent))return false;
  const analysis=await inspectObservedWorkflows(cwd,entry).catch(()=>undefined);
  return !!analysis?.entryNode && analysis.tree?.status==='ANALYSED' &&
    !analysis.tree.errors?.length && analysis.tree.definitions.length===1 &&
    !analysis.tree.includes?.length && !analysis.targets.length &&
    analysis.tree.calls.some((c:any)=>c.inWorkflow && c.workflow===null && /(?:^|\.)(?:view|println|print)$/.test(c.function));
}

export function sameRecordedRun(result:WorkflowVerification,now:EvidenceRevision){
  const before=result.identity;
  return !!before.repairEnvironmentHash && !now.workspaceIssue && !before.workspaceIssue &&
    ['sourceHash','projectHash','progressHash','inputHash','version','parser','repairEnvironmentHash'].every(k=>{
      const key=k as keyof EvidenceRevision;
      return !!before[key]&&before[key]===now[key];
    });
}

function plain(options:WorkflowVerifyOptions){
  return !options.compileOnly && !options.channelObservation && !options.checks?.length &&
    !Object.keys(options.parameters??{}).length;
}

function plainPass(result:WorkflowVerification) {
  const request=result.identityRequest;
  return result.evidenceUse==='fresh' && !result.complete && result.status==='PASS' &&
    result.executionStatus==='PASS' && result.execution.status==='PASS' &&
    request.mode===request.goal && result.execution.mode===request.goal && request.instrumentation==='untouched' &&
    result.execution.sourceHash===result.identity.sourceHash && !!result.receiptIds.length &&
    result.freshness.stable && !result.blockingIssue && result.inputAudit?.status==='MATCH' &&
    result.coverageStatus==='UNVERIFIED' && !result.coverage.unverified.length &&
    !result.checks.length && !request.checks.length &&
    !result.repairFindings?.length && !result.regression && result.execution.publication?.status!=='COLLISION' &&
    (!result.outputStructure||result.outputStructure.status==='NOT_APPLICABLE');
}

export function scopedExecution(result:WorkflowVerification){
  return !result.observation && plainPass(result);
}

// A request for named records needs an observation as well as native execution.
// Limit the optional second copy to a real invoked emit and a current request.
// Never override an explicit tool setting, an execution restriction or a file check.
export async function studioCheckOptions(cwd:string,input:WorkflowVerifyOptions,intent:WorkflowIntent,entry='main.nf'){
  if(!plain(input)||input.channelObservation!==undefined)return input;
  const text=intent.requests.at(-1)?.text??'';
  if(!/\bnamed\s+(?:workflow\s+)?outputs?\b/i.test(text) ||
     !/\b(?:emit|return|show|inspect|capture|expose|report|make available)\b/i.test(text) ||
     /\b(?:once|twice|do not|don't|never|avoid|without|no|skip|instead of|only one|single execution|one execution|single run|one run)\b|[\x60"“”>]/i.test(text))return input;
  const analysis=await inspectObservedWorkflows(cwd,entry).catch(()=>undefined);
  if(!analysis?.entryNode||analysis.tree?.status!=='ANALYSED'||analysis.tree.errors?.length||!analysis.targets.length)return input;
  return {...input,channelObservation:true};
}

// Only describe what was captured. A count is neither a contract nor a pass.
function captureSummary(result:WorkflowVerification){
  const obs=result.observation;
  if(!obs)return '';
  if(obs.status!=='OBSERVED'||obs.observationCoverage?.complete!==true||
     !result.execution.entrySourceSha256||obs.candidateSourceSha256!==result.execution.entrySourceSha256||
     obs.inputAudit?.status!=='MATCH'||obs.execution?.status!=='PASS'||result.receiptIds.length<2||
     !Array.isArray(obs.observations)||!obs.observations.length)return;
  const counts:string[]=[];
  for(const item of obs.observations){
    if(!Array.isArray(item?.values)||typeof item.output!=='string'||typeof item.workflow!=='string'||
       !/^\w+$/.test(item.output)||!/^\w+$/.test(item.workflow))return;
    counts.push(item.workflow+'.'+item.output+' ('+item.values.length+')');
  }
  return 'Captured records for '+excerpt(counts.join(', '),450)+'. ';
}

const guidance='Compare observed output to the request. Repair a mismatch or check a specific missing delivery. Otherwise report this run and the remaining coverage gap. Repeating it cannot certify unchecked behavior.';
function excerpt(text:string,limit:number){
  return text.length<=limit?text:text.slice(0,limit)+'\n[excerpt only]';
}

/** One interactive request. References a witnessed run, never creates a
 * verifier receipt or upgrades its freshness, completeness or coverage. */
export class StudioVerification {
  private recorded?:{result:WorkflowVerification;intent:string};
  private partial?:{result:WorkflowVerification;intent:string;counts:string};
  private redirected=false;
  private sawExecution=false;
  constructor(private emit:(kind:string,value:unknown)=>void){}
  requestFresh(text:string){
    return !this.sawExecution&&newExecution.test(text);
  }
  get hasResult(){return !!this.recorded;}
  remember(result:WorkflowVerification,input:WorkflowVerifyOptions,intent:WorkflowIntent){
    if(!input.compileOnly&&result.evidenceUse==='fresh')this.sawExecution=true;
    const counts=captureSummary(result);
    this.partial=counts!==undefined&&plainPass(result)&&plain({...input,channelObservation:false})?
      {result,intent:digest(intent),counts}:undefined;
    this.recorded=plain(input)&&scopedExecution(result)?{result,intent:digest(intent)}:undefined;
    this.redirected=false;
  }
  async find(input:WorkflowVerifyOptions,intent:WorkflowIntent,revision:()=>Promise<EvidenceRevision>){
    const saved=this.recorded;
    if(!saved||!plain(input)||digest(intent)!==saved.intent||
      (input.purpose==='explicit' && multiRun.test(intent.requests.at(-1)?.text??'')))return;
    if(!sameRecordedRun(saved.result,await revision()))return;
    return saved.result;
  }
  redirect(result:WorkflowVerification,input:WorkflowVerifyOptions){
    this.redirected=true;
    const event={executed:false,reason:'same-turn-native-output',requestedForce:!!input.forceRun,
      receiptIds:result.receiptIds,executionId:result.execution.id,sourceHash:result.identity.sourceHash};
    this.emit('studio_verification_redirect',event);
    return {...event,status:'RECORDED',complete:false,coverageStatus:result.coverageStatus,
      nativeMode:result.execution.mode,stdout:excerpt(result.execution.stdout,1200),nextAction:guidance};
  }
  endRepeat(actions:string[],results:readonly unknown[]){
    const end=this.redirected&&actions.length>0&&actions.every(name=>name==='verify_workflow'||name==='read_tool_evidence')&&
      actions.length===results.length&&results.every(item=>(item as {details?:{reason?:string}})?.details?.reason==='same-turn-native-output');
    this.redirected=false;
    return end;
  }
  partialReport(intent:WorkflowIntent,current:EvidenceRevision,latest?:WorkflowVerification){
    const p=this.partial;
    if(!p||p.result!==latest||p.intent!==digest(intent)||!sameRecordedRun(p.result,current))return;
    return 'Repeated inspection stopped without resolving the request. '+p.counts+
      'Output correctness and file delivery remain unverified. Inspect the saved workflow and recorded evidence in Studio.';
  }
  present(result:WorkflowVerification){
    const p=this.partial;
    if(p?.counts&&p.result.execution.id===result.execution.id)return {
      capturedRecords:p.counts,nextAction:'Read the recorded values in the verification evidence. Check for a specific discrepancy. The execution used a temporary project. A file missing from the editor does not establish a missing task output. Report any remaining unverified requirements.'};

    if(this.recorded?.result.execution.id!==result.execution.id)return;
    const stdout=result.execution.stdout;
    return {stdout:excerpt(stdout,850),stdoutTruncated:stdout.length>850,nextAction:guidance};
  }
  summary(result:WorkflowVerification){
    const label=result.execution.mode==='stub'?'Nextflow stub run':'Nextflow run';
    const stdout=result.execution.stdout.replace(/\r?\n$/,'');
    const printed=stdout?'\n\nRecorded stdout\n\n'+excerpt(stdout,1400).split('\n').map(s=>'    '+s).join('\n'):'\n\nNo stdout was captured.';
    const scope=result.freshness.reusable?'':' The receipt cannot certify a later run.';
    return label+' passed on the checked inputs.'+printed+'\n\nFull output correctness remains unverified.'+scope;
  }
}
