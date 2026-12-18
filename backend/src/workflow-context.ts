import {createHash} from 'node:crypto';
import {lstat,readFile} from 'node:fs/promises';
import {dirname,isAbsolute,posix,relative,resolve,sep} from 'node:path';
import {approvedDeclarationPaths,inspectSources} from './sources.ts';
import {files,readText,safePath} from './files.ts';
import {inspectNextflow} from './cst.ts';
import {SourceGraph,type GraphResult} from './source-graph.ts';
import {readNextflowDoc,readNextflowSymbol,searchNextflowDocs} from './documentation.ts';
import {isNextflowBuiltin,nextflowRepairFacts} from './nextflow-semantics.ts';
import {prepareOperators} from './operator-preparation.ts';
import {detachedWorkflowPorts,standaloneWorkflowInputs} from './workflow-port-requests.ts';
import type {RepairFact} from './repair-probes.ts';
import {createRepairContext,type RepairContextPacket} from './repair-context.ts';
import {callsAtFailure,componentCallAtFailure,expressionAt,locateInvocation,missingImportedComponent,syntaxLocation,contractFromSource,type FailureLocation,type NativeInvocation,type ParsedCall,type SourceContractKind,type SourceFunctionContract} from './repair-location.ts';
import {retrieveRepairCandidate,scopeRepairCandidates,type KevDecisionReceipt,type RepairLookup,type RepairRetrieval,type ScopedCandidate} from './repair-retrieval.ts';
import type {KevRepairSelector} from './kev-repair.ts';
import type {SyntaxParser,Validation} from '../../shared/types.ts';

export interface ContextRequest {
 kind?:'source'|'interface'|'docs'|'graph';
 goal?:'implementation'|'symbol'|'dataflow'|'repair'|'completion';depth?:number;explore?:boolean;
 path?:string;file?:string; query?:string; reference?:boolean; library?:string;
 entry?:string; symbol?:string; startLine?:number;
}
export interface WorkflowContextOptions {
 cwd:string;state:string;publicSources:string;version:string;parser:SyntaxParser;
 entry?:string;
 requests?:string[];
 studioAuthoringContext?:{discussion:readonly string[];requireEntry?:boolean};
 kev?:KevRepairSelector;
 repairRequests?:()=>Promise<readonly string[]>;
 focusedFileBatch?:boolean;
 /** A controller-supplied pinned corpus root; never accepted from a model request. */
 docsRoot?:string;
 graph?:(request:ContextRequest,signal?:AbortSignal)=>Promise<unknown>;
}
export interface FullContextEvidence {kind:string;reference?:boolean;path?:string;sha256?:string;request?:ContextRequest;result:unknown}
interface FileRequestCoverage {
 requestIndex:number;status:'UNRESOLVED'|'OMITTED'|'PARTIAL'|'VISIBLE';sourceIndex?:number;offset?:number;
}
interface DraftComponent {
 path:string;
 sha256:string;
 workflow:string;
 takes:string;
 emits:string;
 publicCaller?:string;
 declarationKind?:'process';
 entryHelpers:Array<{symbol:string;path:string;calledAs?:string}>;
 outputBindings?:Array<{emit:string;binding:string;source:{line:number;declaration:string}}>;
}
interface DraftHandoff {
 entry?:string;
 paramsFile?:string;
 copyItems:Array<{source:string;destination:string}>;
 components:DraftComponent[];
 unresolvedComponents?:Array<{symbol:string;lookup:{tool:string}&ContextRequest}>;
}
export interface StagedCallerInclude {
 source:{path:string;sha256:string;line:number;expression:string};
 staged:{source:string;path:string;sha256:string};
 detail:string;
 nextAction:string;
}
export interface WorkflowContextPacket {
 localPreviews?:{path:string;text:string;partial:boolean}[];
 studioSources?:{
  previous:string[];libraries:string[];candidates:string[];symbols:string[];
  previews?:{path:string;text:string;partial:boolean}[];
  offers?:{component:DraftComponent;files:string[]}[];
 };
 draft?:DraftHandoff;
 partialDraft?:DraftHandoff;
 pendingInclude?:{detail:string;nextAction:string;copyItems:Array<{source:string;destination:string;sha256:string}>};
 operatorDocs?:{names:string[];omitted:string[];unresolved:string[];retrieval:{kind:'docs';tool:'workflow_context';by:'symbol'}};
 fileRequests?:FileRequestCoverage[];
 retrieval?:{tool:string;id?:string;part:string;selector:{pointer:string;text:boolean};requestPointer:string};

 protocol:'workflow-context-v1';status:'OBSERVED'|'PARTIAL'|'BLOCKED';scope:string;
 version:string;parser:SyntaxParser;summary:string;items:Record<string,unknown>[];
 facts?:Array<Pick<RepairFact,'id'|'subject'|'statement'>&Partial<RepairFact>>;unknowns:string[];omitted:number;fullEvidence:FullContextEvidence[];
}
export type WorkflowContextArgs=ContextRequest&{requests?:ContextRequest[];budget?:number};
const sha=(value:string|Buffer)=>createHash('sha256').update(value).digest('hex');
const cancelled=(signal?:AbortSignal)=>{if(signal?.aborted)throw new Error('Cancelled');};
const sourceScope='Source and pinned documentation observations only; interfaces, syntax and call examples are not native or scientific validation.';

function window(source:string,startLine=1,query?:string){
 const lines=source.split('\n');
 if(query&&startLine===1){const found=lines.findIndex(line=>line.includes(query));if(found>=0)startLine=Math.max(1,found-5);}
 const first=Math.min(Math.max(1,startLine),Math.max(1,lines.length)),selected=lines.slice(first-1,first+43).join('\n'),text=selected.slice(0,3600);
 return{startLine:first,endLine:first+text.split('\n').length-1,totalLines:lines.length,text,partial:first>1||first+43<lines.length||selected.length>text.length};
}

type SourceCaller = {path:string;location:string;sha256:string;expression:string;excerptSha256?:string;includeLine?:number;alias?:string;scope:string};

function executableCaller(file:{path:string;text:string;sha256:string},structure:any,name:string,workflowOnly:boolean):SourceCaller|undefined{
 if(structure.sourceSha256!==file.sha256)return;
 const call=structure.calls?.find((c:any)=>(!workflowOnly||c.inWorkflow)&&!c.hasError&&!c.possibleLocalBinding&&c.function===name);
 if(!call)return;
 const lines=file.text.split('\n').slice(call.startLine-1,call.endLine).join('\n').trim();
 const expression=lines.length<=650?lines:Buffer.from(file.text).subarray(call.startByte,call.endByte).toString('utf8').slice(0,650);
 return {path:file.path,location:'L'+call.startLine+'-L'+call.endLine,sha256:file.sha256,expression,excerptSha256:sha(expression),scope:'CST call to a source declaration. Runtime execution is separate.'};
}

export function requestedWorkflows(requests:string[]){
 return requests.flatMap(text=>{
  const entries=[...text.matchAll(/\b(?:use|create|implement|write|build)\s+`?([A-Za-z_]\w*)`?\s+taking\s+([^.;\n]{1,120}?)(?:[.;]\s*|,\s*(?:and\s+)?|\s+and\s+)(?:emit(?:ting)?|export(?:ing)?)\s+`?([A-Za-z_]\w*)`?/gi)]
   .filter(match=>match[0].endsWith('`')||!/^(?:these|those|them|it|each|both|either|all|the|a|an)$/i.test(match[3])||
    !/^\s+[A-Za-z_]/.test(text.slice(match.index!+match[0].length)))
   .map(match=>({name:match[1],takes:match[2].trim(),emit:match[3],requestQuote:match[0]}));
  for(const entry of [...entries]){
   const offset=text.indexOf(entry.requestQuote)+entry.requestQuote.length;
   const peer=/^\s+and\s+`?([A-Za-z_]\w*)`?\s*(?=[.;!\n]|$)/i.exec(text.slice(offset));
   if(peer)entries.push({...entry,emit:peer[1],requestQuote:entry.requestQuote+peer[0]});
  }
  for(const match of text.matchAll(/\b(?:emit|export|return)\s+(`?[A-Za-z_]\w*`?(?:\s*(?:,\s*(?:and\s+)?|\s+and\s+)\s*`?[A-Za-z_]\w*`?)+)\s+from\s+`?([A-Za-z_]\w*)`?\s+taking\s+([^.;\n]{1,120})/gi)){
   for(const name of match[1].match(/[A-Za-z_]\w*/g)??[]){
    if(name==='and'||entries.some(entry=>entry.name===match[2]&&entry.emit===name))continue;
    entries.push({name:match[2],takes:match[3].trim(),emit:name,requestQuote:match[0]});
   }
  }
  for(const match of text.matchAll(/\b(?:emit|export|return)\s+(?:[^.;\n]{1,90}\bas\s+)?`?([A-Za-z_]\w*)`?\s+from\s+`?([A-Za-z_]\w*)`?\s+taking\s+([^.;\n]{1,120})/gi)){
   if(!entries.some(entry=>entry.name===match[2]&&entry.emit===match[1]))entries.push({name:match[2],takes:match[3].trim(),emit:match[1],requestQuote:match[0]});
  }
  for(const {name,takes,emit,requestQuote} of detachedWorkflowPorts(text)){
   if(!entries.some(entry=>entry.name===name&&entry.takes===takes&&entry.emit===emit))entries.push({name,takes,emit,requestQuote});
  }
  return entries;
 });
}

function requestedWorkflowInterfaces(requests:string[]){
 const outputs=requestedWorkflows(requests);
 return [...outputs,...requests.flatMap(standaloneWorkflowInputs).filter(input=>
  !outputs.some(output=>output.name===input.name&&output.takes===input.takes))];
}

// Follow a directly assigned local process output and retain its exact
// declaration. Runtime arity for globs and collections needs execution evidence.
function directOutputBindings(source:string,structure:any,workflow:any):NonNullable<DraftComponent['outputBindings']>{
 const bytes=Buffer.from(source),outputs:NonNullable<DraftComponent['outputBindings']>=[];
 for(const emit of workflow.sections.find((section:any)=>section.type==='emit_section')?.entries??[]){
  const name=emit.name,variable=emit.value??name;
  const bindings=workflow.bindings.filter((binding:any)=>binding.name===variable);
  if(typeof name!=='string'||bindings.length!==1||typeof bindings[0].value!=='string')continue;
  const expression=bindings[0].value.trim();
  const member=/^([A-Za-z_]\w*)\s*\.\s*([A-Za-z_]\w*)$/.exec(expression);
  const aliases=member?(workflow.bindings??[]).filter((binding:any)=>binding.name===member[1]&&binding.endByte<=bindings[0].startByte):[];
  const owner=aliases.length===1&&typeof aliases[0].value==='string'?aliases[0]:bindings[0];
  const produced=owner!==bindings[0]&&/^[A-Za-z_]\w*\([^()\n]{0,170}\)$/.test(owner.value.trim())?owner.value.trim()+'.'+member![2]:expression;
  const call=/^([A-Za-z_]\w*)\([^()\n]{0,170}\)\.([A-Za-z_]\w*)$/.exec(produced);
  if(!call||structure.includes?.some((include:any)=>include.items.some((binding:any)=>(binding.alias??binding.name)===call[1])))continue;
  const invoked=structure.calls?.some((site:any)=>site.function===call[1]&&!site.hasError&&!site.possibleLocalBinding&&site.startByte>=owner.startByte&&site.endByte<=owner.endByte);
  if(!invoked)continue;
  const definitions=structure.definitions.filter((definition:any)=>definition.name===call[1]);
  if(definitions.length!==1||definitions[0].type!=='process_definition'||definitions[0].hasError)continue;
  const entries=definitions[0].sections.find((section:any)=>section.type==='output_section')?.entries??[];
  const declarations=entries.map((entry:any)=>({line:entry.startLine,declaration:bytes.subarray(entry.startByte,entry.endByte).toString('utf8').trim()}))
   .filter(({declaration}:{declaration:string})=>/^(?:tuple|path|val|env|stdout|eval)\b/.test(declaration)&&new RegExp(`,\\s*emit:\\s*${call[2]}\\s*(?:,|$)`).test(declaration));
  if(declarations.length===1&&declarations[0].declaration.length<=240)outputs.push({emit:name,binding:expression,source:declarations[0]});
 }
 return outputs;
}

/** Bound the model view only. The parent retains fullEvidence in immutable tool details. */
export function boundContextPacket(packet:WorkflowContextPacket,budget=12000,automatic=false):WorkflowContextPacket{
 budget=Math.max(2000,Math.min(24000,Number.isFinite(budget)?budget:12000));
 const priority:Record<string,number>={requested_workflow:8,semantic_fact:7,interface:6,source:5,starter_idiom:4,docs:4,docs_search:3,request_identity:2,inventory:1};
 const seen=new Set<string>();const items=packet.items.filter(item=>{const key=JSON.stringify([item.kind,item.path,item.reference,item.sha256,item.symbol,item.startLine,item.endLine]);if(!item.path)return true;if(seen.has(key))return false;seen.add(key);return true;});
 const interfaces=items.filter(item=>item.kind==='interface');for(const item of interfaces){const source=items.find(source=>source.kind==='source'&&source.path===item.path&&source.reference===item.reference&&source.sha256===item.sha256);if(source)item.source={startLine:source.startLine,endLine:source.endLine,text:String(source.text??'').slice(0,1600),partial:source.partial};}
 const merged=items.filter(item=>item.kind!=='source'||!interfaces.some(contract=>contract.path===item.path&&contract.reference===item.reference&&contract.sha256===item.sha256));
 const compact=(item:Record<string,any>):Record<string,any>=>{
  if(!automatic)return item;
  if(item.kind==='interface')return{kind:item.kind,path:item.path,reference:item.reference,sha256:item.sha256,sourceEvidenceIdentity:item.sourceEvidenceIdentity,symbol:item.symbol,status:item.status,
   includeBindings:item.includeBindings,definitions:item.definitions?.map((definition:any)=>({name:definition.name,kind:definition.kind,startLine:definition.startLine,endLine:definition.endLine,parameters:definition.parameters,
    sections:definition.sections?.map((section:any)=>({type:section.type,text:String(section.text??'').split(/\n\s*(?:afterScript|publishDir|beforeScript)\b/)[0]}))})),
   literalDependencies:(item.literalDependencies??[]).map((dependency:any)=>({literal:dependency.literal,path:dependency.path,sha256:dependency.sha256,status:dependency.status})),
   callers:(item.callers??[]).slice(0,1).map((caller:any)=>({path:caller.path,location:caller.location,expression:caller.expression,sha256:caller.sha256,excerptSha256:caller.excerptSha256,includeLine:caller.includeLine,alias:caller.alias})),
   retrieval:{tool:'workflow_context',kind:'interface',path:item.path,reference:item.reference,symbol:item.symbol}};
  if(item.kind==='dependency')return{kind:item.kind,path:item.path,reference:item.reference,sha256:item.sha256,scope:'Copy this literal dependency with its selected component; exact source is retained.'};
  if(item.kind==='source_search')return{kind:item.kind,request:item.request,matches:item.matches?.slice(0,2).map((match:any)=>({path:match.path,line:match.line})),partial:item.partial};
  return item;
 };
 const result={...packet,items:merged.map(compact).sort((a,b)=>(b.id==='named-workflow'?5.5:priority[String(b.kind)]??0)-(a.id==='named-workflow'?5.5:priority[String(a.kind)]??0)),unknowns:packet.unknowns.map(text=>text.slice(0,automatic?240:700)),fullEvidence:packet.fullEvidence};
 const length=()=>JSON.stringify({...result,fullEvidence:undefined}).length;
 // Reserve the actual interface before verbose advisory uncertainty. The live
 // failure returned zero interfaces because these messages displaced all items.
 if(automatic)while(length()>budget&&result.unknowns.length>1){result.unknowns.pop();result.omitted++;}
 while(length()>budget&&result.items.length){result.items.pop();result.omitted++;}
 while(length()>budget&&result.unknowns.length>1){result.unknowns.pop();result.omitted++;}
 if(automatic&&length()>budget&&result.facts?.length){
  result.facts=result.facts.map(({example,...fact})=>fact);
  while(length()>budget&&result.facts.length){
   const removed=result.facts.pop()!;
   if(result.operatorDocs?.names.includes(removed.subject))result.operatorDocs={...result.operatorDocs,omitted:[...new Set([...result.operatorDocs.omitted,removed.subject])]};
   result.omitted++;
  }
 }
 if(result.omitted&&result.status==='OBSERVED')result.status='PARTIAL';
 return result;
}


type FileAnswer={index:number;request:ContextRequest;answer?:Record<string,any>};

