import {estimateTokens,type SessionManager} from '@earendil-works/pi-coding-agent';
import {digestContext} from './context-budget.ts';

export interface HistoryReference {id:string;toolCallId:string;tool:string;contentHash?:string;subject?:string;reportedStatus?:string;isError?:boolean;before?:any;after?:any}
/** Append supported SDK content edits before compaction estimates canonical history.
 * Only superseded completed tool results change. Calls, reasoning, user turns and
 * assistant decisions remain untouched; immutable tool evidence keeps full data. */
export function retainSelectedHistory(manager:SessionManager,references:HistoryReference[],options:{compactOlderInspections?:boolean;activeEvidenceIds?:readonly string[];discussion?:boolean}={}){
 const branch=manager.getBranch();
 const edited=new Set(branch.filter(entry=>entry.type==='context_edit').map(entry=>(entry as any).targetId));
 const results=branch.filter(entry=>entry.type==='message'&&(entry as any).message.role==='toolResult');
 const key=(message:any)=>digestContext([message.toolCallId,message.toolName,digestContext({content:message.details?.retainedOriginalToolResult?.content??message.content,isError:message.isError??false})]);
 const resultGroups=new Map<string,any[]>(),referenceGroups=new Map<string,HistoryReference[]>();
 for(const entry of results){const k=key((entry as any).message);resultGroups.set(k,[...(resultGroups.get(k)??[]),entry]);}
 for(const ref of references){const k=digestContext([ref.toolCallId,ref.tool,ref.contentHash]);referenceGroups.set(k,[...(referenceGroups.get(k)??[]),ref]);}
 const matched=new Map<string,HistoryReference>();
 for(const [k,entries]of resultGroups){const refs=referenceGroups.get(k);if(refs?.length===entries.length)entries.forEach((entry,index)=>matched.set(entry.id,refs[index]));}
 const latest=new Map<string,HistoryReference>(),duplicates=new Map<string,HistoryReference>();
 const active=new Set(options.activeEvidenceIds);
 const inspectionTools=new Set(['read','inspect_sources','inspect_nextflow','inspect_workflow_context','workflow_context','read_tool_evidence','search_nextflow_docs','read_nextflow_docs']);
 const lastAssistant=branch.findLastIndex(entry=>entry.type==='message'&&entry.message.role==='assistant');
 const fresh=new Set(lastAssistant<0?[]:branch.slice(lastAssistant+1).filter(entry=>entry.type==='message'&&entry.message.role==='toolResult').map(entry=>entry.id));
 const isEntryRead=(ref:HistoryReference)=>ref.tool==='read'&&ref.subject?.startsWith('["read","main.nf",');
 const currentSource=[...results].reverse().map(entry=>matched.get(entry.id)).find(ref=>ref?.after?.sourceHash)?.after?.sourceHash;
 const entryRead=options.compactOlderInspections&&currentSource?[...results].reverse().find(entry=>{
  const ref=matched.get(entry.id);
  return ref&&isEntryRead(ref)&&!ref.isError&&ref.after?.sourceHash===currentSource&&!edited.has(entry.id)&&
   (entry as any).message.content.every((part:any)=>part.type==='text')&&
   (entry as any).message.content.reduce((n:number,part:any)=>n+Buffer.byteLength(part.text),0)<=5000;
 }):undefined;
 // A batch can end with several different reads. Keep enough of that batch
 // for the next response to use the answers once, under a fixed byte budget.
 let freshBytes=8000;
 let recentInspections=0;
 let laterDiscussionLookup=false;
 let replacements=0,removedToolResultBytes=0;const omittedEvidenceIds:string[]=[];
 for(const entry of [...results].reverse()){
  const message=(entry as any).message,ref=matched.get(entry.id);if(!ref)continue;
  const subject=ref.subject?ref.tool+':'+ref.subject:undefined;
  const duplicate=ref.contentHash?duplicates.get(ref.tool+':'+ref.contentHash):undefined;
  const newer=subject?latest.get(subject):undefined;
  const sourceSuperseded=newer&&ref.after?.sourceHash&&newer.after?.sourceHash&&ref.after.sourceHash!==newer.after.sourceHash;
  // Unresolved failures and verification facts stay visible. A subsequent
  // successful same-subject read may supersede a prior successful read only.
  const failure=ref.isError||['FAIL','BLOCKED','INTERRUPTED'].includes(ref.reportedStatus??'');
  // A past failed lookup is not an outstanding native failure. Preserve its
  // status, immutable record and immediate next response, then retire its body.
  const discussionLookup=options.discussion&&(ref.tool==='inspect_sources'||ref.tool==='read_tool_evidence');
  const priorMiss=discussionLookup&&failure&&laterDiscussionLookup&&!fresh.has(entry.id);
  if(discussionLookup)laterDiscussionLookup=true;
  const oldInspection=options.compactOlderInspections&&!failure&&inspectionTools.has(ref.tool)&&recentInspections++>=2;
  const resolved=failure&&sourceSuperseded&&newer?.reportedStatus==='PASS'&&!newer?.isError;
  // Exact repeated failures in the same program/input state carry no new
  // finding. The latest copy, and all distinct failures, remain in context.
  const repeatedFailure=failure&&duplicate&&ref.after?.progressHash&&ref.after.progressHash===duplicate.after?.progressHash;
  const verification=/verify|validation|observation/.test(ref.tool);
  const sameVerification=verification&&duplicate&&ref.after?.executionKey&&ref.after.executionKey===duplicate.after?.executionKey;
  const textBytes=(message.content??[]).reduce((n:number,item:any)=>n+(item.type==='text'?Buffer.byteLength(item.text):0),0);
  const newInspection=options.compactOlderInspections&&fresh.has(entry.id)&&
   (discussionLookup||oldInspection&&!duplicate)&&!sourceSuperseded&&textBytes<=freshBytes;
  if(newInspection)freshBytes-=textBytes;
  const protectedResult=entry.id===entryRead?.id||newInspection||active.has(ref.id)||failure&&!priorMiss&&!resolved&&!repeatedFailure||/requirements/.test(ref.tool)||verification&&!sameVerification;
  if(!protectedResult&&(priorMiss||duplicate||sourceSuperseded||oldInspection)&&!edited.has(entry.id)){
   const supersededBy=(duplicate??newer)?.id;
   const replacement={protocol:'retained-action-reference-v1',tool:ref.tool,status:ref.reportedStatus??'OBSERVED',evidenceId:ref.id,...(supersededBy?{supersededBy}:{}),
    retrieval:{tool:'read_tool_evidence',id:ref.id},scope:'Older inspection or duplicate observation. Full immutable evidence is available through this pointer.'};
   const compactText=JSON.stringify(priorMiss?{status:'LOOKUP_ERROR',evidenceId:ref.id,scope:'Earlier lookup failed. No evidence of absence.'}:replacement);
   const prior=message.content??[];
   // Evidence attachments can carry information absent from the textual projection.
   if(prior.every((item:any)=>item.type==='text')){
    const saved=prior.reduce((sum:number,item:any)=>sum+Buffer.byteLength(item.text),0)-Buffer.byteLength(compactText);
    if(saved>0){manager.appendContextEdit(entry.id,{content:[{type:'text',text:compactText}]});replacements++;removedToolResultBytes+=saved;omittedEvidenceIds.push(ref.id);}
   }
  }
  if(subject&&!latest.has(subject))latest.set(subject,ref);
  if(ref.contentHash&&!duplicates.has(ref.tool+':'+ref.contentHash))duplicates.set(ref.tool+':'+ref.contentHash,ref);
 }
 const projection=manager.buildSessionProjection();
 return {replacements,removedToolResultBytes,omittedEvidenceIds,canonicalProjectedSessionEstimate:projection.messages.reduce((n,message)=>n+estimateTokens(message),0),projectionSha256:digestContext(projection.messages)};
}

