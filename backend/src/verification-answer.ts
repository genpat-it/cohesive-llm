import type {RepairContextPacket} from './repair-context.ts';
import type {WorkflowVerification} from './workflow-verification.ts';
import type {OutputStructureCheck} from './output-structure.ts';

function artifactInsteadOfRows(checks:readonly OutputStructureCheck[]|undefined){
 const match=checks?.find(check=>check.status==='FAIL'&&check.issues.length);
 const issue=match?.issues[0];
 if(!match||match.contract.shape.kind!=='tuple'||issue?.path!=='$'||issue.observed!=='Path')return;
 const location=match.source?.emitLine?`At ${match.source.path}:${match.source.emitLine}, `:'';
 return `${location}bind ${match.observedOutput??match.output} to the requested stream of complete records. Preserve each record's fields and file ownership. A collected report can be delivered separately where the request permits it.`;
}

function structureRepair(checks:readonly OutputStructureCheck[]|undefined){
 const check=checks?.find(item=>item.status==='FAIL'&&item.issues.length);
 const issue=check?.issues[0];
 if(issue?.wrappedRows){
  const upstream=check?.source?.upstreamBindings?.map(binding=>`line ${binding.line}: ${binding.expression.trim().slice(0,115)}`).join(' → ');
  return `Work with each inner tuple as a row before any requested selection. Emit only the requested rows, keeping each tuple's fields and files together.${upstream?` Trace the current receiving chain from ${upstream}.`:''}`;
 }
 return artifactInsteadOfRows(checks);
}

