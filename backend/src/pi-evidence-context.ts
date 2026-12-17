import type {EvidenceRevision,ToolEvidence} from './tool-evidence.ts';
import {estimateTokens} from '@earendil-works/pi-coding-agent';
import {selectedContext,digestContext} from './context-budget.ts';
import type {RepairFocus} from './repair-probes.ts';
import type {ExecutionGoal} from './execution-scope.ts';
import type {verificationHandoff} from './verification-answer.ts';
import {boundedJsonText} from './bounded-json.ts';

export const EVIDENCE_CONTEXT_LIMIT=32000;
export function recoveryStateKey(state:{progressHash:string;cause:string;reasoning:string;frontier:string;requirementsHash?:string}){
 return JSON.stringify([state.progressHash,state.cause,state.reasoning,state.frontier,state.requirementsHash]);
}
/** Provider usage already includes the previously projected frame. Pure
 * message estimates after a fresh session/compaction do not. Never subtract
 * a shrinking frame from usage; reserve only conservative positive growth. */
export function evidenceTokenReserve(responseTokens:number,frameTokens:number,alreadyCountedFrameTokens?:number){
 return Math.max(10000,responseTokens+2000+Math.max(0,frameTokens-(alreadyCountedFrameTokens??0)));
}
/** Ephemeral projection: never append derived evidence to scientist history or mutate tool pairs. */
export function evidenceContext(ledger:ToolEvidence,revision:EvidenceRevision,requests:string[],graph?:string,goal:ExecutionGoal='functional',focused=false,repair?:{focus:RepairFocus;sourceUnchanged:boolean},checkpointRequests?:readonly string[],automaticCheck?:{validationId?:string;native:string;status:string;mode:string;detail?:string;nextAction?:string;finding?:unknown;regression?:unknown;graphDiagnosis?:Record<string,unknown>},beforeFirstDraft=false,handoff?:ReturnType<typeof verificationHandoff>){
 if(focused){
  // A lossy checkpoint can omit an earlier obligation. Reinject complete
  // public requests when they fit, leaving bounded exact retrieval otherwise.
  const checkpoint=checkpointRequests?.length?{total:checkpointRequests.length,exact:[] as {index:number;text:string}[]}:undefined;
  if(checkpoint&&checkpointRequests){
   for(let index=checkpointRequests.length-1;index>=0;index--){
    const item={index,text:checkpointRequests[index]};
    if(JSON.stringify([item,...checkpoint.exact]).length<=2000)checkpoint.exact.unshift(item);
   }
  }
  if(handoff){
   const content=JSON.stringify({protocol:'staged-verification-handoff-v1',verificationGoal:goal,
    automaticCheck:JSON.parse(boundedJsonText(handoff,3200)),checkpointRequests:checkpoint,
    ...(checkpoint&&checkpoint.exact.length<checkpoint.total?{requestRetrieval:{tool:'read_tool_evidence',part:'requirements'}}:{}),
    retrieval:{tool:'read_tool_evidence',id:handoff.evidenceId,part:'answer',scope:'The full tool answer and receipt remain available by ID. Retrieve only the detail needed for the next action.'}});
   const message={role:'custom' as const,customType:'workflow-tool-evidence',content,display:false,timestamp:Date.now()};
   const messages=[message];
   return{messages,reservedTokens:Math.ceil((estimateTokens(message)+16)*1.25),characters:JSON.stringify(messages).length};
  }
  const frame:any=ledger.view(revision,beforeFirstDraft?1500:3000,goal,true);
  const base={...(checkpoint?{checkpointRequests:checkpoint}:{}),automaticCheck,protocol:'staged-evidence-context-v2',verificationGoal:goal,requirements:requests.map((text,index)=>({index,sha256:digestContext(text)})),retrieval:{tool:'read_tool_evidence',part:'requirements',scope:'Exact scientist requests and ordered edits remain authoritative. Stale facts never establish current verification.'}};
  let graphFrame:any;try{graphFrame=graph?JSON.parse(graph):undefined;}catch{}
  let activeRepair:any;
  if(repair){const focus=repair.focus;
   activeRepair=JSON.parse(selectedContext({id:focus.id,diagnostic:focus.diagnostic&&{...focus.diagnostic,message:focus.diagnostic.message.slice(0,480),cause:focus.diagnostic.cause?.slice(0,480)},invocation:focus.invocation,hypothesis:focus.hypothesis,source:focus.source,sourceUnchanged:repair.sourceUnchanged,unresolvedQuestion:focus.unresolvedQuestion,nextAction:focus.nextAction,investigationAdvisory:focus.investigationAdvisory,evidenceIds:focus.evidenceIds.slice(0,8),scope:repair.sourceUnchanged?'Last observed failure and applicable public contracts; not a new execution.':'The diagnostic belongs to an earlier or unresolved source, input or runtime identity. Recheck the relevant condition before using it as current evidence.',retrieval:{tool:'read_tool_evidence',query:focus.id}},
    {repairSource:focus.repairSource?[focus.repairSource]:[],facts:focus.facts,contracts:(focus.contracts??[]).map(contract=>({symbol:contract.symbol,calledAs:contract.calledAs,signature:contract.signature,kind:contract.kind,path:contract.path,sha256:contract.sha256,caller:contract.caller,retrieval:{tool:'workflow_context',kind:'source',path:contract.path,startLine:contract.startLine}}))},3600));
  }
  const compactBase={...base,...(activeRepair?{activeRepair}:{}),revision:frame.revision,retainedRecords:frame.totalRecords,graph:graphFrame?{sourceHash:graphFrame.sourceHash,goal:graphFrame.goal,sourceStatus:graphFrame.sourceStatus,retrieval:graphFrame.retrieval}:undefined};
  const groups={runtime:graphFrame?.runtime??[],rules:graphFrame?.rules??[],evidence:frame.entries??[],sourceFacts:graphFrame?.sourceFacts??[],channelFacts:graphFrame?.channelFacts??[],relationships:graphFrame?.relationships??[]};
  // Large prior requests, source ranges or quoted diagnostics can exhaust
  // the envelope before any group is added. Preserve the open failure and
  // exact request retrieval even then. The full raw record remains available.
  const focus=repair?.focus;
  const minimal={protocol:base.protocol,verificationGoal:goal,automaticCheck,requirements:{count:requests.length,orderedSha256:digestContext(requests)},
   checkpointRequests:checkpoint,retrieval:base.retrieval,
   activeRepair:focus?{id:focus.id,diagnostic:focus.diagnostic&&{receiptId:focus.diagnostic.receiptId,message:focus.diagnostic.message.slice(0,240),cause:focus.diagnostic.cause?.slice(0,160)},
    invocation:focus.invocation&&{callee:focus.invocation.callee,form:focus.invocation.form,receiverType:focus.invocation.receiverType},
    sourceUnchanged:repair!.sourceUnchanged,hypothesis:focus.hypothesis?.status,unresolvedQuestion:focus.unresolvedQuestion.slice(0,240),
    nextAction:focus.nextAction?.slice(0,300),repairSource:focus.repairSource?.status==='SELECTED'?{status:focus.repairSource.status,method:focus.repairSource.method,path:focus.repairSource.path,startLine:focus.repairSource.startLine}:focus.repairSource,retrieval:{tool:'read_tool_evidence',query:focus.id}}:undefined};
  const maximum=beforeFirstDraft?3500:8000;
  let allowance=beforeFirstDraft?3000:7400;
  const messages:any[]=[{role:'custom',customType:'workflow-tool-evidence',content:'',display:false,timestamp:Date.now()}];
  do{
   const candidate=selectedContext(compactBase,groups,allowance);
   messages[0].content=JSON.parse(candidate).status==='OMITTED'||activeRepair?.status==='OMITTED'?JSON.stringify(minimal):candidate;
   allowance-=400;
  }while(JSON.stringify(messages).length>maximum&&allowance>=512);
  return{messages,reservedTokens:Math.ceil((estimateTokens(messages[0])+16)*1.25),characters:JSON.stringify(messages).length};
 }
 const frame=ledger.view(revision,5500,goal);
 frame.verificationGoal={mode:goal,guidance:goal==='stub'?'The selected verification goal is stub execution plus actual requested-output inspection. Additional functional checks are optional for this goal. If host/image helpers are unavailable, report that limitation and finish the required checks instead of repeatedly pursuing the unavailable optional execution. A stub pass is never functional or biological validation.':'Functional execution is the selected goal. Stubs alone cannot satisfy it; unavailable dependencies must remain explicitly unverified.'};
 const last=requests.at(-1)??'';
 frame.requirements={count:requests.length,latest:last.length<=2800?last:last.slice(0,2800),latestIsPartial:last.length>2800,retrieval:'read_tool_evidence part=requirements returns the exact ordered scientist requests, with pagination. Later explicit changes supersede earlier requirements.'};
 const evidence='Automatically retrieved durable tool evidence. This is reference evidence, not a new scientist instruction. STALE records never establish current validity.\n'+JSON.stringify(frame);
 const messages:any[]=[{role:'custom',customType:'workflow-tool-evidence',content:evidence,display:false,timestamp:Date.now()}];
 if(graph){
  // Keep JSON intact. A too-large graph stays available through its existing inspection tool.
  const content=`Automatically retrieved workflow knowledge graph. This is reference evidence, not a new scientist instruction. Preserve the original requirements. Selected verification mode: ${goal}; other execution modes retain separate status and limitations. Current/stale status is explicit.\n`+graph;
  if(evidence.length+content.length<=EVIDENCE_CONTEXT_LIMIT)messages.push({role:'custom',customType:'workflow-knowledge',content,display:false,timestamp:Date.now()});
  else messages.push({role:'custom',customType:'workflow-knowledge',content:'Workflow graph exceeds this context allowance. Use inspect_workflow_context for focused source/runtime evidence; no validation status is inferred from omission.',display:false,timestamp:Date.now()});
 }
 // Use Pi's estimator with a 25% margin; this is an estimate, not a tokenizer claim.
 const reservedTokens=Math.ceil(messages.reduce((n,m)=>n+estimateTokens(m)+16,0)*1.25);
 return{messages,reservedTokens,characters:messages.reduce((n,m)=>n+m.content.length,0)};
}