function focusedFileAnswers(view:WorkflowContextPacket,answers:FileAnswer[],budget:number,evidenceId?:string){
 // The staged dispatcher has a 12,000-character ceiling. Size the actual UTF-8
 // text here so its final response does not trigger a second generic projection.
 budget=Math.min(budget,12000);
 const rows=answers.map(({index,request,answer})=>{
  const reference=request.reference??false;
  const sourceIndex=view.fullEvidence.findIndex(e=>e.kind==='source'&&e.path===request.path&&e.reference===reference&&answer&&e.sha256===answer.sha256);
  const source=sourceIndex<0?undefined:(view.fullEvidence[sourceIndex].result as {source:string}).source;
  const structure=answer?.kind==='interface'?view.fullEvidence.find(e=>e.kind==='interface'&&e.path===answer.path&&e.reference===reference&&e.sha256===answer.sha256&&e.request?.symbol===request.symbol)?.result as any:undefined;
  const defs=structure?.definitions?.filter((d:any)=>!request.symbol||d.name===request.symbol);
  const definition=defs?.length===1&&!defs[0].hasError&&structure.sourceSha256===answer?.sha256?defs[0]:undefined;
  const startLine=answer?.startLine??definition?.startLine??request.startLine??1;
  let offset=0;
  if(source!==undefined)for(let line=1;line<startLine;line++){const next=source.indexOf('\n',offset);if(next<0)break;offset=next+1;}
  const resolved=answer?.kind==='source'||!!definition||(!request.symbol&&!!defs?.length);
  const coverage:FileRequestCoverage={requestIndex:index,status:resolved?'OMITTED':'UNRESOLVED',...(sourceIndex>=0?{sourceIndex,offset}:{})};
  return {request,answer,source,definition,coverage,resolved};
 });
 const result={...view,items:[...view.items],unknowns:[...view.unknowns],fileRequests:rows.map(row=>row.coverage),
  retrieval:{tool:'read_tool_evidence',id:evidenceId,part:'record',selector:{pointer:'/result/details/fullEvidence/{sourceIndex}/result/source',text:true},requestPointer:'/args/requests/{requestIndex}'}};
 const size=()=>Buffer.byteLength(JSON.stringify({...result,fullEvidence:undefined}));
 // Reserve one locator or unresolved status per explicit request, even when a
 // single long path exceeds the entire allowance. Full records stay immutable.
 while(size()>budget&&result.unknowns.length){result.unknowns.pop();result.omitted++;}
 while(size()>budget&&result.items.length){result.items.pop();result.omitted++;}
 const excerpts:Array<{item:Record<string,any>;text:string;coverage:typeof rows[number]['coverage']}>=[];
 for(const {request,answer,source,definition,coverage,resolved} of rows){
  const visible=answer&&result.items.find(item=>item.sha256===answer.sha256&&item.kind===answer.kind&&item.path===answer.path&&item.reference===answer.reference&&item.symbol===answer.symbol&&item.startLine===answer.startLine);
  if(visible){if(resolved)coverage.status=visible.partial?'PARTIAL':'VISIBLE';continue;}
  const item:Record<string,any>={requestIndex:coverage.requestIndex,kind:request.kind??'source',path:request.path,reference:request.reference??false,symbol:request.symbol,status:answer?'UNRESOLVED':'UNAVAILABLE',text:''};
  let text='';
  if(answer){
   item.sha256=answer.sha256;
   if(answer.kind==='source'){
    Object.assign(item,{status:'EXCERPT',startLine:answer.startLine,partial:answer.partial});
    text=String(answer.text??'');
   }else if(definition&&source!==undefined){
    Object.assign(item,{status:'DECLARATION',parameters:definition.parameters,startLine:definition.startLine,declarationEndLine:definition.endLine,partial:false});
    text=source.split('\n').slice(definition.startLine-1,definition.endLine).join('\n');
   }
  }
  result.items.push(item);
  if(size()>budget){result.items.pop();continue;}
  if(answer)result.omitted=Math.max(0,result.omitted-1);
  if(item.status==='EXCERPT'||item.status==='DECLARATION')excerpts.push({item,text,coverage});
 }
 for(const [index,{item,text,coverage}] of excerpts.entries()){
  const available=Math.floor((budget-size())/(excerpts.length-index));
  let low=0,high=Math.min(text.length,available);
  while(low<high){
   const mid=Math.ceil((low+high)/2);
   if(Buffer.byteLength(JSON.stringify(text.slice(0,mid)))-2<=available)low=mid;else high=mid-1;
  }
  if(low<text.length&&low&&/[\uD800-\uDBFF]/.test(text[low-1]))low--;
  item.text=text.slice(0,low);
  if(low<text.length)item.partial=true;
  if(low||!text.length)coverage.status=item.partial?'PARTIAL':'VISIBLE';
 }
 if(rows.some(row=>row.coverage.status!=='VISIBLE')&&result.status==='OBSERVED')result.status='PARTIAL';
 return result;
}

/** Studio can follow a discussion with "implement that". Preserve the user's
 * words as context, never append them to the executable request ledger. */