/** The automatic handoff describes one decision. The evidence ID names the full receipt. */
export function verificationHandoff(value:WorkflowVerification&{repair?:RepairContextPacket;evidenceId?:string}){
 const {execution,repair,blockingIssue}=value;
 const base={status:value.status,native:value.executionStatus,nativeMode:execution.mode,coverage:value.coverageStatus,complete:value.complete,
  unchecked:value.coverage.unverified.length,
  evidenceUse:value.evidenceUse,receiptId:execution.id,evidenceId:value.evidenceId};
 const report=(detail:string,nextAction:string)=>({...base,detail:detail.slice(0,420),nextAction,finding:undefined});
 if(blockingIssue){
  const warning=value.freshness.stable&&value.evidenceUse!=='last_observed'&&value.repairFindings?.find(item=>item.code==='INPUT_PARAMETER_WARNING');
  const queue=value.freshness.stable&&value.evidenceUse!=='last_observed'?value.repairFindings?.find(item=>['WAITING_FOR_PROCESS_INPUT','UNIQUE_KEY_CLOSURE'].includes(item.code)):undefined;
  const action=blockingIssue.phase==='observation'?value.observation?.nextAction:undefined;
  const site=action&&value.freshness.stable&&value.evidenceUse!=='last_observed'?value.observation?.repairSite:undefined;
  return{...report(queue?.detail??blockingIssue.detail,queue?.nextAction??action??'Report this '+blockingIssue.phase+' limitation and retain the recorded native result.'),
   ...(queue?{finding:{code:queue.code,source:queue.source,observed:queue.observed}}:
    site?{finding:{code:'OBSERVATION_SOURCE_BOUNDARY',source:site}}:{}),
   ...(warning?{inputWarning:{detail:warning.detail.slice(0,200),source:warning.source,nextAction:warning.nextAction.slice(0,200)}}:{})};
 }
 if(!value.freshness.stable)return report('The recorded result cannot establish current verification.',
  'Use the retained result at its observed scope. Recheck only when a specific current obligation needs new evidence.');

 const focus=repair?.repairFocus;
 const structure=value.outputStructure?.checks.find(check=>check.status==='FAIL'&&check.issues.length);
 const mismatch=structure?.issues[0];
 const collision=execution.publication?.collisions[0];
 const artifact=value.checks.find(check=>check.status==='FAIL'&&check.certified);
 const nativeFailure=value.status==='FAIL'&&value.executionStatus==='FAIL';
 const finding=value.repairFindings?.find(item=>item.status==='FAIL')??
  (!mismatch&&!nativeFailure?value.repairFindings?.find(item=>item.status==='INVESTIGATE'&&item.source):undefined);
 const source=finding?.source??(nativeFailure?focus?.source:undefined)??structure?.source;
 const path=source?.path??(nativeFailure?repair?.diagnostic?.path:undefined)??artifact?.path;
 const line=finding?.source?.line??(nativeFailure?focus?.source?.line:undefined)??structure?.source?.bindingLine??structure?.source?.emitLine;
 const location=path&&{path:path.slice(0,280),line,sha256:source?.sha256,expression:source?.expression?.slice(0,320)};
 const requirement=finding?.requirement?.quote??structure?.contract.authority.quote;
 const observed=finding?.observed as {before?:number;after?:number}|undefined;
 const emptyInput=finding?.code==='REQUIRED_RECORDS_MISSING'&&observed?.before===0&&observed?.after===0;
 const invocation=focus?.invocation;
 const fact=nativeFailure&&invocation&&focus?.facts.find(item=>item.subject===invocation.callee);
 const diagnostic=repair?.diagnostic;
 const tupleInput=diagnostic?.inputTuple;
 const nativeDetail=diagnostic&&tupleInput?`${tupleInput.process} reported an input tuple mismatch for ${tupleInput.offendingValue}, then failed with: ${diagnostic.cause}.`:
  diagnostic?.cause??diagnostic?.message??execution.findings.find(item=>item.status==='FAIL')?.detail;
 // Preserve the reported receiver/type after long arguments such as work paths.
 const nativeExcerpt=nativeDetail&&nativeDetail.length>440?nativeDetail.slice(0,250)+' … '+nativeDetail.slice(-185):nativeDetail;
 const detail=finding?.detail??(nativeFailure?nativeExcerpt:undefined)??
  (mismatch?`${structure.output} ${mismatch.path}: expected ${mismatch.expected}, observed ${mismatch.observed}. ${mismatch.detail}`:undefined)??
  (collision?`${collision.sourceCount} sources published to ${collision.destination}.`:undefined)??artifact?.issues[0]??artifact?.detail;
 if(!detail)return report(value.evidenceUse==='last_observed'?'The last observed run cannot establish current verification.':
  value.status==='PASS'&&!value.complete?(execution.mode==='stub'?
   'The Nextflow stub run passed. The recorded checks cover fixture behavior only. Actual tool execution and unchecked output requirements still need evidence.':
   'Nextflow ran. Required output behavior is unverified beyond the recorded checks.'):value.scope,
  value.status==='PASS'?'Use the recorded scope when reporting results. Recheck only a specific outstanding requirement.':'Use the evidence ID to inspect the specific unresolved check.');
 const unresolvedCall=nativeFailure&&!line&&path&&invocation?(invocation.callee==='call'?
  `Inspect the callable receiving the reported arguments, starting in ${path}. Compare its parameters with the reported value shape.`:
  `Locate the ${invocation.callee} call${invocation.receiverType?' on '+invocation.receiverType:''}, starting in ${path}. The exact failing line is unresolved.`):undefined;
 const nextAction=emptyInput?'The traced expression received zero records. Inspect its immediate input binding to locate where the records first disappear.':
  finding?.nextAction??(nativeFailure&&diagnostic?.missingTaskCommand?repair?.nextAction:undefined)??unresolvedCall??
  (nativeFailure?repair?.nextAction??'Inspect the first reported native error and the affected source.':undefined)??
  (mismatch?structureRepair(value.outputStructure?.checks)??'Correct the indicated output field while keeping the other fields and record ownership intact.':
   collision?'For one shared report, gather the rows and publish once. Give independent deliveries distinct destinations.':
   'Correct the code producing the named artifact and preserve the other deliveries.');
 const observedText=observed!==undefined?JSON.stringify(observed):undefined;
 return {...base,detail:detail.slice(0,440),nextAction:nextAction.slice(0,480),
  finding:{code:finding?.code??(nativeFailure?'NATIVE_FAILURE':mismatch?'OUTPUT_STRUCTURE_MISMATCH':collision?'PUBLICATION_COLLISION':'ARTIFACT_MISMATCH'),
   source:location,required:requirement?.slice(0,300),observed:observedText?.length&&observedText.length<=420?observed:undefined,
   ...(fact?{fact:{id:fact.id,statement:fact.statement.slice(0,320),evidenceIds:fact.evidenceIds.slice(0,3)}}:{}),
   ...(value.regression?{preserve:value.regression.checks.slice(0,3).map(check=>check.slice(0,80))}:{})}};
}

/** Supplemental graph facts for a verification result that already carries its diagnosis. */
export function graphDiagnosisAnswer(value:Record<string,unknown>|undefined){
 if(!value)return undefined;
 const {id,evidenceId,receiptId,status,fault,source,graph}=value;
 const location=source as {path?:string;line?:number;sha256?:string}|undefined;
 return {id,evidenceId,receiptId,status,fault,
  source:location&&{path:location.path,line:location.line,sha256:location.sha256},graph};
}