/** Metadata only: never persist prompt text, source bodies or hidden reasoning. */
export function requestVisibility(payload:any,options:{canonicalEstimate?:number;knownEvidenceIds?:string[];requirementReferences?:string[];activeDiagnostic?:string}={}){
 const sections:Record<string,{characters:number;estimatedTokens:number;messages:number}>={};
 const included=new Set<string>(),spans=new Set<string>(),sourceSpans=new Map<string,{path:string;startLine:number|null;sha256:string}>();
 const sectionHashes:Record<string,string[]>={};
 let duplicatedSpans=0;
 const collectSourceSpans=(value:unknown,depth=0)=>{
  if(depth>8||sourceSpans.size>=24||!value||typeof value!=='object')return;
  if(Array.isArray(value)){for(const item of value.slice(0,32))collectSourceSpans(item,depth+1);return;}
  const record=value as Record<string,unknown>,path=record.path,body=record.text??record.excerpt??record.code;
  if(typeof path==='string'&&typeof body==='string'&&body.length&&path.length<=200&&!path.startsWith('/')&&/\.nf$/.test(path)){
   const span={path,startLine:typeof record.startLine==='number'?record.startLine:null,sha256:digestContext(body)};
   sourceSpans.set(JSON.stringify(span),span);
  }
  for(const item of Object.values(record).slice(0,32))collectSourceSpans(item,depth+1);
 };
 for(const message of payload.messages??[]){
  const content:string=typeof message.content==='string'?message.content:JSON.stringify(message.content??'');
  const section=message.role==='system'||message.role==='developer'?'instructions':message.role==='tool'?'toolResults':message.role==='assistant'?'assistantHistory':'userAndReferenceContext';
  const row=sections[section]??={characters:0,estimatedTokens:0,messages:0};row.characters+=content.length;row.estimatedTokens+=Math.ceil(content.length/4);row.messages++;
  const hashes=sectionHashes[section]??=[];
  if(hashes.length<32)hashes.push(digestContext(content));
  if(message.role!=='assistant'&&content.length<=48_000){
   // Frames are either JSON or bounded JSON lines embedded in model-facing guidance.
   for(const line of content.split('\n').filter(line=>/^\s*[{\[]/.test(line)).slice(0,16))try{collectSourceSpans(JSON.parse(line));}catch{}
  }
  const reasoningCharacters=['reasoning','reasoning_content','reasoning_text'].reduce((n,key)=>n+(typeof message[key]==='string'?message[key].length:0),0);
  if(reasoningCharacters){const row=sections.reasoningHistory??={characters:0,estimatedTokens:0,messages:0};row.characters+=reasoningCharacters;row.estimatedTokens+=Math.ceil(reasoningCharacters/4);row.messages++;}
  for(const id of content.match(/\b(?:(?:ev|evidence|tool)_[a-f0-9]{12,64}|ev-[a-f0-9-]{36}|rule-[a-f0-9]{20})\b/g)??[])included.add(id);
  for(const id of options.knownEvidenceIds??[])if(content.includes(id))included.add(id);
  for(const line of content.split('\n'))if(line.length>100){const key=digestContext(line);if(spans.has(key))duplicatedSpans++;else spans.add(key);}
 }
 for(const key of ['tools']){const characters=JSON.stringify(payload[key]??[]).length;sections[key]={characters,estimatedTokens:Math.ceil(characters/4),messages:0};}
 const finalRequestCharacters=JSON.stringify(payload).length;
 return {protocol:'workflow-context-audit-v1',canonicalProjectedSessionEstimate:options.canonicalEstimate??null,finalModelRequestCharacters:finalRequestCharacters,finalModelRequestEstimatedTokens:Math.ceil(finalRequestCharacters/4),sections,
  includedEvidenceIds:[...included],omittedEvidenceIds:(options.knownEvidenceIds??[]).filter(id=>!included.has(id)),duplicateSpanCount:duplicatedSpans,
  sectionHashes,sourceSpanHashes:[...sourceSpans.values()],
  requirementReferences:options.requirementReferences??[],activeDiagnostic:options.activeDiagnostic??null,requestSha256:digestContext(payload),scope:'Character/4 estimates are not provider tokenization. Provider prompt/cache usage is recorded separately on response.'};
}