function studioSourcePlan(request:string,discussion:readonly string[],libraries:string[]){
 const authorize=/\b(?:write|implement|create|build|develop|assemble|compose|generate|make|import|add|include|reuse|integrate|stage|use|wire|connect|adapt|modify|update|edit|go ahead|proceed|do (?:it|that))\b/i;
 const supersedes=/\b(?:instead|rather than|replace|forget|ignore|different|another|start over|from scratch|without|avoid|except|never|no|not|don['’]t)\b/i;
 const ambiguous=/\b(?:or|either|optionally|alternative|maybe|suppose|what if|read.only)\b/i;
 const continuation=/\b(?:it|that|this|these|those|them|above|discussed|as suggested|as planned|go ahead|proceed)\b/i;
 const named=(text:string)=>libraries.filter(name=>new RegExp('\\b'+escaped(name)+'\\b','i').test(text));
 if(!authorize.test(request))return;
 const recent=continuation.test(request)&&!supersedes.test(request)?
  discussion.slice(-3).map(text=>text.trim()).filter(Boolean):[];
 // An excerpt may omit a later restriction. Use it for context only.
 const previous=recent.map(text=>text.length>1200?text.slice(0,1190)+' [excerpt]':text);
 const latest=(recent.at(-1)?.length??0)<=1200?recent.at(-1)??'':'';
 // In "use B instead of A", A is neither a lookup target nor a dependency.
 const selected=request.split(/\b(?:instead of|rather than)\b/i,1)[0].replace(/\binstead\b/ig,'');
 if(/\b(?:never|avoid|without|except|not|don['’]t)\b/i.test(selected))return;
 const current=named(selected);
 const confirms=!!latest&&!current.length&&request.length<160&&
  /^(?:(?:yes|sure|ok(?:ay)?|please|now|then|great|go ahead(?: and)?)[,.! ]+)*(?:(?:implement|build|make|create|write|generate|do|use|reuse|import)\s+(?:it|that|this|them|those|these)(?:\s+(?:workflow|pipeline|module|steps?|components?))?|go ahead|proceed)(?:\s+(?:please|now|in (?:my|this|the) project))?[.!, ]*$/i.test(request.trim());
 // A clarifying question can intervene between naming a library and the
 // implementation request. Recover the recent library for discovery only.
 let prior:string[]=[];
 for(const text of recent.slice().reverse()){
  if(supersedes.test(text)||text.length>1200)break;
  prior=named(text);
  if(prior.length)break;
 }
 const scope=current.length?current:prior;
 const library=scope.length===1?scope[0]:undefined;
 // A follow-up may refer to a proposed use. A mere question about a tool,
 // quoted example, or ambiguous list of alternatives never authorizes a copy.
 const proposed=/\b(?:(?:can|could|should|would|may) (?:we|you|i) (?:use|reuse|import|include)|(?:i|we) (?:want|need|plan) to (?:use|reuse|import|include))\b/i;
 const sameLibrary=!!library&&prior.length===1&&prior[0]===library&&named(latest).length===1;
 const confirmsLibrary=sameLibrary&&request.length<160&&new RegExp(
  '^(?:(?:yes|sure|so|ok(?:ay)?|please|now|then|great)[,.! ]+)*(?:create|build|implement|write|generate) (?:it|this|that) (?:using|with) (?:the )?'+escaped(library!)+'(?: (?:steps|modules|library))?[.! ]*$','i').test(request.trim());
 const basis=(confirms||confirmsLibrary)&&proposed.test(latest)&&(!prior.length||named(latest).length)?latest:selected;
 // The benchmark hint parser also collects capitalized words later in a
 // clause. In ordinary prose those can be data values, e.g. "for Rome and
 // Bari". For automatic staging require a name in a component position.
 const namedComponents=new Set<string>();
 const libraryTokens=libraries.length?'(?:'+libraries.map(escaped).join('|')+')\\s+':'';
 const directive=new RegExp('\\b(?:use|reuse|using|import|include|with|via|stage|integrate|connect|wire|from)\\s+(?:the\\s+)?(?:'+libraryTokens+')?(?:(?:library\\s+)?(?:modules?|steps?|components?|process(?:es)?|workflows?)\\s*:?\\s+)?','gi');
 for(const match of basis.matchAll(directive)){
  const tail=basis.slice(match.index!+match[0].length);
  // Only consecutive names belong to this list. Stop at explanatory prose.
  const list=tail.match(/^\x60?[A-Za-z_][\w-]*\x60?(?:(?:\s*,\s*(?:and\s+)?|\s+and\s+)\x60?[A-Za-z_][\w-]*\x60?)*/i)?.[0];
  for(const name of list?.match(/[A-Za-z_][\w-]*/g)??[])namedComponents.add(name);
 }
 // A request naming a file does not also designate a public declaration
 // with the same stem, even if it follows "use" or "include".
 const hints=sourceHints([basis],libraries).filter(hint=>
  !basis.startsWith('.nf',hint.index+hint.query.length)&&
  !/^(?:and|to|for|in|from|with|on|as|by|that|modules?|steps?|components?|tools?|repositories|functions?|workflows?)$/i.test(hint.query)&&
  (hint.exact||namedComponents.has(hint.query)&&(hint.required||/^(?:step_|module_|[A-Z][A-Z0-9]*_)/.test(hint.query))));
 if(!scope.length&&!previous.length&&!hints.length)return;
 const explicit=!ambiguous.test(basis)&&!supersedes.test(basis)&&scope.length<=1&&
  !/(?:^|\n)\s*(?:\x60\x60\x60|~~~|>)|"[^"]+"|‘[^’]+’|“[^”]+”|(?:^|\s)'[^']+'|\x60[^\x60]*\s[^\x60]*\x60/.test(basis)&&
  /\b(?:use|reuse|using|import|include|with|via|stage|from|integrate|connect|wire)\b/i.test(basis);
 return {previous,scope:scope.slice(0,3),offerImports:explicit&&!!library&&named(basis).includes(library),hints:explicit?hints.filter(hint=>hint.query.length<=128).map(hint=>({...hint,library:hint.library??library,required:true,exact:true})):[]};
}

const escaped=(text:string)=>text.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
/** Only explicit component spellings initiate discovery; ordinary scientific prose does not. */
function sourceHints(requests:string[],libraries:string[]){
 const text=requests.join('\n'),mentions=libraries.flatMap(library=>[...text.matchAll(new RegExp('\\b'+escaped(library)+'\\b','gi'))].map(match=>({library,index:match.index!})));
 const candidates:Array<{query:string;index:number;required?:boolean;library?:string;exact?:boolean}>=[];
 for(const match of text.matchAll(/\b[A-Za-z][A-Za-z0-9]*_[A-Za-z0-9_]+\b|`([A-Za-z][A-Za-z0-9_-]{2,})`/g)){
  const query=match[1]??match[0],before=text.slice(Math.max(0,match.index!-48),match.index);
  if(/^[A-Z][A-Z0-9]*_[A-Z0-9_]+$/.test(query)||/^(?:module|step|workflow|function)_/.test(query)||/\b(?:use|reuse|run|include|module|process|component|workflow)\s+(?:the\s+)?$/i.test(before)||!!match[1]&&mentions.length)candidates.push({query,index:match.index!});
 }
 if(mentions.length){
  const libraryNames=[...new Set(mentions.map(mention=>mention.library))].map(escaped).join('|');
  // Staging is a request to prepare a compatible starting interface. Only
  // the public delivery and connection clauses decide allowed implementations.
  const componentList=new RegExp('(?:^|[.!?;\\n]\\s*)(?:Public interface clarification:\\s*)?(?:Use|Stage) (?:the )?('+libraryNames+') library components:\\s*([^.!?;\\n]+)(?=[.!?;\\n]|$)','gi');
  for(const match of text.matchAll(componentList)){
   const library=mentions.find(mention=>mention.library.toLowerCase()===match[1].toLowerCase())?.library;
   const names=match[2].trim().split(/\s*,\s*(?:and\s+)?|\s+and\s+/i).map(name=>name.replace(/^`(\w+)`$/,'$1'));
   if(names.length>8||!names.every(name=>/^[A-Za-z_]\w*$/.test(name)&&!isNextflowBuiltin(name)))continue;
   candidates.push(...names.map((query,index)=>({query,index:match.index+index,required:true,library,exact:true})));
  }
  // A directive naming a library can request a coordinated list of components.
  // Keep the entire list ahead of a requested output/workflow name.
  const directive=new RegExp('\\b(?:run|use|reuse|using|apply|with|via|(?:processed|handled|trimmed)\\s+by|(?:send|submit|pass)\\s+[^.!?;\\n]{1,120}?\\s+to|use\\s+[a-zA-Z]\\w*\\s+(?:(?:keyed|grouped|sorted)\\s+by(?:\\s+[a-zA-Z][\\w-]*){1,5}?\\s+)?before)\\s+(?:the\\s+)?('+libraryNames+')\\s+([A-Za-z][\\w-]*(?:(?:\\s*,\\s*(?:and\\s+)?|\\s+and\\s+)[A-Za-z][\\w-]*)*)','gi');
  for(const match of text.matchAll(directive)){
   const before=text.slice(0,match.index).split(/[.!?;\n]/).at(-1)??'';
   if(/\b(?:do not|never|instead of|rather than|either|optionally|without)\b/i.test(before)||
      /^(?:library|repository|pipeline)\b/i.test(match[2]))continue;
   const library=mentions.find(mention=>mention.library.toLowerCase()===match[1].toLowerCase())?.library;
   const offset=match.index+match[0].length-match[2].length;
   // A descriptor between component names can end the direct list. A
   // coordinated, explicitly spelled name still belongs to the same clause.
   const end=match.index!+match[0].length;
   const rest=text.slice(end,end+140).split(/[.!?;\n]/,1)[0].split(/\b(?:on|for|using|from|into|with)\s+(?:the|both|my|each|a|an)\b/i,1)[0];
   if(/^\s*(?:(?:components?|modules?|tools?)\s+)?or\b/i.test(rest))continue;
   const components=match[2].split(/\s+and\s+(?=(?:emit|export|expose|publish|report|keep|preserve|return|write)\b)/,1)[0];
   for(const name of components.matchAll(/[A-Za-z][\w-]*/g))if(name[0].toLowerCase()!=='and'&&!isNextflowBuiltin(name[0]))candidates.push({query:name[0],index:offset+name.index!,required:true,library});
   for(const name of rest.matchAll(/\band\s+([A-Z][A-Za-z0-9_-]+|[A-Za-z][\w]*_[\w]+)\b/g)){
    if(!isNextflowBuiltin(name[1])&&!libraries.some(library=>library.toLowerCase()===name[1].toLowerCase()))candidates.push({query:name[1],index:end+name.index!,required:true,library});
   }
  }
  const withoutLibraries=text.replace(new RegExp('\\b(?:'+[...new Set(mentions.map(m=>m.library))].map(escaped).join('|')+')\\b','gi'),match=>' '.repeat(match.length));
  for(const match of withoutLibraries.matchAll(/\b(?:use|reuse|run|using|via|with)\s+(?:the\s+)?([A-Za-z][A-Za-z0-9_-]{2,})|\b([A-Za-z][A-Za-z0-9_-]{2,})\s+(?:module|process|component|step)\b/gi)){
   const query=match[1]??match[2];
   if(isNextflowBuiltin(query))continue;
   candidates.push({query,index:match.index!});
  }
 }
 const ignored=new Set(['dna','rna','fasta','fastq','csv','tsv','json','dsl2','nextflow','the','existing','supplied','public','library','module','workflow','process','component','step','requested','their','them','it','its','each','both','all','our','your','these','those','use','run','reuse','emit','keep','preserve','report','create','write','build','implement','produce','generate','then',...libraries.map(l=>l.toLowerCase())]);
 const seen=new Set<string>();
 return candidates.sort((a,b)=>Number(!!b.exact)-Number(!!a.exact)||Number(!!b.required)-Number(!!a.required)||a.index-b.index).flatMap(candidate=>{
  const key=candidate.query.toLowerCase();
  if((!candidate.exact&&ignored.has(key))||seen.has(key)||isNextflowBuiltin(candidate.query))return [];
  const before=text.slice(0,candidate.index).split(/[.!?;\n]/).at(-1)??'';
  const after=text.slice(candidate.index).split(/[.!?;\n]/,1)[0];
  if(!candidate.exact&&key==='extract'&&/^extract\s+(?:the\s+)?(?:string\s+)?dataset\s+(?:ID|key|identity)\b/i.test(after))return [];
  if(!candidate.required&&(/\b(?:do not|never|instead of|rather than|either|optionally|without)\b/i.test(before)||
     /\b(?:or)\s+(?:the\s+)?[A-Za-z][\w-]*/i.test(after)))return [];
  const library=candidate.library??[...mentions].sort((a,b)=>Math.abs(a.index-candidate.index)-Math.abs(b.index-candidate.index))[0]?.library;
  seen.add(key);
  return [{...candidate,library}];
 });
}

function qualifiedCallerHints(names:string[],literal:string,hints:ReturnType<typeof sourceHints>){
 if(names.length!==1)return [];
 const stem=posix.basename(literal,'.nf');
 const leaf=(stem==='main'?posix.basename(posix.dirname(literal)):stem).toLowerCase();
 const shortNames=new Set([names[0].toLowerCase(),...(['main','index','module','workflow'].includes(leaf)?[]:[leaf])]);
 return hints.filter(hint=>hint.exact&&hint.library&&
  (hint.query===names[0]||shortNames.has(hint.query.split('__').at(-1)?.toLowerCase()??'')));
}

export const starterIdioms=[
 {id:'named-workflow',symbols:['Takes and emits'],code:`workflow FORWARD_RECORDS {
 take:
  records
 main:
  forwarded = records.map { it }
 emit:
  result = forwarded
}
workflow { FORWARD_RECORDS(channel.of(['sample_A', [file(params.input)]])) }
`},
 {id:'tuple-val-path',symbols:['tuple','path'],code:`process SHOW_FILE {
 input:
 tuple val(sample), path(reads)
 output:
 stdout
 script:
 \"\"\"
 printf '%s\\n' '\${sample}'
 wc -c < '\${reads}'
 \"\"\"
}
workflow {
 SHOW_FILE(channel.of(tuple('sample_A', file(params.input))))
}
`},
 {id:'collect-flat-false',symbols:['collect'],code:`workflow {
 channel.of(tuple('sample_A', 1), tuple('sample_B', 2))
  .collect(flat: false)
  .view { rows -> assert rows.size() == 2; assert rows[0] instanceof List; rows }
}
`},
] as const;

/** One session's lightweight source reader. There is no planning/model call here. */
export class WorkflowContext {
 private graph?:SourceGraph;
 private seen=new Map<string,string>();
 constructor(private options:WorkflowContextOptions){}
 private get entry(){return this.options.entry??'main.nf';}
 private async projectFileExists(path:string){
  const file=await this.checkPath(path);
  const stat=await lstat(file).catch((error:NodeJS.ErrnoException)=>{if(error.code!=='ENOENT')throw error;});
  if(stat&&!stat.isFile())throw Error('Expected a project file at '+path);
  return !!stat;
 }
 private packet(summary:string):WorkflowContextPacket{return{protocol:'workflow-context-v1',status:'OBSERVED',scope:sourceScope,version:this.options.version,parser:this.options.parser,summary,items:[],unknowns:[],omitted:0,fullEvidence:[]};}
 private checkPath(path:string,reference=false){
  if(reference&&path.split('/').some(part=>part.startsWith('.')&&part!=='.'))throw new Error('Archived or hidden references are not public libraries');
  return safePath(reference?this.options.publicSources:this.options.cwd,path);
 }
 private canonicalFileRequest(request:ContextRequest):ContextRequest{
  if(request.kind==='docs'||request.kind==='graph'||!request.path||!isAbsolute(request.path))return request;
  const absolute=request.path;
  if(absolute.includes('\0')||absolute.includes('\\')||absolute.split(sep).includes('..'))throw new Error('Invalid source path');
  const within=(root:string)=>{
   const path=relative(resolve(root),absolute);
   if(!isAbsolute(path)&&path!=='..'&&!path.startsWith('..'+sep))return path||'.';
  };
  const publicPath=within(this.options.publicSources),projectPath=within(this.options.cwd);
  const reference=publicPath!==undefined,path=publicPath??projectPath;
  if(path===undefined)throw new Error('Use a path inside the project or the approved public reference root');
  if(request.reference!==undefined&&request.reference!==reference)throw new Error('The absolute path belongs to the '+(reference?'approved public references (reference=true)':'project (reference=false)'));
  return{...request,path,reference};
 }
 private async source(path:string,reference:boolean,packet:WorkflowContextPacket){
  const absolute=await this.checkPath(path,reference),stat=await lstat(absolute);
  if(!stat.isFile())throw new Error('Select a source file rather than a directory');
  if(stat.size>2_000_000)throw new Error('File exceeds editor size limit');
  const bytes=await readFile(absolute),text=bytes.toString('utf8'),sha256=sha(bytes),key=JSON.stringify([reference,path]);
  const unchangedSincePrevious=this.seen.get(key)===sha256;this.seen.set(key,sha256);
  if(!packet.fullEvidence.some(item=>item.kind==='source'&&item.path===path&&item.reference===reference&&item.sha256===sha256))packet.fullEvidence.push({kind:'source',reference,path,sha256,result:{sourceRoot:reference?'references':'project',path,source:text,sha256}});
  return{path,reference,text,sha256,unchangedSincePrevious};
 }
 private async literalModule(caller:string,literal:string,reference:boolean){
  const root=reference?this.options.publicSources:this.options.cwd;
  const base=relative(root,resolve(root,dirname(caller),literal));
  for(const candidate of [base,base+'.nf',posix.join(base,'main.nf')]){
   try{if((await lstat(await this.checkPath(candidate,reference))).isFile())return candidate;}catch{}
  }
 }
 private async dependencies(file:{path:string;reference:boolean;text:string},packet:WorkflowContextPacket,signal?:AbortSignal){
  const dependencies:Record<string,unknown>[]=[];
  const matches=[...file.text.matchAll(/\b(from|includeConfig)\s*(['"])([^'"\r\n]+)\2/g)];
  for(const match of matches.slice(0,8)){
   cancelled(signal);const literal=match[3],line=file.text.slice(0,match.index).split('\n').length;
   const hint:Record<string,unknown>={literal,line,kind:match[1],scope:'Conservative literal-source hint; comments and runtime resolution may differ.'};dependencies.push(hint);
   if(!literal.startsWith('.')&&match[1]==='from'){hint.status='UNRESOLVED';packet.unknowns.push(`${file.path}:${line}: external or non-relative dependency ${literal} was not resolved.`);continue;}
   const selected=await this.literalModule(file.path,literal,file.reference);
   if(!selected){hint.status='UNRESOLVED';packet.unknowns.push(`${file.path}:${line}: unavailable, hidden or out-of-root dependency ${literal}.`);continue;}
   try{
    const dependency=await this.source(selected,file.reference,packet);Object.assign(hint,{status:'RESOLVED',path:selected,sha256:dependency.sha256});
    packet.items.push({kind:'dependency',path:selected,reference:file.reference,sha256:dependency.sha256,...window(dependency.text),scope:'Direct literal dependency only; its transitive dependencies were not traversed.'});
   }catch(error:any){hint.status='UNRESOLVED';packet.unknowns.push(`${selected}: ${error.message}`);}
  }
  if(matches.length>8){packet.omitted+=matches.length-8;packet.unknowns.push(`${file.path}: more literal dependencies exist; request the relevant source explicitly.`);}
  return dependencies;
 }
 // Local files are reference material for a new draft. They never authorize
 // public copies. Require a named .nf path or an unambiguous filename.
 private async previewProjectFiles(packet:WorkflowContextPacket,signal?:AbortSignal){
  const request=this.options.requests?.at(-1)??'';
  const names=new Set([...request.matchAll(/(?:^|[\s(\x60"'])((?:\.\/)?[\w-][\w./-]*\.nf)(?=$|[\s),;:\x60"'!?]|\.(?:\s|$))/g)]
   .map(match=>match[1].replace(/^\.\//,'')).filter(path=>path!==this.entry&&path.length<=180&&!path.split('/').some(part=>part.startsWith('.'))));
  if(!names.size)return;
  const previews:NonNullable<WorkflowContextPacket['localPreviews']>=[];
  const used=new Set<string>();
  let candidates:string[]|undefined;
  for(const name of [...names].slice(0,8)){
   cancelled(signal);
   let path=name;
   if(!name.includes('/')){
    candidates??=(await files(this.options.cwd)).map(file=>file.path)
     .filter(path=>path.endsWith('.nf')&&!path.split('/').some(part=>part.startsWith('.')));
    const matches=candidates.filter(file=>posix.basename(file)===name);
    if(matches.length>1){packet.unknowns.push('Multiple project files named '+name+'. Confirm the intended path.');continue;}
    if(!matches.length)continue;
    path=matches[0];
   }
   if(path.length>200||used.has(path))continue;
   try{
    const file=await this.source(path,false,packet);
    previews.push({path,text:file.text.slice(0,700),partial:file.text.length>700});
    used.add(path);
    if(previews.length===3)break;
   }catch{packet.unknowns.push('Could not read the named project file '+path);}
  }
  if(previews.length)packet.localPreviews=previews;
 }
 async prepare(signal?:AbortSignal,orderedRequests=this.options.requests??[]):Promise<WorkflowContextPacket>{
  cancelled(signal);const packet=this.packet('Begin ordinary coding immediately; retrieve additional context only when a concrete interface or diagnostic needs it.');
  const inventory=await inspectSources(this.options.cwd,{path:'.'},this.options.publicSources);packet.fullEvidence.push({kind:'inventory',result:inventory});
  packet.items.push({kind:'inventory',...inventory});
  const entry=this.entry,studio=this.options.studioAuthoringContext;
  const names=new Set(inventory.entries?.filter(item=>item.type==='file').map(item=>item.path));
  // The root inventory is bounded. An entry can also be inside a subfolder.
  // Probe it directly before treating it as missing or staging anything.
  const selected=[entry,'nextflow.config','params.json'];
  if(studio||this.options.entry)for(const path of selected){
   if(await this.projectFileExists(path))names.add(path);
   else names.delete(path);
  }
  const missing=!names.has(entry);
  packet.items.push({kind:'request_identity',count:this.options.requests?.length??0,sha256:sha(JSON.stringify(this.options.requests??[])),authority:'Exact scientist requests remain authoritative; this packet does not paraphrase or replace them.'});
  for(const target of requestedWorkflowInterfaces(this.options.requests??[]))packet.items.push({kind:'requested_workflow',...target,
   action:'This names the workflow interface requested from you. Reuse a real matching definition if present; otherwise implement it as a local named workflow using the actual public components. Do not require this new wrapper name to pre-exist in the reference library. This supplies no implementation or expected output values.'});
  for(const path of selected)if(names.has(path)){
   cancelled(signal);try{
    const file=await this.source(path,false,packet),item:Record<string,unknown>={kind:'source',path,reference:false,sha256:file.sha256,...window(file.text)};packet.items.push(item);
    if(path!=='params.json')item.literalDependencies=await this.dependencies(file,packet,signal);
   }catch(error:any){packet.unknowns.push(`${path}: ${error.message}`);}
  }
  if(missing)packet.unknowns.push(entry+' does not exist yet; create an ordinary editable draft.');
  if(missing&&studio?.requireEntry)await this.previewProjectFiles(packet,signal);
  if(missing){
   // The four bundled documentation lookups are independent of project
   // contents. Keep the same order and checksum checks under parallel I/O.
   const loadExample=async(idiom:typeof starterIdioms[number])=>{
    const documentation=[];
    for(const symbol of idiom.symbols){
     cancelled(signal);
     const page=await readNextflowSymbol(this.options.version,symbol,this.options.docsRoot);
     if(page.status==='PASS')documentation.push({symbol,version:page.version,path:page.path,sha256:page.sha256,startLine:page.startLine,source:page.source});
    }
    if(documentation.length===idiom.symbols.length)return {kind:'starter_idiom',id:idiom.id,code:idiom.code,documentation,scope:'Small public DSL2 teaching example; adapt only when relevant to the scientist request. This does not prescribe additional outputs or certify the candidate.'};
   };
   if(studio){
    const examples=await Promise.all(starterIdioms.map(loadExample));
    for(const item of examples)if(item)packet.items.push(item);
   }else for(const idiom of starterIdioms){
    const item=await loadExample(idiom);
    if(item)packet.items.push(item);
   }
  }

  try{
   const libraries=await inspectSources(this.options.cwd,{reference:true},this.options.publicSources);packet.items.push({kind:'reference_libraries',...libraries});packet.fullEvidence.push({kind:'reference_libraries',reference:true,result:libraries});
   const canPrepare=missing&&(!inventory.partial||!!studio?.requireEntry);
   const {components,missingRequired}=await this.prepareReferences(libraries.libraries??[],packet,signal,canPrepare);
   if(missing&&components.length&&(studio?canPrepare:this.options.focusedFileBatch&&names.has('params.json'))){
    const files=[...new Set(components.flatMap(item=>item.files))];
    const draft:DraftHandoff={...(!studio||studio.requireEntry?{entry}:{}),...(names.has('params.json')?{paramsFile:'params.json'}:{}),copyItems:files.map(path=>({source:path,destination:path})),components:components.map(item=>item.component),
     ...(missingRequired.length?{unresolvedComponents:missingRequired}:{})};
    if(JSON.stringify(draft).length>2300)draft.components=draft.components.map(({outputBindings,...component})=>component);
    if(JSON.stringify(draft).length<=(studio||components.length>3?7200:2300)){
     if(missingRequired.length)packet.partialDraft=draft;
     else packet.draft=draft;
    }
   }
   // Standalone components often expose just a short input name. Include
   // the actual transformation when no caller demonstrates its input shape.
   if(packet.studioSources&&studio?.requireEntry&&(packet.draft||packet.partialDraft)){
    const paths=components.filter(item=>!item.component.publicCaller).flatMap(item=>item.files);
    const previews=[];
    for(const path of new Set(paths)){
     const source=packet.fullEvidence.find(item=>item.kind==='source'&&item.reference&&item.path===path);
     const text=(source?.result as {source?:string}|undefined)?.source;
     if(!text)continue;
     previews.push({path,text:text.slice(0,900),partial:text.length>900});
     if(previews.length===3)break;
    }
    if(previews.length)packet.studioSources.previews=previews;
   }
   if(this.options.focusedFileBatch&&!missing&&components.length){
    const resolved=await this.pendingCallerInclude(entry,signal);
    if(resolved?.kind==='approved'){
     const {source,path,from,replacement,copyItems}=resolved;
     packet.pendingInclude={detail:`${source.path}:${source.line} refers to the absent module '${source.expression}'. ${resolved.names.join(', ')} is available at ${path}.`,
      nextAction:`Stage the verified copy items with copy_reference. Then ${replacement?`replace this include with ${replacement}`:`change only its path to '${from}'`}.`,copyItems};
    }
   }
   if(missingRequired.length)packet.items.push({kind:'requested_workflow',unresolvedComponents:missingRequired.map(item=>item.symbol),
    lookups:missingRequired.map(item=>item.lookup),
    action:'Resolve these explicitly requested component interfaces with a focused public lookup. Reuse verified public bindings and write the requested workflow around them.'});
  }catch(error:any){if(signal?.aborted)throw new Error('Cancelled');packet.unknowns.push(`Public reference inventory unavailable: ${error.message}`);}
  packet.unknowns.push('Preparation read the project root, bounded explicit component hints and selected direct dependencies. No library-wide index, runtime values or semantic proof was produced.');
  packet.status=packet.unknowns.length?'PARTIAL':'OBSERVED';
  const localSource=packet.items.filter(item=>item.kind==='source'&&!item.reference&&String(item.path).endsWith('.nf')).map(item=>String(item.text??'')).join('\n');
  const relevant=new Set<string>();
  for(const item of packet.items){
   const text=String(item.text??'');
   if(/\binclude\s*\{/.test(text))relevant.add('includes');
   if(/\btake\s*:/.test(text))relevant.add('positional_inputs');
   if(/\bemit\s*:/.test(text))relevant.add('named_outputs');
  }
  cancelled(signal);
  const operators=await prepareOperators({version:this.options.version,parser:this.options.parser,docsRoot:this.options.docsRoot,
   request:orderedRequests.at(-1)??'',priorRequests:orderedRequests.slice(0,-1),projectSource:localSource});
  if(!operators.catalog.length)packet.unknowns.push('The pinned operator reference is unavailable for this release. Operator syntax could not be prepared.');
  const supporting=await this.facts([...relevant]);
  const facts=[...operators.facts,...supporting];
  packet.fullEvidence.push(...facts.map(result=>({kind:'semantic_fact',result})));
  const visible:NonNullable<WorkflowContextPacket['facts']>=[];
  const compact=(fact:RepairFact)=>({id:fact.id,subject:fact.subject,statement:fact.statement,sourceRefs:fact.sourceRefs.map(ref=>({path:ref.path,sha256:ref.sha256,startLine:ref.startLine,endLine:ref.endLine}))});
  // Reserve summaries and source locations before adding optional teaching
  // examples. A long first example must not crowd out later operators.
  for(const fact of facts){
   const view=compact(fact);
   if(JSON.stringify([...visible,view]).length<=2700)visible.push(view);
  }
  for(const fact of operators.facts){
   const view=visible.find(row=>row.subject===fact.subject);
   if(!view||!fact.example)continue;
   view.example={code:fact.example.code};
   if(JSON.stringify(visible).length>2700)delete view.example;
  }
  packet.facts=visible;
  if(operators.mentioned.length){
   const names=operators.mentioned.map(mention=>mention.name);
   packet.operatorDocs={names,omitted:operators.facts.filter(fact=>!visible.some(row=>row.subject===fact.subject)).map(fact=>fact.subject),
    unresolved:names.filter(name=>!operators.facts.some(fact=>fact.subject===name)),retrieval:{tool:'workflow_context',kind:'docs',by:'symbol'}};
  }
  if(packet.draft){
   const paths=new Set(packet.draft.copyItems.map(item=>item.source)),before=packet.items.length;
   packet.items=packet.items.filter(item=>item.kind!=='starter_idiom'&&item.kind!=='source_search'&&!(item.reference&&typeof item.path==='string'&&paths.has(item.path)));
   packet.omitted+=before-packet.items.length;
  }
  return boundContextPacket(packet,6000,true);
 }
 private async requestedRepository(libraries:string[],packet:WorkflowContextPacket){
  const text=(this.options.requests??[]).join('\n');
  const names=new Set([...text.matchAll(/\b([a-z][a-z0-9_-]*)(?:['’]s)?\s+(?:library|repository|pipeline)\b/gi)].map(match=>match[1].toLowerCase()));
  for(const match of text.matchAll(/\b(?:[Uu]se|[Rr]un|[Ss]tage|[Rr]euse|approved|with|via)\s+(?:the\s+|approved\s+)?([a-z][a-z0-9_-]*)\s+`?[A-Z][A-Z0-9_]+\b/g))
   names.add(match[1]);
  if(!names.size)return;
  // Bundled nf-core snapshots contain individual repositories one level down.
  // Read only directory names before searching a scientist-named repository.
  const paths:string[]=[];
  for(const library of libraries){
   const listing=await inspectSources(this.options.cwd,{reference:true,library},this.options.publicSources);
   for(const entry of listing.entries??[])if(entry.type==='directory'&&names.has(posix.basename(entry.path).toLowerCase()))paths.push(entry.path);
  }
  if(!paths.length||new Set(paths.map(path=>posix.basename(path).toLowerCase())).size>1)return;
  paths.sort();
  if(paths.length>1)packet.unknowns.push(`Multiple public snapshots contain the named repository. Preparation selected ${paths[0]} in path order; other snapshots remain available by path.`);
  return paths[0];
 }
 private async studioCandidates(libraries:string[],text:string,packet:WorkflowContextPacket,signal?:AbortSignal){
  const words=new Set(text.toLowerCase().split(/[^a-z0-9]+/).filter(word=>word.length>2));
  const score=(path:string)=>posix.basename(path,'.nf').toLowerCase().split(/[^a-z0-9]+/)
   .filter(word=>words.has(word)).length;
  const paths:string[]=[];
  // Bounded discovery is only a starting point for the model. Never copy a
  // ranked search result unless the requested declaration resolves uniquely.
  for(const library of libraries){
   const queue=[library];
   for(let index=0;index<queue.length&&index<6;index++){
    cancelled(signal);
    const request={reference:true,library,path:queue[index]};
    const result=await inspectSources(this.options.cwd,request,this.options.publicSources);
    packet.fullEvidence.push({kind:'component_inventory',request,reference:true,result});
    for(const entry of result.entries??[]){
     if(entry.type==='file'&&entry.path.endsWith('.nf'))paths.push(entry.path);
     else if(entry.type==='directory'&&queue.length<100)queue.push(entry.path);
    }
    if(!index){
     const rank=(path:string)=>2*score(path)+Number(/\/(?:steps|modules|workflows)$/.test(path));
     const children=queue.splice(1);
     queue.push(...children.sort((a,b)=>rank(b)-rank(a)));
    }
   }
  }
  return paths.sort((a,b)=>score(b)-score(a)||a.localeCompare(b)).filter(path=>path.length<=150).slice(0,10);
 }

 private async prepareReferences(libraries:string[],packet:WorkflowContextPacket,signal:AbortSignal|undefined,emptyEntry:boolean){
  const requests=this.options.requests??[];
  const repository=await this.requestedRepository(libraries,packet);
  const repositoryName=repository&&posix.basename(repository);
  const bundle=repository?.split('/')[0];
  const authoredNames=new Set(requestedWorkflowInterfaces(requests).map(item=>item.name.toLowerCase()));
  for(const request of requests)for(const match of request.matchAll(/\bfrom\s+[`]?([A-Za-z_]\w*)[`]?\s+taking\b/gi))authoredNames.add(match[1].toLowerCase());
  const names=repositoryName?[...libraries,repositoryName]:libraries;
  const studio=this.options.studioAuthoringContext;
  const plan=studio&&studioSourcePlan(requests.at(-1)??'',studio.discussion,names);
  const hints=(studio?plan?.hints??[]:sourceHints(requests,names))
   .filter(hint=>!authoredNames.has(hint.query.toLowerCase()))
   .map(hint=>hint.library===repositoryName?{...hint,library:bundle}:hint),selected=new Map<string,boolean>();
  const components:Array<{component:DraftComponent;files:string[]}>=[];
  const resolvedImplementations=new Map<string,Set<string>>();
  if(plan){
   const scoped=plan.scope.map(name=>name===repositoryName?bundle!:name);
   packet.studioSources={previous:plan.previous,libraries:scoped,candidates:[],symbols:hints.map(h=>h.query).slice(0,8)};
   if(!hints.length&&scoped.length){
    const candidates=await this.studioCandidates(scoped,[...plan.previous,...requests].join(' '),packet,signal);
    packet.studioSources.candidates=candidates;
    packet.studioSources.previews=[];
    // Show a few source excerpts immediately. A candidate is never consent
    // to copy a particular file. Keep the rest discoverable by exact path.
    for(const path of candidates.slice(0,3)){
     cancelled(signal);
     try{
      const file=await this.source(path,true,packet);
      packet.studioSources.previews.push({path,text:file.text.slice(0,900),partial:file.text.length>900});
      // Make exact interfaces available for the first write. Ranking a path
      // never stages it. Only a matching import in the saved entry can do so.
      if(!emptyEntry||!studio?.requireEntry||!plan.offerImports)continue;
      const inspected=await this.interfaces({kind:'interface',path,reference:true},packet,signal);
      if(inspected.file.sha256!==file.sha256)continue;
      const symbols=inspected.result.definitions?.filter((d:any)=>!d.hasError&&d.name&&
       (d.type==='process_definition'||d.type==='workflow_definition')).map((d:any)=>d.name)??[];
      const stem=posix.basename(path,'.nf');
      const symbol=symbols.includes(stem)?stem:symbols.length===1?symbols[0]:undefined;
      if(!symbol)continue;
      const offer=await this.draftComponent(inspected,[path],symbol,packet,signal);
      if(offer&&offer.files.every(name=>name.startsWith(scoped[0]+'/'))){
       (packet.studioSources.offers??=[]).push({component:offer.component,files:offer.files});
      }
     }catch{cancelled(signal);packet.unknowns.push('Could not prepare candidate '+path);}
    }
   }
  }
  const required=this.options.focusedFileBatch||studio?hints.filter(hint=>hint.required):[];
  const chosen=required.length?required.slice(0,8):hints.slice(0,2);
  const missingRequired=new Set(required.map(hint=>hint.query));
  if(hints.length>chosen.length){
   packet.omitted+=hints.length-chosen.length;
   packet.unknowns.push(required.length?'Automatic preparation omitted lower-priority component hints. Their sources remain available through workflow_context.':'Automatic preparation selected two explicit component hints; further named components remain available through workflow_context.');
  }
  for(const hint of chosen){
   cancelled(signal);
   const implementationKey=(name:string)=>JSON.stringify([hint.library,name.toLowerCase()]);
   if(!hint.exact&&resolvedImplementations.get(implementationKey(hint.query))?.size===1){
    missingRequired.delete(hint.query);
    continue;
   }
   try{
    const scopedRepository=repository&&(!hint.library||hint.library===bundle)?repository:undefined;
    const request:ContextRequest={query:hint.query,reference:true,...(hint.library?{library:hint.library}:{}),...(scopedRepository?{path:scopedRepository}:{})};
    if(hint.exact){
     const paths=await approvedDeclarationPaths(hint.query,this.options.publicSources,hint.library,scopedRepository);
     packet.fullEvidence.push({kind:'component_declaration_search',reference:true,request,result:{paths}});
     if(paths?.length!==1){packet.unknowns.push(`Could not uniquely resolve the requested declaration ${hint.query}. Use an exact public interface lookup.`);continue;}
     const path=paths[0],key=JSON.stringify([path,hint.query]);
     const inspected=await this.interfaces({kind:'interface',path,reference:true,symbol:hint.query},packet,signal,paths);
     const component=await this.draftComponent(inspected,paths,hint.query,packet,signal);
     selected.set(key,!!component);
     if(!component)continue;
     if(!components.some(item=>item.component.path===path&&item.component.workflow===component.component.workflow))components.push(component);
     for(const name of component.implementedProcesses){
      const key=implementationKey(name),owners=resolvedImplementations.get(key)??new Set<string>();
      owners.add(path+':'+component.component.workflow);
      resolvedImplementations.set(key,owners);
     }
     missingRequired.delete(hint.query);
     continue;
    }
    const result=await inspectSources(this.options.cwd,{...request,offset:0,maxChars:12000},this.options.publicSources);
    packet.fullEvidence.push({kind:'source_search',reference:true,request,result});
    const omittedMatches=Math.max(0,(result.matches?.length??0)-6);packet.omitted+=omittedMatches;
    packet.items.push({kind:'source_search',automatic:true,request,matches:result.matches?.slice(0,6),partial:result.partial||omittedMatches>0||undefined});
    if(omittedMatches)packet.unknowns.push(`Component hint ${hint.query}: only six search excerpts were projected; the complete bounded search remains in retained evidence.`);
    if(result.partial){packet.unknowns.push(`Component hint ${hint.query}: source matches were partial; omitted sources are not evidence of absence.`);packet.omitted++;}
    const declaration=new RegExp('^\\s*(?:process|workflow|def)\\s+('+escaped(hint.query)+')\\b','i');
    const candidates=[...new Set((result.matches??[]).filter(match=>match.path.endsWith('.nf')).sort((a,b)=>Number(declaration.test(b.text))-Number(declaration.test(a.text))||a.path.localeCompare(b.path)||a.line-b.line).map(match=>match.path))];
    const exactPaths=[...new Set((result.matches??[]).filter(match=>match.path.endsWith('.nf')&&declaration.test(match.text)).map(match=>match.path))];
    const ambiguous=exactPaths.length>1;
    if(ambiguous)packet.unknowns.push(`Multiple exact declarations for ${hint.query}: ${exactPaths.slice(0,3).join(', ')}. Resolve the requested component before automatic staging.`);
    const path=exactPaths[0]??candidates[0];
    if(!path){packet.unknowns.push(`No public Nextflow source was selected for the explicit hint ${hint.query}; ordinary coding remains available.`);continue;}
    if(candidates.length>1){packet.omitted+=candidates.length-1;packet.unknowns.push(`Component hint ${hint.query}: one of ${candidates.length} matching sources was selected. Other paths are search hits with unverified bindings.`);}
    const definition=(result.matches??[]).filter(match=>match.path===path).map(match=>declaration.exec(match.text)?.[1]).find(Boolean);
    const key=JSON.stringify([path,definition??null]);
    if(selected.has(key)){
     if(selected.get(key))missingRequired.delete(hint.query);
     continue;
    }
    const inspected=await this.interfaces({kind:'interface',path,reference:true,...(definition?{symbol:definition}:{})},packet,signal,candidates);
    const component=this.options.focusedFileBatch&&!ambiguous?await this.draftComponent(inspected,candidates,definition,packet,signal):undefined;
    selected.set(key,!!component);
    if(component){
     if(!components.some(item=>item.component.path===component.component.path&&item.component.workflow===component.component.workflow))
      components.push(component);
     missingRequired.delete(hint.query);
    }
   }catch(error:any){if(signal?.aborted)throw new Error('Cancelled');packet.unknowns.push(`Automatic component hint ${hint.query}: ${error.message}. Continue drafting or request focused source context.`);}
  }
  return {components,missingRequired:required.filter(hint=>missingRequired.has(hint.query)).map(hint=>({symbol:hint.query,
   lookup:{tool:'workflow_context',reference:true,library:hint.library,...(hint.exact?{kind:'interface' as const,symbol:hint.query}:
    {kind:'source' as const,query:hint.query})}}))};
 }
 private async draftComponent(inspected:{file:{path:string;text:string;sha256:string;reference:boolean};result:any;literalDependencies:Record<string,unknown>[]},
  candidates:string[],symbol:string|undefined,packet:WorkflowContextPacket,signal?:AbortSignal){
  const {file,result,literalDependencies}=inspected,stem=posix.basename(file.path,'.nf');
  if(!symbol||result.status!=='ANALYSED'||result.sourceSha256!==file.sha256||!candidates.includes(file.path))return;
  const workflows=(result.definitions??[]).filter((d:any)=>d.type==='workflow_definition'&&!d.hasError);
  const entry=workflows.find((d:any)=>d.name===null);
  const wrapper=workflows.find((d:any)=>d.name===stem);
  const processDefinition=(result.definitions??[]).find((d:any)=>d.type==='process_definition'&&d.name===symbol&&!d.hasError);
  const callsIn=(d:any)=>(result.calls??[]).filter((call:any)=>!call.hasError&&call.startByte>=d.startByte&&call.endByte<=d.endByte);
  const wrapped=wrapper&&entry&&(wrapper.name===symbol||callsIn(wrapper).some((call:any)=>call.function===symbol));
  const standalone=this.options.studioAuthoringContext&&!wrapped&&workflows.find((d:any)=>d.name===symbol);
  const declaration=wrapped?wrapper:standalone||processDefinition;
  if(!declaration)return;
  const caller=wrapped?executableCaller(file,{...result,calls:callsIn(entry)},declaration.name,true):undefined;
  const takes=declaration.sections.find((s:any)=>s.type===(wrapped||standalone?'take_section':'input_section'))?.text?.trim()??'';
  const output=declaration.sections.find((s:any)=>s.type===(wrapped||standalone?'emit_section':'output_section'));
  let emits=output?.text?.trim()??'';
  if(!wrapped&&!standalone&&emits.length>420){
   const wanted=new Set((this.options.requests??[]).flatMap(request=>[...request.matchAll(new RegExp(`\\b${escaped(symbol)}\\.out\\.([A-Za-z_]\\w*)\\b`,'g'))].map(match=>match[1])));
   const selected=(output?.entries??[]).filter((entry:{port?:string})=>entry.port&&wanted.has(entry.port));
   if(wanted.size&&selected.length===wanted.size&&new Set(selected.map((entry:{port?:string})=>entry.port)).size===wanted.size){
    const bytes=Buffer.from(file.text);
    emits='output: // requested ports only\n'+selected.map((entry:{startByte:number;endByte:number})=>
     bytes.subarray(entry.startByte,entry.endByte).toString('utf8').trim()).join('\n');
   }
  }
  // Process outputs can be aligned in columns. Keep the whole declaration
  // when it fits the draft packet rather than dropping the component.
  if((wrapped&&!caller)||takes.length>240||emits.length>(wrapped?240:420))return;
  const imports=result.includes??[];
  if(!imports.every((include:any)=>literalDependencies.some(dep=>dep.literal===include.module&&dep.status==='RESOLVED')))return;
  const entryHelpers:DraftComponent['entryHelpers']=[];
  // Receiver methods are already represented in the caller's source. Only
  // unqualified calls need a declaration imported from a helper module.
  for(const name of new Set<string>((wrapped?callsIn(entry):[]).filter((call:any)=>!call.receiver)
   .map((call:any)=>call.function).filter((name:string)=>name!==declaration.name&&!isNextflowBuiltin(name)))){
   const bindings=imports.flatMap((include:any)=>include.items.filter((binding:any)=>(binding.alias??binding.name)===name).map((binding:any)=>({module:include.module,symbol:binding.name})));
   if(bindings.length!==1)return;
   const binding=bindings[0],paths=[...new Set(literalDependencies.filter(dep=>dep.literal===binding.module&&dep.status==='RESOLVED').map(dep=>dep.path))];
   if(paths.length!==1||typeof paths[0]!=='string')return;
   entryHelpers.push({symbol:binding.symbol,path:paths[0],...(binding.symbol!==name?{calledAs:name}:{})});
  }
  const sources=new Set([file.path]),pending=[...literalDependencies];
  for(let i=0;i<pending.length;i++){
   const dependency=pending[i];
   if(dependency.status!=='RESOLVED'||typeof dependency.path!=='string')return;
   if(sources.has(dependency.path))continue;
   if(sources.size>=6)return;
   sources.add(dependency.path);
   const child=await this.source(dependency.path,true,packet);
   if(child.sha256!==dependency.sha256)return;
   const before=packet.unknowns.length,children=await this.dependencies(child,packet,signal);
   if(packet.unknowns.length!==before)return;
   pending.push(...children);
  }
  const outputBindings=wrapped||standalone?directOutputBindings(file.text,result,declaration):[];
  const component:DraftComponent={path:file.path,sha256:file.sha256,workflow:declaration.name,takes,emits,entryHelpers,
   ...(caller?{publicCaller:caller.expression}:standalone?{}:{declarationKind:'process'}),...(outputBindings.length?{outputBindings}:{})};
  const implementedProcesses:string[]=wrapped||standalone?(result.definitions??[]).filter((definition:any)=>
   definition.type==='process_definition'&&!definition.hasError&&callsIn(declaration).some((call:any)=>
    !call.receiver&&!call.possibleLocalBinding&&call.function===definition.name)).map((definition:any)=>definition.name):[declaration.name];
  return {component,files:[...sources],implementedProcesses};
 }
 /** Qualify a fixture alternative from the active public request and the
  * exact approved process body before suggesting any source substitution. */
 async approvedTaskStub(command:string,signal?:AbortSignal){
  if(!/^[A-Za-z0-9_][\w.-]{0,80}$/.test(command))return;
  const request=(await this.options.repairRequests?.()??this.options.requests??[]).at(-1);
  if(!request)return;
  const {libraries=[]}=await inspectSources(this.options.cwd,{reference:true},this.options.publicSources);
  const tool=command.replace(/\.[A-Za-z]+$/,'').toLowerCase();
  const hints=sourceHints([request],libraries).filter(hint=>hint.exact&&hint.library&&hint.query.split('__').at(-1)?.toLowerCase()===tool);
  if(hints.length!==1)return;
  const [hint]=hints,paths=await approvedDeclarationPaths(hint.query,this.options.publicSources,hint.library);
  if(paths?.length!==1)return;
  const [path]=paths,packet=this.packet('Approved fixture component for the reported missing task command.');
  const inspected=await this.interfaces({kind:'interface',path,reference:true,symbol:hint.query},packet,signal,paths);
  const prepared=await this.draftComponent(inspected,paths,hint.query,packet,signal);
  if(!prepared)return;
  const {file,result}=inspected,bytes=Buffer.from(file.text);
  const commands=new RegExp(`^\\s*${escaped(command)}(?=\\s|$)`,'m');
  const inStub=new RegExp(`(^|[^\\w./-])${escaped(command)}(?![\\w./-])`);
  const sourceFor=(section:any)=>section?bytes.subarray(section.startByte,section.endByte).toString():'';
  const matches=(result.definitions??[]).filter((definition:any)=>{
   if(definition.type!=='process_definition'||definition.hasError||!prepared.implementedProcesses.includes(definition.name))return false;
   const script=definition.sections.find((section:any)=>section.type==='script_section');
   const stub=definition.sections.find((section:any)=>section.type==='stub_section');
   return commands.test(sourceFor(script))&&stub&&!inStub.test(sourceFor(stub));
  });
  if(matches.length>1)return;
  // A requested tool can have a differently named production executable.
  // Identify the fixture route only through the exact named component and
  // a parsed stub on the process that its workflow actually calls.
  const named=matches.length?matches:(result.definitions??[]).filter((definition:any)=>{
   if(definition.type!=='process_definition'||definition.hasError||definition.name?.toLowerCase()!==tool||
      !prepared.implementedProcesses.includes(definition.name))return false;
   const script=definition.sections.find((section:any)=>section.type==='script_section');
   const stub=definition.sections.find((section:any)=>section.type==='stub_section');
   return !!script&&!!stub&&!stub.hasError&&!inStub.test(sourceFor(stub));
  });
  if(named.length!==1)return;
  return {component:prepared.component,files:prepared.files,process:named[0].name,fullEvidence:packet.fullEvidence};
 }
 async inspect(args:WorkflowContextArgs={},signal?:AbortSignal,evidenceId?:string):Promise<WorkflowContextPacket>{
  cancelled(signal);const packet=this.packet('Batched source, interface and pinned documentation evidence.');
  const requests=args.requests??[args];
  if(!Array.isArray(requests)||requests.length>12)throw new Error('Provide at most 12 independent requests per context batch');
  const fileBatch=this.options.focusedFileBatch&&requests.length>1;
  const answers:FileAnswer[]=[];
  for(const [index,input] of requests.entries()){
   const start=packet.items.length;
   cancelled(signal);
   let request=input;
   if(!request||typeof request!=='object'||Array.isArray(request))throw new Error('Each context request must be an object');
   try{
    request=this.canonicalFileRequest(request);
    if(request.kind==='graph'){
     const file=request.path??request.file??request.entry??this.entry,symbol=request.symbol??request.query;
     const missingEntry=file===this.entry&&!await this.projectFileExists(file);
     if((request.reference||missingEntry)&&symbol&&/^[A-Za-z_][\w-]*$/.test(symbol)){
      const {libraries=[]}=await inspectSources(this.options.cwd,{reference:true},this.options.publicSources);
      const library=request.library??sourceHints(this.options.requests??[],libraries).find(hint=>hint.query.toLowerCase()===symbol.toLowerCase())?.library;
      request={kind:'source',reference:true,query:symbol,library};
     }else{
      if(request.reference)throw Error('Request the exact public component symbol or source path');
      if(!this.options.graph)throw Error('Focused project graph callback is unavailable');
      await this.checkPath(file,false);
      const result=await this.options.graph({...request,path:file,file},signal);
      packet.fullEvidence.push({kind:'graph',request,result});packet.items.push({kind:'graph',request,result});continue;
     }
    }
    if(request.kind==='docs'){await this.docs(request,packet,signal);continue;}
    if(request.kind==='interface'){
     const symbolic=request.symbol&&/^[A-Za-z_]\w*$/.test(request.symbol)&&!request.path&&!request.file&&!request.entry;
     const missingEntry=symbolic&&!request.reference&&!await this.projectFileExists(this.entry);
     if(symbolic&&(request.reference||missingEntry))await this.symbolicInterface(request,packet,signal);
     else await this.interfaces(request,packet,signal);
     continue;
    }
    if(request.path&&request.path!=='.'){
     const selected=await this.checkPath(request.path,request.reference??false);
     if(!request.reference&&!request.library&&input.path===request.path&&/^reference\/[\w/-]+\.mdx?$/.test(request.path)){
      const local=await lstat(selected).catch((error:NodeJS.ErrnoException)=>{if(error.code!=='ENOENT')throw error;});
      if(!local){
       await this.docs({kind:'docs',path:request.path,startLine:request.startLine},packet,signal,true).catch(()=>cancelled(signal));
       if(packet.items.length>start)continue;
      }
     }
    }
    const result=await inspectSources(this.options.cwd,request,this.options.publicSources);
    if(result.source!==undefined&&request.path){
     const file=await this.source(request.path,request.reference??false,packet);
     const item:Record<string,unknown>={kind:'source',path:file.path,reference:file.reference,sha256:file.sha256,unchangedSincePrevious:file.unchangedSincePrevious,...window(file.text,request.startLine,request.query??request.symbol)};packet.items.push(item);
     if(/\.(nf|config)$/.test(file.path))item.literalDependencies=await this.dependencies(file,packet,signal);
    }else{
     packet.fullEvidence.push({kind:'source_search',reference:request.reference,request,result});
     const omitted=Math.max(0,(result.matches?.length??0)-10)+Math.max(0,(result.files?.length??0)-40)+Math.max(0,(result.entries?.length??0)-40);
     if(request.reference&&request.query&&!result.matches?.length){
      const terms=new Set(request.query.match(/[A-Za-z_]\w*/g)??[]);
      for(const target of requestedWorkflowInterfaces(this.options.requests??[]).filter(workflow=>terms.has(workflow.name))){
       packet.items.push({kind:'requested_workflow',...target,
        action:'This search returned no matching source in its scanned scope. The name is a requested workflow interface. Define it locally with the verified underlying components if a reusable definition is unavailable.'});
      }
     }
     const noMatch=request.query&&!result.partial&&result.matches?.length===0;
     packet.items.push({kind:'source_search',request,...result,matches:result.matches?.slice(0,10).map(match=>({...match,text:match.text.slice(0,650)})),files:result.files?.slice(0,40),entries:result.entries?.slice(0,40),partial:!!result.partial||omitted>0,
      ...(noMatch?{detail:'No matching source in the scanned scope. Use one exact symbol or an approved relative path.'}:{})});packet.omitted+=omitted;
     if(result.partial||omitted)packet.unknowns.push('The source search/listing was partial; omitted matches are not evidence of absence.');
    }
   }catch(error:any){cancelled(signal);packet.unknowns.push(`${request.kind??'source'} ${request.path??request.query??''}: ${error.message}`);}
   finally{
    const kind=request.kind??'source';
    if(fileBatch&&request.path&&(kind==='interface'||kind==='source'&&!request.query)){
     const added=packet.items.slice(start);
     // A directory listing is a search result. Other files in the same batch
     // still get their individual answers when a directory is also requested.
     if(!added.some(item=>item.kind==='source_search'||item.kind==='docs')){
      answers.push({index,request,answer:added.find(item=>item.kind===kind&&item.path===request.path)});
     }

    }
   }
  }
  packet.status=!packet.items.length?'BLOCKED':packet.unknowns.length?'PARTIAL':'OBSERVED';
  const view=boundContextPacket(packet,args.budget);
  if(answers.length){
   const budget=Math.max(2000,Math.min(24000,Number.isFinite(args.budget)?args.budget!:12000));
   return focusedFileAnswers(view,answers,budget,evidenceId);
  }
  return view;
 }
 private async symbolicInterface(request:ContextRequest,packet:WorkflowContextPacket,signal?:AbortSignal){
  const symbol=request.symbol!;
  const requests=this.options.requests??[];
  const {libraries=[]}=await inspectSources(this.options.cwd,{reference:true},this.options.publicSources);
  const library=request.library??sourceHints(requests,libraries).find(hint=>hint.query.toLowerCase()===symbol.toLowerCase())?.library;
  const lower=symbol.toLowerCase();
  const exact=await approvedDeclarationPaths(symbol,this.options.publicSources,library);
  const name=exact?.length===0?lower:symbol;
  const paths=name===symbol?exact:await approvedDeclarationPaths(name,this.options.publicSources,library);
  if(paths?.length===1){
   const before=packet.items.length;
   await this.interfaces({...request,path:paths[0],reference:true,symbol:name},packet,signal,paths);
   const definitions=packet.items.slice(before).find(item=>item.kind==='interface')?.definitions;
   if(Array.isArray(definitions)&&definitions.length===1)return;
   packet.items.splice(before);
   packet.unknowns.push(`The approved source does not establish one declaration of ${name}.`);
   return;
  }
  const local=requestedWorkflowInterfaces(requests).filter(item=>item.name.toLowerCase()===lower);
  if(paths?.length===0&&local.length===1){
   packet.items.push({kind:'requested_workflow',...local[0],
    action:'Define this requested workflow locally when no verified reusable implementation is staged. Use the approved components for its inputs and outputs.'});
   return;
  }
  packet.unknowns.push(paths?.length?
   `Multiple approved declarations match ${symbol}. Specify the source path or library.`:
   paths?`No exact approved declaration matched ${symbol} in this scope.`:
   `The approved lookup did not establish a unique declaration for ${symbol}.`);
 }
 private async docs(request:ContextRequest,packet:WorkflowContextPacket,signal?:AbortSignal,exactFallback=false){
  if(request.path){
   const symbol=request.startLine===undefined?(request.symbol??(/^[A-Za-z_]\w*$/.test(request.query??'')?request.query:undefined)):undefined;
   const located=symbol?await readNextflowSymbol(this.options.version,symbol,this.options.docsRoot,this.options.parser):undefined;
   const heading=located?.status==='PASS'&&located.path===request.path?located:undefined;
   const result=heading??await readNextflowDoc(this.options.version,request.path,request.startLine,this.options.docsRoot,undefined,this.options.parser);
   if(exactFallback&&result.status!=='PASS')return;
   packet.fullEvidence.push({kind:'docs',request,result});
   if((exactFallback||heading)&&result.status==='PASS'){
    const text=result.text??'', page=text.slice(0,900);
    const lastBreak=page.length<text.length?page.lastIndexOf('\n'):-1;
    const excerpt=lastBreak>0?page.slice(0,lastBreak):page;
    const startLine=result.startLine??1,endLine=startLine+excerpt.split('\n').length-1;
    const lastLine=(heading?result.endLine:result.totalLines)??endLine;
    packet.items.push({kind:'docs',status:'PASS',path:result.path,source:result.source,version:result.version,revision:result.revision,sha256:result.sha256,
     startLine,endLine,text:excerpt,partial:result.partial||excerpt.length<text.length,
     ...(heading?{match:'exact_heading'}:{}),
     ...((lastBreak>0||page.length===text.length)&&endLine<lastLine?{next:{kind:exactFallback?'source':'docs',path:result.path,startLine:endLine+1}}:{})});
    return;
   }
   packet.items.push({kind:'docs',...result,text:result.text?.slice(0,4000),examples:result.examples?.slice(0,2).map(example=>({...example,text:example.text.slice(0,1600),partial:example.partial||example.text.length>1600})),partial:result.partial||!!result.text&&result.text.length>4000});
   if((result.examples?.length??0)>2)packet.omitted+=(result.examples?.length??0)-2;
   if(result.status==='BLOCKED')packet.unknowns.push(result.detail??'Pinned documentation unavailable.');return;
  }
  if(request.symbol){
   const exact=await readNextflowSymbol(this.options.version,request.symbol,this.options.docsRoot,this.options.parser);
   if(exact.status==='PASS'){
    packet.fullEvidence.push({kind:'docs',request,result:exact});packet.items.push({kind:'docs',...exact,text:exact.text?.slice(0,4000),examples:exact.examples?.filter(example=>example.path.endsWith('.nf')).slice(0,1).map(example=>({...example,text:example.text.slice(0,1800),partial:example.partial||example.text.length>1800})),match:'exact_heading'});return;
   }
  }
  if(!request.query?.trim())throw new Error('Provide a concise documentation query or a pinned document path');
  const search=await searchNextflowDocs(this.options.version,request.query,this.options.docsRoot,this.options.parser);packet.fullEvidence.push({kind:'docs_search',request,result:search});packet.items.push({kind:'docs_search',...search,matches:search.matches?.slice(0,3)});packet.omitted+=Math.max(0,(search.matches?.length??0)-3);
  cancelled(signal);const first=search.matches?.[0];
  if(first)await this.docs({kind:'docs',path:first.path,startLine:first.startLine},packet,signal);
  else packet.unknowns.push(search.detail);
 }
 private async referenceCaller(target:string,symbol:string,candidates:string[],workflowOnly:boolean,packet:WorkflowContextPacket,signal?:AbortSignal):Promise<SourceCaller|undefined>{
  // The selected library is the outer boundary. A repository's nearer Nextflow
  // config narrows it further for snapshots containing multiple workflows.
  const library=target.includes('/')?target.split('/')[0]:'.';
  let owner=posix.dirname(target);
  while(owner!==library&&owner!=='.'){
   const config=await this.checkPath(posix.join(owner,'nextflow.config'),true);
   if(await lstat(config).then(stat=>stat.isFile(),()=>false))break;
   owner=posix.dirname(owner);
  }
  const eligible=candidates.filter(path=>path!==target&&(owner==='.'||path.startsWith(owner+'/')));
  for(const path of eligible.slice(0,4)){
   cancelled(signal);
   const file=await this.source(path,true,packet);
   const parsed:any=await inspectNextflow(this.options.publicSources,path,false);
   if(parsed.sourceSha256!==file.sha256||parsed.status!=='ANALYSED')continue;
   const imports=(parsed.includes??[]).flatMap((inc:any)=>inc.items.map((item:any)=>({...item,local:item.alias??item.name,module:inc.module,line:inc.startLine})));
   for(const binding of imports.filter((item:any)=>item.name===symbol&&typeof item.module==='string'&&/^(?:\.\.?\/)/.test(item.module))){
    if(imports.filter((item:any)=>item.local===binding.local).length!==1||parsed.definitions.some((def:any)=>def.name===binding.local))continue;
    if(await this.literalModule(path,binding.module,true)!==target)continue;
    const call=executableCaller(file,parsed,binding.local,workflowOnly);
    if(call){
     packet.fullEvidence.push({kind:'caller',reference:true,path,sha256:file.sha256,result:{target,symbol,binding,call}});
     return {...call,includeLine:binding.line,alias:binding.local};
    }
   }
  }
 }
 private async interfaces(request:ContextRequest,packet:WorkflowContextPacket,signal?:AbortSignal,candidates?:string[]){
  const path=request.path??request.entry??this.entry,reference=request.reference??false;
  const file=await this.source(path,reference,packet);
  packet.items.push({kind:'source',path,reference,sha256:file.sha256,...window(file.text,request.startLine,request.symbol)});
  const literalDependencies=await this.dependencies(file,packet,signal);
  // A single-file CST query cannot follow imports into hidden reference snapshots.
  // Broader project extraction is opt-in through a concrete entry, never Graphify.
  let result:any;
  if(!reference&&request.entry){
   await this.checkPath(request.entry,false);this.graph??=new SourceGraph(this.options.cwd);
   result=await this.graph.query({entry:request.entry,file:path,symbol:request.symbol,structureOnly:true,export:true},signal);
  }else result=await inspectNextflow(reference?this.options.publicSources:this.options.cwd,path,false);
  cancelled(signal);packet.fullEvidence.push({kind:'interface',reference,path,sha256:file.sha256,request,result});
  const definitions=Array.isArray(result.definitions)?result.definitions:undefined;
  const selected=definitions?.filter((definition:any)=>!request.symbol||definition.name===request.symbol);
  const compactDefinitions=selected?.slice(0,4).map((definition:any)=>({name:definition.name,kind:definition.kind??definition.type,startLine:definition.startLine,endLine:definition.endLine,parameters:definition.parameters,sections:definition.sections?.filter((section:any)=>/input|output|take|emit/.test(section.type)).map((section:any)=>({type:section.type,text:section.text?.slice(0,700),entries:section.entries?.slice(0,8).map((entry:any)=>({name:entry.name,type:entry.type,value:typeof entry.value==='string'?entry.value.slice(0,180):entry.value,text:entry.text?.slice(0,180),startLine:entry.startLine}))}))}));
  if((selected?.length??0)>4)packet.omitted+=(selected?.length??0)-4;
  const nodes=Array.isArray(result.extraction?.nodes)?result.extraction.nodes:[];
  const targets=new Set(nodes.filter((node:any)=>node.type?.endsWith('_definition')&&(!request.symbol||node.label===request.symbol)&&node.source_file===path).map((node:any)=>node.id));
  const calls=new Set((result.extraction?.edges??[]).filter((edge:any)=>edge.relation==='calls'&&targets.has(edge.target)).map((edge:any)=>edge.source));
  const callers=nodes.filter((node:any)=>calls.has(node.id)).map((node:any)=>({path:node.source_file,location:node.source_location,sha256:node.source_sha256,expression:node.expression,scope:'Resolved source call, not a runtime binding proof.'}));
  if(!callers.length&&!candidates&&request.symbol){
   // Explicit interface reads retain their existing context window and scope.
   for(const call of result.calls??[])if(call.function===request.symbol)callers.push({path,location:`L${call.startLine}-L${call.endLine}`,sha256:file.sha256,expression:window(file.text,Math.max(1,call.startLine-2)).text,scope:'Single-file syntactic caller example, not a runtime binding proof.'});
  }
  if(!callers.length&&candidates&&request.symbol&&selected?.length===1&&!selected[0].hasError&&result.sourceSha256===file.sha256){
   const shadowed=result.includes?.some((inc:any)=>inc.items.some((binding:any)=>(binding.alias??binding.name)===request.symbol));
   const workflowOnly=(selected[0].kind??selected[0].type)!=='function_definition';
   const local=shadowed?undefined:executableCaller(file,result,request.symbol,workflowOnly);
   if(local)callers.push(local);
   else if(reference){
    const imported=await this.referenceCaller(path,request.symbol,candidates,workflowOnly,packet,signal);
    if(imported)callers.push(imported);
   }
  }
  for(const callerPath of new Set<string>(callers.slice(0,4).map((caller:any)=>caller.path)))if(callerPath!==path){
   const original=await this.source(callerPath,reference,packet);
   if(callers.some((caller:any)=>caller.path===callerPath&&caller.sha256!==original.sha256))packet.unknowns.push(`${callerPath} changed during interface inspection; obtain current evidence before relying on the caller example.`);
  }
  if(result.sourceSha256&&result.sourceSha256!==file.sha256)packet.unknowns.push(`${path} changed during structural inspection; source and extracted facts have different identities.`);
  packet.items.push({kind:'interface',path,reference,sha256:file.sha256,symbol:request.symbol,sourceEvidenceIdentity:sha(JSON.stringify([reference,resolve(reference?this.options.publicSources:this.options.cwd),path,file.sha256,request.symbol??null,this.options.version,this.options.parser,result.grammarBinarySha256??null])),status:result.status,scope:sourceScope,includeBindings:result.includes?.map((include:any)=>({module:include.module,items:include.items,scope:'Bindings imported by this source; importing its process does not re-export these helpers to your caller.'})),definitions:compactDefinitions,contractFacts:result.contractFacts?.slice(0,8),branchFacts:result.branchFacts?.slice(0,4),literalDependencies,callers:callers.slice(0,2).map((caller:any)=>({...caller,expression:String(caller.expression??'').slice(0,650)})),issues:result.issues??result.errors,hasErrors:result.hasErrors,grammarBinarySha256:result.grammarBinarySha256});
  if(result.status==='BLOCKED'||result.status==='NOT_FOUND'||result.status==='AMBIGUOUS')packet.unknowns.push(result.detail??`Interface ${request.symbol??path} was not established by structural inspection.`);
  if(request.symbol&&definitions&&!selected?.length)packet.unknowns.push(`No unambiguous declaration of ${request.symbol} was extracted from ${path}.`);
  if(result.hasErrors||result.status==='PARTIAL')packet.unknowns.push('Structural parsing is partial; preserve compatible legacy source and use native diagnostics.');
  if(!callers.length)packet.unknowns.push(candidates?'No executable caller with a verified binding to the selected declaration was found in the bounded public search.':'No caller was extracted from the selected source/entry. Callers outside that reachable scope were not scanned.');
  return{file,result,literalDependencies};
 }
 async facts(subjects:string[]){return nextflowRepairFacts(this.options.version,subjects,this.options.docsRoot);}
 lookupAdvice(command:string){
  if(!/\b(?:find|grep|rg)\b/.test(command))return;
  const targets=requestedWorkflows(this.options.requests??[]).filter(target=>command.includes(target.name));if(!targets.length)return;
  return{scope:'Scientist-request interface reminder, not a shell/native verdict.',requestedWorkflows:targets,nextAction:'These names specify requested workflow interfaces. If no actual reference definition is found, implement the local workflow under that name using the supplied process interfaces. Avoid continuing to search for a new wrapper as a prerequisite to coding.'};
 }
 /** Find an actual CST call in reachable project source, never a string/log match. */
 async failureSite(symbol:string,entry=this.entry,signal?:AbortSignal){
  this.graph??=new SourceGraph(this.options.cwd);
  const result=await this.graph.query({entry,structureOnly:true,export:true},signal);
  const calls=(result.extraction?.nodes??[]).filter(node=>node.type==='call'&&node.label===symbol);
  const unique=[...new Map(calls.map(node=>[node.source_file+':'+node.source_location,node])).values()];
  if(unique.length!==1)return{status:unique.length?'AMBIGUOUS':'NOT_FOUND',alternatives:unique.map(node=>({path:node.source_file,line:node.source_location})),fullEvidence:[{kind:'failure_site',result}]};
  const node=unique[0];return{status:'RESOLVED',path:node.source_file,line:Number(/\d+/.exec(node.source_location??'')?.[0])||1,expression:node.expression,methodCall:new RegExp('\\.\\s*'+escaped(symbol)+'\\s*\\(').test(node.expression??''),fullEvidence:[{kind:'failure_site',result}]};
 }
 /** Localize from current CST/native evidence and reachable source error operations.
  * Matching source text is a candidate explanation, never fabricated stack evidence. */
 private async importedNameRepair(file:{path:string;text:string;sha256:string},structure:any,line:number,message:string,packet:WorkflowContextPacket){
  const missing=missingImportedComponent.exec(message);
  if(!missing||structure.status!=='ANALYSED'||!isAbsolute(missing[2]))return;
  const [,symbol,nativePath]=missing;
  const bindings=(structure.includes??[]).filter((include:any)=>!include.hasError&&include.startLine<=line&&
   (include.endLine??include.startLine)>=line&&/^\.\.?\//.test(include.module??'')).flatMap((include:any)=>
    include.items.filter((item:any)=>item.name===symbol).map((item:any)=>({module:include.module,item,line:include.startLine,endLine:include.endLine??include.startLine})));
  if(bindings.length!==1)return;
  const binding=bindings[0],target=await this.literalModule(file.path,binding.module,false);
  if(!target)return;
  let observedRoot=this.options.cwd;
  if(resolve(observedRoot,target)!==resolve(nativePath)){
   const statePath=relative(this.options.state,nativePath);
   const run=/^workflow\/(?:runs|observations)\/[a-f0-9-]{36}\/project\//.exec(statePath);
   if(!run||statePath.slice(run[0].length)!==target)return;
   observedRoot=resolve(this.options.state,run[0]);
  }
  const module=await this.source(target,false,packet);
  if(observedRoot!==this.options.cwd&&await readText(observedRoot,target).then(sha,()=>undefined)!==module.sha256)return;
  const parsed:any=await inspectNextflow(this.options.cwd,target,false);
  if(parsed.status!=='ANALYSED'||parsed.sourceSha256!==module.sha256)return;
  const matches=parsed.definitions.filter((definition:any)=>!definition.hasError&&
   typeof definition.name==='string'&&definition.name.toLowerCase()===symbol.toLowerCase());
  if(matches.length!==1||matches[0].name===symbol)return;
  const definition=matches[0];
  const source=expressionAt(file.path,file.text,file.sha256,binding.line,binding.endLine,symbol);
  const local=binding.item.alias??symbol;
  packet.fullEvidence.push({kind:'import_declaration',path:target,sha256:module.sha256,result:{symbol:definition.name,line:definition.startLine,calledAs:local}});
  return {source,sourceAction:`At ${file.path}:${binding.line}, replace the imported name ${symbol} with ${definition.name}, declared at ${target}:${definition.startLine}. `+
   (binding.item.alias?`Keep the existing alias ${local} and its calls intact.`:`Import ${definition.name} as ${local} to preserve existing calls.`)};
 }

 async localizeFailure(request:{path:string;line?:number;message:string;compiler:boolean;entry:string;entrySourceSha256?:string;invocation?:NativeInvocation},signal?:AbortSignal):Promise<FailureLocation&{fullEvidence:FullContextEvidence[]}>{
  const packet=this.packet('Current failure expression and source contract');
  const result:FailureLocation={basis:'unavailable',alternatives:[],omittedAlternatives:0,contracts:[],unknowns:[]};
  try{
   cancelled(signal);
   const file=await this.source(request.path,false,packet),structure:any=await inspectNextflow(this.options.cwd,request.path,false);
   cancelled(signal);
   packet.fullEvidence.push({kind:'failure_structure',path:file.path,sha256:file.sha256,result:structure});
   if(structure.sourceSha256!==file.sha256){result.unknowns.push('Current source/CST identity is unavailable or changed; no repair location was inferred.');return{...result,fullEvidence:packet.fullEvidence};}
   const importRepair=request.line&&request.path===request.entry&&file.sha256===request.entrySourceSha256?
    await this.importedNameRepair(file,structure,request.line,request.message,packet):undefined;
   if(importRepair)return{...result,...importRepair,basis:'native_location',fullEvidence:packet.fullEvidence};
   const call=request.line&&request.path===request.entry&&file.sha256===request.entrySourceSha256?
    componentCallAtFailure(structure,file.text,request.line,request.message):undefined;
   if(call){
    const resolved=await this.resolveSymbol(file.path,call.authorisedCallee,signal,structure),contract=resolved.contract;
    packet.fullEvidence.push(...resolved.fullEvidence);
    const declaration=resolved.fullEvidence.find(item=>item.kind==='interface'&&item.path===contract?.path&&item.sha256===contract?.sha256)?.result;
    const definition=(declaration as any)?.definitions?.find((item:any)=>item.name===contract?.symbol&&!item.hasError);
    const inputs=definition?.sections?.find((section:any)=>section.type===(call.kind==='workflow'?'take_section':'input_section'));
    const slots=inputs?.entries?.filter((item:any)=>!['line_comment','block_comment'].includes(item.type));
    if(contract?.kind===call.kind&&slots?.length===call.expected&&call.actual!==call.expected){
     const {startLine,endLine}=call.call;
     const slotNames=call.kind==='workflow'?slots.filter((item:any)=>item.type==='workflow_take').map((item:any)=>item.name):[];
     const names=slotNames.length===slots.length&&slotNames.length&&slotNames.join(', ').length<=100?' ('+slotNames.join(', ')+')':'';
     const processInputs=call.kind==='process'&&typeof inputs.text==='string'?
      inputs.text.replace(/^\s*input\s*:/,'').trim().split(/\r?\n/).map((text:string)=>text.trim()).filter(Boolean):[];
     const inputDetail=processInputs.length===slots.length&&processInputs.join('; ').length<=180?' Declared in order: '+processInputs.join('; ')+'.':'';
     const portNames=definition?.sections?.filter((item:any)=>item.type===(call.kind==='workflow'?'emit_section':'output_section'))
      .flatMap((item:any)=>item.entries?.map((port:any)=>call.kind==='workflow'?port.name:port.port)??[])
      .filter((name:unknown):name is string=>typeof name==='string'&&/^[A-Za-z_]\w*$/.test(name))??[];
     const portDetail=portNames.length&&portNames.join(', ').length<=100?' Named output ports: '+portNames.join(', ')+'.':'';
     const excerpt=call.expression.replace(/\s+/g,' ');
     result.basis='source_invocation';
     result.source=expressionAt(file.path,file.text,file.sha256,startLine,endLine,call.authorisedCallee);
     result.invocation={callee:call.authorisedCallee,form:'invalid_arguments',call:result.source};
     result.contracts=[{...contract,calledAs:call.authorisedCallee,caller:result.source}];
     result.argumentCall={path:file.path,sha256:file.sha256,line:startLine,text:call.expression};
     result.sourceAction=`At ${file.path}:${startLine}${endLine===startLine?'':'–'+endLine}, edit the call to ${call.authorisedCallee}. It received ${call.actual} arguments and declares ${call.expected} positional input${call.expected===1?'':'s'}${names} at ${contract.path}:${inputs.startLine}.${inputDetail}${portDetail} Match those inputs and leave the enclosing call intact.`+(excerpt.length<=180?` Current call: ${excerpt}.`:'');
     return{...result,fullEvidence:packet.fullEvidence};
    }
   }
   if(request.compiler){
    const selected=syntaxLocation(structure,file.path,file.text,file.sha256,request.line);
    if(selected.source)return{...selected,fullEvidence:packet.fullEvidence};
   }
   if(request.line){
    result.basis='native_location';result.source=expressionAt(file.path,file.text,file.sha256,request.line);
    const calls=callsAtFailure(structure.calls??[],request.line,request.invocation);
    if(request.invocation&&calls.length===1){
     const call=calls[0],invocation=locateInvocation(file.path,file.text,file.sha256,call,request.invocation);
     result.invocation=invocation;result.source=invocation.call;
     result.possibleLocalBinding=call.possibleLocalBinding;
     if(!call.receiver&&!call.possibleLocalBinding){
      const resolution=await this.resolveSymbol(file.path,invocation.callee,signal,structure);
      packet.fullEvidence.push(...resolution.fullEvidence);result.unknowns.push(...resolution.unknowns);
      if(resolution.contract)result.contracts=[{...resolution.contract,calledAs:invocation.callee,caller:invocation.call}];
     }
     return{...result,fullEvidence:packet.fullEvidence};
    }
    if(request.invocation&&calls.length>1){
     result.alternatives=calls.slice(0,3).map(call=>locateInvocation(file.path,file.text,file.sha256,call,request.invocation!).call!);
     result.omittedAlternatives=Math.max(0,calls.length-3);
     result.unknowns.push('Multiple calls match the runtime name at the reported location. The failing call and its contract are ambiguous.');
     return{...result,fullEvidence:packet.fullEvidence};
    }
    const resolved:Array<SourceFunctionContract&{caller:ReturnType<typeof expressionAt>}>=[];
    for(const call of calls.filter(call=>!request.invocation&&!call.possibleLocalBinding)){
     const symbol=call.function!,resolution=await this.resolveSymbol(file.path,symbol,signal,structure);
     packet.fullEvidence.push(...resolution.fullEvidence);
     if(resolution.contract)resolved.push({...resolution.contract,calledAs:symbol,caller:expressionAt(file.path,file.text,file.sha256,call.startLine,call.endLine,symbol)});
    }
    result.contracts=resolved.slice(0,3);
    if(resolved.length===1)result.source=resolved[0].caller;
    if(resolved.length>1){result.alternatives=resolved.slice(0,3).map(contract=>contract.caller);result.omittedAlternatives=Math.max(0,resolved.length-3);result.unknowns.push('Several resolved calls occupy the native-reported line. Their contracts are candidates; the native location does not identify which call failed.');}
    if(result.contracts.length||request.compiler)return{...result,fullEvidence:packet.fullEvidence};
   }
   this.graph??=new SourceGraph(this.options.cwd);
   const graph=await this.graph.query({entry:request.entry,structureOnly:true,export:true},signal);
   packet.fullEvidence.push({kind:'failure_origin_graph',result:graph});
   const nodes=graph.extraction?.nodes??[],edges=graph.extraction?.edges??[];
   const callHints=[...new Set(nodes.filter(node=>node.type==='call'&&node.source_file===request.path&&node.dataflow_candidate&&!node.resolved_kind).map(node=>node.label))];
   result.callHints=callHints.slice(0,6);result.omittedCallHints=Math.max(0,callHints.length-6);
   if(nodes.some(node=>node.diagnostic_literals_omitted))result.unknowns.push('Some source error operations exceed the per-declaration projection; source-origin matching may be incomplete.');
   const messages=request.message.split('\n').map(line=>line.replace(/^(?:ERROR\s*(?:~|:)|-\s*cause:|Caused by:)\s*/i,''));
   const matches=nodes.flatMap(node=>(node.confidence==='EXTRACTED'?node.diagnostic_literals??[]:[]).filter((site:any)=>!site.prefixTruncated&&messages.some(message=>message.startsWith(site.prefix))).map((site:any)=>({node,site})));
   if(!matches.length){
    if(request.invocation){
     const invocation=request.invocation;
     const candidates=nodes.filter(node=>node.type==='call'&&node.label===invocation.callee&&
      (invocation.form!=='member_dispatch'||!new RegExp('^\\s*'+escaped(invocation.callee)+'\\s*(?:\\(|\\{)').test(node.expression??'')));
     const unresolved=candidates.filter(node=>!node.resolved_kind);
     // A missing bare call in a module must be resolved from that module,
     // even if another script owns an accessible definition of the same name.
     const preferred=invocation.form==='missing_symbol'&&unresolved.length?unresolved:candidates;
     if(preferred.length===1){
      const node=preferred[0],owner=await this.source(node.source_file,false,packet);
      const tree=node.source_file===file.path?structure:await inspectNextflow(this.options.cwd,node.source_file,false);
      const call:ParsedCall|undefined=tree.calls?.find((item:ParsedCall)=>!item.hasError&&item.callee?.name===invocation.callee&&item.startByte===node.start_byte&&item.endByte===node.end_byte);
      if(call&&tree.sourceSha256===owner.sha256&&node.source_sha256===owner.sha256){
       packet.fullEvidence.push({kind:'failure_structure',path:owner.path,sha256:owner.sha256,result:tree});
       result.basis='source_invocation';
       result.invocation=locateInvocation(owner.path,owner.text,owner.sha256,call,invocation);
       result.source=result.invocation.call;result.possibleLocalBinding=call.possibleLocalBinding;
       result.unknowns.push('The current reachable source contains a matching invocation. The original native location is retained separately.');
       if(!call.receiver&&!call.possibleLocalBinding){
        const resolution=await this.resolveSymbol(owner.path,invocation.callee,signal,tree);
        packet.fullEvidence.push(...resolution.fullEvidence);result.unknowns.push(...resolution.unknowns);
        if(resolution.contract)result.contracts=[{...resolution.contract,calledAs:invocation.callee,caller:result.source}];
       }
       return{...result,fullEvidence:packet.fullEvidence};
      }
     }
     if(preferred.length>1)result.unknowns.push('Several reachable source calls match the runtime name. The originating call and its contract remain unresolved.');
    }
    result.unknowns.push('No current reachable source error literal matched this diagnostic. Nearby call names provide documentation retrieval hints.');
    return{...result,fullEvidence:packet.fullEvidence};
   }
   const origins=[...new Map(matches.map(match=>[match.node.id,match])).values()];
   if(origins.length!==1){result.unknowns.push(`The diagnostic matches ${origins.length} reachable declarations; its originating function is ambiguous.`);return{...result,fullEvidence:packet.fullEvidence};}
   const {node,site}=origins[0],definition=await this.source(node.source_file,false,packet);
   if(definition.sha256!==node.source_sha256)throw Error('Function source changed during failure localization');
   const callers=nodes.filter(call=>edges.some(edge=>edge.relation==='calls'&&edge.target===node.id&&edge.source===call.id));
   const preferred=callers.filter(call=>call.source_file===request.path),selected=preferred.length===1?preferred[0]:callers.length===1?callers[0]:undefined;
   const locations=[];
   for(const call of [...(selected?[selected]:[]),...callers.filter(call=>call!==selected)]){
    const caller=await this.source(call.source_file,false,packet);if(caller.sha256!==call.source_sha256)throw Error('Caller source changed during failure localization');
    const [first,last]=[...(call.source_location??'').matchAll(/\d+/g)].map(match=>Number(match[0]));if(!first)continue;
    locations.push(expressionAt(caller.path,caller.text,caller.sha256,first,last??first,call.label));
   }
   const [first,last]=[...(node.source_location??'').matchAll(/\d+/g)].map(match=>Number(match[0]));
   if(!first)throw Error('Function source range is unavailable');
   result.basis='source_error_literal';
   const caught=site.inCatch===true;
   result.source=selected&&locations[0]?locations[0]:caught?undefined:expressionAt(definition.path,definition.text,definition.sha256,site.line);
   result.alternatives=(selected?locations.slice(1):locations).slice(0,3);result.omittedAlternatives=Math.max(0,locations.length-(selected?1:0)-3);
   result.contracts=[contractFromSource({path:definition.path,source:definition.text,sha256:definition.sha256,symbol:node.label,signature:node.signature?node.label+node.signature:undefined,startLine:first,endLine:last??first,errorLine:site.line,errorExpression:site.expression,caller:selected?locations[0]:undefined,calledAs:selected?.label})];
   if(caught){
    result.reportingSite={path:definition.path,sha256:definition.sha256,line:site.line};
    result.unknowns.push('The matched catch block reports an exception. The original failing expression and the executed caller remain unverified.');
    result.sourceAction=`${definition.path}:${site.line} reports a caught exception. Keep that handler intact. Check the current task's retained log for the original exception frame. If it is absent, use one minimal input to isolate the failing caller and the values it passes before changing source.`;
   }else result.unknowns.push('The source exit/throw literal matches the native error. Its declaration and resolved callers are source evidence, not an observed runtime stack. Other possible callers are reported.');
   if(!selected)result.unknowns.push('The failing call cannot be uniquely selected; inspect the reported caller alternatives rather than assuming a location.');
   if(graph.extraction?.issues?.length)result.unknowns.push('Reachable graph extraction reports unresolved/partial source; no completeness claim is made.');
  }catch(error:any){if(signal?.aborted)throw Error('Cancelled');result.unknowns.push('Failure localization unavailable: '+error.message);}
  return{...result,fullEvidence:packet.fullEvidence};
 }
 async retrieveRepairSource(lookup:RepairLookup,location:{path:string;line:number;sha256:string},entry:string,previousGraph:GraphResult|undefined,signal?:AbortSignal,diagnostic=''):Promise<{retrieval:RepairRetrieval;fullEvidence:FullContextEvidence[]}>{
  const packet=this.packet('Scoped repair source retrieval');
  let kev:KevDecisionReceipt|undefined;
  const abstain=(reason:string)=>({retrieval:{status:'ABSTAINED' as const,reason,...(kev?{kev}:{})},fullEvidence:packet.fullEvidence});
  try{
   cancelled(signal);
   this.graph??=new SourceGraph(this.options.cwd);
   const graph=previousGraph??await this.graph.query({entry,structureOnly:true,export:true},signal);
   if(!graph.extraction)return abstain('Current source graph is unavailable.');
   const verified=new Map<string,Awaited<ReturnType<WorkflowContext['source']>>>();
   const read=async(path:string,hash:string|undefined)=>{
    cancelled(signal);
    const file=verified.get(path)??await this.source(path,false,packet);
    if(file.sha256!==hash)throw Error('Diagnostic or scope source changed during retrieval');
    verified.set(path,file);
    return file;
   };
   const native=await read(location.path,location.sha256);
   const prepare=async({node,anchors,startLine,endLine}:ScopedCandidate)=>{
    const file=await read(node.source_file,node.source_sha256);
    for(const anchor of anchors)await read(anchor.source_file,anchor.source_sha256);
    const excerpt=file.text.split('\n').slice(startLine-1,endLine).join('\n').trim();
    if(!excerpt||excerpt.length>650)throw Error('The selected source range lacks a short complete excerpt');
    return {path:file.path,startLine,endLine,sha256:file.sha256,excerpt,nodeId:node.id};
   };
   const selected=(excerpt:Awaited<ReturnType<typeof prepare>>,method:'exact'|'bm25'|'kev')=>({
    retrieval:{status:'SELECTED' as const,method,kind:lookup.kind,symbol:lookup.symbol,...excerpt,...(kev?{kev}:{})},fullEvidence:packet.fullEvidence});
   if(!this.options.kev){
    const picked=retrieveRepairCandidate(graph.extraction,lookup,location);
    return picked.status==='ABSTAINED'?abstain(picked.reason):selected(await prepare(picked.candidate),picked.method);
   }
   const scope=scopeRepairCandidates(graph.extraction,lookup,location);
   if(scope.status==='ABSTAINED')return abstain(scope.reason);
   if(scope.status==='EXACT')return selected(await prepare(scope.candidate),'exact');
   if(scope.candidates.length>6)return abstain('The verified shortlist exceeds the Kev evidence allowance.');
   const excerpts=[];
   for(const candidate of scope.candidates)excerpts.push(await prepare(candidate));
   const ids=new Set(excerpts.map(excerpt=>excerpt.nodeId));
   const upstreamIds=new Set(graph.extraction.edges.filter(edge=>edge.confidence==='EXTRACTED'&&ids.has(edge.target)&&!ids.has(edge.source)&&['source_dependency','exports_binding'].includes(edge.relation)).map(edge=>edge.source));
   const upstream=[];
   for(const node of graph.extraction.nodes.filter(node=>upstreamIds.has(node.id)&&node.confidence==='EXTRACTED').slice(0,3)){
    const span=/^L(\d+)-L(\d+)$/.exec(node.source_location??'');
    if(!span)continue;
    const file=await read(node.source_file,node.source_sha256);
    const excerpt=file.text.split('\n').slice(Number(span[1])-1,Number(span[2])).join('\n').trim();
    if(excerpt&&excerpt.length<=430)upstream.push(`${file.path}:${span[1]} ${excerpt}`);
   }
   const consumer=native.text.split('\n')[location.line-1]?.trim();
   if(!consumer||consumer.length>650||!diagnostic)return abstain('Kev requires a bounded native diagnostic and source expression.');
   const requests=this.options.repairRequests?await this.options.repairRequests():this.options.requests??[];
   const decision=await this.options.kev.select({lookup,requests,diagnostic,consumer,upstream,
    candidates:excerpts.map(excerpt=>({id:excerpt.nodeId,excerpt:`${excerpt.path}:${excerpt.startLine} ${excerpt.excerpt}`})),
    sourceIdentity:sha(JSON.stringify([...verified].map(([path,file])=>[path,file.sha256])))},signal);
   kev=decision.receipt;
   const winner=excerpts.find(excerpt=>excerpt.nodeId===decision.choice);
   if(!winner)return abstain(decision.reason??'Kev abstained from source selection.');
   for(const [path,file] of verified){
    cancelled(signal);
    if((await this.source(path,false,packet)).sha256!==file.sha256)return abstain('Diagnostic or scope source changed during the Kev decision.');
   }
   return selected(winner,'kev');
  }catch{
   cancelled(signal);
   return abstain('The source excerpt or its scope could not be verified.');
  }
 }
 /** Resolve local declarations and literal includes before treating a name as a built-in operator. */
 async resolveSymbol(path:string,symbol:string,signal?:AbortSignal,currentStructure?:Awaited<ReturnType<typeof inspectNextflow>>):Promise<{status:'RESOLVED'|'NOT_FOUND'|'UNRESOLVED';path?:string;sha256?:string;line?:number;declaration?:string;symbol?:string;contract?:SourceFunctionContract;fullEvidence:FullContextEvidence[];unknowns:string[]}>{
  const packet=this.packet('Source symbol resolution'),visited=new Set<string>();let uncertain=false;
  const visit=async(filePath:string,wanted:string,depth:number):Promise<any>=>{
   cancelled(signal);const key=filePath+':'+wanted;if(visited.has(key))return;visited.add(key);if(depth>4){uncertain=true;packet.unknowns.push('Literal include resolution depth is incomplete');return;}
   let file;try{file=await this.source(filePath,false,packet);}catch(error:any){uncertain=true;packet.unknowns.push(filePath+': '+error.message);return;}
   const structure=(!depth&&currentStructure)||await inspectNextflow(this.options.cwd,filePath,false);packet.fullEvidence.push({kind:'interface',path:filePath,sha256:file.sha256,result:structure});
   if(structure.sourceSha256!==file.sha256){uncertain=true;packet.unknowns.push(filePath+': current source identity could not be verified during symbol inspection');return;}
   const declarations=(structure.definitions??[]).filter((definition:any)=>definition.name===wanted);
   const imports=(structure.includes??[]).flatMap((include:any)=>(include.items??[])
    .filter((item:any)=>(item.alias??item.name)===wanted).map((binding:any)=>({include,binding})));
   if(declarations.length+imports.length>1){uncertain=true;packet.unknowns.push(filePath+': multiple declarations or imports bind '+wanted);return;}
   const definition=declarations.find((item:any)=>!item.hasError);
   if(definition){
    const kind=definition.type.replace(/_definition$/,'') as SourceContractKind;
    const signature=kind==='function'?wanted+(definition.parameters??''):kind+' '+wanted;
    return{status:'RESOLVED',path:filePath,sha256:file.sha256,line:definition.startLine,
     declaration:file.text.split('\n')[definition.startLine-1]?.slice(0,500),symbol:wanted,
     contract:contractFromSource({path:filePath,source:file.text,sha256:file.sha256,symbol:wanted,signature,kind,
      sections:definition.sections,startLine:definition.startLine,endLine:definition.endLine})};
   }
   if(new RegExp('(?:^|\\n)\\s*(?:def\\s+)?'+escaped(wanted)+'\\s*=').test(file.text)){uncertain=true;packet.unknowns.push(filePath+': possible local binding of '+wanted+' is not fully represented by the CST; built-in semantics are unverified');}
   if(structure.status==='BLOCKED'||structure.hasErrors){uncertain=true;packet.unknowns.push(filePath+': symbol analysis is partial or unavailable');}
   for(const {include,binding} of imports){
    if(typeof include.module!=='string'||include.module.includes('$')||!include.module.startsWith('.')){uncertain=true;packet.unknowns.push('Custom binding '+wanted+' has a dynamic or external include');continue;}
    const base=relative(this.options.cwd,resolve(this.options.cwd,dirname(filePath),include.module));let found:string|undefined;
    for(const candidate of [base,base+'.nf',posix.join(base,'main.nf')])try{if((await lstat(await this.checkPath(candidate,false))).isFile()){found=candidate;break;}}catch{}
    if(!found){uncertain=true;packet.unknowns.push('Included source for '+wanted+' is unavailable');continue;}
    const result=await visit(found,binding.name,depth+1);if(result)return result;
   }
  };
  const result=await visit(path,symbol,0);return{...(result??{status:uncertain?'UNRESOLVED':'NOT_FOUND'}),fullEvidence:packet.fullEvidence,unknowns:packet.unknowns};
 }
 private async callerModuleAvailability(importer:string,literal:string){
  if(!/^\.\.?\/[\w./-]+$/.test(literal))return 'unknown';
  const base=posix.normalize(posix.join(posix.dirname(importer),literal));
  if(base==='.'||base==='..'||base.startsWith('../'))return 'unknown';
  const states=await Promise.all([base,base+'.nf',posix.join(base,'main.nf')].map(path=>
   safePath(this.options.cwd,path).then(lstat).then(info=>info.isFile()?'file':info.isDirectory()?'directory':'unknown',
    error=>error.code==='ENOENT'||error.code==='ENOTDIR'?'absent':'unknown')));
  return states.includes('unknown')?'unknown':states.includes('file')?'present':'missing';
 }
 private async missingCallerInclude(importer:string){
  const tree=await inspectNextflow(this.options.cwd,importer);
  if((tree.includes?.length??0)>16)return;
  for(const include of tree.includes??[]){
   if(!this.stableCallerInclude(tree,include)||typeof include.module!=='string'||!/^\.\.?\/[\w./-]+$/.test(include.module))continue;
   const state=await this.callerModuleAvailability(importer,include.module);
   if(state==='unknown')return;
   if(state==='missing')return {tree,include};
  }
 }
 private stableCallerInclude(tree:any,include:any){
  // An exact top-level include can be repaired even if a later statement is
  // outside the grammar. Earlier errors or suffixes on the same line may
  // change the ownership or span of this include.
  return !include.hasError&&(tree.status==='ANALYSED'||tree.status==='PARTIAL'&&tree.errors?.length>0&&
   tree.errors.length===tree.errorCount&&tree.errors.every((error:any)=>error.startLine>include.endLine));
 }
 private async qualifiedCallerHint(names:string[],literal:string){
  const active=(await this.options.repairRequests?.()??this.options.requests??[]).at(-1);
  if(names.length!==1||!active||!/\blibrary components:/i.test(active))return [];
  const {libraries=[]}=await inspectSources(this.options.cwd,{reference:true},this.options.publicSources);
  return qualifiedCallerHints(names,literal,sourceHints([active],libraries));
 }
 async stagedCallerIncludeCurrent(proof:StagedCallerInclude){
  const [caller,module,state]=await Promise.all([
   readText(this.options.cwd,proof.source.path).then(sha,()=>undefined),
   readText(this.options.cwd,proof.staged.path).then(sha,()=>undefined),
   this.callerModuleAvailability(proof.source.path,proof.source.expression),
  ]);
  return caller===proof.source.sha256&&module===proof.staged.sha256&&state==='missing';
 }
 private async pendingCallerInclude(importer:string,signal?:AbortSignal){
  const missing=await this.missingCallerInclude(importer);
  if(missing)return this.resolveMissingInclude(importer,missing.include.module,signal);
 }
 /** A copy receipt can fix the caller's first missing import without launching
  * Nextflow. Only the exact staged bytes and caller span support this advice. */
 async stagedCallerInclude(importer:string,copies:readonly StagedCallerInclude['staged'][],signal?:AbortSignal):Promise<StagedCallerInclude|undefined>{
  const modules=copies.filter(copy=>copy.source.endsWith('.nf')&&copy.path.endsWith('.nf')&&copy.path!==importer);
  if(!modules.length||modules.length>12)return;
  const missing=await this.missingCallerInclude(importer);
  if(!missing)return;
  const {tree,include}=missing,names:string[]=include.items.map((item:any)=>item.name);
  if(!names.length||names.length>3||names.some(name=>!(/^[A-Za-z_]\w*$/.test(name))))return;
  const bindings=include.items.map((item:any)=>item.alias??item.name);
  const imported=tree.includes?.flatMap((group:any)=>group.items.map((item:any)=>item.alias??item.name))??[];
  if(bindings.some((binding:string)=>!/^[A-Za-z_]\w*$/.test(binding)||imported.filter((alias:string)=>alias===binding).length!==1||
     tree.definitions?.some((definition:any)=>definition.name===binding)))return;
  const local=[];
  for(const copy of modules){
   cancelled(signal);
   if(!/^[\w./-]+$/.test(copy.source)||copy.source.split('/').some(part=>part.startsWith('.')))continue;
   const from=posix.relative(posix.dirname(importer),copy.path);
   if(!/^[\w./-]+$/.test(from))continue;
   const hashes=await Promise.all([readText(this.options.cwd,copy.path),readText(this.options.publicSources,copy.source)].map(
    promise=>promise.then(sha,()=>undefined)));
   if(!hashes.every(hash=>hash===copy.sha256))continue;
   const parsed=await inspectNextflow(this.options.cwd,copy.path).catch(()=>undefined);
   if(parsed?.status!=='ANALYSED'||parsed.sourceSha256!==copy.sha256)continue;
   local.push({copy,from:from.startsWith('../')?from:'./'+from,
    exports:(parsed.definitions??[]).filter((definition:any)=>!definition.hasError).map((definition:any)=>definition.name)});
  }
  const hints=await this.qualifiedCallerHint(names,include.module);
  if(hints.length>1)return;
  const [hint]=hints;
  const eligible=hint?local.filter(candidate=>candidate.copy.source.startsWith(hint.library+'/')):local;
  const exact=eligible.filter(candidate=>names.every(name=>candidate.exports.filter((symbol:string)=>symbol===name).length===1));
  if(exact.length>1)return;
  let selected=exact[0],aliasEdit:string|undefined;
  if(!selected&&hint){
   const paths=await approvedDeclarationPaths(hint.query,this.options.publicSources,hint.library);
   const matches=eligible.filter(candidate=>paths?.length===1&&paths[0]===candidate.copy.source&&
    candidate.exports.filter((symbol:string)=>symbol===hint.query).length===1);
   if(matches.length!==1)return;
   [selected]=matches;
   aliasEdit=`include { ${hint.query} as ${bindings[0]} } from '${selected.from}'`;
  }
  if(!selected||await readText(this.options.cwd,importer).then(sha,()=>undefined)!==tree.sourceSha256||
     await readText(this.options.cwd,selected.copy.path).then(sha,()=>undefined)!==selected.copy.sha256)return;
  const source={path:importer,sha256:tree.sourceSha256,line:include.startLine,expression:include.module};
  return {source,staged:selected.copy,
   detail:`${importer}:${source.line} still points to the missing module '${source.expression}'. A matching approved declaration is staged at ${selected.copy.path}.`,
   nextAction:aliasEdit?`At ${importer}:${source.line}, replace just this include with ${aliasEdit}. Keep its caller alias and check the declared arguments.`:
    `At ${importer}:${source.line}, change only its path to '${selected.from}'. Keep its imported symbols and aliases.`};
 }
 async misplacedStagedInclude(importer:string,literal:string,pins:ReadonlyMap<string,string>,signal?:AbortSignal){
  if(!pins.size)return;
  const tree=await inspectNextflow(this.options.cwd,importer);
  const declarations=(tree.includes??[]).filter((include:any)=>!include.hasError&&include.module===literal);
  if(declarations.length!==1)return;
  const [include]=declarations;
  const names=include.items.map((item:any)=>item.name);
  if(!names.length||names.some((name:unknown)=>typeof name!=='string'))return;
  // This fallback only knows copied destination hashes, not their approved
  // library. The source-qualified resolver must handle explicit callables.
  if((await this.qualifiedCallerHint(names,literal)).length)return;
  const missing=posix.normalize(posix.join(posix.dirname(importer),literal));
  for(const path of [missing,missing+'.nf',posix.join(missing,'main.nf')]){
   const info=await safePath(this.options.cwd,path).then(lstat).catch(()=>undefined);
   if(info?.isFile())return;
  }
  const matches=[];
  for(const [path,sha256] of pins){
   cancelled(signal);
   if(path===importer||!path.endsWith('.nf'))continue;
   const from=posix.relative(posix.dirname(importer),path);
   if(!/^[\w./-]+$/.test(from))continue;
   const source=await readText(this.options.cwd,path).catch(()=>undefined);
   if(!source||sha(source)!==sha256)continue;
   const module=await inspectNextflow(this.options.cwd,path);
   if(module.sourceSha256!==sha256||!names.every((name:string)=>(module.definitions??[]).filter((item:any)=>!item.hasError&&item.name===name).length===1))continue;
   matches.push({path,sha256,from:from.startsWith('../')?from:'./'+from,names});
  }
  if(matches.length!==1)return;
  const match=matches[0];
  return{...match,source:{path:importer,sha256:tree.sourceSha256,line:include.startLine,expression:literal}};
 }
 async resolveMissingInclude(importer:string,literal:string,signal?:AbortSignal){
  const tree=await inspectNextflow(this.options.cwd,importer);
  const includes=(tree.includes??[]).filter((include:any)=>!include.hasError&&include.module===literal);
  if(includes.length!==1||!this.stableCallerInclude(tree,includes[0])||await this.literalModule(importer,literal,false))return;
  const [include]=includes;
  const names:string[]=include.items.map((item:any)=>item.name);
  if(!names.length||names.length>3||names.some(name=>typeof name!=='string'||!/^[A-Za-z_]\w*$/.test(name)))return;
  const requests=[...await this.options.repairRequests?.()??this.options.requests??[]];
  const source={path:importer,sha256:tree.sourceSha256,line:include.startLine,expression:literal};
  const lowered=new Set(names.map(name=>name.toLowerCase()));
  const declared=requestedWorkflows(requests);
  const requested=declared.filter(target=>lowered.has(target.name.toLowerCase()));
  // A standalone take clause identifies a requested interface even when the
  // output is described elsewhere. This hint does not establish an emit shape.
  const [name]=names;
  const standalone=names.length===1?requests.flatMap(standaloneWorkflowInputs):[];
  const stem=posix.basename(literal,'.nf').toLowerCase();
  const interfacesBySymbol=standalone.filter(target=>target.name.toLowerCase()===name.toLowerCase());
  // A missing file and its sole unaliased import can both abbreviate an
  // explicitly requested module name. Preserve any exact approved declaration.
  const abbreviatedName='module_'+name.toLowerCase();
  if(names.length===1&&!include.items[0].alias&&(stem===name.toLowerCase()||stem===abbreviatedName)){
   const abbreviated=standalone.filter(target=>target.name.toLowerCase()===abbreviatedName);
   const described=declared.filter(target=>target.name.toLowerCase()===abbreviatedName);
   if((abbreviated.length||described.length)&&(await approvedDeclarationPaths(name,this.options.publicSources))?.length===0){
    interfacesBySymbol.push(...abbreviated);requested.push(...described);
   }
  }
  if(requested.length||interfacesBySymbol.length){
   const affirmative=requested.filter(target=>{
    const clause=new RegExp('(?:^|[.!?;\\n])\\s*'+escaped(target.requestQuote),'i');
    return requests.some(text=>clause.test(text));
   });
   const interfaces=[...affirmative,...interfacesBySymbol];
   const takes=new Set(interfaces.map(target=>target.takes.replaceAll('`','').trim()));
   const spellings=new Set(interfaces.map(target=>target.name));
   if(names.length!==1||include.items[0].alias||takes.size!==1||spellings.size!==1||await readText(this.options.cwd,importer).then(sha)!==source.sha256)return;
   const [publicName]=spellings;
   return {kind:'requested_workflow' as const,source,name:publicName,importedName:name,takes:[...takes][0],emits:[...new Set(affirmative.map(target=>target.emit))]};
  }
  const {libraries=[]}=await inspectSources(this.options.cwd,{reference:true},this.options.publicSources);
  const hints=sourceHints(requests,libraries);
  // An explicit, library-qualified callable can explain a missing import that
  // used its short tool name. Keep exact declarations and local interfaces
  // authoritative, and leave competing expanded names unresolved.
  const qualifiers=qualifiedCallerHints(names,literal,hints);
  if(qualifiers.length>1)return;
  const libraryHints=new Set([...qualifiers.map(hint=>hint.library!),
   ...names.flatMap(name=>hints.filter(hint=>hint.library&&hint.query.toLowerCase()===name.toLowerCase()).map(hint=>hint.library!))]);
  if(libraryHints.size>1)return;
  const library=[...libraryHints][0];
  const qualified=qualifiers[0];
  let exported=names,paths=await approvedDeclarationPaths(name,this.options.publicSources,library);
  if(qualified&&qualified.query!==name&&paths?.length===0){
   exported=[qualified.query];
   paths=await approvedDeclarationPaths(exported[0],this.options.publicSources,library);
  }
  if(!paths?.length)return;
  const packet=this.packet('Approved declarations for the missing include.');
  const matches=[];
  for(const path of paths){
   cancelled(signal);
   if(!/^[\w./-]+$/.test(path))return;
   const file=await this.source(path,true,packet);
   const parsed=await inspectNextflow(this.options.publicSources,path);
   if(parsed.sourceSha256!==file.sha256||parsed.status!=='ANALYSED')return;
   const exports=exported.map(name=>(parsed.definitions??[]).filter((definition:any)=>!definition.hasError&&definition.name===name));
   if(exports.every(matches=>matches.length===1))matches.push({file,exports:exports.map(definitions=>definitions[0])});
  }
  if(matches.length!==1||await readText(this.options.cwd,importer).then(sha)!==tree.sourceSha256)return;
  const [{file,exports}]=matches;
  const deps=async(path:string)=>this.dependencies(await this.source(path,true,packet),packet,signal);
  const copies=new Map([[file.path,file.sha256]]);
  const pending=await deps(file.path);
  for(let i=0;i<pending.length;i++){
   const dep=pending[i];
   if(dep.status!=='RESOLVED'||typeof dep.path!=='string'||typeof dep.sha256!=='string')return;
   if(copies.has(dep.path))continue;
   if(copies.size>=6)return;
   copies.set(dep.path,dep.sha256);
   pending.push(...await deps(dep.path));
  }
  if(packet.unknowns.length)return;
  for(const [path,sha256] of copies){
   const existing=await safePath(this.options.cwd,path).then(lstat).catch(error=>{
    if(error.code==='ENOENT')return;
    throw error;
   });
   if(existing&&(!existing.isFile()||await readText(this.options.cwd,path).then(sha)!==sha256))return;
  }
  const relativePath=posix.relative(posix.dirname(importer),file.path),from=relativePath.startsWith('../')?relativePath:'./'+relativePath;
  const replacement=exported===names?undefined:`include { ${exported[0]} as ${include.items[0].alias??name} } from '${from}'`;
  return{
   kind:'approved' as const,source,
   path:file.path,names:exported,from,...(replacement?{replacement}:{}),
   copyItems:[...copies].map(([path,sha256])=>({source:path,destination:path,sha256})),
   interfaces:exports.map((definition:any)=>({name:definition.name,kind:definition.type,sections:definition.sections
    ?.filter((section:any)=>/^(?:take|emit|input|output)_section$/.test(section.type)).slice(0,2)
    .map((section:any)=>({type:section.type,text:section.text?.trim().slice(0,160)}))})),
  };
 }
 async missingStagedImport(caller:{path:string;sha256:string;line:number;expression?:string},symbol:string,pins:ReadonlyMap<string,string>,signal?:AbortSignal){
  if(!/^[A-Za-z_]\w*$/.test(symbol)||!pins.size)return;
  const tree=await inspectNextflow(this.options.cwd,caller.path);
  const matches=(tree.calls??[]).filter((call:ParsedCall)=>!call.hasError&&!call.receiver&&!call.possibleLocalBinding&&call.callee?.name===symbol&&call.startLine<=caller.line&&call.endLine>=caller.line);
  if(tree.sourceSha256!==caller.sha256||matches.length!==1||
   tree.includes?.some((include:any)=>include.items.some((binding:any)=>(binding.alias??binding.name)===symbol))||
   tree.definitions?.some((definition:any)=>definition.name===symbol))return;
  const declarations=[];
  for(const [path,sha256] of pins){
   cancelled(signal);
   if(path===caller.path||!path.endsWith('.nf'))continue;
   const source=await readText(this.options.cwd,path).catch(()=>undefined);
   if(!source||sha(source)!==sha256)continue;
   const module=await inspectNextflow(this.options.cwd,path);
   if(module.sourceSha256!==sha256)continue;
   for(const definition of module.definitions??[]){
    if(definition.hasError||definition.name!==symbol)continue;
    const from=posix.relative(posix.dirname(caller.path),path);
    if(!/^[\w./-]+$/.test(from))continue;
    const aliases=(tree.includes??[]).flatMap((include:any)=>{
     if(typeof include.module!=='string'||!include.module.startsWith('.'))return [];
     const candidate=posix.normalize(posix.join(posix.dirname(caller.path),include.module));
     if(path!==candidate&&path!==candidate+'.nf'&&path!==posix.join(candidate,'main.nf'))return [];
     return include.items.filter((item:any)=>item.name===symbol&&/^[A-Za-z_]\w*$/.test(item.alias??'')).map((item:any)=>item.alias as string);
    });
    declarations.push({path,sha256,line:definition.startLine,symbol,alias:aliases.length===1?aliases[0]:symbol,from:from.startsWith('../')?from:'./'+from,
     declaration:source.split('\n')[definition.startLine-1]?.trim().slice(0,200),
     inputs:definition.sections.find((section:any)=>['take_section','input_section'].includes(section.type))?.text?.slice(0,300)});
   }
  }
  if(!declarations.length)return;
  if(declarations.length>1)return{status:'ambiguous' as const,definitions:declarations.slice(0,4)};
  return{status:'unique' as const,definition:declarations[0]};
 }
 async repair(validation:Validation|unknown,evidence:unknown[]=[],signal?:AbortSignal,executionIdentity?:string,parameters?:Record<string,unknown>):Promise<RepairContextPacket>{return createRepairContext({context:this,cwd:this.options.cwd,state:this.options.state,version:this.options.version,parser:this.options.parser,validation,evidence,signal,docsRoot:this.options.docsRoot,executionIdentity,parameters,request:this.options.requests?.at(-1)});}
 close(){this.graph?.close();}
}
export function createWorkflowContext(options:WorkflowContextOptions){return new WorkflowContext(options);}