/** Model-facing verification evidence. Complete receipts stay in tool details. */
export function verificationAnswer(value:any){
 if(!value?.execution||!Array.isArray(value.checks)||!value.coverage||!value.identity)return value;
 const observation=value.observation;
 const outputs=(observation?.observations??[]).map((output:any,sourceIndex:number)=>({sourceIndex,workflow:output.workflow,output:output.output,count:output.values?.length??0,values:output.values,types:output.types}));
 // Return actual rows before manifests/logs. Whole rows keep tuple nesting and
 // ownership intact; explicit omission leaves exact selector retrieval available.
 let used=0;const selected=[];
 const requested=new Set(value.requestedOutputs??[]);
 for(const output of [...outputs].sort((a:any,b:any)=>Number(requested.has(b.output))-Number(requested.has(a.output)))){
  const rows:any[]=[];for(const row of output.values??[]){const size=JSON.stringify(row).length;if(used+size>6500)break;rows.push(row);used+=size;}
  const {sourceIndex,...view}=output,omittedRows=output.count-rows.length;
  const nextRows=omittedRows&&value.evidenceId?{id:value.evidenceId,part:'record',selector:{pointer:'/result/details/observation/observations/'+sourceIndex+'/values'},offset:rows.length}:undefined;
  selected.push({...view,values:rows,types:undefined,omittedRows,...(nextRows?{nextRows}:{})});
 }
 const repair=value.repair;const stdout=String(value.execution.stdout??'');
 const findings=[...(value.repairFindings??[])].sort((a,b)=>Number(b.status==='FAIL')-Number(a.status==='FAIL'));
 const failedChecks=value.checks.filter((check:any)=>check.status==='FAIL');
 const scopedCheckerAction=value.checks.find((check:any)=>check.authority==='exploratory'&&check.status==='BLOCKED'&&check.nextAction)?.nextAction;
 let nextAction=repair?.nextAction??'Use the reported native/artifact discrepancy or blocker.';
 const expectedRejection=value.checks.some((check:any)=>check.kind==='pairing'&&check.certified&&check.status==='PASS'&&check.expected?.rejected===true);
 if(value.executionStatus==='FAIL'&&value.status==='FAIL'&&!expectedRejection)nextAction=value.repairFindings?.[0]?.nextAction??repair?.nextAction??'Address the reported native failure first, then verify the edited candidate.';
 else if(findings[0]?.code==='POSITIONAL_RECEIPT_MISMATCH')nextAction=findings[0].nextAction;
 else if(value.status==='FAIL'&&value.execution.publication?.status==='COLLISION')nextAction='Fix the competing writes to the reported published destination. For a shared report, gather the rows and publish the file once. For per-sample or per-group artifacts, publish each to a stable, distinct path. Check again with multiple valid public records when the request allows it.';
 else if(findings[0]?.status==='FAIL')nextAction=findings[0].nextAction;
 else if(value.outputStructure?.status==='FAIL')nextAction=structureRepair(value.outputStructure.checks)??'Repair the emitted binding identified by the public output-structure check. Compare the observed row and mismatching field with the requested structure. Use the supplied binding and upstream excerpts to edit the smallest incorrect projection, keeping IDs and files paired. Verify the edited candidate. Investigate further only if a specific source fact is missing.';
 else if(findings.length)nextAction=findings[0].nextAction;
 else if(value.outputStructure?.status==='BLOCKED')nextAction='Output structure remains unverified. Inspect the reported ambiguity or unavailable observation before drawing conclusions.';
 else if(value.executionStatus==='PASS'&&failedChecks.some((check:any)=>check.certified))nextAction='Fix the independently checked output discrepancy. Use the reported path, observed value and requirement to identify the relevant source.';
 else if(value.executionStatus==='PASS'&&failedChecks.length&&!value.blockingIssue){
  if(failedChecks.every((check:any)=>check.authority==='exploratory'))nextAction=(value.evidenceUse==='last_observed'?'The recorded exploratory checks already failed. ':'Native execution succeeded. The failing checks are exploratory. ')+
   'Use artifact checks only for files required by the scientist. For a channel-only delivery, omit these checks and use the recorded channel observation or request it if missing.';
  else nextAction='An artifact check failed at its recorded scope. Use its authority and receipt before deciding whether a current source repair is warranted.';
 }
 else if(value.executionStatus==='PASS'&&scopedCheckerAction)nextAction=scopedCheckerAction;
 else if(value.executionStatus==='PASS'&&value.deliveryScope==='publication-only'&&!value.blockingIssue)nextAction='Inspect the requested published files using the native receipt or a scoped artifact check. No workflow channel is required by this request.';
 else if(value.executionStatus==='PASS'&&observation?.status==='OBSERVED')nextAction='Compare these observed rows with the scientist request. Use nextRows with read_tool_evidence for any omitted rows you need. If the rows agree, report the result and verification scope.';
 else if(value.executionStatus==='PASS')nextAction='Use the recorded native result. Compare the requested outputs with the existing observations or request a named channel observation if evidence is missing. An unchanged candidate only needs forceRun for a new reproducibility question.';
 if(value.blockingIssue?.phase==='observation'&&observation?.nextAction)nextAction=observation.nextAction;
 if(value.regression)nextAction='This revision regressed a previously passing check ('+value.regression.checks.join(', ')+'). Preserve the working parts of that revision and edit the expression identified by the current finding. '+nextAction;
 const activeOutputStructure=value.outputStructure&&{...value.outputStructure,
  checks:value.outputStructure.checks.map((check:any)=>{
   const retired=check.contract?.replaces;
   if(!retired)return check;
   const {requestId,sha256,start,end}=retired.authority;
   return {...check,contract:{...check.contract,replaces:{output:retired.output,authority:{requestId,sha256,start,end}}}};
  })};
 const repairFindings=[];
 for(const {code,status,output,observedOutput,workflow,source,detail,nextAction,requirement,observed} of findings.slice(0,3)){
  const item={code,status,output,observedOutput,workflow,
   source:source&&{...source,expression:source.expression?.slice(0,360)},
   detail:detail.slice(0,580),nextAction:nextAction.slice(0,580),
   requirement:requirement&&{...requirement,quote:requirement.quote.slice(0,360)},
   observed:JSON.stringify(observed)?.length<=600?observed:undefined,evidenceId:value.evidenceId};
  if(JSON.stringify([...repairFindings,item]).length<=3200)repairFindings.push(item);
 }
 return{status:value.status,complete:value.complete,reused:value.reused,evidenceUse:value.evidenceUse,executionStatus:value.executionStatus,coverageStatus:value.coverageStatus,...(value.evidenceId?{evidenceId:value.evidenceId}:{}),
  ...(value.graphDiagnosis?{graphDiagnosis:graphDiagnosisAnswer(value.graphDiagnosis)}:{}),
  ...(value.diagnosisAvailable?{diagnosisAvailable:value.diagnosisAvailable}:{}),
  ...(value.outputContract?{outputContract:value.outputContract}:{}),
  ...(value.blockingIssue?{blockingIssue:value.blockingIssue}:{}),
  ...(repairFindings.length?{repairFindings}:{}),
  ...(value.regression?{regression:value.regression}:{}),
  ...(value.diagnosticTrace&&value.diagnosticTrace.status!=='OBSERVED'?{traceLimitation:value.diagnosticTrace.detail??'The selected expressions could not be captured safely.'}:{}),
  ...(value.execution.publication?{publication:{...value.execution.publication,collisions:value.execution.publication.collisions.slice(0,3).map((collision:any)=>({...collision,sources:collision.sources.slice(0,2)}))}}:{}),
  ...(activeOutputStructure?{outputStructure:activeOutputStructure}:{}),
  ...(observation?{observation:{status:observation.status,scope:observation.scope,detail:observation.detail,blockingIssue:observation.blockingIssue,outputs:selected,scopeNote:'Actual instrumented emissions, not expected answers. Omitted rows remain unverified until retrieved.'}}:{}),
  ...(repair?{repair:{diagnostic:repair.diagnostic,missingInclude:repair.missingInclude,localization:repair.localization,runtimeProbe:repair.runtimeProbe,syntaxHints:repair.syntaxHints,repairFocus:repair.repairFocus,priorProbes:repair.priorProbes,unresolvedQuestion:repair.unresolvedQuestion,nextAction:repair.nextAction,nextCheck:repair.nextCheck,unknowns:repair.unknowns}}:{}),
  native:{status:value.execution.status,mode:value.execution.mode,findings:value.execution.findings?.filter((finding:any)=>finding.status!=='PASS').slice(0,2).map((finding:any)=>({...finding,detail:String(finding.detail??'').slice(0,1400),detailTruncated:String(finding.detail??'').length>1400})),stdoutExcerpt:stdout.length<=1400?stdout:stdout.slice(0,400)+'\n[stdout excerpt; exact stream retained]\n'+stdout.slice(-800),stdoutTruncated:stdout.length>1400},
  checks:value.checks.map((check:any)=>({id:check.id,status:check.status,certified:check.certified,authority:check.authority,...(check.authority==='exploratory'?{path:check.path}:{}),detail:check.detail,issues:check.issues,observed:check.observed})),
  coverage:{verified:value.coverage.verified,unverified:value.coverage.unverified},scope:value.scope,limitations:value.limitations,receiptIds:value.receiptIds,
  nextAction,
  retrieval:{tool:'read_tool_evidence',id:value.evidenceId,part:'answer',observationSelector:'/observation/outputs',rawRecordPart:'record',rawObservationSelector:'/result/details/observation/observations',scope:'Use the evidence ID for retrieval. Use nextRows for omitted observations and preserve the original receipt IDs for native-execution provenance.'}};
}
