import {realpath,readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {dirname,isAbsolute,posix,relative,resolve} from 'node:path';
import type {SyntaxParser,Validation} from '../../shared/types.ts';
import {requestedWorkflows,type FullContextEvidence,type WorkflowContext,type WorkflowContextPacket} from './workflow-context.ts';
import type {RepairFact,RepairFocus} from './repair-probes.ts';
import {nextflowRepairFacts,repairRules,isNextflowBuiltin} from './nextflow-semantics.ts';
import {componentArity,expressionAt,missingImportedComponent,nativeInvocation,receiverSubject,transposeElement,type FailureLocation,type LocatedInvocation,type RepairExpression} from './repair-location.ts';
import {missingChannelOutAction,sourceRepairRoute,type RepairRetrieval} from './repair-retrieval.ts';
import type {GraphResult} from './source-graph.ts';
import {datasetIdentity,datasetIdentityAuthorityIssue} from './dataset-identity.ts';
import {bufferOptions,outputStructureContracts,publicBufferOptions,splitOutputFields} from './output-structure.ts';
import {reuseApprovedWrapperForMissingCall} from './workflow-findings.ts';
import {config} from './config.ts';
import {inspectNextflow,inspectNextflowDelivery} from './cst.ts';
import {readText} from './files.ts';

export interface NativeDiagnostic {message:string;cause?:string;path?:string;line?:number;column?:number;reportedPath?:string;reportedLine?:number;inputTuple?:{process:string;offendingValue:string;nestedPair?:[string,string]};missingTaskCommand?:{process:string;command:string;missingOutput?:string;outputEvaluation?:true};excerpt:string;fingerprint:string;origin:'native_output'|'native_finding'}
export interface RepairContextPacket {
 protocol:'workflow-repair-context-v1';status:'OBSERVED'|'BLOCKED';scope:string;
 diagnostic?:NativeDiagnostic;validationStatus?:string;mode?:string;nextCheck?:string;
 retrievalRoute?:{stage:string;kind?:string;reason?:string};
 repairFocus?:RepairFocus;unresolvedQuestion?:string;
 missingInclude?:{importer:string;literal:string;projectPaths:string[]};
 syntaxHints?:Array<{path:string;line:number;expression:string;detail:string;hypothesis:true}>;
 localization?:Omit<FailureLocation,'source'|'contracts'|'unknowns'>;
 runtimeProbe?:{status:'HYPOTHESIS';candidate:RepairExpression;candidateExpression:string;receiptId:string;action:string;scope:string};
 context?:Omit<WorkflowContextPacket,'fullEvidence'>;priorProbes:Record<string,unknown>[];
 unknowns:string[];nextAction:string;fullEvidence:FullContextEvidence[];
}
const hash=(value:unknown)=>createHash('sha256').update(typeof value==='string'?value:JSON.stringify(value)).digest('hex');
const strictJoin=/^(?:ERROR\s*~\s*)?(?:Join (?:mismatch|duplicate)\b|Detected join operation duplicate emission\b)/i;
const fatal=/^\s*(?:ERROR\s*(?:~|:)|Error executing process\b|Script compilation error\b|Missing (?:(?:process or function|workflow output parameter)\b|\x60?(?:fromPath|fromFilePairs)\x60? (?:parameters?|arguments?)\b)|-\s*cause:|Caused by:|Unknown (?:option|command|configuration profile):|Join (?:mismatch|duplicate)\b|Detected join operation duplicate emission\b)/i;
const uninvokedComponentOutput=/^\s*Access to '[A-Za-z_]\w*\.out' is undefined since the (?:workflow|process) '[A-Za-z_]\w*' has not been invoked before accessing the output attribute\s*$/;
const bundledMixFailure=/^\s*(?:ERROR\s*(?:~|:)\s*)?Multi-channel output cannot be applied to operator mix for which argument is already provided\.?\s*$/;
const componentOutputFailure=/^\s*(?:ERROR\s*(?:~|:)\s*)?Cannot emit (empty|a multi-channel) output:\s*([A-Za-z_]\w*)\s*$/i;
const missingSampleSheet=/^\s*Samplesheet not found:\s*(\S[^\r\n]{0,255})\s*$/i;
const fatalLine=(line:string)=>fatal.test(line)||componentArity.test(line)||missingImportedComponent.test(line)||uninvokedComponentOutput.test(line)||bundledMixFailure.test(line)||componentOutputFailure.test(line)||missingSampleSheet.test(line);
const launcherProgress=/^\s*(?:WARNING\b|WARN\b|INFO\b|N E X T F L O W\b|Launching\b|Picked up (?:JAVA_TOOL_OPTIONS|_JAVA_OPTIONS|JDK_JAVA_OPTIONS):|\* PREVIEW \*|executor\s*>|\[[a-f\d]+\/[a-f\d]+\]\s+(?:(?:Submitted|Cached|Re-used) process\s*>|process\s*>))/i;
const emptyIndexFailure=/^(?:ERROR\s*(?:~|:)\s*)?Index 0 out of bounds for length 0\.?$/i;
const pathStringComparison=/\bCannot compare\b[^\n]*(?:UnixPath|WindowsPath|java\.nio\.file\.Path)[^\n]*java\.lang\.String|\bCannot compare\b[^\n]*java\.lang\.String[^\n]*(?:UnixPath|WindowsPath|java\.nio\.file\.Path)/;
const clean=(value:unknown,limit:number)=>typeof value==='string'?value.slice(0,limit):undefined;

/** Includes do not transitively bind helpers in the importing script. */
export async function stagedHelperImportAction(cwd:string,path:string,source:string,tree:any,diagnostic:NativeDiagnostic,
 entrySha256:string,request?:string){
 const symbol=/\b(?:Unknown method invocation|Missing process or function)\s+`?([A-Za-z_]\w*)/.exec(diagnostic.message)?.[1];
 if(!symbol||isNextflowBuiltin(symbol)||!request||diagnostic.path!==path||!diagnostic.line||tree?.status!=='ANALYSED'||
    tree.sourceSha256!==entrySha256||hash(source)!==entrySha256||
    !new RegExp(`\\b(?:existing|approved|public) ${symbol} (?:helper|function)\\b`,'i').test(request)||
    tree.definitions.some((item:any)=>item.name===symbol)||
    tree.includes.some((include:any)=>include.items.some((item:any)=>(item.alias??item.name)===symbol)))return;
 const calls=tree.calls.filter((call:any)=>call.inWorkflow&&!call.receiver&&!call.hasError&&!call.possibleLocalBinding&&
  call.callee?.name===symbol&&call.startLine<=diagnostic.line!&&call.endLine>=diagnostic.line!);
 if(calls.length!==1||tree.includes.length>8)return;
 const approved=async(relativeTo:string,literal:unknown)=>{
  if(typeof literal!=='string'||!literal.startsWith('.'))return;
  const base=posix.normalize(posix.join(posix.dirname(relativeTo),literal));
  if(base.startsWith('../')||base.startsWith('/')||base.startsWith('.'))return;
  const existing=(await Promise.all([base,base+'.nf',base+'/main.nf'].map(async candidate=>{
   const bytes=await readText(cwd,candidate).catch(()=>undefined);
   return bytes===undefined?undefined:{path:candidate,bytes};
  }))).filter(Boolean);
  if(existing.length!==1)return;
  const file=existing[0]!;
  if(file.bytes!==await readText(config.publicSources,file.path).catch(()=>undefined))return;
  const parsed=await inspectNextflow(cwd,file.path);
  if((parsed.status==='ANALYSED'||parsed.status==='PARTIAL')&&parsed.sourceSha256===hash(file.bytes))return {path:file.path,tree:parsed};
 };
 const owners=new Set<string>();
 for(const include of tree.includes){
  const parent=await approved(path,include.module);
  if(!parent)continue;
  for(const binding of parent.tree.includes??[]){
   if(binding.hasError||!binding.items.some((item:any)=>item.name===symbol))continue;
   const helper=await approved(parent.path,binding.module);
   if(helper?.tree.definitions?.filter((item:any)=>item.type==='function_definition'&&item.name===symbol&&!item.hasError).length===1)owners.add(helper.path);
  }
 }
 if(owners.size!==1)return;
 const target=relative(dirname(path),[...owners][0]),from=target.startsWith('.')?target:'./'+target;
 const [call]=calls;
 return {source:{path,line:call.startLine,sha256:entrySha256,symbol,expression:Buffer.from(source).subarray(call.startByte,call.endByte).toString().slice(0,320)},
  nextAction:`At ${path}:${calls[0].startLine}, ${symbol} is called but not imported into this script. Add include { ${symbol} } from '${from}' here at file scope. Keep the existing arguments and output projection.`};
}

export function processEmitOptionAction(diagnostic:NativeDiagnostic,source:string,tree:any,path:string,entrySourceSha256:string){
 if(tree?.sourceSha256===entrySourceSha256&&hash(source)===entrySourceSha256&&diagnostic.path===path&&diagnostic.line&&
    /^(?:ERROR\s*~\s*)?No such variable: emitAs\b/.test(diagnostic.message)){
  const line=diagnostic.line,text=source.split('\n')[line-1]??'';
  const owners=(tree.definitions??[]).filter((owner:any)=>owner.type==='process_definition'&&owner.sections.some((section:any)=>
   section.type==='output_section'&&section.startLine<line&&section.endLine>=line));
  if(owners.length===1&&/^\s*stdout\s+emit:\s*[A-Za-z_]\w*,\s*emitAs:\s*true\s*(?:\/\/[^\n]*)?$/.test(text))
   return `At ${path}:${line}, remove the unsupported , emitAs: true option. Keep the existing stdout emit name, or use a file output declaration if this port must deliver Paths.`;
 }
 if(tree?.status!=='PARTIAL'||tree.sourceSha256!==entrySourceSha256||hash(source)!==entrySourceSha256||
    diagnostic.path!==path||!diagnostic.line||!diagnostic.column||
    !/\bUnexpected input:\s*['"]:['"]/.test([diagnostic.message,diagnostic.cause].join('\n')))return;
 const line=diagnostic.line,text=source.split('\n')[line-1]??'';
 const field=String.raw`(?:val|path|env|eval|file)\([^()\n]+\)`;
 const fields=`${field}(?:,\\s*${field})*`;
 const bare=new RegExp(`^\\s*tuple\\s+(${fields})\\s+(emit:\\s*[A-Za-z_]\\w*)\\s*$`).exec(text);
 const parenthesized=new RegExp(`^\\s*tuple\\((${fields})\\)\\s+(emit:\\s*[A-Za-z_]\\w*)\\s*$`).exec(text);
 const missing=bare??parenthesized;
 if(!missing||text.lastIndexOf('emit:')+5!==diagnostic.column)return;
 const errors=tree.errors.filter((error:any)=>error.startLine===line&&error.endLine===line&&
  (bare&&error.context?.type==='command_expression'&&error.context.text===text.trim()||
   parenthesized&&error.context?.type==='process_definition'&&error.text.trim()===`tuple(${missing[1]})`));
 const owners=tree.definitions.filter((owner:any)=>owner.type==='process_definition'&&owner.sections.some((section:any)=>section.type==='output_section'&&section.startLine<line&&section.endLine>=line));
 if(errors.length!==1||owners.length!==1)return;
 const edit=bare?`insert a comma before ${missing[2]}`:`write tuple ${missing[1]}, ${missing[2]}`;
 return `At ${path}:${line}, ${edit} in the ${owners[0].name} process output. Keep the existing tuple fields and output name.`;
}

/** A native error at the outer call can be caused by a named workflow's
 * emit. Use the same retained source revision and that workflow's own body. */
export function multiMapDeliveryAction(diagnostic:Pick<NativeDiagnostic,'message'|'cause'>,source:string,tree:any,path:string,workflow?:string,location?:number){
 if(tree?.status!=='ANALYSED'||tree.sourceSha256!==hash(source))return;
 const message=[diagnostic.message,diagnostic.cause].filter(Boolean).join('\n');
 const whole=/Cannot emit a multi-channel output:\s*([A-Za-z_]\w*)\b/.exec(message)?.[1];
 const into=/Missing process or function into\(/.test(message);
 if(!whole&&!into)return;
 const bytes=Buffer.from(source);
 const matches=[];
 for(const owner of tree.definitions??[]){
  if(owner.type!=='workflow_definition'||(workflow&&whole&&workflow!==owner.name))continue;
  const outputs=(owner.sections??[]).find((section:any)=>section.type==='emit_section')?.entries??[];
  const emit=whole&&outputs.find((port:any)=>port.value?port.value.trim()===whole:port.name===whole);
  if(whole&&!emit)continue;
  for(const statement of owner.controlFlow?.statements??[]){
   const text=bytes.subarray(statement.startByte,statement.endByte).toString();
   const calls=(owner.controlFlow?.calls??[]).filter((call:any)=>call.unconditional&&call.statementStartByte===statement.startByte);
   const operators=calls.filter((call:any)=>/\.multiMap$/.test(call.function??''));
   if(operators.length!==1)continue;
   const op=operators[0];
   const opText=bytes.subarray(op.startByte,op.endByte).toString();
   const criteria=opText.slice(opText.lastIndexOf('.multiMap')+'.multiMap'.length);
   if(!/^\s*\{/.test(criteria))continue;
   const ports=[...new Set([...criteria.matchAll(/^\s*([A-Za-z_]\w*):[ \t]+\S/gm)].map(match=>match[1]))];
   if(ports.length<2)continue;
   const tail=bytes.subarray(op.endByte,statement.endByte).toString();
   const assigned=/^(?:def\s+)?([A-Za-z_]\w*)\s*=/.exec(text.trim())?.[1];
   const set=/^\s*\.set\s*\{\s*([A-Za-z_]\w*)\s*\}\s*$/.exec(tail)?.[1];
   const touchingInto=into&&!!location&&calls.some((call:any)=>/\.into$/.test(call.function??'')&&call.endLine===location)&&/^\s*\.into\s*\{/.test(tail);
   if(!(whole&&(assigned===whole&&!tail.trim()||set===whole)||touchingInto))continue;
   matches.push({ports,binding:whole??assigned,emit,owner,op});
  }
 }
 if(matches.length!==1)return;
 const {ports,binding,emit,owner,op}=matches[0];
 const handle=binding??'projected';
 const at=path+':'+(emit?.startLine??location??op.endLine);
 return `At ${at} in ${owner.name??'the entry'}, multiMap yields named channels (${ports.slice(0,4).join(', ')}). `+
  (into?'Remove the .into call on that result. ':'Replace the emit of the whole multi-channel value. ')+
  `Assign the multiMap expression to ${handle} and bind each requested emit to a named channel, for example ${ports[0]} = ${handle}.${ports[0]}. If a combined stream is requested, mix the requested member channels. Preserve complete records and their Path values, then recheck.`;
}

/** Use the interface of the component that actually returns the bundled receiver. */
export function multiChannelMixReceiver(diagnostic:NativeDiagnostic,source:string,tree:any,path:string,entrySourceSha256:string){
 if(tree?.status!=='ANALYSED'||tree.sourceSha256!==entrySourceSha256||hash(source)!==entrySourceSha256||
    diagnostic.path!==path||!diagnostic.line||
    ![diagnostic.message,diagnostic.cause??''].some(message=>bundledMixFailure.test(message)))return;
 const calls=tree.calls??[];
 const candidates=calls.filter((site:any)=>site.inWorkflow&&!site.hasError&&site.receiver&&site.callee?.name==='mix'&&
  site.startLine<=diagnostic.line!&&site.endLine>=diagnostic.line!);
 if(candidates.length!==1)return;
 const [site]=candidates;
 const direct=calls.filter((call:any)=>call.inWorkflow&&!call.hasError&&!call.possibleLocalBinding&&
  call.startByte===site.receiver.startByte&&call.endByte===site.receiver.endByte&&/^[A-Za-z_]\w*$/.test(call.function??''));
 if(direct.length!==1)return;
 const {function:symbol}=direct[0];
 const owners=(tree.definitions??[]).filter((owner:any)=>['process_definition','workflow_definition'].includes(owner.type)&&owner.name===symbol&&!owner.hasError);
 if(owners.length!==1||tree.includes?.some((include:any)=>include.items?.some((item:any)=>(item.alias??item.name)===symbol)))return;
 const [owner]=owners;
 const section=owner.sections.find((part:any)=>part.type===(owner.type==='process_definition'?'output_section':'emit_section')&&!part.hasError);
 const ports=section?.entries?.map((port:any)=>owner.type==='process_definition'?port.port:port.name);
 if(!ports||ports.length<2||ports.some((port:unknown)=>typeof port!=='string')||new Set(ports).size!==ports.length)return;
 const line=site.callee.startLine;
 return {source:{path,line,sha256:entrySourceSha256,expression:site.receiver.text+'.mix(...)',symbol},
  nextAction:`At ${path}:${line}, ${symbol} returns named channels (${ports.slice(0,6).join(', ')}). Select the intended port before calling .mix. Mix only channels whose rows belong in the same stream. If both fields belong to each output row, keep them together in the producer record or match separately produced rows by their required key.`};
}

/** Resolve a failed zero-argument member or pipe call to one declared process
 * input and one workflow take. Leave uncertain receivers to ordinary repair. */
export function processInputReceiverAction(diagnostic:NativeDiagnostic,source:string,tree:any,path:string,entrySourceSha256:string){
 if(diagnostic.path!==path||!diagnostic.line||tree?.status!=='ANALYSED'||tree.sourceSha256!==entrySourceSha256||
    hash(source)!==entrySourceSha256)return;
 const message=[diagnostic.message,diagnostic.cause].filter(Boolean).join('\n');
 const missing=/\bMissing process or function ([A-Za-z_]\w*)\(\)/i.exec(message);
 const arity=componentArity.exec(message)?.groups;
 const name=missing?.[1]??(arity?.kind.toLowerCase()==='process'&&Number(arity.expected)===1&&Number(arity.called??arity.given)===0?arity.callee:undefined);
 if(!name||!/^[A-Za-z_]\w*$/.test(name)||isNextflowBuiltin(name)||
    tree.includes?.some((include:any)=>include.items?.some((item:any)=>(item.alias??item.name)===name)))return;
 const owners=tree.definitions?.filter((item:any)=>item.name===name);
 if(owners?.length!==1||owners[0].type!=='process_definition'||owners[0].hasError)return;
 const inputs=owners[0].sections.filter((part:any)=>part.type==='input_section'&&!part.hasError).flatMap((part:any)=>part.entries);
 if(inputs.length!==1)return;
 const bytes=Buffer.from(source),input=bytes.subarray(inputs[0].startByte,inputs[0].endByte).toString().trim();
 if(input.length>140||!/^(?:tuple\s+|(?:val|path)\s*\()/.test(input)||/[\r\n]/.test(input))return;
 const calls=(tree.calls??[]).filter((call:any)=>call.inWorkflow&&call.workflow&&!call.hasError&&!call.possibleLocalBinding&&call.callee?.name===name);
 if(calls.length!==1)return;
 const [call]=calls;
 const workflow=tree.definitions.filter((item:any)=>item.type==='workflow_definition'&&item.name===call.workflow&&!item.hasError);
 if(workflow.length!==1)return;
 const expression=bytes.subarray(call.startByte,call.endByte).toString();
 const leading=bytes.subarray(bytes.lastIndexOf(10,call.startByte-1)+1,call.startByte).toString();
 const receiver=missing&&call.receiver?.text&&/^[A-Za-z_]\w*$/.test(call.receiver.text)&&
  new RegExp('^'+call.receiver.text+'\\s*\\.\\s*'+name+'\\s*\\(\\s*\\)$').test(expression)?call.receiver.text:undefined;
 const pipe=!missing&&!call.receiver&&call.startLine===diagnostic.line&&
  (!arity?.scope||arity.scope.split(':').filter(Boolean).at(-1)===call.workflow)&&new RegExp('^'+name+'\\s*\\(\\s*\\)$').test(expression)?
  /^\s*(?:(?:def\s+)?[A-Za-z_]\w*\s*=\s*)?([A-Za-z_]\w*)\s*\|\s*$/.exec(leading)?.[1]:undefined;
 const channel=receiver??pipe;
 const bindings=workflow[0].bindings?.filter((binding:any)=>binding.name===channel);
 if(!channel||bindings?.length!==1||bindings[0].kind!=='take')return;
 const nativeLine=diagnostic.line;
 if(receiver&&!(call.startLine<=nativeLine&&call.endLine>=nativeLine)){
  const outer=tree.calls.filter((site:any)=>site.inWorkflow&&!site.hasError&&!site.receiver&&!site.possibleLocalBinding&&
   site.callee?.name===call.workflow&&site.startLine<=nativeLine&&site.endLine>=nativeLine);
  if(outer.length!==1)return;
 }
 return {
  source:{path,sha256:entrySourceSha256,line:call.startLine,expression:receiver?expression:channel+' | '+expression,symbol:name},
  nextAction:`At ${path}:${call.startLine}, invoke ${name}(${channel}) directly. The process declares one input, ${input}. Pass the entire declared input and preserve the existing output binding.`,
 };
}

/** Actions for source forms that a native failure and exact localization
 * jointly identify. An ambiguous receiver keeps the ordinary lookup path. */
export function localizedSourceAction(location:Pick<FailureLocation,'basis'|'source'|'closureSyntax'|'invocation'>|undefined,diagnostic?:Pick<NativeDiagnostic,'message'|'cause'|'path'|'line'|'column'>){
 const source=location?.source;
 if(!source)return;
 const at=source.path+':'+source.line;
 const call=location.invocation;
 const reportedLine=source.expression.split('\n').find(line=>line.startsWith(source.line+': '))??'';
 if(call?.form==='member_dispatch'&&receiverSubject(call.receiverType)==='collection_methods'&&call.receiverExpression&&
    (call.call||reportedLine.includes(call.receiverExpression+'.'+call.callee))){
  if(/^(?:toSortedList|sorted)$/.test(call.callee)){
   return 'At '+at+', '+call.receiverExpression+' is a list inside the closure. Sort a copy with toList().sort { a, b -> … }, using the existing scalar comparison keys. Return each complete record with its dataset and Path together. Verify the edited projection.';
  }
  if(call.callee==='collectWithIndex'){
   const parameters=/\.collectWithIndex\s*\{\s*([A-Za-z_]\w*)\s*,\s*([A-Za-z_]\w*)\s*->/.exec(reportedLine);
   if(parameters&&source.expression.includes('['+parameters[1]+']'))return 'At '+at+', collectWithIndex is unavailable on the observed list. Iterate that same list with withIndex().collect { '+parameters[2]+', '+parameters[1]+' -> … }; the closure receives value then index. Keep the original tuple body and check the existing file-to-index relationship.';
  }
 }
 const message=[diagnostic?.message,diagnostic?.cause].filter(Boolean).join('\n');
 const header=/^\d+: ([ \t]*workflow\s+([A-Za-z_]\w*)\s*\(\s*([A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*)\s*\)\s*\{)/.exec(reportedLine);
 const headerBraceError=header&&location.basis==='cst_error'&&diagnostic?.path===source.path&&diagnostic.line===source.line&&
  diagnostic.column===header[1].length&&/\bUnexpected input:\s*['"]\{['"]/.test(message);
 if(header&&(/\bInvalid workflow definition\b/i.test(message)||headerBraceError)){
  return `At ${at}, declare workflow ${header[2]} { and list ${header[3]} under take: in positional order. Preserve existing takes and the caller's arguments. Put the workflow body in main: and keep its requested emits.`;
 }
 if(location.basis==='native_location'&&diagnostic?.path===source.path&&diagnostic.line===source.line&&
    /^(?:ERROR\s*~\s*)?No match found\.?$/i.test(diagnostic.cause??diagnostic.message)){
  const groups=[...reportedLine.matchAll(/\b([A-Za-z_]\w*)\.group\(\s*\d+\s*\)/g)];
  const previous=source.expression.split('\n').find(line=>line.startsWith((source.line-1)+': '));
  const matcher=groups.length===1?groups[0][1]:undefined;
  if(matcher&&previous&&new RegExp('^\\d+:\\s*def\\s+'+matcher+'\\s*=\\s*\\(?\\s*[^();]+\\s+=~\\s+/(?:\\\\.|[^/\\\\])+/\\s*\\)?\\s*;?\\s*$').test(previous)){
   return `At ${at}, test ${matcher}.matches() before reading its capture groups, and handle an unmatched input explicitly. The preceding =~ expression creates the matcher. The native error identifies a group read before a successful match was established.`;
  }
 }
 if(location.basis==='source_invocation'&&call?.callee==='fold'&&call.form==='missing_symbol'&&
    /\.map\s*\{/.test(call.receiverExpression??'')&&/\.fold\s*\(\s*\[[^\]\n]+\]\s*\)\s*\{\s*[A-Za-z_]\w*\s*,\s*[A-Za-z_]\w*\s*->/.test(reportedLine)){
  return `At ${at}, replace the unavailable channel .fold with .reduce. Keep the existing initial value and two-argument accumulator closure. Nextflow reduce emits the final accumulator once after consuming the input stream.`;
 }
 if(pathStringComparison.test(message)&&reportedLine.includes('<=>')){
  return 'At '+at+', the comparator received a Path on one side and a String on the other. Check the compared field in both complete records before sorting. Compare scalar dataset keys and use file.name for an explicitly requested filename sort. Keep each Path in its record.';
 }
 if(location.basis==='source_invocation'&&call?.callee==='sort'&&
    (call.form==='missing_symbol'||call.form==='member_dispatch')&&
    (/(?:\.out\.[A-Za-z_]\w*\b|\.(?:mix|concat)\s*\([^()]*\)\s*$)/.test(call.receiverExpression??'')||
     /^(?:groovyx\.gpars\.dataflow\.)?Dataflow(?:Queue|Variable|ReadChannel)$/.test(call.receiverType??''))&&/\.sort\s*\{/.test(source.expression)){
  return `At ${at}, gather complete rows with .collect(flat: false). Move the existing sort and its full comparator inside a map on the collected list. Follow that map with .flatMap { rows -> rows } to emit each sorted row. Keep the downstream operators.`;
 }
 if(location.basis==='cst_error'&&location.closureSyntax&&/\.map\s*\{[^{}\n]*->[^{}\n]*->/.test(source.expression)){
  const emptyProjection=/\.multiMap\s*\{\s*(?:\w+\s*->\s*)?\}/.test(source.expression);
  return `At ${at}, replace the second arrow with a single closure body that returns the intended complete record.`+
   (emptyProjection?' The following empty multiMap has no labeled result. For one file stream, use flatMap on the verified file list to return one complete [ID, file] row per file. For named sibling outputs, give each multiMap projection a label and a value.':' Keep the declared record fields and ownership.')+
   ' Verify the edited source.';
 }
}

/** Locate a row sort immediately after a legacy Nextflow channel gather. */
export function collectRowSortAction(diagnostic:NativeDiagnostic,source:string,tree:any,path:string,entrySourceSha256:string,request?:string){
 if(tree?.status!=='ANALYSED'||tree.sourceSha256!==entrySourceSha256||hash(source)!==entrySourceSha256||
    diagnostic.path!==path||!diagnostic.line||!pathStringComparison.test([diagnostic.message,diagnostic.cause].join('\n')))return;
 const bytes=Buffer.from(source);
 const sorts=(tree.calls??[]).filter((call:any)=>call.inWorkflow&&!call.hasError&&call.callee?.name==='sort'&&
  call.receiver&&call.startLine<=diagnostic.line!&&call.endLine>=diagnostic.line!);
 if(sorts.length!==1)return;
 const [sort]=sorts;
 const comparator=/^\s*\{\s*(?<left>[A-Za-z_]\w*)\s*,\s*(?<right>[A-Za-z_]\w*)\s*->\s*(?:def\s+(?<comparison>[A-Za-z_]\w*)\s*=\s*)?(?<open>\()?\s*\k<left>\[\s*(?<field>\d+)\s*\]\s*<=>\s*\k<right>\[\s*\k<field>\s*\]\s*(?<close>\))?(?<tail>[\s\S]*)\}$/.exec(bytes.subarray(sort.callee.endByte,sort.endByte).toString())?.groups;
 if(!comparator)return;
 const {left,right,open,close,tail,comparison}=comparator;
 if(!!open!==!!close)return;
 const nextComparison=comparison?new RegExp(`^\\s*${comparison}\\s*!=\\s*0\\s*\\?\\s*${comparison}\\s*:`):/^\s*\?:/;
 if(tail.trim()||comparison){
  if(!nextComparison.test(tail))return;
  const tie=/^\s*\(\s*([A-Za-z_]\w*)\[\s*(\d+)\s*\](\.[A-Za-z_]\w*)?\s*<=>\s*([A-Za-z_]\w*)\[\s*\2\s*\]\3\s*\)\s*$/.exec(tail.replace(nextComparison,''));
  if(!tie||tie[1]!==left||tie[4]!==right)return;
 }
 const maps=(tree.calls??[]).filter((call:any)=>call.inWorkflow&&!call.hasError&&call.callee?.name==='map'&&
  call.receiver&&call.callee.endByte<sort.startByte&&call.endByte>sort.endByte&&
  bytes.subarray(call.callee.endByte,sort.startByte).toString().trim().match(/^\{\s*([A-Za-z_]\w*)\s*->$/)?.[1]===sort.receiver.text&&
  bytes.subarray(sort.endByte,call.endByte).toString().trim()==='}');
 if(maps.length!==1)return;
 const [map]=maps;
 const gathers=(tree.calls??[]).filter((call:any)=>call.inWorkflow&&!call.hasError&&call.callee?.name==='collect'&&
  call.receiver&&call.startByte===map.receiver.startByte&&call.endByte===map.receiver.endByte&&
  /^\s*\(\s*\)$/.test(bytes.subarray(call.callee.endByte,call.endByte).toString()));
 if(gathers.length!==1)return;
 const [gather]=gathers;
 const workflows=tree.definitions.filter((owner:any)=>owner.type==='workflow_definition'&&owner.startByte<=gather.startByte&&owner.endByte>=gather.endByte);
 if(workflows.length!==1)return;
 const [owner]=workflows;
 const buffer=request&&publicBufferOptions(request);
 if(buffer&&request){
  const sortBindings=owner.bindings.filter((binding:any)=>binding.kind==='binding'&&binding.endByte===map.endByte&&
   binding.value?.trim()===bytes.subarray(map.startByte,map.endByte).toString().trim());
  const sorted=sortBindings.length===1?sortBindings[0].name:undefined;
  const scope=bytes.subarray(owner.startByte,owner.endByte).toString();
  const unambiguous=sorted&&/^[A-Za-z_]\w*$/.test(sorted)&&[...scope.matchAll(new RegExp('\\b'+sorted+'\\s*=(?!=)','g'))].length===1;
  const outputs=new Set(requestedWorkflows([request]).filter(item=>item.name===owner.name).map(item=>item.emit));
  const contracts=outputStructureContracts([{id:'request',text:request,sha256:hash(request)}]);
  const reviewed=contracts.filter(contract=>outputs.has(contract.output)&&!contract.conflict&&contract.shape.kind==='list'&&contract.shape.item.kind==='tuple');
  const windows=reviewed.flatMap(contract=>{
   const ports=owner.sections.filter((section:any)=>section.type==='emit_section').flatMap((section:any)=>section.entries)
    .filter((port:any)=>port.name===contract.output&&!port.value);
   const bindings=owner.bindings.filter((binding:any)=>binding.kind==='binding'&&binding.name===contract.output);
   if(ports.length!==1||bindings.length!==1)return [];
   return (tree.calls??[]).filter((call:any)=>call.inWorkflow&&call.workflow===owner.name&&!call.hasError&&call.callee?.name==='buffer'&&
    call.endByte===bindings[0].endByte&&call.startByte>map.endByte&&call.receiver?.text===sorted&&
    bytes.subarray(call.startByte,call.endByte).toString().trim()===bindings[0].value?.trim());
  });
  if(unambiguous&&windows.length===1){
   const [window]=windows;
   const args=/^\s*\(([^()]*)\)\s*$/.exec(bytes.subarray(window.callee.endByte,window.endByte).toString());
   const supplied=args&&bufferOptions(args[1]);
   if(supplied&&supplied.size===buffer.size&&supplied.skip===buffer.skip&&supplied.remainder===buffer.remainder)
    return `At ${path}:${gather.callee.startLine}, change .collect() to .collect(flat: false). The row comparator received a Path and a String because collect flattened the record stream. At line ${window.callee.startLine}, use ${sorted}.flatMap { rows -> rows } before .buffer so skip and size count intact rows. Keep the requested sort key, buffer options and companion output.`;
  }
 }
 const projections=(tree.calls??[]).filter((call:any)=>call.inWorkflow&&!call.hasError&&call.receiver&&
  ['map','flatMap','filter'].includes(call.callee?.name)&&call.receiver.endByte<call.endByte);
 let producer=gather.receiver;
 const binding=/^[A-Za-z_]\w*$/.exec(producer.text)?.[0];
 if(binding){
  const assignment=new RegExp('^\\s*'+binding+'\\s*=(?!=)\\s*$');
  const writes=[...bytes.subarray(owner.startByte,owner.endByte).toString().matchAll(new RegExp('\\b'+binding+'\\s*=(?!=)','g'))];
  const previous=projections.filter((call:any)=>call.endByte<gather.startByte&&owner.controlFlow?.statements.some((stmt:any)=>
   stmt.type==='assignment'&&stmt.endByte===call.endByte&&assignment.test(bytes.subarray(stmt.startByte,call.startByte).toString())));
  if(writes.length!==1||previous.length!==1)return;
  producer=previous[0].receiver;
 }
 while(!/^[A-Za-z_]\w*\.out\.[A-Za-z_]\w*$/.test(producer.text)){
  const takes=owner.sections.find((section:any)=>section.type==='take_section')?.entries.filter((item:any)=>item.type==='workflow_take')??[];
  if(owner.name&&takes.length===1&&takes[0].name===producer.text){
   const callers=tree.calls.filter((call:any)=>call.function===owner.name&&call.inWorkflow&&!call.possibleLocalBinding&&!call.hasError);
   if(callers.length!==1)return;
   const [caller]=callers;
   const arg=/^\s*\(\s*([A-Za-z_]\w*\.out\.[A-Za-z_]\w*)\s*\)$/.exec(bytes.subarray(caller.callee.endByte,caller.endByte).toString())?.[1];
   if(!arg||new RegExp('\\b'+producer.text+'\\s*=(?!=)').test(bytes.subarray(owner.startByte,owner.endByte).toString()))return;
   producer={...producer,text:arg};
   break;
  }
  const owners=projections.filter((call:any)=>call.startByte===producer.startByte&&call.endByte===producer.endByte);
  if(owners.length!==1)return;
  producer=owners[0].receiver;
 }
 const next=(tree.calls??[]).find((call:any)=>call.inWorkflow&&!call.hasError&&call.callee?.name==='collate'&&
  call.receiver?.startByte===map.startByte&&call.receiver?.endByte===map.endByte);
 const window=next&&/^\s*\(\s*(\d+)\s*,\s*[1-9]\d*\s*,\s*false\s*\)$/.exec(bytes.subarray(next.callee.endByte,next.endByte).toString());
 const downstream=window&&Number(window[1])>1
  ? ` Add .flatMap { rows -> rows } after the sort map and before collate at line ${next.callee.startLine}. That feeds complete rows into each window.`
  : ' Recheck the existing comparator and selection with intact rows.';
 return `At ${path}:${gather.callee.startLine}, change .collect() on the stream from ${producer.text} to .collect(flat: false) for this row sort. The comparison at line ${diagnostic.line} received a Path and a String. Legacy channel collect flattens tuple emissions by default, so the comparator can index individual fields as though they were complete records.`+downstream;
}

function sourceBoundSort(diagnostic:NativeDiagnostic,source:string,tree:any,path:string,sha256:string,localized?:RepairExpression){
 if(tree?.status!=='ANALYSED'||tree.sourceSha256!==sha256||hash(source)!==sha256||diagnostic.path!==path||
    !/\bMissing process or function sort\(/.test([diagnostic.message,diagnostic.cause].join('\n')))return;
 const lines=[diagnostic.line,localized?.path===path&&localized.sha256===sha256?localized.line:undefined];
 const calls=(tree.calls??[]).filter((call:any)=>call.inWorkflow&&!call.hasError&&!call.possibleLocalBinding);
 const sorts=calls.filter((call:any)=>call.callee?.name==='sort'&&call.receiver&&lines.some(line=>line&&call.callee.startLine<=line&&call.endLine>=line));
 if(sorts.length!==1)return;
 const [sort]=sorts,bytes=Buffer.from(source);
 const comparator=bytes.subarray(sort.callee.endByte,sort.endByte).toString().trim();
 if(!comparator.startsWith('{')&&!/^\(\s*\)$/.test(comparator))return;
 const owners=tree.definitions.filter((owner:any)=>owner.type==='workflow_definition'&&!owner.hasError&&
  owner.startByte<=sort.startByte&&owner.endByte>=sort.endByte&&owner.controlFlow?.calls.some((site:any)=>
   site.unconditional&&site.startByte===sort.startByte&&site.endByte===sort.endByte));
 if(owners.length!==1)return;
 const [owner]=owners;
 const ownerCalls=calls.filter((call:any)=>call.workflow===owner.name&&call.startByte>=owner.startByte&&call.endByte<=owner.endByte);
 const subsequentGather=ownerCalls.find((call:any)=>call.callee?.name==='collect'&&
  call.receiver?.startByte===sort.startByte&&call.receiver?.endByte===sort.endByte&&
  /^\s*\(\s*\)$/.test(bytes.subarray(call.callee.endByte,call.endByte).toString()));
 const rowStream={sort,valueChannel:false,subsequentGather:subsequentGather?.callee.startLine,flatteningGather:undefined};
 let receiver=sort.receiver,projected=false;
 for(let depth=0;depth<8;depth++){
  const component=/^([A-Za-z_]\w*)\s*\.\s*out\s*\.\s*[A-Za-z_]\w*$/.exec(receiver.text)?.[1];
  if(component){
   const definitions=tree.definitions.filter((item:any)=>item.name===component&&!item.hasError&&['process_definition','workflow_definition'].includes(item.type));
   const imports=tree.includes.flatMap((item:any)=>item.hasError?[]:item.items.filter((symbol:any)=>(symbol.alias??symbol.name)===component));
   const invocations=owner.controlFlow.calls.filter((call:any)=>call.function===component);
   if(definitions.length+imports.length!==1||invocations.length!==1||!invocations[0].unconditional||invocations[0].endByte>=sort.startByte)return;
   return rowStream;
  }
  const exact=ownerCalls.filter((call:any)=>call.startByte===receiver.startByte&&call.endByte===receiver.endByte);
  if(exact.length===1){
   const [call]=exact;
   // groupTuple is a row-stream operator in DSL2; do not extend this
   // shortcut to Groovy collection methods such as flatten or collate.
   if(call.receiver&&call.callee?.name==='groupTuple')return rowStream;
   if(call.receiver&&['collect','toList','toSortedList'].includes(call.callee?.name)){
    if(projected)return;
    const factory=bytes.subarray(call.callee.endByte,call.endByte).toString();
    if(call.callee.name==='collect'&&!/^\s*\(\s*(?:flat\s*:\s*(?:false|true))?\s*\)$/.test(factory))return;
    if(call.callee.name==='toList'&&!/^\s*\(\s*\)$/.test(factory))return;
    return {sort,valueChannel:true,subsequentGather:undefined,flatteningGather:call.callee.name==='collect'&&!/flat\s*:\s*false/.test(factory)?call.callee.startLine:undefined};
   }
   if(call.receiver&&['map','flatMap','filter','groupTuple','flatten','join','cross','mix','distinct','unique'].includes(call.callee?.name)){
    projected=true;receiver=call.receiver;continue;
   }
   return;
  }
  const name=/^[A-Za-z_]\w*$/.exec(receiver.text.trim())?.[0];
  if(!name)return;
  const lexical=new RegExp('^\\s*(?:def\\s+)?'+name+'\\s*=(?!=)\\s*$');
  const assignments=owner.controlFlow.statements.flatMap((statement:any)=>{
   if(!['assignment','variable_declaration'].includes(statement.type)||statement.endByte>receiver.startByte)return [];
   return ownerCalls.filter((call:any)=>statement.endByte===call.endByte&&statement.startByte<call.startByte&&
    lexical.test(bytes.subarray(statement.startByte,call.startByte).toString()));
  });
  const writes=[...bytes.subarray(owner.startByte,owner.endByte).toString().matchAll(new RegExp('\\b'+name+'\\s*=(?!=)','g'))];
  if(!writes.length&&owner.bindings?.filter((binding:any)=>binding.kind==='take'&&binding.name===name).length===1)return rowStream;
  if(assignments.length!==1||writes.length!==1)return;
  const assignment=assignments[0];
  receiver={...assignment,text:bytes.subarray(assignment.startByte,assignment.endByte).toString()};
 }
}

/** Use the exact source chain of a failed channel sort. */
export function processPortSortAction(diagnostic:NativeDiagnostic,source:string,tree:any,path:string,entrySourceSha256:string,localized?:RepairExpression){
 const result=sourceBoundSort(diagnostic,source,tree,path,entrySourceSha256,localized);
 if(!result)return;
 const {sort,valueChannel,flatteningGather,subsequentGather}=result;
 if(valueChannel)return `At ${path}:${sort.callee.startLine}, the receiver emits one gathered list. Apply the existing sort and comparator inside .map on that list.`+
  (flatteningGather?` At line ${flatteningGather}, use flat: false when the request keeps whole tuples.`:'')+
  ' Re-emit individual rows before any downstream per-record operation.';
 const gather=subsequentGather?`move the .collect() at line ${subsequentGather} before the sort and use .collect(flat: false)`:
  'collect complete rows with .collect(flat: false)';
 return `At ${path}:${sort.callee.startLine}, ${gather}, apply the existing sort and comparator inside .map on that list, then re-emit the sorted rows with .flatMap { rows -> rows }. Keep the downstream operator and record fields.`;
}

/** Localize a failed decorate/sort/undecorate chain, including a diagnostic at its direct caller. */
export function decoratedChannelSortAction(diagnostic:NativeDiagnostic,source:string,tree:any,path:string,sha256:string){
 if(tree?.status!=='ANALYSED'||tree.sourceSha256!==sha256||hash(source)!==sha256||diagnostic.path!==path||!diagnostic.line||
    !/\bMissing process or function sort\((?:\[false\]|\[\[false\]\])\)/.test(diagnostic.message))return;
 const bytes=Buffer.from(source);
 const calls=(tree.calls??[]).filter((call:any)=>call.inWorkflow&&!call.hasError&&!call.possibleLocalBinding);
 const args=(call:any)=>bytes.subarray(call.callee.endByte,call.endByte).toString().trim();
 const callAt=(span:any,name:string)=>calls.find((call:any)=>call.callee?.name===name&&call.startByte===span?.startByte&&call.endByte===span?.endByte);
 const atFailure=(call:any)=>call.callee.startLine<=diagnostic.line!&&diagnostic.line!<=call.endLine;
 const sorts=calls.filter((call:any)=>call.callee?.name==='sort'&&call.receiver&&/^\(\s*\[\s*false\s*\]\s*\)$/.test(args(call)));
 const direct=sorts.filter(atFailure);
 const candidates=direct.length?direct:sorts.filter((sort:any)=>{
  if(!sort.workflow||tree.definitions.filter((d:any)=>d.name===sort.workflow&&!d.hasError&&d.type==='workflow_definition').length!==1)return false;
  const caller=calls.filter((call:any)=>call.function===sort.workflow&&!call.receiver);
  return caller.length===1&&atFailure(caller[0]);
 });
 if(candidates.length!==1)return;
 const [sort]=candidates;
 const decorate=callAt(sort.receiver,'map');
 const restore=calls.filter((call:any)=>call.callee?.name==='map'&&call.receiver?.startByte===sort.startByte&&call.receiver?.endByte===sort.endByte);
 if(!decorate||restore.length!==1||
    !/^\{\s*([A-Za-z_]\w*)\s*->\s*\[\s*\1\.[A-Za-z_]\w*\s*,\s*\1\s*\]\s*\}$/.test(args(decorate))||
    !/^\{\s*[A-Za-z_]\w*\s*,\s*([A-Za-z_]\w*)\s*->\s*\1\s*\}$/.test(args(restore[0])))return;
 const input=decorate.receiver?.text.trim();
 if(!input||!/^[A-Za-z_]\w*$/.test(input))return;
 const setters=calls.filter((call:any)=>call.workflow===sort.workflow&&call.endByte<decorate.startByte&&
  call.callee?.name==='set'&&call.receiver&&args(call).replace(/\s/g,'')===`{${input}}`);
 if(setters.length!==1||/\b(?:process|workflow|def)\s+set\b/.test(source))return;
 const line=sort.callee.startLine;
 return {source:expressionAt(path,source,sha256,line,line,'sort'),
  nextAction:`At ${path}:${line}, replace .sort([false]) with .toSortedList { left, right -> left[0] <=> right[0] }.flatMap { rows -> rows }. Keep the adjacent key/record projections. This sorts complete pairs by the existing key and emits each record again before downstream batching.`};
}

/** Localize a Path being iterated as its directory-name segments in a file loop. */
export function pathSegmentIterationAction(diagnostic:NativeDiagnostic,source:string,tree:any,path:string,sha256:string,cwd:string){
 if(tree?.status!=='ANALYSED'||tree.sourceSha256!==sha256||hash(source)!==sha256||diagnostic.path!==path||!diagnostic.line)return;
 const rootSegment=cwd.split('/').filter(Boolean)[0];
 const missing=/\bNo such file or directory:\s*([A-Za-z0-9._-]+)\s*$/i.exec(diagnostic.message)?.[1]??
  /(?:^|~\s*)([A-Za-z0-9._-]+) \(No such file or directory\)\s*$/i.exec(diagnostic.message)?.[1];
 if(!rootSegment||missing!==rootSegment)return;
 const bytes=Buffer.from(source),line=diagnostic.line;
 const calls=(tree.calls??[]).filter((call:any)=>call.inWorkflow&&!call.hasError&&call.callee);
 const loops=calls.filter((call:any)=>call.callee.name==='each'&&call.receiver&&call.callee.startLine<line&&call.endLine>=line&&
  /^[A-Za-z_]\w*$/.test(call.receiver.text.trim()));
 if(loops.length!==1)return;
 const [loop]=loops;
 const receiver=loop.receiver.text.trim();
 const item=/^\s*\{\s*([A-Za-z_]\w*)\s*->/.exec(bytes.subarray(loop.callee.endByte,loop.endByte).toString())?.[1];
 if(!item||!new RegExp(`\\b${item}\\.(?:getText|text|readLines|toString|toFile)\\b`).test(source.split(/\r?\n/)[line-1]??''))return;
 const projections=calls.filter((call:any)=>['map','flatMap'].includes(call.callee.name)&&call.startByte<loop.startByte&&call.endByte>loop.endByte&&
  new RegExp(`^\\s*\\{\\s*[A-Za-z_]\\w*\\s*,\\s*${receiver}\\s*->`).test(bytes.subarray(call.callee.endByte,call.endByte).toString()));
 if(projections.length!==1)return;
 const loopLine=loop.callee.startLine;
 return {source:expressionAt(path,source,sha256,loopLine,loopLine,'each'),
  nextAction:`At ${path}:${loopLine}, the file reader receives ${JSON.stringify(missing)}, which is also the first segment of the project Path. A single Path iterates over its name segments. Before .each, use a one-element list when ${receiver} is a java.nio.file.Path and keep an existing file list as-is. Read each complete Path and leave record construction and downstream ordering intact.`};
}

/** A process directive is not a callable on a workflow's emitted channel. */
export function workflowPublishDirectiveAction(diagnostic:NativeDiagnostic,source:string,tree:any,path:string,sha256:string,localized?:RepairExpression){
 if(tree?.status!=='ANALYSED'||tree.sourceSha256!==sha256||hash(source)!==sha256||diagnostic.path!==path||
    !/\b(?:Missing process or function publishDir\(|Cannot invoke method publishDir\(\) on null object)/.test(diagnostic.message))return;
 const lines=[diagnostic.line,localized?.path===path&&localized.sha256===sha256?localized.line:undefined];
 const sites=tree.calls.filter((call:any)=>call.inWorkflow&&!call.hasError&&!call.possibleLocalBinding&&call.callee?.name==='publishDir'&&
  lines.some(line=>line&&call.callee.startLine<=line&&call.endLine>=line));
 if(sites.length!==1||tree.definitions.some((owner:any)=>owner.name==='publishDir')||
    tree.includes.some((include:any)=>include.items.some((item:any)=>(item.alias??item.name)==='publishDir')))return;
 const [site]=sites,line=site.callee.startLine;
 return {source:expressionAt(path,source,sha256,line,line,'publishDir'),
  nextAction:`At ${path}:${line}, remove this workflow-level publishDir call. It belongs on a producing process as a directive. Keep the existing channel and its emit. If publication is required, handle it separately without changing the emitted rows.`};
}

/** Localize a deferred row sort when the runtime reports its outer workflow call. */
export function workflowInputSortAction(diagnostic:NativeDiagnostic,source:string,tree:any,path:string,entrySourceSha256:string){
 if(tree?.status!=='ANALYSED'||tree.sourceSha256!==entrySourceSha256||hash(source)!==entrySourceSha256||
    diagnostic.path!==path||!diagnostic.line||!/\bMissing process or function sort\(/.test(diagnostic.message))return;
 const calls=(tree.calls??[]).filter((call:any)=>call.inWorkflow&&!call.hasError&&!call.possibleLocalBinding);
 const workflows=(tree.definitions??[]).filter((owner:any)=>owner.type==='workflow_definition'&&owner.name&&!owner.hasError);
 const candidates=workflows.filter((owner:any)=>calls.some((call:any)=>!call.receiver&&call.callee?.name===owner.name&&
  call.startLine<=diagnostic.line!&&call.endLine>=diagnostic.line!&&!(owner.startByte<=call.startByte&&owner.endByte>=call.endByte)));
 if(candidates.length!==1)return;
 const [owner]=candidates;
 const takes=(owner.sections??[]).filter((section:any)=>section.type==='take_section'&&!section.hasError)
  .flatMap((section:any)=>section.entries?.filter((entry:any)=>entry.type==='workflow_take')??[]);
 const ownerCalls=calls.filter((call:any)=>call.startByte>=owner.startByte&&call.endByte<=owner.endByte);
 const sorts=ownerCalls.filter((call:any)=>call.callee?.name==='sort'&&call.receiver);
 if(sorts.length!==1)return;
 const [sort]=sorts,bytes=Buffer.from(source);
 const atReceiver=(call:any,receiver:any)=>receiver&&call.startByte===receiver.startByte&&call.endByte===receiver.endByte;
 const projections=ownerCalls.filter((call:any)=>atReceiver(call,sort.receiver)&&['map','flatMap','filter'].includes(call.callee?.name));
 if(projections.length!==1||takes.filter((entry:any)=>entry.name===projections[0].receiver?.text.trim()).length!==1)return;
 const gathers=ownerCalls.filter((call:any)=>call.callee?.name==='collect'&&atReceiver(sort,call.receiver)&&
  /^\s*\(\s*flat\s*:\s*false\s*\)$/.test(bytes.subarray(call.callee.endByte,call.endByte).toString()));
 if(gathers.length!==1)return;
 return `At ${path}:${sort.callee.startLine} in ${owner.name}, move the existing .collect(flat: false) before .sort. Inside .flatMap { rows -> ... }, sort the received list using the existing ordering and return that list so individual rows feed the next operator. Keep each complete row.`;
}

/** A parsed take section can still contain executable statements rejected by
 * the native compiler. Locate that boundary in the receipt-matched entry. */
export function workflowTakeAction(diagnostic:NativeDiagnostic,source:string,tree:any,path:string,entrySourceSha256:string){
 if(tree?.status!=='ANALYSED'||tree.sourceSha256!==entrySourceSha256||hash(source)!==entrySourceSha256||
    !diagnostic.line||!/\bInvalid workflow take\b/i.test([diagnostic.cause,diagnostic.message].filter(Boolean).join('\n')))return;
 const line=diagnostic.line;
 const owners=(tree.definitions??[]).filter((node:any)=>node.type==='workflow_definition'&&node.name&&!node.hasError&&
  node.startLine<=line&&node.endLine>=line);
 if(owners.length!==1)return;
 const [owner]=owners;
 const takes=(owner.sections??[]).filter((section:any)=>section.type==='take_section');
 const mains=(owner.sections??[]).filter((section:any)=>section.type==='main_section');
 if(takes.length!==1||mains.length>1)return;
 const [take]=takes,[main]=mains;
 const entries=(take.entries??[]).filter((entry:any)=>!['line_comment','block_comment'].includes(entry.type));
 const isExecutable=(entry:any)=>['expression_statement','assignment','variable_declaration'].includes(entry.type);
 const first=entries.findIndex(isExecutable);
 if(first<=0||!entries.slice(0,first).every((entry:any)=>entry.type==='workflow_take'&&typeof entry.name==='string')||
    !entries.slice(first).every(isExecutable)||!entries.slice(first).some((entry:any)=>entry.startLine<=line&&entry.endLine>=line))return;
 const start=entries[first].startLine;
 const body=main&&Buffer.from(source).subarray(main.startByte,main.endByte).toString('utf8');
 if(main&&main.startByte<take.startByte&&!/^\s*main\s*:\s*$/.test(body))return;
 const edit=main?(main.startByte<take.startByte?
  `Move the empty main: label from line ${main.startLine} to just before the statement on line ${start}.`:
  `Move the executable statements starting on line ${start} into the existing main: on line ${main.startLine}.`):
  `Insert main: before the first executable statement on line ${start}.`;
 const inputs=entries.slice(0,first).map((entry:any)=>entry.name);
 if(inputs.length>8||inputs.join(', ').length>150)return;
 return `At ${path}:${line} in ${owner.name}, an executable statement is under take:. Keep ${inputs.join(', ')} in take: in that order. ${edit} Preserve the caller's arguments and emit bindings.`;
}

/** A function-style workflow header can make the compiler flag a later
 * take declaration or report the input variable as undefined. */
export function legacyWorkflowSignatureAction(diagnostic:NativeDiagnostic,source:string,path:string,entrySourceSha256:string){
 if(diagnostic.path!==path||!diagnostic.line||hash(source)!==entrySourceSha256)return;
 const message=[diagnostic.message,diagnostic.cause].join('\n');
 if(!/\b(?:Invalid workflow (?:take|definition)|Unexpected input|No such variable)\b/i.test(message))return;
 const lines=source.split(/\r?\n/),end=diagnostic.line;
 const start=lines.slice(0,end).findLastIndex(line=>/^\s*workflow\b/.test(line));
 if(start<0||end-start>40)return;
 const header=/^\s*workflow\s+([A-Za-z_]\w*)\s*\(\s*(?:(?:take\s*:?\s*)?([A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*))?\s*\)\s*\{\s*$/.exec(lines[start]);
 if(!header)return;
 const declared=header[2]?.split(/\s*,\s*/);
 const variable=/\bNo such variable:\s*([A-Za-z_]\w*)/.exec(message)?.[1];
 if(variable&&!declared?.includes(variable))return;
 const label=lines.slice(start+1,end+2).find(line=>/^\s*take\s*:/.test(line));
 if(!declared&&!label)return;
 return `At ${path}:${start+1}, replace the function-style header with workflow ${header[1]} {. Use one take: section with ${declared?.join(', ')??'the existing positional inputs'} as bare names. Put executable statements under main:. Keep the same caller and emit bindings.`;
}

export function legacyClosureFanoutAction(diagnostic:NativeDiagnostic,source:string,tree:any,path:string,entrySha256:string){
 if(diagnostic.path!==path||hash(source)!==entrySha256||tree?.sourceSha256!==entrySha256||
    !/\bMissing process or function into\(/.test(diagnostic.message))return;
 const bytes=Buffer.from(source);
 const sites=(tree.calls??[]).filter((call:any)=>call.inWorkflow&&call.workflow&&!call.hasError&&
  call.callee?.name==='into'&&/^[A-Za-z_]\w*$/.test(call.receiver?.text??''));
 if(sites.length!==1)return;
 const [site]=sites,owner=(tree.definitions??[]).find((def:any)=>def.name===site.workflow&&def.startByte<=site.startByte&&def.endByte>=site.endByte&&!def.hasError);
 const input=site.receiver.text;
 if(!owner?.bindings?.some((binding:any)=>binding.kind==='take'&&binding.name===input)||
    owner.bindings.some((binding:any)=>binding.kind!=='take'&&binding.name===input))return;
 const aliases=/^\s*\{\s*([A-Za-z_]\w*)\s*;\s*([A-Za-z_]\w*)\s*;?\s*\}$/.exec(bytes.subarray(site.callee.endByte,site.endByte).toString());
 if(!aliases||new Set([input,aliases[1],aliases[2]]).size!==3||
    aliases.slice(1).some(alias=>owner.bindings.some((binding:any)=>binding.name===alias)))return;
 return `At ${path}:${site.callee.startLine}, remove .into and use ${input} directly wherever ${aliases[1]} and ${aliases[2]} were consumed. DSL2 can feed both consumers from the same channel. Preserve the two consumers and their projections.`;
}

/** Localize a scalar closure error only when a unique parsed map produces
 * pairs, flatten breaks those pairs, and the next closure takes two fields. */
export function flattenedRowAction(diagnostic:NativeDiagnostic,source:string,tree:any,path:string,entrySha256:string){
 if(tree?.status!=='ANALYSED'||tree.sourceSha256!==entrySha256||hash(source)!==entrySha256)return;
 const scalar=/\bInvalid method invocation [`'](?:call|doCall)[`'] with arguments: [^\[\r\n][^\r\n]+ \((?:java\.lang\.String|org\.codehaus\.groovy\.runtime\.GStringImpl)\) on _closure\d+ type/.test(diagnostic.message);
 const grouped=/\bUnknown method invocation [`']collect[`'] on GroupTupleOp type\b/.test(diagnostic.message);
 const badJoin=/\bUnknown method invocation [`']join[`'] on (?:String|GStringImpl) type\b/.test(diagnostic.message);
 if(!scalar&&!grouped&&!badJoin)return;
 const bytes=Buffer.from(source),calls=(tree.calls??[]).filter((call:any)=>call.inWorkflow&&call.workflow&&!call.hasError&&call.receiver);
 const receiverOf=(outer:any,inner:any)=>outer.workflow===inner.workflow&&outer.receiver.startByte===inner.startByte&&outer.receiver.endByte===inner.endByte;
 const suffix=(call:any)=>bytes.subarray(call.callee.endByte,call.endByte).toString();
 const sites=calls.filter((call:any)=>call.callee?.name==='flatten'&&/^\s*\(\s*\)\s*$/.test(suffix(call))).flatMap((flatten:any)=>{
  const mapped=calls.find((call:any)=>call.callee?.name==='map'&&receiverOf(flatten,call));
  const owner=tree.definitions?.find((item:any)=>item.name===flatten.workflow&&item.type==='workflow_definition');
  const assigned=owner?.bindings?.filter((item:any)=>item.kind==='binding'&&item.startByte<=flatten.startByte&&
   item.endByte===flatten.endByte&&owner.bindings.filter((other:any)=>other.name===item.name).length===1)??[];
  const next=calls.find((call:any)=>call.workflow===flatten.workflow&&
   (receiverOf(call,flatten)||assigned.length===1&&call.startByte>flatten.endByte&&call.receiver.text===assigned[0].name)&&
   (grouped?call.callee?.name==='groupTuple':call.callee?.name==='map'&&
    (badJoin?/\bjoin\s*\(/.test(suffix(call)):/^\s*\{\s*[A-Za-z_]\w*\s*,\s*[A-Za-z_]\w*\s*->/.test(suffix(call)))));
  if(!mapped||!next)return [];
  const projection=/\b([A-Za-z_]\w*)\.collect\s*\{\s*([A-Za-z_]\w*)\s*->\s*\[([^\[\]\r\n]+)\]\s*\}\s*\}\s*$/.exec(suffix(mapped));
  const row=grouped&&/^\s*\{\s*(\w+)\s*,\s*(\w+)\s*->[\s\S]*?return\s*\[\s*\1\s*,\s*\w+\s*,\s*\2\s*\]\s*\}\s*$/.exec(suffix(mapped));
  return projection||row?[{mapped,flatten,row}]:[];
 });
 if(sites.length!==1)return;
 const [{mapped,flatten,row}]=sites;
 if(row)return `At ${path}:${mapped.callee.startLine}, use flatMap on the input records and return one intact [${row[1]}, category, Path] for each item in the file list. Remove the recursive flatten at line ${flatten.callee.startLine}. It sends individual fields to groupTuple instead of three-field records.`;
 return `At ${path}:${mapped.callee.startLine}, change the map that returns a list of rows to flatMap and remove the following .flatten() at line ${flatten.callee.startLine}. The downstream operator needs whole rows; flatten sends the fields individually.`;
}

export function collectFileSkipAction(diagnostic:NativeDiagnostic,source:string,tree:any,path:string,entrySha256:string){
 if(tree?.status!=='ANALYSED'||tree.sourceSha256!==entrySha256||hash(source)!==entrySha256||
    !/\bValue '(?:true|false)' cannot be used in (?:in )?parameter 'skip' for operator 'collectFile'/.test(diagnostic.message))return;
 const bytes=Buffer.from(source);
 const sites=(tree.calls??[]).filter((call:any)=>call.inWorkflow&&!call.hasError&&call.callee?.name==='collectFile'&&
  /(?:[(,])\s*skip\s*:\s*(?:true|false)\s*[,)]/.test(bytes.subarray(call.callee.endByte,call.endByte).toString()));
 if(sites.length!==1)return;
 return `At ${path}:${sites[0].callee.startLine}, remove the boolean skip from collectFile. It takes an integer count of lines to skip in each input. For a headerless report, format the rows without supplying a header.`;
}

/** v1 can report the opening brace for an empty emit section in the body. */
function emptyWorkflowEmitAction(diagnostic:NativeDiagnostic,source:string,tree:any,path:string,entrySourceSha256:string){
 if(tree?.status!=='ANALYSED'||tree.sourceSha256!==entrySourceSha256||hash(source)!==entrySourceSha256||
    !diagnostic.line||!/\bUnexpected input:\s*['"]\{['"]/.test(diagnostic.cause??diagnostic.message))return;
 const header=source.split(/\r?\n/)[diagnostic.line-1]??'';
 const name=/^[ \t]*workflow[ \t]+([A-Za-z_]\w*)[ \t]*\{[ \t]*(?:\/\/.*)?$/.exec(header)?.[1];
 if(!name||diagnostic.column!==undefined&&diagnostic.column!==header.indexOf('{')+1)return;
 const owners=(tree.definitions??[]).filter((owner:any)=>owner.type==='workflow_definition'&&owner.name===name&&
  owner.startLine===diagnostic.line&&!owner.hasError);
 if(owners.length!==1)return;
 const emits=(owners[0].sections??[]).filter((section:any)=>section.type==='emit_section');
 if(emits.length!==1||emits[0].hasError||emits[0].entries?.length!==0||!/^emit[ \t]*:[ \t]*$/.test(emits[0].text))return;
 return `At ${path}:${emits[0].startLine}, ${name} has an empty emit: section. Remove the empty label if the workflow delivers artifacts only. If the scientist requested a channel, bind that channel under emit: using the requested name where specified. Preserve the existing body and recheck.`;
}

/** v1 set binds a channel but returns nothing. Qualify the exact caller
 * assignment before blaming it for a callee's null workflow input. */
export function assignedTerminalSetAction(diagnostic:NativeDiagnostic,source:string,tree:any,path:string,entrySourceSha256:string){
 const method=/\bCannot invoke method ([A-Za-z_]\w*)\(\) on null object\b/.exec(diagnostic.message)?.[1];
 if(!method||diagnostic.path!==path||!diagnostic.line||tree?.status!=='ANALYSED'||
    tree.sourceSha256!==entrySourceSha256||hash(source)!==entrySourceSha256)return;
 const line=diagnostic.line,calls=tree.calls??[],bytes=Buffer.from(source);
 const uses=calls.filter((call:any)=>call.inWorkflow&&call.workflow&&!call.hasError&&!call.possibleLocalBinding&&
  call.callee?.name===method&&call.startLine<=line&&call.endLine>=line&&/^[A-Za-z_]\w*$/.test(call.receiver?.text??''));
 if(uses.length!==1)return;
 const [use]=uses,workflows=tree.definitions.filter((owner:any)=>owner.type==='workflow_definition'&&!owner.hasError);
 const callee=workflows.filter((owner:any)=>owner.name===use.workflow),entry=workflows.filter((owner:any)=>!owner.name);
 if(callee.length!==1||entry.length!==1||entry[0].controlFlow?.unknown?.length||
    tree.includes?.some((include:any)=>include.items?.some((item:any)=>(item.alias??item.name)===use.workflow)))return;
 const takes=callee[0].sections.find((section:any)=>section.type==='take_section')?.entries?.filter((item:any)=>item.type==='workflow_take')??[];
 const slots=takes.flatMap((take:any,index:number)=>take.name===use.receiver.text?[index]:[]);
 if(slots.length!==1||new RegExp(`\\b${use.receiver.text}\\s*=(?!=)`).test(bytes.subarray(callee[0].startByte,use.startByte).toString()))return;
 const direct=(call:any)=>entry[0].controlFlow?.calls.some((site:any)=>site.unconditional&&site.startByte===call.startByte&&site.endByte===call.endByte);
 const callers=calls.filter((call:any)=>call.inWorkflow&&call.workflow===null&&!call.receiver&&!call.hasError&&!call.possibleLocalBinding&&call.callee?.name===use.workflow);
 if(callers.length!==1||!direct(callers[0])||callers[0].positionalArgumentSpans?.length!==takes.length)return;
 const argument=callers[0].positionalArgumentSpans[slots[0]];
 const name=bytes.subarray(argument.startByte,argument.endByte).toString().trim();
 if(!/^[A-Za-z_]\w*$/.test(name)||[...bytes.subarray(entry[0].startByte,callers[0].startByte).toString().matchAll(new RegExp(`\\b${name}\\s*=(?!=)`,'g'))].length!==1)return;
 const writes=entry[0].controlFlow?.statements.filter((item:any)=>new RegExp(`^\\s*(?:def\\s+)?${name}\\s*=(?!=)`).test(bytes.subarray(item.startByte,item.endByte).toString()))??[];
 const setters=calls.filter((call:any)=>call.inWorkflow&&call.workflow===null&&!call.hasError&&!call.possibleLocalBinding&&call.callee?.name==='set'&&
  call.receiver&&call.channelAssignment?.name===name&&call.endByte===call.channelAssignment.endByte&&call.endByte<=callers[0].startByte&&direct(call));
 if(setters.length!==1||writes.length!==1||writes[0].startByte!==setters[0].channelAssignment.startByte)return;
 const [setter]=setters;
 const suffix=bytes.subarray(setter.receiver.endByte,setter.endByte).toString();
 if(!new RegExp(`^\\s*\\.set\\s*\\{\\s*${name}\\s*\\}$`).test(suffix)||
    !/^\s*(?:Channel|channel)\s*\.\s*(?:of|from|fromList|fromPath|fromFilePairs|value|empty)\s*\(/.test(setter.receiver.text))return;
 const site=expressionAt(path,source,entrySourceSha256,setter.callee.startLine,setter.callee.endLine,name);
 return {source:site,nextAction:`At ${path}:${site.line}, remove the terminal .set { ${name} } from the assignment to ${name}. In this runtime set binds a channel but returns nothing. Keep the existing factory and pass its direct assignment to ${use.workflow} at line ${callers[0].startLine}.`};
}

/** Localize legacy command-style emit syntax without trusting unrelated parse errors. */
export function commandStyleWorkflowEmitAction(diagnostic:NativeDiagnostic,source:string,tree:any,path:string,entrySourceSha256:string){
 const name=/^(?:ERROR\s*~\s*)?No such variable:\s*([A-Za-z_]\w*)$/.exec(diagnostic.message)?.[1];
 if(!name||diagnostic.path!==path||!diagnostic.line||tree?.status!=='PARTIAL'||
    tree.sourceSha256!==entrySourceSha256||hash(source)!==entrySourceSha256)return;
 const line=diagnostic.line,text=source.split(/\r?\n/)[line-1]?.trim();
 const port=text&&new RegExp(`^emit\\s+${name}\\s+from\\s+([A-Za-z_]\\w*\\.out\\.[A-Za-z_]\\w*)$`).exec(text)?.[1];
 if(!port||!tree.errors?.some((error:any)=>error.context?.type==='command_expression'&&error.context.startLine===line&&error.context.text.trim()===text))return;
 const owners=tree.definitions.filter((owner:any)=>owner.type==='workflow_definition'&&owner.startLine<line&&owner.endLine>=line);
 if(owners.length!==1)return;
 const [owner]=owners;
 return owner.name?
  `At ${path}:${line}, replace command-style emit with an emit: section. Bind the required label ${name} to the channel in this workflow's main: scope. Read the actual caller if ${port} is owned by a different workflow.`:
  `At ${path}:${line}, remove the invalid emit ${name} from the entry. Expose ${name} under emit: in the named workflow that owns the returned channel, and call that workflow from the entry. A component invoked inside a named workflow does not expose its .out directly to the entry.`;
}

/** A legacy emit can fail during the caller's invocation of the workflow. */
export function workflowEmitChannelAction(diagnostic:NativeDiagnostic,source:string,tree:any,path:string,entrySourceSha256:string){
 if(tree?.status!=='ANALYSED'||tree.sourceSha256!==entrySourceSha256||hash(source)!==entrySourceSha256||
    diagnostic.path!==path||!diagnostic.line||!/Cannot cast object .*DataflowInvocationExpression.* to class ['"]groovyx\.gpars\.dataflow\.DataflowWriteChannel['"]/.test(diagnostic.cause??diagnostic.message))return;
 const definitions=tree.definitions??[];
 const callers=(tree.calls??[]).filter((call:any)=>call.inWorkflow&&!call.receiver&&!call.possibleLocalBinding&&!call.hasError&&
  call.startLine<=diagnostic.line!&&call.endLine>=diagnostic.line!&&
  definitions.some((owner:any)=>owner.type==='workflow_definition'&&owner.name===call.callee?.name));
 if(callers.length!==1)return;
 const owners=definitions.filter((owner:any)=>owner.type==='workflow_definition'&&owner.name===callers[0].callee?.name&&!owner.hasError);
 if(owners.length!==1)return;
 const [owner]=owners;
 const bytes=Buffer.from(source);
 const emits=(owner.sections??[]).filter((section:any)=>section.type==='emit_section'&&!section.hasError).flatMap((section:any)=>section.entries??[]);
 const sites=(tree.calls??[]).filter((call:any)=>call.inWorkflow&&!call.possibleLocalBinding&&!call.hasError&&call.workflow===owner.name&&
  call.receiver&&call.callee?.name==='mapMany'&&emits.some((emit:any)=>emit.startByte<=call.startByte&&emit.endByte===call.endByte&&
   emit.value?.trim()===bytes.subarray(call.startByte,call.endByte).toString().trim()));
 if(sites.length!==1)return;
 return `At ${path}:${sites[0].callee.startLine} in ${owner.name}, use .flatMap for the intended one-to-many channel projection. .mapMany leaves a DataflowInvocationExpression where this emit requires a channel in Nextflow. Keep the output name and the complete row returned for each item.`;
}

/** A component call inside a named workflow exposes only that workflow's
 * declared ports to its caller. */
export function workflowOutputScopeAction(diagnostic:NativeDiagnostic,source:string,tree:any,path:string,entrySourceSha256:string){
 if(tree?.status!=='ANALYSED'||tree.sourceSha256!==entrySourceSha256||hash(source)!==entrySourceSha256||
    diagnostic.path!==path||!diagnostic.line)return;
 const component=/Access to '([A-Za-z_]\w*)\.out' is undefined since the (?:workflow|process) '\1' has not been invoked before accessing the output attribute/.exec(diagnostic.cause??diagnostic.message)?.[1];
 if(!component)return;
 const line=source.split('\n')[diagnostic.line-1]?.replace(/\/\/.*$/,'')??'';
 const sites=[...line.matchAll(new RegExp('\\b'+component+'\\.out\\.[A-Za-z_]\\w*','g'))];
 if(sites.length!==1||/['"`]/.test(line))return;
 const [site]=sites[0];
 const workflows=(tree.definitions??[]).filter((owner:any)=>owner.type==='workflow_definition'&&!owner.hasError);
 const callers=workflows.filter((owner:any)=>owner.startLine<diagnostic.line!&&owner.endLine>=diagnostic.line!);
 if(callers.length!==1)return;
 const calls=callers[0].controlFlow?.calls??[];
 const invokedBefore=(name:string)=>calls.filter((call:any)=>call.function===name&&call.endLine<diagnostic.line!);
 if(invokedBefore(component).length)return;
 const alternatives=workflows.flatMap((owner:any)=>{
  if(!owner.name||owner===callers[0]||!owner.controlFlow?.calls?.some((call:any)=>call.function===component&&call.unconditional))return [];
  const invocations=invokedBefore(owner.name);
  if(invocations.length!==1||!invocations[0].unconditional||
     !(tree.calls??[]).some((call:any)=>call.startByte===invocations[0].startByte&&!call.hasError&&!call.possibleLocalBinding))return [];
  return (owner.sections??[]).filter((section:any)=>section.type==='emit_section'&&!section.hasError)
   .flatMap((section:any)=>section.entries??[])
   .filter((emit:any)=>emit.type==='workflow_emit'&&emit.value?.trim()===site)
   .map((emit:any)=>({owner:owner.name,port:emit.name}));
 });
 if(alternatives.length!==1)return;
 const [{owner,port}]=alternatives;
 return `At ${path}:${diagnostic.line}, replace ${site} with ${owner}.out.${port}. The existing ${owner} invocation calls ${component} internally and exports this exact channel. Keep the existing workflow invocation and output contracts.`;
}

/** Localize a port read which happens without its component invocation. */
export function outputBeforeInvocation(diagnostic:NativeDiagnostic,source:string,tree:any,path:string,entrySourceSha256:string){
 if(tree?.status!=='ANALYSED'||tree.sourceSha256!==entrySourceSha256||hash(source)!==entrySourceSha256||
    diagnostic.path!==path||!diagnostic.line)return;
 const match=/Access to '([A-Za-z_]\w*)\.out' is undefined since the (process|workflow) '\1' has not been invoked before accessing the output attribute/.exec(diagnostic.cause??diagnostic.message);
 if(!match)return;
 const [,symbol,kind]=match;
 const line=diagnostic.line;
 const expression=source.split('\n')[line-1]?.replace(/\/\/.*$/,'')??'';
 const sites=[...expression.matchAll(new RegExp(`\\b${symbol}\\s*\\.\\s*out\\s*\\.\\s*([A-Za-z_]\\w*)\\b`,'g'))];
 if(sites.length!==1||/['"`]/.test(expression))return;
 const [site]=sites;
 const definitions=tree.definitions??[];
 const declarations=definitions.filter((owner:any)=>owner.type===kind+'_definition'&&owner.name===symbol&&!owner.hasError);
 if(declarations.length!==1||tree.includes?.some((include:any)=>include.items?.some((item:any)=>(item.alias??item.name)===symbol)))return;
 const callers=definitions.filter((owner:any)=>owner.type==='workflow_definition'&&!owner.hasError&&owner.startLine<line&&owner.endLine>=line);
 if(callers.length!==1||callers[0].controlFlow?.calls.some((call:any)=>call.function===symbol&&call.startLine<=line))return;
 const section=declarations[0].sections.find((part:any)=>part.type===(kind==='process'?'output_section':'emit_section')&&!part.hasError);
 if(!section?.entries?.some((port:any)=>(kind==='process'?port.port:port.name)===site[1]))return;
 return {source:{path,line,sha256:entrySourceSha256,expression:site[0],symbol},
  nextAction:`At ${path}:${line}, ${site[0]} reads the ${site[1]} port before ${symbol} is called in this workflow. Invoke the intended component with its declared inputs before reading its port, or use the existing caller’s actual exported channel if it performs that invocation. Preserve the requested record fields and ownership.`};
}

/** A native no-output diagnostic names the invoked workflow, not a missing port. */
export function workflowWithoutOutputAction(diagnostic:NativeDiagnostic,source:string,tree:any,path:string,entrySourceSha256:string){
 if(tree?.status!=='ANALYSED'||tree.sourceSha256!==entrySourceSha256||hash(source)!==entrySourceSha256||
    diagnostic.path!==path||!diagnostic.line)return;
 const match=/Access to '((?:[A-Za-z_]\w*:)*)([A-Za-z_]\w*)\.out' is undefined since the workflow '\1\2' doesn't declare any output/.exec(diagnostic.message);
 if(!match)return;
 const [,scope,component]=match,lines=source.split('\n');
 const owners=(tree.definitions??[]).filter((owner:any)=>owner.type==='workflow_definition'&&!owner.hasError&&
  owner.startLine<=diagnostic.line!&&owner.endLine>=diagnostic.line!&&(!scope||scope.slice(0,-1).split(':').at(-1)===owner.name));
 if(owners.length!==1)return;
 const [owner]=owners;
 const use=new RegExp(`\\b${component}\\s*\\.\\s*out\\b`);
 const sites=lines.slice(owner.startLine-1,owner.endLine).flatMap((line,index)=>{
  const code=line.replace(/\/\/.*$/,'');
  return !/['"`]/.test(code)&&use.test(code)?[owner.startLine+index]:[];
 });
 if(sites.length!==1||Math.abs(sites[0]-diagnostic.line)>2||!owner.controlFlow?.calls?.some((call:any)=>
  call.function===component&&call.unconditional&&call.endLine<sites[0]))return;
 return `At ${path}:${sites[0]}, remove the access to ${component}.out. The runtime confirms this workflow declares no output. Keep its existing invocation if the request requires its side effects, and feed the dependent channel expression from the source required by the request.`;
}

/** Resolve the declaration behind an empty or bundled emit. */
async function componentEmitAction(context:WorkflowContext,diagnostic:NativeDiagnostic,path:string,sourceText:string,tree:any,signal?:AbortSignal){
 const match=componentOutputFailure.exec(diagnostic.message);
 if(!match||tree.status!=='ANALYSED')return;
 const [,problem,name]=match;
 const entries=tree.definitions.filter((owner:any)=>owner.type==='workflow_definition'&&owner.name===null&&!owner.hasError);
 if(entries.length!==1)return;
 const choices=tree.definitions.flatMap((owner:any)=>{
  if(owner.type!=='workflow_definition'||!owner.name||owner.hasError||
     !entries[0].controlFlow?.calls?.some((call:any)=>call.unconditional&&call.function===owner.name))return [];
  return owner.sections.flatMap((section:any)=>section.type==='emit_section'&&!section.hasError?
   section.entries.filter((port:any)=>port.name===name).map((port:any)=>({owner,port})):[]);
 });
 if(choices.length!==1)return;
 const [{owner,port}]=choices,bindings=owner.bindings?.filter((item:any)=>item.kind==='binding'&&item.name===(port.value??name))??[];
 if(bindings.length!==1)return;
 const [binding]=bindings,component=/^([A-Za-z_]\w*)\s*\(/.exec(binding.value??'')?.[1];
 if(!component||!owner.controlFlow?.calls?.some((call:any)=>call.function===component&&call.unconditional&&
    call.statementStartByte===binding.startByte&&call.endByte===binding.endByte))return;
 const resolved=await context.resolveSymbol(path,component,signal,tree),parsed=resolved.fullEvidence.find(item=>
  item.kind==='interface'&&item.path===resolved.path&&item.sha256===resolved.sha256)?.result as {status?:string;definitions?:any[]}|undefined;
 const definitions=parsed?.status==='ANALYSED'?parsed.definitions?.filter(item=>item.name===resolved.symbol&&
  ['workflow_definition','process_definition'].includes(item.type)&&!item.hasError):undefined;
 if(resolved.status!=='RESOLVED'||definitions?.length!==1)return;
 const [definition]=definitions,isProcess=definition.type==='process_definition';
 const declaredOutputs=definition.sections.find((section:any)=>section.type===(isProcess?'output_section':'emit_section'));
 const source=expressionAt(path,sourceText,tree.sourceSha256,port.startLine,port.endLine??port.startLine,name);
 const at=`At ${path}:${port.startLine}, ${name} uses the return of ${component}`;
 if(problem.toLowerCase()==='empty'){
  if(isProcess||declaredOutputs)return;
  return {source,fullEvidence:resolved.fullEvidence,nextAction:`${at}, which declares no emits (${resolved.path}:${resolved.line}). Keep the component call. Remove the empty emit if the delivery is publication-only, or bind the required channel to its actual producer. Recheck the selected input separately.`};
 }
 const names=(declaredOutputs?.entries??[]).map((output:any)=>isProcess?output.port:output.name);
 if(names.length<2||new Set(names).size!==names.length||!names.every((name:unknown)=>typeof name==='string'&&/^[A-Za-z_]\w*$/.test(name)))return;
 return {source,fullEvidence:resolved.fullEvidence,nextAction:`${at} with named ports (${names.slice(0,8).join(', ')}). Keep the ${name} emit name and bind it to the required member of ${binding.name} at ${path}:${binding.startLine}. Use the component declaration to choose the member that delivers the requested record.`};
}

/** An assigned process return is already a channel bundle. Resolve its named port from source before removing an extra out. */
export function returnedChannelPortAction(diagnostic:NativeDiagnostic,source:string,tree:any,path:string,entrySourceSha256:string){
 if(tree?.status!=='ANALYSED'||tree.sourceSha256!==entrySourceSha256||hash(source)!==entrySourceSha256||
    diagnostic.path!==path||!diagnostic.line||!/evaluating property 'out' for nextflow\.script\.ChannelOut\b/.test(diagnostic.message))return;
 const line=source.split('\n')[diagnostic.line-1]?.replace(/\/\/.*$/,'')??'';
 const uses=[...line.matchAll(/\b([A-Za-z_]\w*)\s*\.\s*out\s*\.\s*([A-Za-z_]\w*)\b/g)];
 const owners=(tree.definitions??[]).filter((owner:any)=>owner.type==='workflow_definition'&&!owner.hasError&&
  owner.startLine<=diagnostic.line!&&owner.endLine>=diagnostic.line!);
 if(uses.length!==1||owners.length!==1||/['"`]/.test(line))return;
 const [site,receiver,port]=uses[0],owner=owners[0];
 const earlier=(owner.bindings??[]).filter((binding:any)=>binding.name===receiver&&binding.endLine<diagnostic.line!);
 if(earlier.length!==1)return;
 const component=/^([A-Za-z_]\w*)\s*\([^()]*\)$/.exec(earlier[0].value?.trim()??'')?.[1];
 if(!component||!owner.controlFlow?.calls?.some((call:any)=>call.function===component&&call.unconditional&&call.startLine===earlier[0].startLine))return;
 const definitions=tree.definitions.filter((definition:any)=>definition.name===component&&!definition.hasError&&definition.type==='process_definition');
 const sections=definitions.length===1?definitions[0].sections.filter((section:any)=>section.type==='output_section'&&!section.hasError):[];
 if(sections.length!==1)return;
 const ports=[...(sections[0].text??'').replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g,'').matchAll(/\bemit:\s*([A-Za-z_]\w*)/g)].map(match=>match[1]);
 if(!ports.length||new Set(ports).size!==ports.length)return;
 if(!ports.includes(port))return `At ${path}:${diagnostic.line}, ${receiver} already holds ${component}'s returned channels, and ${port} is not a declared port. Use the required named channel directly on ${receiver}. Verified ports: ${ports.slice(0,5).join(', ')}.`;
 return `At ${path}:${diagnostic.line}, replace ${site} with ${receiver}.${port}. ${receiver} already holds the returned channels from ${component}, which declares ${port}. Keep the existing call and its record payload.`;
}

/** Use the native API error and the checked source together. These hints do
 * not rewrite a workflow or assume the domain of the records. */
export function channelContractAction(diagnostic:NativeDiagnostic,source:string,tree:any,path:string,line:number,confirmedValueFanout=false){
 if(tree?.status!=='ANALYSED'||tree.sourceSha256!==hash(source))return;
 const message=[diagnostic.message,diagnostic.cause].filter(Boolean).join('\n');
 const factory=/Argument of ['"]channel\.from['"] method cannot be a channel object/i.test(message);
 const recursive=confirmedValueFanout;
 const fanout=/\bMissing process or function into\(/i.test(message)||recursive;
 const emptySet=emptyIndexFailure.test(diagnostic.message)&&diagnostic.path===path&&diagnostic.line===line;
 const publish=/\bMissing process or function publish\(/i.test(message)&&diagnostic.path===path;
 if(!factory&&!fanout&&!emptySet&&!publish)return;
 const name=factory?'from':fanout?'into':publish?'publish':'set';
 const sites=(tree.calls??[]).filter((call:any)=>call.inWorkflow&&!call.hasError&&!call.possibleLocalBinding&&call.receiver&&call.callee?.name===name);
 const bytes=Buffer.from(source);
 let matches=sites.filter((call:any)=>call.startLine<=line&&call.endLine>=line);
 if(!matches.length&&fanout&&diagnostic.path===path&&diagnostic.line===line){
  // Nextflow v1 can report the outer invocation rather than the member call.
  const callers=(tree.calls??[]).filter((call:any)=>call.inWorkflow&&!call.hasError&&!call.receiver&&!call.possibleLocalBinding&&
   call.startLine<=line&&call.endLine>=line&&(tree.definitions??[]).some((owner:any)=>
    owner.type==='workflow_definition'&&owner.name===call.function));
  if(callers.length!==1)return;
  const owners=(tree.definitions??[]).filter((owner:any)=>owner.type==='workflow_definition'&&!owner.hasError&&owner.name===callers[0].function);
  if(owners.length!==1)return;
  matches=sites.filter((call:any)=>owners[0].startByte<=call.startByte&&owners[0].endByte>=call.endByte);
  if(matches.length!==1||!/^\s*\{/.test(bytes.subarray(matches[0].callee.endByte,matches[0].endByte).toString()))return;
 }
 if(matches.length!==1)return;
 const [call]=matches;
 const text=bytes.subarray(call.startByte,call.endByte).toString();
 const at=`At ${path}:${call.callee.startLine}, `;
 if(factory){
  const binding=/^(?:Channel|channel)\s*\.\s*from\s*\(\s*([A-Za-z_]\w*)\s*\)$/.exec(text)?.[1];
  if(!binding)return;
  const owners=(tree.definitions??[]).filter((owner:any)=>owner.type==='workflow_definition'&&owner.startByte<=call.startByte&&owner.endByte>=call.endByte);
  if(owners.length!==1)return;
  const [owner]=owners,assignment=new RegExp('^\\s*(?:def\\s+)?'+binding+'\\s*=(?!=)\\s*');
  const bindings=owner.controlFlow?.statements.filter((item:any)=>['assignment','variable_declaration'].includes(item.type)&&item.endByte<=call.startByte)
   .map((item:any)=>bytes.subarray(item.startByte,item.endByte).toString()).filter((text:string)=>assignment.test(text))??[];
  const writes=[...bytes.subarray(owner.startByte,call.startByte).toString().matchAll(new RegExp('\\b'+binding+'\\s*=(?!=)','g'))];
  const collected=bindings.length===1&&writes.length===1&&/^\s*[A-Za-z_]\w*(?:\.out\.[A-Za-z_]\w*)?\.toSortedList\s*\{[\s\S]*\}\s*$/.test(bindings[0].replace(assignment,''));
  return at+`${binding} is already a channel. Remove Channel.from around it.`+(collected?
   ` It emits one sorted list. Use ${binding}.flatMap { rows -> rows } before the next per-record operation so each complete row is emitted once.`:
   ' Consume that channel directly and retain its existing record shape.');
 }
 const suffix=bytes.subarray(call.receiver.endByte,call.endByte).toString();
 if(recursive&&!/^\s*\.into\s*\{/.test(suffix))return;
 if(publish&&/^\s*\.publish\s*\(/.test(suffix)){
  return at+'remove the unsupported channel .publish(...) call. Preserve the existing named channel delivery and any explicitly required artifact publishing separately.';
 }
 if(emptySet){
  if(!/^\s*\.set\s*\(\s*\)$/.test(suffix)||!/^\s*(?:Channel|channel)\s*\.\s*(?:from|fromPath|fromFilePairs|of)\s*\(/.test(text))return;
  const binding=call.channelAssignment;
  if(!binding||binding.endByte!==call.endByte||binding.startByte>=call.startByte)return;
  const assignment=/^\s*([A-Za-z_]\w*)\s*=\s*$/.exec(bytes.subarray(binding.startByte,call.startByte).toString())?.[1];
  if(!assignment||assignment!==binding.name)return;
  return at+`check the empty .set() at the end of the chain reported at line ${line}. set requires a binding closure and this channel is already assigned to ${assignment}. Remove the empty call and recheck before changing the input or row mapping.`;
 }
 if(/^\s*\.into\s*\(\s*[2-9]\s*\)$/.test(suffix)){
  return at+'bind the original channel once and use it in each consumer. This DSL2 receiver does not implement .into with a copy count. Keep the existing per-consumer projections.';
 }
 const receiver=bytes.subarray(call.receiver.startByte,call.receiver.endByte).toString().trim();
 if(/^\s*\.into\s*\(\s*\)$/.test(suffix)){
  const start=bytes.lastIndexOf(10,call.startByte-1)+1;
  const prefix=bytes.subarray(start,call.startByte).toString();
  const names=/^\s*(?:def\s+)?\(\s*([A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*){1,7})\s*\)\s*=\s*$/.exec(prefix)?.[1]?.split(/\s*,\s*/);
  if(names&&new Set(names).size===names.length&&/^[A-Za-z_]\w*$/.test(receiver)){
   return at+`remove the destructuring assignment. Use the existing ${receiver} channel in place of ${names.join(', ')} in the consumers. Preserve each consumer's projection.`;
  }
  if(/^\s*(?:def\s+)?[A-Za-z_]\w*\s*=\s*$/.test(prefix)){
   return at+'remove only the unsupported empty .into() from this assignment. Keep the receiver chain and the assigned channel name.';
  }
  return;
 }
 const aliases=/^\s*\.into\s*\{\s*([A-Za-z_]\w*(?:[ \t]*[;\n][ \t\n]*[A-Za-z_]\w*){1,7})\s*;?\s*\}$/.exec(suffix)?.[1]?.match(/[A-Za-z_]\w*/g);
 if(!aliases||new Set(aliases).size!==aliases.length||aliases.includes(receiver))return;
 const owners=(tree.definitions??[]).filter((owner:any)=>owner.type==='workflow_definition'&&owner.startByte<=call.startByte&&owner.endByte>=call.endByte);
 if(owners.length!==1)return;
 const [owner]=owners;
 const takes=(owner.bindings??[]).filter((binding:any)=>binding.kind==='take');
 const assignments=(owner.controlFlow?.statements??[]).filter((statement:any)=>['assignment','variable_declaration'].includes(statement.type))
  .flatMap((statement:any)=>{
   const assignment=/^\s*(?:def\s+)?([A-Za-z_]\w*)\s*=(?!=)\s*([\s\S]*)$/.exec(bytes.subarray(statement.startByte,statement.endByte).toString());
   return assignment?[{name:assignment[1],value:assignment[2],endByte:statement.endByte}]:[];
  });
 if([...takes,...assignments].some(binding=>aliases.includes(binding.name)))return;
 const port=/^([A-Za-z_]\w*)\s*\.\s*out\s*\.\s*([A-Za-z_]\w*)$/.exec(receiver);
 if(port){
  const definitions=tree.definitions.filter((definition:any)=>definition.type==='workflow_definition'&&!definition.hasError&&definition.name===port[1]);
  const emit=definitions.length===1&&definitions[0].sections.find((section:any)=>section.type==='emit_section');
  const invocation=owner.controlFlow?.calls?.filter((site:any)=>site.function===port[1]&&site.unconditional&&site.endByte<call.startByte);
  if(!emit||emit.entries?.filter((entry:any)=>entry.name===port[2]).length!==1||invocation?.length!==1||
     [...takes,...assignments].some(binding=>binding.name===port[1]))return;
  return at+`remove the unsupported DSL2 .into fan-out and use ${port[1]}.out.${port[2]} directly in place of ${aliases.join(', ')} in the consumers. Preserve each consumer's projection and output.`;
 }
 const bindings=[...takes,...assignments].filter(binding=>binding.name===receiver);
 if(recursive||!/^[A-Za-z_]\w*$/.test(receiver)||bindings.length!==1||bindings[0].endByte>call.startByte||
    !(bindings[0].kind==='take'||/^\s*(?:channel|Channel)\s*\.\s*(?:of|from|fromPath|fromFilePairs|value|empty)\s*\(/.test(bindings[0].value??'')))return;
 return at+`remove the unsupported DSL2 .into fan-out and use ${receiver} directly in place of ${aliases.join(', ')} in the consumers. Preserve each consumer's projection and output.`;
}

/** Localize a witnessed row-arity error when the runtime omits its closure's
 * source line. A unique source call and explicit public relation are required. */
export function matchingClosureAction(diagnostic:NativeDiagnostic,source:string,tree:any,path:string,entrySha256:string,request?:string){
 if(!request||tree?.status!=='ANALYSED'||tree.sourceSha256!==entrySha256||hash(source)!==entrySha256)return;
 const match=/\bInvalid method invocation [\x60']?(doCall|call)[\x60']? with arguments:\s*\[([^\n]{1,5000})\]\s*\(java\.util\.(?:ArrayList|LinkedList)\) on _closure\d+ type\b/.exec(diagnostic.message);
 if(!match)return;
 const [method,raw]=match.slice(1),fields=splitOutputFields(raw);
 if(fields.length<3||fields.length>8||fields.some(value=>!value.trim()))return;
 const cross=method==='doCall';
 const slot=/\bcross with a key closure reading position ([0-7])\b/i.exec(request)?.[1];
 if(cross?(slot===undefined||Number(slot)>=fields.length):!/\buse combine keyed by position 0\b/i.test(request))return;
 const owners=new Set(requestedWorkflows([request]).map(item=>item.name));
 const bytes=Buffer.from(source),sites=(tree.calls??[]).flatMap((call:any)=>{
  if(!call.inWorkflow||!owners.has(call.workflow)||call.hasError||call.possibleLocalBinding||!call.receiver||call.callee?.name!==(cross?'cross':'map')||
     diagnostic.line&&!(call.startLine<=diagnostic.line&&diagnostic.line<=call.endLine))return [];
  const suffix=bytes.subarray(call.callee.endByte,call.endByte).toString();
  const closure=(cross?/^\(\s*[A-Za-z_]\w*\s*\)\s*\{\s*([A-Za-z_]\w*),\s*([A-Za-z_]\w*)\s*->\s*([^{}]+)\s*\}$/:/^(?:\(\s*\))?\s*\{\s*([A-Za-z_]\w*),\s*([A-Za-z_]\w*)\s*->\s*([^{}]+)\s*\}$/).exec(suffix);
  if(!closure)return [];
  const [,left,right,body]=closure;
  if(cross){
   if(body.replace(/\s/g,'')!==left+'['+slot+']=='+right+'['+slot+']')return [];
  }else{
   const receiver=(tree.calls??[]).filter((site:any)=>!site.hasError&&site.callee?.name==='combine'&&site.startByte===call.receiver.startByte&&site.endByte===call.receiver.endByte);
   if(receiver.length!==1||!/^\(\s*[A-Za-z_]\w*\s*,\s*by\s*:\s*0\s*\)$/.test(bytes.subarray(receiver[0].callee.endByte,receiver[0].endByte).toString())||
      fields.length!==4||body.replace(/\s/g,'')!==`[${left}[0],${left}[1],${left}[2],${right}[1]]`)return [];
  }
  return [call];
 });
 if(sites.length!==1)return;
 const [call]=sites,line=call.callee.startLine;
 const expression=bytes.subarray(call.startByte,call.endByte).toString().slice(0,320);
 const witnessedDuplicate=cross&&slot!=='0'&&/^\d+-\d+-[^-]+-.+$/.test(fields[0])&&fields[0]===fields[Number(slot)];
 const nextAction=cross?`At ${path}:${line}, replace the binary predicate with { record -> record[${slot}] }. The cross closure extracts a key from one complete input row.`+
  (witnessedDuplicate?` The observed key slot repeats the execution ID. Populate position ${slot} on both sides with the dataset ID derived from that method's execution, and keep the original ID and Paths in their own fields.`:' Keep the two input receipts nested.'):
  `At ${path}:${line}, remove the two-argument map immediately after combine. The runtime already delivered the four flat fields in this projection's order. Keep by: 0, repeated matching destination rows and the actual Path.`;
 return {source:{path,line,sha256:entrySha256,expression,symbol:cross?'cross':'combine'},nextAction};
}

/** Handle the public two-column transpose contract only at a unique call.
 * The native rejection supplies the value, not its upstream provenance. */
export function transposeTupleAction(diagnostic:NativeDiagnostic,source:string,tree:any,path:string,entrySha256:string,request?:string){
 const syntax=/\b(?:use|apply) transpose on (?:zero-based )?columns? (\d{1,2}) and (\d{1,2}) with remainder true\b/i.exec(request??'');
 const rejected=/\bNot a valid transpose element at index:\s*(\d{1,2})\s+--\s+Offending tuple:\s*\(((?:-?\d+,\s*){1,8})/.exec(diagnostic.message);
 const invalid=/\bMissing process or function transpose\(\[Dataflow(?:Stream|Broadcast|ReadChannel)\b[^\n]*\[remainder:true\],\s*(\d{1,2}),\s*(\d{1,2})\]\)/.exec(diagnostic.message);
 if(!syntax||syntax[1]===syntax[2]||!rejected&&!invalid||tree?.status!=='ANALYSED'||tree.sourceSha256!==entrySha256||
    hash(source)!==entrySha256||diagnostic.path&&diagnostic.path!==path||
    tree.definitions.some((item:any)=>item.name==='transpose')||
    tree.includes.some((item:any)=>item.items.some((binding:any)=>(binding.alias??binding.name)==='transpose')))return;
 const columns=syntax.slice(1).map(Number);
 if(invalid&&(!columns.every((column,index)=>column===Number(invalid[index+1])))||
    rejected&&!columns.includes(Number(rejected[1])))return;
 const bytes=Buffer.from(source),owners=new Set(requestedWorkflows([request!]).map(item=>item.name));
 const sites=(tree.calls??[]).filter((call:any)=>{
  if(!call.inWorkflow||!owners.has(call.workflow)||call.callee?.name!=='transpose'||call.hasError||call.possibleLocalBinding)return false;
  if(!invalid)return !!call.receiver;
  const suffix=/^\(([\s\S]*)\)$/.exec(bytes.subarray(call.callee.endByte,call.endByte).toString().trim());
  const positional=suffix&&splitOutputFields(suffix[1]).filter(item=>!/^remainder\s*:\s*true$/.test(item));
  return !!positional&&positional.length===(call.receiver?2:3)&&
   positional.slice(-2).every((arg,index)=>arg===syntax[index+1]);
 });
 if(sites.length!==1)return;
 const [call]=sites,line=call.callee.startLine;
 const expression=bytes.subarray(call.callee.startByte,call.endByte).toString().slice(0,320);
 const [left,right]=columns;
 const expected=/\bcomplete file list\s*,\s*\[\s*review_note\s*\]/i.test(request!)&&left===2&&right===3?
  ' Build one [dataset ID, processed RISCD, complete Path list, [review_note]] record directly from each actual delivery. Keep both identity fields scalar.':
  ' Preserve the unselected columns and the original order of each selected list.';
 const scalars=rejected?.[2].split(',').map(value=>value.trim());
 const column=rejected?Number(rejected[1]):undefined;
 const actual=column===undefined?undefined:scalars?.[column];
 const nextAction=invalid?`At ${path}:${line}, call .transpose(by: [${left}, ${right}], remainder: true) on the delivery-record channel. This operator takes named options on its receiver.`+expected:
  `At ${path}:${line}, Nextflow rejected zero-based column ${column}${actual?` containing the scalar ${actual}`:''}. Supply the intended lists in columns ${left} and ${right} before calling transpose. Keep remainder: true.`+expected;
 return {source:{path,line,sha256:entrySha256,expression,symbol:'transpose'},nextAction};
}

/** Localize a deferred unsupported fork when Nextflow reports the outer call. */
export function indexedChannelFanoutAction(diagnostic:NativeDiagnostic,source:string,tree:any,path:string,entrySourceSha256:string){
 const method=/\bMissing process or function (splice|tee|into)\(/.exec(diagnostic.message)?.[1];
 if(!method||!diagnostic.line||diagnostic.path!==path||tree?.status!=='ANALYSED'||
    tree.sourceSha256!==entrySourceSha256||hash(source)!==entrySourceSha256)return;
 const bytes=Buffer.from(source),usable=tree.calls.filter((call:any)=>call.inWorkflow&&!call.hasError&&!call.possibleLocalBinding);
 const sites=usable.filter((call:any)=>call.callee?.name===method&&/^[A-Za-z_]\w*$/.test(call.receiver?.text??''));
 if(sites.length!==1)return;
 const [site]=sites;
 const owners=tree.definitions.filter((owner:any)=>owner.type==='workflow_definition'&&owner.name&&owner.startByte<=site.startByte&&owner.endByte>=site.endByte);
 if(owners.length!==1)return;
 const [owner]=owners;
 const callers=usable.filter((call:any)=>call.function===owner.name&&(call.endByte<=owner.startByte||call.startByte>=owner.endByte));
 if(callers.length!==1||callers[0].startLine>diagnostic.line||callers[0].endLine<diagnostic.line)return;
 const args=bytes.subarray(callers[0].callee.endByte,callers[0].endByte).toString();
 if(!/^\(\s*[A-Za-z_]\w*\.out\.[A-Za-z_]\w*\s*\)$/.test(args))return;
 const takes=owner.bindings.filter((item:any)=>item.kind==='take'),receiver=site.receiver.text;
 const inputs=owner.bindings.filter((item:any)=>item.kind==='binding'&&item.name===receiver&&item.endByte<=site.startByte);
 const assigned=owner.bindings.filter((item:any)=>item.kind==='binding'&&item.startByte<site.startByte&&item.endByte===site.endByte&&
  item.value?.trim()===bytes.subarray(site.startByte,site.endByte).toString().trim());
 if(takes.length!==1||inputs.length!==1||assigned.length!==1||
    !new RegExp(`^${takes[0].name}\\s*\\.`).test(inputs[0].value??''))return;
 const [binding]=assigned;
 const suffix=bytes.subarray(site.callee.endByte,site.endByte).toString();
 if(method==='into'?!/^\(\s*2\s*\)$/.test(suffix):!/^\(\s*\)$/.test(suffix))return;
 const uses=[...bytes.subarray(binding.endByte,owner.endByte).toString().matchAll(new RegExp(`\\b${binding.name}\\b(?:\\s*\\[\\s*([01])\\s*\\])?`,'g'))];
 if(uses.length!==2||new Set(uses.map(match=>match[1]).filter(Boolean)).size!==2)return;
 return `At ${path}:${site.startLine} in ${owner.name}, remove the unsupported .${method} call and use ${receiver} directly in place of ${binding.name}[0] and ${binding.name}[1]. DSL2 allows two consumers of the same channel; retain their separate projections.`;
}

/** A native factory error identifies a channel argument, even without a line. */
export function sortedListFactoryAction(diagnostic:NativeDiagnostic,source:string,tree:any,path:string,entrySourceSha256:string){
 if(tree?.status!=='ANALYSED'||tree.sourceSha256!==entrySourceSha256||hash(source)!==entrySourceSha256||
    diagnostic.path&&diagnostic.path!==path||
    !/\bMissing process or function (?:Channel|channel)\.fromList\(\[DataflowVariable\b/.test([diagnostic.message,diagnostic.cause].join('\n')))return;
 const factories=tree.calls.filter((call:any)=>call.inWorkflow&&!call.hasError&&/^(?:Channel|channel)\.fromList$/.test(call.function??''));
 if(factories.length!==1)return;
 const [factory]=factories,bytes=Buffer.from(source);
 const parameter=/^(?:Channel|channel)\.fromList\(\s*([A-Za-z_]\w*)\s*\)$/.exec(bytes.subarray(factory.startByte,factory.endByte).toString())?.[1];
 if(!parameter)return;
 const owners=tree.definitions.filter((owner:any)=>owner.type==='workflow_definition'&&owner.startByte<=factory.startByte&&owner.endByte>=factory.endByte);
 if(owners.length!==1)return;
 const [owner]=owners;
 if(diagnostic.line&&(diagnostic.line<factory.startLine||diagnostic.line>factory.endLine)){
  if(!owner.name||tree.definitions.filter((item:any)=>item.name===owner.name).length!==1||
     tree.includes.some((include:any)=>include.items.some((item:any)=>(item.alias??item.name)===owner.name)))return;
  const callers=tree.calls.filter((call:any)=>call.function===owner.name&&!call.possibleLocalBinding&&!call.hasError&&
   call.startLine<=diagnostic.line!&&call.endLine>=diagnostic.line!);
  if(callers.length!==1)return;
 }
 const ownSource=bytes.subarray(owner.startByte,owner.endByte).toString();
 const writes=[...ownSource.matchAll(new RegExp('\\b'+parameter+'\\s*=(?!=)','g'))];
 if(writes.length!==1)return;
 const assignments=owner.controlFlow?.statements.filter((item:any)=>item.type==='assignment'&&item.endByte<=factory.startByte&&
  new RegExp('^\\s*'+parameter+'\\s*=\\s*[A-Za-z_]\\w*(?:\\.out\\.[A-Za-z_]\\w*)?\\.toSortedList\\s*\\{').test(bytes.subarray(item.startByte,item.endByte).toString()))??[];
 if(assignments.length!==1)return;
 return `At ${path}:${factory.startLine}, replace the fromList call with ${parameter}.flatMap { rows -> rows }. The named binding emits one sorted list on a value channel. Re-emit its complete rows before applying the existing per-record operators.`;
}

/** splitFastq supplies a channel. Bind the repair to the checked parser,
 * comparator and per-record predicate rather than any call named sort. */
export function parsedRecordSortAction(diagnostic:NativeDiagnostic,source:string,tree:any,path:string,entrySourceSha256:string){
 if(tree?.status!=='ANALYSED'||tree.sourceSha256!==entrySourceSha256||hash(source)!==entrySourceSha256||
    diagnostic.path!==path||!diagnostic.line||!/^Missing process or function sort\(/.test(diagnostic.message))return;
 const bytes=Buffer.from(source);
 const calls=(tree.calls??[]).filter((call:any)=>call.inWorkflow&&!call.hasError&&!call.possibleLocalBinding);
 const sort=calls.filter((call:any)=>call.callee?.name==='sort'&&call.receiver);
 if(sort.length!==1)return;
 const [site]=sort;
 const exactReceiver=(call:any,receiver:any)=>receiver?.startByte===call.startByte&&receiver?.endByte===call.endByte;
 const parser=calls.filter((call:any)=>call.workflow===site.workflow&&call.callee?.name==='splitFastq'&&exactReceiver(call,site.receiver)&&
  /^\s*\(\s*record:\s*true\s*\)$/.test(bytes.subarray(call.callee.endByte,call.endByte).toString()));
 const next=calls.filter((call:any)=>call.workflow===site.workflow&&call.callee?.name==='until'&&exactReceiver(site,call.receiver));
 if(parser.length!==1||next.length!==1)return;
 const comparator=/^\s*\{\s*(\w+)\s*,\s*(\w+)\s*->\s*\1\.(\w+)\s*<=>\s*\2\.\3\s*\}$/.exec(bytes.subarray(site.callee.endByte,site.endByte).toString());
 const predicate=/^\s*\{\s*it\.(\w+)\s*==\s*((?:params\.)?\w+)\s*\}$/.exec(bytes.subarray(next[0].callee.endByte,next[0].endByte).toString());
 if(!comparator||!predicate||comparator[3]!==predicate[1]||!['readHeader','readString','qualityHeader','qualityString'].includes(predicate[1]))return;
 if(!(site.startLine<=diagnostic.line&&site.endLine>=diagnostic.line)){
  const owners=tree.definitions.filter((owner:any)=>owner.type==='workflow_definition'&&owner.name===site.workflow&&!owner.hasError);
  const parents=calls.filter((call:any)=>!call.receiver&&call.callee?.name===site.workflow&&call.workflow!==site.workflow&&
   call.startLine<=diagnostic.line!&&call.endLine>=diagnostic.line!);
  if(owners.length!==1||parents.length!==1||tree.includes.some((include:any)=>include.items.some((item:any)=>(item.alias??item.name)===site.workflow)))return;
 }
 return `At ${path}:${site.callee.startLine}, splitFastq returns a channel. Replace .sort with .toSortedList using the same two-record ${predicate[1]} comparator, then add .flatMap { rows -> rows } before until. If the parser input carries metadata with its Path, project the Path before parsing so the comparator and predicate receive complete read maps. Keep the existing cutoff and all map fields.`;
}

/** Localize a nonexistent samplesheet factory when the pinned parser and
 * positional TSV options are already present in the failing expression. */
export function positionalTsvFactoryAction(diagnostic:NativeDiagnostic,source:string,tree:any,path:string,entrySourceSha256:string,request?:string){
 if(!request||!/\bparse\b[^.!?\n]{0,80}\btab-separated samplesheet using splitCsv\b/i.test(request)||
    !/\bskip (?:its|the) first line\b/i.test(request)||!/\bpositional string lists\b/i.test(request)||
    tree?.status!=='ANALYSED'||tree.sourceSha256!==entrySourceSha256||hash(source)!==entrySourceSha256||
    diagnostic.path!==path||!diagnostic.line||!/^Missing process or function (?:Channel|channel)\.fromSamplesheet\(/.test(diagnostic.message))return;
 const bytes=Buffer.from(source);
 const calls=(tree.calls??[]).filter((call:any)=>call.inWorkflow&&!call.hasError&&!call.possibleLocalBinding);
 const candidates=calls.filter((call:any)=>call.callee?.name==='fromSamplesheet'&&/^(?:channel|Channel)$/.test(call.receiver?.text??''));
 if(candidates.length!==1)return;
 const [factory]=candidates;
 const argument=/^\s*\(\s*([A-Za-z_]\w*)\s*\)$/.exec(bytes.subarray(factory.callee.endByte,factory.endByte).toString())?.[1];
 const owners=tree.definitions.filter((owner:any)=>owner.type==='workflow_definition'&&owner.name===factory.workflow&&!owner.hasError&&
  owner.bindings.some((binding:any)=>binding.kind==='take'&&binding.name===argument));
 if(!argument||owners.length!==1)return;
 if(!(factory.startLine<=diagnostic.line&&factory.endLine>=diagnostic.line)){
  const parents=calls.filter((call:any)=>!call.receiver&&call.callee?.name===factory.workflow&&call.workflow!==factory.workflow&&
   call.startLine<=diagnostic.line!&&call.endLine>=diagnostic.line!);
  if(parents.length!==1||tree.includes.some((include:any)=>include.items.some((item:any)=>(item.alias??item.name)===factory.workflow)))return;
 }
 const receives=(call:any,receiver:any)=>call.receiver?.startByte===receiver.startByte&&call.receiver?.endByte===receiver.endByte;
 const parse=calls.filter((call:any)=>call.workflow===factory.workflow&&call.callee?.name==='splitCsv'&&receives(call,factory));
 const options=parse.length===1?bytes.subarray(parse[0].callee.endByte,parse[0].endByte).toString().replace(/\s+/g,''):'';
 if(!/^\((?=.*\bsep:(?:'\\t'|"\\t"))(?=.*\bheader:false\b)(?=.*\bskip:1\b)[\s\S]+\)$/.test(options))return;
 const nested=calls.some((call:any)=>call.workflow===factory.workflow&&call.callee?.name==='map'&&receives(call,parse[0])&&
  /^\s*\{\s*(\w+)\s*->\s*\[\s*\1\[0\]\s*,\s*\[\s*\1\[1\]\s*\]\s*\]\s*\}$/.test(bytes.subarray(call.callee.endByte,call.endByte).toString()));
 return `At ${path}:${factory.callee.startLine}, replace ${factory.receiver.text}.fromSamplesheet(${argument}) with channel.value(${argument}) when the caller supplies the TSV Path. Keep the current tab separator, header: false and skip: 1 on splitCsv.`+
  (nested?' Remove the following two-column map: splitCsv already returns both positional strings and the extra map wraps column 2 in a list.':' Observe the positional row directly before introducing any further projection.');
}

/** An explicit text-chunk size can replace unsupported splitter options. */
export function fastqChunkOptionAction(diagnostic:NativeDiagnostic,source:string,tree:any,path:string,entrySourceSha256:string,request?:string){
 const message=/^(?:ERROR\s*~\s*)?Unknown argument '([A-Za-z_]\w*)' for operator 'Fastq' -- Possible arguments: ([\w, ]+)$/.exec(diagnostic.message);
 if(!message||!request||diagnostic.path!==path||!diagnostic.line||tree?.status!=='ANALYSED'||
    tree.sourceSha256!==entrySourceSha256||hash(source)!==entrySourceSha256)return;
 const sizes=[...request.matchAll(/(?:^|[.!?]\s+|\n\s*)(?:Public interface clarification:\s*)?Use splitFastq\(by:\s*([1-9]\d*)\)\s+to emit text chunks\b/gi)];
 if(sizes.length!==1||Number(sizes[0][1])>10000)return;
 const size=Number(sizes[0][1]),supported=message[2].split(',').map(option=>option.trim());
 if(!supported.includes('by')||supported.includes(message[1]))return;
 const bytes=Buffer.from(source);
 const sites=(tree.calls??[]).flatMap((call:any)=>{
  if(!call.inWorkflow||!call.receiver||call.hasError||call.possibleLocalBinding||call.callee?.name!=='splitFastq'||
     call.startLine>diagnostic.line!||call.endLine<diagnostic.line!)return [];
  const options=/^\(\s*([^()]*)\)$/.exec(bytes.subarray(call.callee.endByte,call.endByte).toString().trim());
  if(!options)return [];
  const fields=options[1].split(',').map(option=>/^\s*(reads|takeLines)\s*:\s*(true|[1-9]\d*)\s*$/.exec(option));
  if(!fields.every(field=>field&&(!supported.includes(field[1]))&&(field[1]==='reads'?field[2]==='true':Number(field[2])===size))||
     new Set(fields.map(field=>field?.[1])).size!==fields.length||!fields.some(field=>field?.[1]===message[1]))return [];
  return [call.callee.startLine];
 });
 if(sites.length!==1)return;
 return `At ${path}:${sites[0]}, replace the unsupported splitFastq options with by: ${size}. This groups complete reads per input file and retains its final short chunk. Keep the existing file lineage and separate output bindings.`;
}

/** Localize a value-channel batch fed directly to a scalar predicate. */
export function collectedPredicateAction(diagnostic:NativeDiagnostic,source:string,tree:any,path:string,entrySourceSha256:string){
 if(tree?.status!=='ANALYSED'||tree.sourceSha256!==entrySourceSha256||hash(source)!==entrySourceSha256||
    diagnostic.path!==path||!diagnostic.line||
    !/\bCannot compare nextflow\.util\.ArrayBag with value [^\n]+ and java\.lang\.String\b/.test([diagnostic.message,diagnostic.cause].join('\n')))return;
 const calls=(tree.calls??[]).filter((call:any)=>call.inWorkflow&&!call.hasError&&call.receiver);
 const candidates=calls.filter((call:any)=>['until','filter'].includes(call.callee?.name)&&
  call.callee.startLine<=diagnostic.line!&&call.endLine>=diagnostic.line!);
 if(candidates.length!==1)return;
 const [predicate]=candidates,bytes=Buffer.from(source);
 const control=/^\s*\{\s*([A-Za-z_]\w*)\s*->\s*\1\s*(?:<=|>=|<|>)\s*((?:params\.)?[A-Za-z_]\w*)\s*\}$/.exec(bytes.subarray(predicate.callee.endByte,predicate.endByte).toString());
 if(!control||control[1]===control[2])return;
 const owners=(tree.definitions??[]).filter((owner:any)=>owner.type==='workflow_definition'&&!owner.hasError&&
  owner.startByte<=predicate.startByte&&owner.endByte>=predicate.endByte);
 if(owners.length!==1)return;
 const [owner]=owners;
 let batch=predicate.receiver;
 const receiver=/^[A-Za-z_]\w*$/.exec(batch.text)?.[0];
 if(receiver){
  if([...bytes.subarray(owner.startByte,owner.endByte).toString().matchAll(new RegExp('\\b'+receiver+'\\s*=(?!=)','g'))].length!==1)return;
  const assignment=new RegExp('^\\s*(?:def\\s+)?'+receiver+'\\s*=\\s*$');
  const statements=owner.controlFlow?.statements.filter((item:any)=>item.endByte<=predicate.startByte)??[];
  const assignments=calls.filter((call:any)=>statements.some((statement:any)=>statement.startByte<call.startByte&&statement.endByte===call.endByte&&
   assignment.test(bytes.subarray(statement.startByte,call.startByte).toString())));
  if(assignments.length!==1)return;
  batch=assignments[0];
 }
 const exact=(site:any)=>calls.filter((call:any)=>call.startByte===site.startByte&&call.endByte===site.endByte);
 let matched=exact(batch);
 if(matched.length!==1)return;
 if(matched[0].callee?.name==='map'&&/^\s*\{\s*([A-Za-z_]\w*)\s*->\s*\1\s*\}$/.test(bytes.subarray(matched[0].callee.endByte,matched[0].endByte).toString())){
  matched=exact(matched[0].receiver);
 }
 if(matched.length!==1||matched[0].callee?.name!=='collect')return;
 return `At ${path}:${predicate.callee.startLine}, put .flatMap { items -> items } before .${predicate.callee.name}. The collect at line ${matched[0].callee.startLine} emits one list, and this predicate compares each item with the scalar ${control[2]}. Preserve the gather options and the predicate.`;
}

export function collectedReduceAction(diagnostic:NativeDiagnostic,source:string,tree:any,path:string,entrySourceSha256:string){
 if(tree?.status!=='ANALYSED'||tree.sourceSha256!==entrySourceSha256||hash(source)!==entrySourceSha256||
    diagnostic.path!==path||!diagnostic.line||
    !/\bOperator [`']reduce[`'] cannot be applied to a value channel\b/i.test([diagnostic.message,diagnostic.cause].join('\n')))return;
 const calls=(tree.calls??[]).filter((call:any)=>call.inWorkflow&&!call.hasError&&call.receiver);
 const reductions=calls.filter((call:any)=>call.callee?.name==='reduce'&&
  call.callee.startLine<=diagnostic.line!&&call.endLine>=diagnostic.line!);
 if(reductions.length!==1)return;
 const [reduce]=reductions;
 const gathers=calls.filter((call:any)=>call.callee?.name==='collect'&&call.startByte===reduce.receiver.startByte&&call.endByte===reduce.receiver.endByte);
 if(gathers.length!==1)return;
 const [gather]=gathers;
 if(!/^\s*\(\s*\)$/.test(Buffer.from(source).subarray(gather.callee.endByte,gather.endByte).toString()))return;
 return `At ${path}:${gather.callee.startLine}, remove the empty .collect() immediately before reduce. It emits one list on a value channel. Apply the existing reduction to the stream of complete records and keep the accumulator.`;
}

/** Keep a proven pipe operand separate from the reported outer workflow call. */
export function nativePipeOperationAction(diagnostic:NativeDiagnostic,source:string,tree:any,path:string,sha256:string,site?:unknown,localized?:RepairExpression){
 if(tree?.status!=='ANALYSED'||tree.sourceSha256!==sha256||hash(source)!==sha256||diagnostic.path!==path)return;
 const stack=site as {kind?:string;path?:string;line?:number}|undefined;
 const sort=/^Missing process or function sort\(\)/.test(diagnostic.message);
 const collect=/^Missing process or function or\(/.test(diagnostic.message)&&stack?.kind==='dataflow_pipe_failure'&&stack.path===path;
 const sourceLine=localized?.path===path&&localized.sha256===sha256?localized.line:undefined;
 const lines=sort?[diagnostic.line,sourceLine]:collect?[stack.line]:[];
 const symbol=sort?'sort':'collect';
 const calls=(tree.calls??[]).filter((call:any)=>call.inWorkflow&&!call.hasError&&!call.possibleLocalBinding&&call.pipeReceiver&&
  call.callee?.name===symbol&&lines.includes(call.callee.startLine));
 if(calls.length!==1)return;
 const [call]=calls,line=call.callee.startLine;
 if(tree.definitions.some((item:any)=>item.name===symbol)||
    tree.includes.some((inc:any)=>inc.items.some((item:any)=>(item.alias??item.name)===symbol)))return;
 const args=Buffer.from(source).subarray(call.callee.endByte,call.endByte).toString().trim();
 if(sort&&!args.startsWith('{')||collect&&!/^\(\s*\)$/.test(args))return;
 const nextAction=sort?
  `At ${path}:${line}, gather complete rows with .collect(flat: false), sort the emitted list inside .map using the existing comparator, then re-emit the rows before applying the existing downstream operators.`:
  `At ${path}:${line}, bind the channel feeding | collect() to a name and invoke .collect on that channel explicitly. Use flat: false when the request requires keeping rows intact. Leave the caller and its parameter arguments unchanged.`;
 return {source:expressionAt(path,source,sha256,line,line,symbol),nextAction};
}

/** A failing dataflow value can recurse when handling unsupported DSL2 .into.
 * Only offer this edit for a unique locally declared and previously invoked port. */
export function valueFanoutAction(diagnostic:NativeDiagnostic,source:string,tree:any,path:string,sha256:string){
 if(diagnostic.line||diagnostic.path!==path||!/^ERROR ~ Unexpected error \[StackOverflowError\]/.test(diagnostic.message)||
    tree?.status!=='ANALYSED'||tree.sourceSha256!==sha256||hash(source)!==sha256)return;
 const sites=(tree.calls??[]).filter((call:any)=>call.inWorkflow&&!call.hasError&&!call.possibleLocalBinding&&
  call.callee?.name==='into'&&/^[A-Za-z_]\w*\s*\.\s*out\s*\.\s*[A-Za-z_]\w*$/.test(call.receiver?.text??''));
 if(sites.length!==1)return;
 const [site]=sites,line=site.callee.startLine;
 const nextAction=channelContractAction(diagnostic,source,tree,path,line,true);
 if(nextAction)return{source:expressionAt(path,source,sha256,line,line,'into'),nextAction:nextAction+' Recheck the runtime error after this edit.'};
}

/** A ConfigMap from a public parameter is one record, even when printed as several fields. */
export function configRecordClosureFinding(diagnostic:NativeDiagnostic,source:string,tree:any,path:string,entrySourceSha256:string,parameters?:Record<string,unknown>){
 const match=/\bInvalid method invocation [`']?call[`']? with arguments:\s*\[([^\]\n]{1,512})\]\s*\(nextflow\.config\.ConfigMap\) on _closure\d+ type\b/.exec([diagnostic.message,diagnostic.cause].join('\n'));
 if(tree?.status!=='ANALYSED'||tree.sourceSha256!==entrySourceSha256||hash(source)!==entrySourceSha256||
    diagnostic.path&&diagnostic.path!==path||!match||!parameters)return;
 const fields=match[1].split(/,\s*(?=[A-Za-z_]\w*:)/).map(field=>/^([A-Za-z_]\w*):\s*([^\s,][^,]*)$/.exec(field));
 if(!fields.every((field):field is RegExpExecArray=>!!field)||new Set(fields.map(field=>field[1])).size!==fields.length)return;
 const bytes=Buffer.from(source);
 const candidates=(tree.calls??[]).flatMap((call:any)=>{
  if(!call.inWorkflow||call.hasError||!call.receiver||!['map','flatMap','filter'].includes(call.callee?.name)||
     diagnostic.line&&(diagnostic.line<call.callee.startLine||diagnostic.line>call.endLine))return [];
  const parameter=/^(?:Channel|channel)\s*\.\s*(?:from|fromList)\(\s*(params\.[A-Za-z_]\w*)\s*\)$/.exec(call.receiver.text.trim())?.[1];
  const form=/^\s*\{\s*([A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*){1,7})\s*->/.exec(bytes.subarray(call.callee.endByte,call.endByte).toString());
  const rows=parameter&&parameters[parameter.slice(7)];
  const matches=Array.isArray(rows)&&rows.some(row=>row&&typeof row==='object'&&!Array.isArray(row)&&Object.keys(row).length===fields.length&&
   fields.every(([,key,value])=>Object.hasOwn(row,key)&&['string','number','boolean'].includes(typeof row[key])&&String(row[key])===value));
  return parameter&&form&&matches?[{call,parameter,arguments:form[1]}]:[];
 });
 if(candidates.length!==1)return;
 const [{call,parameter,arguments:argumentsList}]=candidates;
 const line=call.callee.startLine;
 return {source:expressionAt(path,source,entrySourceSha256,line,line,call.callee.name),
  nextAction:`At ${path}:${line}, ${parameter} emits each ConfigMap as one record. Change this ${call.callee.name} closure (${argumentsList}) to take one record and read its named fields. Use an actual record key when matching other streams.`};
}

export function configRecordClosureAction(...args:Parameters<typeof configRecordClosureFinding>){
 return configRecordClosureFinding(...args)?.nextAction;
}

/** An inner process can report reuse when its local wrapper was called twice. */
export function duplicateInvocationAction(diagnostic:NativeDiagnostic,source:string,tree:any,path:string,entrySourceSha256:string){
 const name=/\b(?:Process|Workflow) ['"]([A-Za-z_]\w*)['"] has been already used\b/i.exec([diagnostic.message,diagnostic.cause].join('\n'))?.[1];
 if(!name||tree?.status!=='ANALYSED'||tree.sourceSha256!==entrySourceSha256||hash(source)!==entrySourceSha256||
    diagnostic.path!==path||!diagnostic.line)return;
 const owners=(tree.definitions??[]).filter((owner:any)=>owner.type==='workflow_definition'&&!owner.hasError);
 const occurrences=(symbol:string)=>owners.flatMap((owner:any)=>(owner.controlFlow?.calls??[])
  .filter((site:any)=>site.function===symbol).map((site:any)=>({owner,site})));
 const inner=occurrences(name);
 if(inner.filter((item:any)=>item.site.startLine<=diagnostic.line!&&item.site.endLine>=diagnostic.line!).length!==1)return;
 const symbol=inner.length===1?inner[0].owner.name:name;
 if(!symbol||symbol==='<entry>'||inner.length===1&&owners.filter((owner:any)=>owner.name===symbol).length!==1)return;
 const duplicates=occurrences(symbol);
 if(duplicates.length!==2||duplicates[0].owner!==duplicates[1].owner)return;
 const [first,second]=duplicates.map((item:any)=>item.site).sort((a:any,b:any)=>a.startByte-b.startByte);
 if(!first.unconditional||!second.unconditional)return;
 const statements=duplicates[0].owner.controlFlow?.statements??[];
 if(![first,second].every(site=>statements.some((statement:any)=>statement.startByte===site.statementStartByte&&statement.endByte===site.endByte)))return;
 const bytes=Buffer.from(source);
 const invocation=(site:any)=>bytes.subarray(site.startByte,site.endByte).toString().replace(/\s/g,'');
 const signature=invocation(first);
 if(!new RegExp('^'+symbol+'\\((?:[A-Za-z_]\\w*(?:,[A-Za-z_]\\w*)*)?\\)$').test(signature)||invocation(second)!==signature||
    !/^(?:\s|\/\/[^\r\n]*(?:\r?\n|$))*$/.test(bytes.subarray(first.endByte,second.statementStartByte).toString()))return;
 const raw=[first,second].filter(site=>site.statementStartByte===site.startByte);
 const bound=[first,second].filter(site=>/^\s*(?:def\s+)?[A-Za-z_]\w*\s*=\s*$/.test(bytes.subarray(site.statementStartByte,site.startByte).toString()));
 if(raw.length!==1||bound.length!==1)return;
 return `At ${path}:${raw[0].startLine}, remove the redundant ${signature} call. The assignment at line ${bound[0].startLine} already invokes it with the same arguments. Reuse that result.`;
}

function uniqueInputCall(symbol:string,bytes:Buffer,tree:any,position?:number){
 const calls=tree.calls.filter((call:any)=>call.function===symbol&&call.inWorkflow&&!call.possibleLocalBinding&&!call.hasError);
 if(calls.length!==1)return;
 const [call]=calls;
 const args=/^\(\s*([A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*)\s*\)$/.exec(bytes.subarray(call.callee.endByte,call.endByte).toString())?.[1].split(/\s*,\s*/);
 if(!args)return;
 const binding=args[position??0];
 if(!binding||(position===undefined&&args.length!==1)||args.filter(item=>item===binding).length!==1)return;
 const owners=tree.definitions.filter((owner:any)=>owner.type==='workflow_definition'&&owner.startByte<=call.startByte&&owner.endByte>=call.endByte);
 if(owners.length!==1)return;
 const [owner]=owners;
 return {call,binding,owner,arity:args.length};
}

function uniqueBoundInput(site:NonNullable<ReturnType<typeof uniqueInputCall>>,bytes:Buffer){
 const {call,binding,owner}=site;
 const stored=owner.bindings.filter((item:any)=>item.name===binding&&item.kind==='binding'&&item.endByte<=call.startByte);
 if([...bytes.subarray(owner.startByte,owner.endByte).toString().matchAll(new RegExp('\\b'+binding+'\\s*=(?!=)','g'))].length!==1)return;
 if(stored.length===1)return {bytes,binding,source:stored[0],owner};
 if(stored.length||!owner.deliveryFlow||owner.deliveryFlow.conditional.includes(binding))return;
 // The implicit workflow main can expose the direct assignment only in
 // deliveryFlow. Do not recover a nested assignment or a .set pattern here.
 const assignments=owner.deliveryFlow.bindings.filter((item:any)=>item.name===binding&&item.endByte<=call.startByte);
 if(assignments.length!==1)return;
 const [assignment]=assignments;
 const value=new RegExp('^(?:def\\s+)?'+binding+'\\s*=(?!=)\\s*([\\s\\S]+)$').exec(bytes.subarray(assignment.startByte,assignment.endByte).toString())?.[1];
 if(value)return {bytes,binding,source:{...assignment,value},owner};
}

function uniqueProcessInputBinding(process:string,source:string,tree:any){
 const bytes=Buffer.from(source),site=uniqueInputCall(process,bytes,tree);
 return site&&uniqueBoundInput(site,bytes);
}

/** Localize a literal record that was spread into separate channel emissions. */
export function splitInputRecordAction(diagnostic:NativeDiagnostic,source:string,tree:any,path:string,entrySourceSha256:string){
 const mismatch=diagnostic.inputTuple,process=mismatch?.process.split(':').at(-1);
 if(!mismatch||!process||mismatch.offendingValue.startsWith('[')&&!mismatch.nestedPair||!/^Path value cannot be null\.?$/.test(diagnostic.cause??'')||
    tree?.status!=='ANALYSED'||tree.sourceSha256!==entrySourceSha256||hash(source)!==entrySourceSha256)return;
 const bytes=Buffer.from(source);
 const processes=tree.definitions.filter((item:any)=>item.name===process&&item.type==='process_definition'&&!item.hasError);
 const inputs=processes.length===1?processes[0].sections.find((section:any)=>section.type==='input_section'&&!section.hasError)?.entries:undefined;
 const shape=mismatch.nestedPair?/^tuple\s+val\(\s*[A-Za-z_]\w*\s*\)(?:\s*,\s*path\(\s*[A-Za-z_]\w*\s*\)){2}$/:
  /^tuple\s+val\(\s*[A-Za-z_]\w*\s*\)\s*,\s*path\(\s*[A-Za-z_]\w*\s*\)$/;
 const slots=inputs?.flatMap((slot:any,index:number)=>shape.test(bytes.subarray(slot.startByte,slot.endByte).toString().trim())?[index]:[])??[];
 const position=slots.length===1?slots[0]:undefined;
 const consumer=uniqueInputCall(process,bytes,tree,position);
 if(!consumer||position!==undefined&&consumer.arity!==inputs.length||
    mismatch.process!==[consumer.owner.name,process].filter(Boolean).join(':')||
    !consumer.owner.controlFlow?.calls.some((call:any)=>call.startByte===consumer.call.startByte&&call.unconditional))return;
 if(mismatch.nestedPair&&position!==undefined){
  const [left,right]=mismatch.nestedPair;
  return `At ${path}:${consumer.call.startLine}, ${process} received an identifier and one nested pair (${left}, ${right}). Argument ${position+1} declares tuple val(id), path(first), path(second). Adapt ${consumer.binding} for this call with map { id, mates -> tuple(id, mates[0], mates[1]) } if these are the two verified mates. Keep the identifier and both paths together.`;
 }
 if(mismatch.nestedPair)return;
 let input=uniqueBoundInput(consumer,bytes);
 if(!input&&consumer.owner.name){
  const takes=consumer.owner.bindings.filter((item:any)=>item.kind==='take');
  const index=takes.findIndex((take:any)=>take.name===consumer.binding);
  const caller=index===-1?undefined:uniqueInputCall(consumer.owner.name,bytes,tree,position===undefined?undefined:index);
  if((position===undefined&&takes.length!==1)||!caller||caller.arity!==takes.length||
     caller.owner.name||!caller.owner.controlFlow?.calls.some((call:any)=>call.startByte===caller.call.startByte&&call.unconditional))return;
  input=uniqueBoundInput(caller,bytes);
 }
 if(!input)return;
 const factory=tree.calls.find((call:any)=>/^(?:Channel|channel)\.from$/.test(call.function)&&!call.hasError&&!call.possibleLocalBinding&&
  call.endByte===input.source.endByte&&call.startByte>=input.source.startByte&&
  input.source.value?.trim()===bytes.subarray(call.startByte,call.endByte).toString().trim());
 if(!factory||tree.definitions.some((owner:any)=>owner.name===factory.receiver.text||owner.bindings?.some((binding:any)=>binding.name===factory.receiver.text)))return;
 const paths=tree.calls.filter((call:any)=>call.function==='file'&&!call.hasError&&!call.possibleLocalBinding&&
  call.startByte>=factory.callee.endByte&&call.endByte<=factory.endByte);
 if(paths.length!==1)return;
 const [file]=paths;
 const before=bytes.subarray(factory.callee.endByte,file.startByte).toString(),after=bytes.subarray(file.endByte,factory.endByte).toString();
 if(!/^\s*\]\s*\)$/.test(after))return;
 const metadata=/^\(\s*\[\s*\[\s*[A-Za-z_]\w*\s*:[^\[\]\r\n]+\]\s*,\s*$/.test(before);
 const identifier=position!==undefined&&/^\(\s*\[\s*(?:params\.[A-Za-z_]\w*|[A-Za-z_]\w*|['"][\w.-]+['"])\s*,\s*$/.test(before);
 if(!metadata&&!identifier)return;
 return `At ${path}:${factory.startLine}, change ${factory.function} to ${factory.receiver.text}.of. The existing list contains ${identifier?'an identifier':'metadata'} and a Path for one record. Nextflow saw ${JSON.stringify(mismatch.offendingValue)} as a scalar in ${process} instead of the declared tuple. Keep the list and the other arguments unchanged.`;
}

/** Localize a zero-submission timeout without inferring why the queue stayed open. */
export function waitingTaskInput(validation:Validation,source:string,tree:any,path:string){
 const progress=validation.findings.find(finding=>finding.kind==='timeout')?.observed as
  {submitted?:number;waiting?:Array<{process:string;openInputs:number[]}>}|undefined;
 if(validation.status!=='BLOCKED'||validation.entry!==path||progress?.submitted!==0||!Array.isArray(progress.waiting)||progress.waiting.length!==1||
    tree?.status!=='ANALYSED'||tree.sourceSha256!==validation.entrySourceSha256||hash(source)!==tree.sourceSha256)return;
 const [waiting]=progress.waiting;
 if(!Array.isArray(waiting.openInputs)||waiting.openInputs.length!==1||waiting.openInputs[0]!==0||typeof waiting.process!=='string')return;
 const parts=waiting.process.split(':');
 if(!parts.every(part=>/^[A-Za-z_]\w*$/.test(part)))return;
 const process=parts.at(-1)!;
 let input=uniqueProcessInputBinding(process,source,tree);
 const direct=input&&(input.owner.name??undefined)===parts.at(-2);
 if(!direct&&parts.length>=3){
  const wrapper=parts.at(-2)!;
  const imports=tree.includes?.flatMap((include:any)=>include.items.filter((item:any)=>(item.alias??item.name)===wrapper))??[];
  input=imports.length===1?uniqueProcessInputBinding(wrapper,source,tree):undefined;
  if(input?.owner.name!==parts.at(-3))return;
 }
 if(!input||!direct&&parts.length<3)return;
 const value=String(input.source.value??'');
 const comparisons=[...value.matchAll(/\.unique\s*\{\s*([A-Za-z_]\w*)\s*,\s*([A-Za-z_]\w*)\s*->\s*([^{}\r\n]{1,140})\s*\}/g)];
 const [site]=comparisons;
 const comparator=comparisons.length===1&&site[1]!==site[2]&&
  new RegExp(`^${site[1]}(?:\\[\\d+\\])+\\s*(?:<=>|==|!=)\\s*${site[2]}(?:\\[\\d+\\])+$`).test(site[3].trim());
 return {process:waiting.process,binding:input.binding,line:input.source.startLine,expression:value.slice(0,320),sha256:tree.sourceSha256 as string,
  ...(comparator?{keyClosure:{line:input.source.startLine+value.slice(0,site.index).split('\n').length-1,expression:site[0]}}:{})};
}

/** Localize a proven scalar input where a keyed uniqueness check discarded
 * the other fields before a process consumed its input tuple. */
export function uniqueProjectionInputAction(diagnostic:NativeDiagnostic,source:string,tree:any,path:string,entrySourceSha256:string){
 const mismatch=diagnostic.inputTuple,process=mismatch?.process.split(':').at(-1);
 if(!mismatch||!process||mismatch.offendingValue.startsWith('[')||!/\bPath value cannot be null\b/i.test(diagnostic.cause??'')||
    tree?.status!=='ANALYSED'||tree.sourceSha256!==entrySourceSha256||hash(source)!==entrySourceSha256)return;
 const input=uniqueProcessInputBinding(process,source,tree);
 if(!input)return;
 const projection=/^\w+\s*\.map\s*\{\s*([A-Za-z_]\w*)\s*->\s*\1\s*(\.[A-Za-z_]\w*|\[\s*\d+\s*\])\s*\}\s*\.unique\s*\(\s*\)$/.exec(input.source.value??'');
 if(!projection)return;
 return `At ${path}:${input.source.startLine}, ${input.binding} reduces each input to ${projection[1]}${projection[2]} before deduplication. ${process} received an identifier by itself and had no file value. Build its declared file-bearing records first, then use a key closure on unique to keep one whole record per key. Pass those complete records to the existing call.`;
}

export function emptyGlobInputAction(diagnostic:NativeDiagnostic,source:string,tree:any,path:string,entrySourceSha256:string){
 if(tree?.status!=='ANALYSED'||tree.sourceSha256!==entrySourceSha256||hash(source)!==entrySourceSha256||
    !/^Not a valid path value type: java\.util\.(?:LinkedList|ArrayList) \(\[\]\)$/.test(diagnostic.cause??''))return;
 const process=/\bError executing process\s*>\s*['"](?:[\w]+:)*([A-Za-z_]\w*)\b/.exec(diagnostic.message)?.[1];
 if(!process)return;
 const input=uniqueProcessInputBinding(process,source,tree);
 if(!input)return;
 const {bytes,binding,source:span}=input;
 const lookups=tree.calls.filter((call:any)=>call.function==='file'&&call.inWorkflow&&!call.possibleLocalBinding&&!call.hasError&&
  call.startByte>=span.startByte&&call.endByte<=span.endByte);
 if(!lookups.length||lookups.length>3)return;
 const globs=lookups.map((call:any)=>({line:call.startLine,
  pattern:/^file\(\s*(['"])([^\n]{1,140})\1\s*\)$/.exec(bytes.subarray(call.startByte,call.endByte).toString())?.[2]}));
 if(globs.some((glob:{pattern?:string})=>!glob.pattern||!/[?*]/.test(glob.pattern)))return;
 const displayed=globs.map((glob:{pattern:string;line:number})=>JSON.stringify(glob.pattern)+' at line '+glob.line).join(', ');
 return `Inspect ${path}:${span.startLine} in ${binding}, the source of the ${process} input. Nextflow received an empty list in a Path position. The supplying projection looks up ${displayed}. Use the staged input paths or verified input component there and keep each record intact. The receipt does not identify which lookup was empty.`;
}

export function mapAtCollectedPathAction(diagnostic:NativeDiagnostic,source:string,tree:any,path:string,entrySourceSha256:string){
 if(tree?.status!=='ANALYSED'||tree.sourceSha256!==entrySourceSha256||hash(source)!==entrySourceSha256||
    !/^Not a valid path value type: java\.util\.(?:LinkedHashMap|HashMap)\b/.test(diagnostic.cause??''))return;
 const process=/\bError executing process\s*>\s*['"](?:[\w]+:)*([A-Za-z_]\w*)\b/.exec(diagnostic.message)?.[1];
 if(!process)return;
 const definitions=tree.definitions.filter((owner:any)=>owner.type==='process_definition'&&owner.name===process);
 const section=definitions.length===1&&definitions[0].sections.find((section:any)=>section.type==='input_section');
 if(!section?.text)return;
 const fields=[...String(section.text).matchAll(/\bpath\s*(?:\(\s*|\s+)([A-Za-z_]\w*)\b/g)];
 if(fields.length!==1)return;
 const input=uniqueProcessInputBinding(process,source,tree);
 if(!input)return;
 const sites=tree.calls.filter((call:any)=>call.callee?.name==='collect'&&call.receiver&&!call.hasError&&
  call.startByte>=input.source.startByte&&call.endByte<=input.source.endByte);
 if(sites.length!==1)return;
 return `At ${path}:${sites[0].endLine}, the ${input.binding} collection feeds ${process}. Nextflow received a metadata Map where path(${fields[0][1]}) requires Paths. Project the actual file fields from each contributing output before collecting them. Keep metadata in its own declared value field and preserve file ownership.`;
}

/** Pair a native File rejection with its verified receiving input. */
export function fileAtProcessPath(diagnostic:NativeDiagnostic,source:string,tree:any,path:string,entrySourceSha256:string){
 if(tree?.status!=='ANALYSED'||tree.sourceSha256!==entrySourceSha256||hash(source)!==entrySourceSha256||
    !/^Not a valid path value type: java\.io\.File \((?!null\)$).+\)$/.test(diagnostic.cause??''))return;
 const name=/\bError executing process\s*>\s*['"]((?:[A-Za-z_]\w*:)*[A-Za-z_]\w*)(?=\s|['"])/.exec(diagnostic.message)?.[1];
 if(!name)return;
 const process=name.split(':').at(-1);
 const definitions=tree.definitions.filter((owner:any)=>owner.type==='process_definition'&&owner.name===process&&!owner.hasError);
 if(definitions.length!==1||tree.includes?.some((include:any)=>include.items?.some((item:any)=>(item.alias??item.name)===process)))return;
 const sections=definitions[0].sections.filter((section:any)=>section.type==='input_section'&&!section.hasError);
 if(sections.length!==1)return;
 const [section]=sections;
 const bytes=Buffer.from(source);
 const fields=[];
 for(const entry of section.entries){
  const expression=bytes.subarray(entry.startByte,entry.endByte).toString();
  if(!/\bpath\b/.test(expression))continue;
  const field=/^path\s*(?:\(\s*([A-Za-z_]\w*)\s*\)|\s+([A-Za-z_]\w*))\s*$/.exec(expression)??
   /^tuple\s+val\(\s*[A-Za-z_]\w*\s*\)\s*,\s*path\(\s*([A-Za-z_]\w*)\s*\)\s*$/.exec(expression);
  if(!field)return;
  fields.push({name:field[1]??field[2],expression:expression.slice(0,320),line:entry.startLine+expression.slice(0,expression.search(/\bpath\b/)).split('\n').length-1});
 }
 if(fields.length!==1)return;
 const [field]=fields;
 const scope=name.split(':').at(-2);
 const callers=tree.definitions.filter((owner:any)=>owner.type==='workflow_definition'&&(owner.name||undefined)===scope&&
  owner.controlFlow?.calls.some((call:any)=>call.function===process&&call.unconditional));
 if(callers.length!==1)return;
 return {source:{path,sha256:entrySourceSha256,line:field.line,expression:field.expression,symbol:process},
  nextAction:`At ${path}:${field.line}, ${name} requires Path values in path(${field.name}); Nextflow observed java.io.File. In the records feeding that input, convert each File with .toPath() (including list members). Keep the same files, record fields and keys. Using an absolute File alone leaves the type unchanged.`};
}

/** Pi applies an edit batch only after every anchor has qualified. Return a
 * nearby surviving line when it identifies a single current source span. */
export function editAnchorFeedback(message:string,path:string,source:string,edits:readonly {oldText:string}[],focus?:RepairFocus){
 const indexed=/^Could not find edits\[(\d+)\] in /.exec(message)?.[1];
 const index=indexed!==undefined?Number(indexed):edits.length===1&&message.startsWith('Could not find the exact text in ')?0:undefined;
 const anchor=index===undefined?undefined:edits[index]?.oldText;
 if(typeof anchor!=='string')return;
 const precise=focus?.argumentCall;
 const arity=componentArity.exec(focus?.diagnostic?.message??'')?.groups;
 const attempted=/^\s*([A-Za-z_$][\w$]*)\s*\(/.exec(anchor)?.[1];
 const enclosing=arity?.scope.split(':').filter(Boolean).at(-1);
 if(precise&&arity&&attempted&&(attempted===arity.callee||attempted===enclosing)&&path===precise.path&&
    precise.sha256===hash(source)&&source.indexOf(precise.text)>=0&&source.indexOf(precise.text)===source.lastIndexOf(precise.text)){
  return `The edit was rejected before writing ${path}. The native arity finding is for the call to ${arity.callee} at ${path}:${precise.line}. Use the following exact oldText.`+
   '\n'+JSON.stringify(precise.text)+(attempted!==arity.callee?' Keep the enclosing workflow call intact.':'');
 }
 const lines=source.split('\n');
 const wanted=new Set(anchor.split('\n').map(line=>line.trim()).filter(line=>line.length>=12&&line.length<=180&&/[A-Za-z_]/.test(line)));
 const surviving=lines.flatMap((line,index)=>wanted.has(line.trim())?[index]:[]);
 const excerpt=surviving.length===1?lines.slice(Math.max(0,surviving[0]-1),surviving[0]+2).map((line,i)=>
  `${Math.max(0,surviving[0]-1)+i+1}: ${line.slice(0,200)}`).join('\n'):undefined;
 return `The edit batch was rejected before writing ${path}. Rebuild edits[${index}] from a short unique exact match.`+
  (excerpt?'\nCurrent source around the surviving anchor:\n'+excerpt:' Read the affected declaration to get its current text.');
}

/** A focused lexical suspicion, never a replacement compiler or pass verdict. */
export function slashyLiteralHints(source:string,path:string){
 const hints:Array<{path:string;line:number;expression:string;detail:string;hypothesis:true}>=[];
 for(const [index,line]of source.split('\n').entries()){
  if(/^\s*(?:\/\/|\*|\/\*)/.test(line))continue;
  const match=/\.\s*(?:split|matches|replaceAll|replaceFirst)\s*\(\s*\/(?![/*])/.exec(line);if(!match)continue;
  const prefix=line.slice(0,match.index);let quote='';for(let i=0;i<prefix.length;i++){if(prefix[i]==='\\'){i++;continue;}if(quote){if(prefix[i]===quote)quote='';}else if(prefix[i]==='"'||prefix[i]==="'")quote=prefix[i];}if(quote)continue;
  const rest=line.slice(match.index+match[0].length);let closed=false;for(let i=0;i<rest.length;i++){if(rest[i]==='\\'){i++;continue;}if(rest[i]==='/'){closed=true;break;}}
  if(!closed&&/\)/.test(rest))hints.push({path,line:index+1,expression:line.trim().slice(0,500),detail:'Possible missing closing / in this slashy regular expression. Inspect this expression before probing unrelated workflow declarations; a multiline literal can be intentional, so this is not a separate compiler verdict.',hypothesis:true});
 }
 return hints.slice(0,3);
}

/** A source-backed question for this failure shape. A CST match never supplies a native location. */
function channelArgumentProbe(validation:Partial<Validation>,diagnostic:NativeDiagnostic,path:string,evidence:FullContextEvidence[]){
 if(diagnostic.line||!validation.id||path!==validation.entry||!validation.entrySourceSha256||
    !/\bStackOverflowError\b/.test([diagnostic.message,diagnostic.cause,diagnostic.excerpt].join(' ')))return;
 const matching=(item:FullContextEvidence)=>item.path===path&&item.sha256===validation.entrySourceSha256;
 const structure=evidence.find(item=>item.kind==='failure_structure'&&matching(item))?.result as
  {sourceSha256?:string;calls?:Array<{function?:string;hasError:boolean;inWorkflow:boolean;startByte:number;endByte:number;startLine:number;endLine:number}>}|undefined;
 const source=(evidence.find(item=>item.kind==='source'&&matching(item))?.result as {source?:string}|undefined)?.source;
 if(!structure||structure.sourceSha256!==validation.entrySourceSha256||source===undefined||hash(source)!==structure.sourceSha256)return;
 const calls=(structure.calls??[]).filter(call=>call.inWorkflow&&!call.hasError);
 const factories=calls.filter(call=>/^(?:channel|Channel)\s*\.\s*fromList$/.test(call.function??''));
 if(factories.length!==1)return;
 const factory=factories[0];
 const nested=calls.some(call=>call.startByte>factory.startByte&&call.endByte<factory.endByte&&
   /(?:^|\.)\s*(?:toList|collect|fromPath|of)$/.test(call.function??''));
 if(!nested)return;
 return{
  status:'HYPOTHESIS' as const,
  candidate:expressionAt(path,source,structure.sourceSha256,factory.startLine,factory.endLine,'fromList'),
  candidateExpression:Buffer.from(source).subarray(factory.startByte,factory.endByte).toString(),
  receiptId:validation.id,
  action:'With one or two synthetic rows, compare fromList on a literal list with the same factory on the nested expression. If the nested expression produces a channel or value channel, inspect its emitted value inside map. Preserve the requested record and rerun the edited candidate.',
  scope:'One source-backed hypothesis for a locationless runtime exception. The native receipt supplies no failing line.'
 };
}

/** First current fatal, with independent file/cause/line parsing. Never use an archived warning. */
export function nativeDiagnostic(value:unknown):NativeDiagnostic|undefined{
 if(!value||typeof value!=='object')return;const validation=value as Partial<Validation>;if(validation.status!=='FAIL')return;
 const finding=validation.findings?.find(item=>item.status==='FAIL'&&['runtime','compiler'].includes(item.kind));
 const uncolor=(value:string)=>value.replace(/\x1b\[[\d;]*m/g,'');
 const output=[validation.stdout,validation.stderr].filter(part=>typeof part==='string').join('\n');
 const available=[{text:uncolor(output),origin:'native_output' as const},{text:uncolor(finding?.detail??''),origin:'native_finding' as const}];
 let selected=available.find(item=>item.text.split('\n').some(fatalLine));
 if(!selected&&finding){
  const lines=uncolor(finding.detail).split('\n').filter(line=>!launcherProgress.test(line));
  const first=lines.findIndex(line=>line.trim());
  const divider=/^\s*={3,}\s*$/;
  // A decorative header at the start is not a native exception. Remove only
  // a short closed banner and its adjacent aligned label/value settings.
  if(first>=0&&divider.test(lines[first])){
   const closing=lines.findIndex((line,index)=>index>first+1&&index<=first+4&&divider.test(line));
   if(closing>=0){
    let end=closing+1;
    while(end<lines.length&&/^\s*[A-Za-z_][\w -]*\s+:\s+\S/.test(lines[end]))end++;
    lines.splice(first,end-first);
   }
  }
  const text=lines.join('\n').trim();
  if(text)selected={text,origin:'native_finding'};
 }
 if(!selected)return;
 const lines=selected.text.split('\n'),index=Math.max(0,lines.findIndex(fatalLine));
 // Task stderr is indented inside the Nextflow failure block. Its own
 // "ERROR:" lines are evidence, not the next top-level failure.
 const next=lines.findIndex((line,i)=>i>index&&/^(?:ERROR\s*(?:~|:)|Error executing process\b|Script compilation error\b)/i.test(line));
 const block=lines.slice(index,next<0?undefined:next),text=block.join('\n'),message=lines[index]?.trim()||'Native execution failed';
 const process=/^(?:ERROR\s*(?:~|:)\s*)?Error executing process > '([\w$:]+)(?: \([^\r\n]*\))?'$/.exec(message)?.[1];
 const causedAt=block.findIndex(line=>/^\s*(?:Caused by:|-\s*cause:)/i.test(line));let cause=causedAt>=0?block[causedAt].trim():undefined;
 if(cause&&/^Caused by:\s*$/i.test(cause))cause=block.slice(causedAt+1).find(line=>line.trim())?.trim();
 // Keep an exact shell command failure when the task wrapper reports only
 // that an output was absent. Preserve the output diagnostic as a consequence.
 const commandError=block.findIndex(line=>/^\s*Command error:\s*$/i.test(line));
 const missingOutput=process&&cause?.startsWith('Missing output file(s) ')?cause:undefined;
 let missingTaskCommand:NativeDiagnostic['missingTaskCommand'];
 if(process&&/^Unable to evaluate output\.?$/i.test(cause??'')){
  const invoked=block.findIndex(line=>/^Command executed:\s*$/.test(line));
  const reported=block.findIndex(line=>/^Command output:\s*$/.test(line));
  const exit=block.findIndex(line=>/^Command exit status:\s*$/.test(line));
  const command=invoked>=0&&/^\s+([\w./+-]{1,120})(?:\s|$)/.exec(block.slice(invoked+1,exit<0?undefined:exit).find(line=>line.trim())??'')?.[1];
  const code=exit>=0&&block.slice(exit+1,reported).find(line=>line.trim())?.trim();
  if(command&&reported>exit&&exit>invoked&&code&&/^[1-9]\d*$/.test(code)){
   const end=block.findIndex((line,i)=>i>reported&&/^(?:Work dir:|Tip:|-- Check)/i.test(line));
   const lines=block.slice(reported+1,end<0?undefined:end).map(line=>line.trim()).filter(Boolean);
   const missing=lines.map(line=>/^(?:bash|sh): ([\w./+-]{1,120}): command not found$/.exec(line)?.[1]).filter(Boolean);
   if(missing.length&&missing.every(value=>value===command)){
    cause=lines.find(line=>line.endsWith(`: ${command}: command not found`));
    missingTaskCommand={process,command,outputEvaluation:true};
   }
  }
 }
 if(commandError>=0&&(!cause||missingOutput||/terminated with an error exit status|terminated for an unknown reason/i.test(cause))){
  const boundary=block.findIndex((line,i)=>i>commandError&&/^\s*(?:Work dir:|Tip:|Container:|Command output:|-- Check)/i.test(line));
  const taskLines=block.slice(commandError+1,boundary<0?undefined:boundary).map(line=>line.trim()).filter(line=>line&&line!=='(empty)');
  const misses=taskLines.flatMap(line=>{
   const command=/^\.command\.sh:\s*line\s+\d+:\s*([\w./+-]{1,120}):\s*command not found$/.exec(line)?.[1];
   return command?[{command,line}]:[];
  });
  if(process&&misses.length&&misses.every(witness=>witness.command===misses[0].command)){
   cause=misses[0].line;
   missingTaskCommand={process,command:misses[0].command,...(missingOutput?{missingOutput:missingOutput.slice(0,480)}:{})};
  }else if(!missingOutput){
   const taskCause=taskLines.find(line=>/command not found|No such file or directory|permission denied|operation not permitted|syntax error|^ERROR\b/i.test(line))??
    taskLines.find(line=>!/^WARN(?:ING)?\b/i.test(line))??taskLines[0];
   if(taskCause)cause=taskCause.slice(0,480);
  }
 }
 if(strictJoin.test(message)){
  const keys=block.slice(1,9).flatMap(line=>/^\s*-\s*key=(.{1,180}?)\s+values\s*=/.exec(line)?.[1]??[]);
  if(keys.length)cause='Native reported keys: '+keys.join(', ');
 }
 const tupleWarnings=process&&/^Path value cannot be null\.?$/.test(cause??'')?lines.slice(0,index).flatMap(line=>{
  const warning=/^\s*WARN(?:ING)?:\s*Input tuple does not match tuple declaration in process `([\w$:]+)`\s*--\s*offending value:\s*(.+?)\s*$/.exec(line);
  return warning?.[1]===process?[warning[2]]:[];
 }):[];
 const offending=tupleWarnings.length===1?tupleWarnings[0]:undefined;
 const nested=offending&&offending.length<=8192?/^\[[^,\[\]\s]+,\s*\[([^,\[\]]+),\s*([^,\[\]]+)\]\]$/.exec(offending):undefined;
 const paths=nested?.slice(1).map(value=>value.trim());
 const mates=paths?.map(value=>posix.basename(value));
 const nestedPair=paths?.every(value=>posix.isAbsolute(value))&&mates&&mates.every(value=>/^[\w.-]{1,140}$/.test(value))&&mates[0]!==mates[1]?
  [mates[0],mates[1]] as [string,string]:undefined;
 const inputTuple=process&&offending?{process,offendingValue:nestedPair?'[identifier, ['+nestedPair.join(', ')+']]':offending.length<=160?offending:offending.slice(0,157)+'...',
  ...(nestedPair?{nestedPair}:{})}:undefined;
 const check=/-- Check script ['"]([^'"]+)['"] at line:\s*(\d+)(?:\s*,?\s*column\s*:?\s*(\d+))?/i.exec(text);
 const file=/^\s*-?\s*file\s*:\s*(.+?)(?:\s+@\s*line\b|$)/im.exec(text);
 const location=/@\s*line\s+(\d+)(?:\s*,\s*column\s+(\d+))?/i.exec(text);
 let path=file?.[1]?.trim().replace(/^['"]|['"]$/g,'')??check?.[1]??finding?.path??validation.entry;if(path?.startsWith('file://'))try{path=decodeURIComponent(new URL(path).pathname);}catch{}
 const line=file&&location?Number(location[1]):check?Number(check[2]):location?Number(location[1]):finding?.line,column=location?.[2]?Number(location[2]):check?.[3]?Number(check[3]):undefined;
 const excerpt=block.slice(0,20).join('\n').slice(0,1800),normalized=[message,cause].filter(Boolean).join('\n').replace(/@[a-f\d]+/gi,'@object').replace(/:\d+(?::\d+)?/g,':line').replace(/@\s*line\s+\d+(?:\s*,\s*column\s+\d+)?/gi,'@ source location');
 return{message,cause,path,line,column,...(inputTuple?{inputTuple}:{}),...(missingTaskCommand?{missingTaskCommand}:{}),excerpt,origin:selected.origin,fingerprint:hash(normalized)};
}

/** Recover a short task error from the same run's literal stderr redirection. */
async function redirectedTaskError(validation:Partial<Validation>,diagnostic:NativeDiagnostic,cwd:string,state?:string){
 if(!validation.entry||!validation.entrySourceSha256||!/^[a-f0-9-]{36}$/.test(validation.id??'')||
    !/terminated with an error exit status/i.test(diagnostic.cause??''))return;
 const task=/Error executing process > '([A-Za-z_][\w:]*)(?: \([^\r\n]*\))?'/.exec(diagnostic.message)?.[1];
 if(!task)return;
 const source=await readText(cwd,validation.entry).then(hash,()=>undefined);
 if(source!==validation.entrySourceSha256)return;
 const native=[validation.stdout,validation.stderr].join('\n');
 const commands=[...native.matchAll(/^Command executed:[ \t]*\r?\n([\s\S]{1,8192}?)^Command exit status:/gm)];
 const directories=[...native.matchAll(/^Work dir:[ \t]*\r?\n[ \t]+([^\r\n]+)$/gm)];
 if(commands.length!==1||directories.length!==1)return;
 const command=commands[0][1];
 const redirects=[...command.matchAll(/(?:^|\s)2>\s*(["']?)([A-Za-z0-9][\w.-]{0,179})\1(?=\s|$)/g)];
 if(redirects.length!==1||[...command.matchAll(/(?:^|\s)2>/g)].length!==1)return;
 const rawDirectory=directories[0][1].trim();
 if(!isAbsolute(rawDirectory))return;
 const directory=await realpath(rawDirectory).catch(()=>undefined);
 const localRoot=await realpath(cwd);
 if(!directory)return;
 let project=localRoot,location=relative(project,directory);
 if(state&&location.startsWith('..')){
  const stateRoot=await realpath(state).catch(()=>undefined);
  const fromState=stateRoot&&relative(stateRoot,directory);
  const owned=fromState&&/^workflow\/(?:runs|observations)\/[a-f0-9-]{36}\/project\//.exec(fromState);
  if(owned&&stateRoot){project=resolve(stateRoot,owned[0]);location=relative(project,directory);}
 }
 const runPrefix=`.izs/validation/${validation.id}/work/`;
 if(!location.startsWith(runPrefix)||!/^[a-f0-9]{2}\/[a-f0-9]{7,}$/.test(location.slice(runPrefix.length))||
    await readText(project,validation.entry).then(hash,()=>undefined)!==source)return;
 const logName=redirects[0][2],log=await readText(directory,logName,64_000).catch(()=>undefined);
 const lines=log?.split(/\r?\n/,6)??[];
 const executable=/^\s*([A-Za-z0-9_][\w.-]{0,80})(?=\s)/.exec(command)?.[1];
 const ownedScriptNames=new Set(['.command.sh',resolve(directory,'.command.sh'),resolve(rawDirectory,'.command.sh')]);
 if(executable&&/terminated with an error exit status \(127\)/i.test(diagnostic.cause??'')&&
    /^Command exit status:[ \t]*\r?\n[ \t]+127\s*$/m.test(native)&&lines.some(line=>{
     const error=/^([^:\r\n]*\.command\.sh): line \d+: ([A-Za-z0-9_][\w.-]{0,80}): command not found$/.exec(line);
     return error?.[2]===executable&&ownedScriptNames.has(error[1]);
    }))return {kind:'missing_command' as const,task,logName,command:executable,report:`The task ${task} reported that ${executable} was not found in its redirected stderr.`};
 const report=lines.find(line=>/^(?:undefined|unrecognized|unknown|invalid) option:\s+--?[A-Za-z][\w-]{0,80}\s*$/.test(line));
 const option=report?.trim().split(/\s+/).at(-1);
 if(!report||!option||!command.split(/\s+/).includes(option))return;
 return {kind:'invalid_option' as const,task,logName,report:`The task ${task} reported ${report.trim()} in its redirected stderr.`};
}

const builtinSubject=(symbol:string)=>(isNextflowBuiltin(symbol)?symbol:repairRules.find(rule=>rule.subject===symbol)?.subject)??({tuple:'tuple_nesting',take:'positional_inputs',emit:'named_outputs',include:'includes'} as Record<string,string>)[symbol];
const documentationSymbol=(subject:string)=>({tuple_nesting:'tuple',positional_inputs:'Takes and emits',named_outputs:'Takes and emits',includes:'Local modules',collection_methods:'Lists'} as Record<string,string>)[subject]??subject;
export function subjectsFor(diagnostic:NativeDiagnostic,expression:string,custom:boolean){
 const message=[diagnostic.message,diagnostic.cause,diagnostic.excerpt].join(' '),subjects:string[]=[];
 if(custom)return /tuple|Invalid method invocation|arity|positional|arguments/i.test(message)?['tuple_nesting','positional_inputs']:[];
 const invocation=nativeInvocation(diagnostic);
 const receiverRule=receiverSubject(invocation?.receiverType);
 if(receiverRule)return[receiverRule];
 if(transposeElement.test(diagnostic.message))return['transpose'];
 const missing=invocation?.form==='missing_symbol'?invocation.callee:undefined;
 if(missing&&builtinSubject(missing))subjects.push(builtinSubject(missing)!);
 if(/Missing workflow output|No such (?:property|variable):\s*['"]?out\b|MissingPropertyException:.*['"]out['"]|\.out\b/i.test(message))subjects.push('named_outputs');
 // A reported invocation narrows the question to its receiver and callee.
 // Neighboring operators and argument types cannot establish its contract.
 if(invocation){
  if(invocation.form==='invalid_arguments')subjects.push('tuple_nesting','positional_inputs');
  return[...new Set(subjects)].slice(0,2);
 }
 const diagnosticOperator=/(?:^|:\s*|~\s*)([A-Za-z_]\w*)\s+(?:criteria|operator|closure)\b/i.exec(diagnostic.cause??diagnostic.message)?.[1];
 if(diagnosticOperator&&builtinSubject(diagnosticOperator))subjects.unshift(builtinSubject(diagnosticOperator)!);
 for(const [,name] of expression.matchAll(/\.\s*([A-Za-z_]\w*)\s*(?:\(|\{)/g)){
  if(builtinSubject(name))subjects.push(builtinSubject(name)!);
 }
 if(/\bPath\b/.test(message)||/not a valid path|staging|file name collision/i.test(message))subjects.push('path');
 if(/tuple|Invalid method invocation|arity|positional|arguments/i.test(message))subjects.push('tuple_nesting','positional_inputs');
 if(/include\s*\{|include.*from|unknown module|cannot (?:find|resolve).*module|module.*(?:not found|does not exist)|remote.*module/i.test(message))subjects.push('includes');
 return[...new Set(subjects)].slice(0,2);
}
export async function createRepairContext(options:{context:WorkflowContext;version:string;parser:SyntaxParser;validation:Validation|unknown;evidence?:unknown[];signal?:AbortSignal;cwd?:string;state?:string;docsRoot?:string;executionIdentity?:string;parameters?:Record<string,unknown>;request?:string}):Promise<RepairContextPacket>{
 if(options.signal?.aborted)throw new Error('Cancelled');const validation=options.validation&&typeof options.validation==='object'?options.validation as Partial<Validation>:{};
 const packet:RepairContextPacket={protocol:'workflow-repair-context-v1',status:'BLOCKED',scope:'Current native diagnostic, affected source and applicable public facts; no scientific verdict or changed requirements.',validationStatus:validation.status,mode:validation.mode,priorProbes:[],unknowns:[],nextAction:'Report the unavailable prerequisite or evidence; do not infer an application error from a blocked check.',fullEvidence:[{kind:'validation',result:options.validation}]};
 for(const value of (options.evidence??[]).slice(-4)){if(!value||typeof value!=='object')continue;const record=value as Record<string,any>;packet.priorProbes.push({id:record.id,tool:record.tool??record.name,status:record.reportedStatus??record.status,input:clean(record.input,180),summary:clean(record.summary??record.detail??record.diagnostic,240)});}
 packet.fullEvidence.push(...(options.evidence??[]).map(result=>({kind:'prior_evidence',result})));
 const diagnostic=nativeDiagnostic(validation);packet.diagnostic=diagnostic;if(!diagnostic){packet.retrievalRoute={stage:'no_diagnostic'};packet.unknowns.push('No current fatal native diagnostic was identified. Blocked, interrupted and passing checks do not establish a source defect.');return packet;}packet.status='OBSERVED';
 if(/Unknown (?:option|command|configuration profile):/i.test(diagnostic.message+' '+diagnostic.cause)){
  packet.retrievalRoute={stage:'launcher'};
  packet.scope='Observed launcher argument failure; no generated source defect is established.';
  packet.unresolvedQuestion='Which launcher argument is unsupported by this pinned Nextflow runtime?';
  packet.nextAction='Correct the Nextflow command arguments using this runtime command help; preserve workflow source. A launcher option error does not establish a source syntax or dataflow error.';
  packet.unknowns.push('No source location or function contract is inferred from a launcher argument error.');return packet;
 }
 const taskStderr=options.cwd&&await redirectedTaskError(validation,diagnostic,options.cwd,options.state).catch(()=>undefined);
 if(taskStderr){
  packet.fullEvidence.push({kind:'redirected_task_error',result:taskStderr});
  diagnostic.cause=taskStderr.report;
  diagnostic.fingerprint=hash([diagnostic.fingerprint,taskStderr.report]);
  if(taskStderr.kind==='missing_command')diagnostic.missingTaskCommand={process:taskStderr.task,command:taskStderr.command};
 }
 let nativePathInProject=!!diagnostic.path;
 let path=diagnostic.path??validation.entry??'main.nf';if(isAbsolute(path)){
  const actualPath=await realpath(path).catch(()=>path);
  let local=options.cwd?relative(await realpath(options.cwd).catch(()=>options.cwd!),actualPath):'..';
  if(local.startsWith('..')||isAbsolute(local)){
   const stateRoot=options.state?await realpath(options.state).catch(()=>resolve(options.state!)):undefined;
   const suffix=stateRoot&&actualPath.startsWith(stateRoot+'/')?actualPath.slice(stateRoot.length+1):'';
   const owned=/^(?:workflow\/(?:runs|observations)|observations)\/([a-f0-9-]{36})\/project\//.exec(suffix);
   const executionRoot=stateRoot&&owned?resolve(stateRoot,owned[0]):undefined;
   const relocated=executionRoot?relative(executionRoot,actualPath):'..';
   if(options.cwd&&relocated&&!relocated.startsWith('..')&&!isAbsolute(relocated))try{if(hash(await readFile(actualPath))===hash(await readFile(resolve(options.cwd,relocated))))local=relocated;}catch{}
  }
  if(local.startsWith('..')||isAbsolute(local)){nativePathInProject=false;packet.unknowns.push('Native diagnostic path is outside this project; use the selected entry for source context.');path=validation.entry??'main.nf';}else path=local;
 }
 const invocation=nativeInvocation(diagnostic);
 if(path!==diagnostic.path){diagnostic.reportedPath=diagnostic.path;diagnostic.path=path;}
 const missingModule=/Can't find a matching module file for include:\s*(.+)$/im.exec([diagnostic.message,diagnostic.cause].filter(Boolean).join('\n'))?.[1]?.trim().replace(/^['"]|['"]$/g,'');
 if(nativePathInProject&&missingModule&&/^(?:\.\.?\/)\S/.test(missingModule)&&!missingModule.includes('\\')&&!missingModule.includes('\0')){
  const modulePath=posix.normalize(posix.join(posix.dirname(path),missingModule));
  if(modulePath!=='.'&&modulePath!=='..'&&!modulePath.startsWith('../')&&!posix.isAbsolute(modulePath)){
   packet.missingInclude={importer:path,literal:missingModule,projectPaths:[modulePath,modulePath+'.nf',posix.join(modulePath,'main.nf')]};
  }
 }
 const localized=typeof options.context.localizeFailure==='function'?await options.context.localizeFailure({path,line:diagnostic.line,message:[diagnostic.message,diagnostic.cause].filter(Boolean).join('\n'),compiler:/compilation error|Unexpected input|unable to resolve class/i.test(diagnostic.message+' '+diagnostic.cause),entry:validation.entry??'main.nf',entrySourceSha256:nativePathInProject&&path===validation.entry?validation.entrySourceSha256:undefined,invocation},options.signal):undefined;
 if(localized){packet.fullEvidence.push(...localized.fullEvidence);packet.unknowns.push(...localized.unknowns);packet.localization={basis:localized.basis,alternatives:localized.alternatives,omittedAlternatives:localized.omittedAlternatives,closureSyntax:localized.closureSyntax,callHints:localized.callHints,omittedCallHints:localized.omittedCallHints,reportingSite:localized.reportingSite};}
 if(localized?.source)path=localized.source.path;
 const currentInvocation:LocatedInvocation|undefined=localized?.invocation??invocation;
 const contract=localized?.contracts.length===1?localized.contracts[0]:undefined;
 const custom=!!localized?.possibleLocalBinding||!!contract&&
  (localized?.basis==='source_error_literal'||contract.calledAs===invocation?.callee);
 const unresolvedBare=!!localized?.invocation&&!localized.invocation.receiverExpression&&
  invocation?.form==='missing_symbol'&&!custom&&!builtinSubject(invocation.callee);
 const focusSymbol=contract?.calledAs??(currentInvocation?.form==='member_dispatch'||localized?.invocation?.receiverExpression?undefined:invocation?.callee);
 const nativePath=diagnostic.path;
 const nativeSource=localized?.fullEvidence.find(item=>item.kind==='source'&&item.path===nativePath&&!item.reference);
 const nativeSha=nativeSource?.sha256,nativeText=(nativeSource?.result as {source?:string}|undefined)?.source;
 const entryChanged=nativePath===validation.entry&&validation.entrySourceSha256&&nativeSha!==validation.entrySourceSha256;
 const verifiedNativeLine=nativePathInProject&&nativeSha&&diagnostic.line&&!entryChanged&&nativeText!==undefined&&hash(nativeText)===nativeSha?nativeText.split('\n')[diagnostic.line-1]:undefined;
 const diagnosticText=[diagnostic.message,diagnostic.cause].filter(Boolean).join('\n');
 const route=sourceRepairRoute(diagnosticText,verifiedNativeLine),lookup=route.lookup;
 const preliminary=subjectsFor(diagnostic,'',custom),docSubject=route.kind==='output_option'?'optional_output':preliminary[0]??(unresolvedBare?'includes':undefined);
 const docSymbol=docSubject?documentationSymbol(docSubject):undefined;
 const runtimeProbe=channelArgumentProbe(validation,diagnostic,path,packet.fullEvidence);
 if(runtimeProbe)packet.runtimeProbe=runtimeProbe;
 // The existing exact diagnostic/receiver path takes precedence. A nearby
 // contract or generic emit rule can coexist with a source lookup for the
 // concrete binding at the original native location.
 let retrieval:RepairRetrieval|undefined;
 packet.retrievalRoute={stage:route.kind==='lookup'?'exact_context':route.kind,kind:lookup?.kind};
 if(lookup&&!runtimeProbe&&!custom&&!receiverSubject(invocation?.receiverType)&&options.context.retrieveRepairSource){
  if(nativePathInProject&&nativePath&&diagnostic.line&&nativeSha&&!entryChanged){
   const previousGraph=localized?.fullEvidence.find(item=>item.kind==='failure_origin_graph')?.result as GraphResult|undefined;
   const located=await options.context.retrieveRepairSource(lookup,{path:nativePath,line:diagnostic.line,sha256:nativeSha},validation.entry??'main.nf',previousGraph,options.signal,diagnosticText);
   retrieval=located.retrieval;
   for(const item of located.fullEvidence){
    if(!packet.fullEvidence.some(old=>old.kind===item.kind&&old.path===item.path&&old.reference===item.reference&&old.sha256===item.sha256))packet.fullEvidence.push(item);
   }
  }else retrieval={status:'ABSTAINED',reason:entryChanged?'The entry changed after native execution.':'No verified source range for the original native diagnostic.'};
  packet.retrievalRoute={stage:retrieval.kev?'kev_'+retrieval.kev.status.toLowerCase():retrieval.status==='SELECTED'?retrieval.method:'scope_abstained',kind:lookup.kind,...(retrieval.status==='ABSTAINED'?{reason:retrieval.reason}:{})};
 }
 const focusLine=localized?.source?.line??diagnostic.line;
 const contextLine=focusLine??runtimeProbe?.candidate.line;
 const requests:any[]=[{kind:'source',path,startLine:contextLine?Math.max(1,contextLine-3):1}];
 if(contract?.path!==path&&(!runtimeProbe||focusSymbol)&&!localized?.invocation?.receiverExpression&&invocation?.form!=='member_dispatch')requests.push({kind:'interface',path,...(focusSymbol?{symbol:focusSymbol}:{})});
 if(docSymbol)requests.push({kind:'docs',symbol:docSymbol,query:docSymbol});
 const context=await options.context.inspect({requests,budget:5000},options.signal),{fullEvidence,...modelContext}=context;packet.fullEvidence.push(...fullEvidence);packet.unknowns.push(...context.unknowns);
 const raw=fullEvidence.find(item=>item.kind==='source'&&item.path===path),source=(raw?.result as any)?.source as string|undefined,lines=source?.split('\n')??[];
 if(source&&/Unexpected input|compilation error/i.test(diagnostic.message+' '+diagnostic.cause))packet.syntaxHints=slashyLiteralHints(source,path);
 const line=focusLine;
 const expression=localized?.source?.expression??(line?lines.slice(Math.max(0,line-2),line+2).map((text,index)=>`${Math.max(1,line-1)+index}: ${text}`).join('\n').slice(0,800):'No unique failing expression is established; inspect the retained diagnostic and source evidence.');
 const declaration=line?lines.slice(0,line).reverse().find(text=>/^\s*(?:def|process|workflow)\s+/.test(text))?.trim():undefined;
 const facts:RepairFact[]=[];
 if(contract){
  const ref={path:contract.path,root:options.cwd,sha256:contract.sha256,startLine:contract.startLine,endLine:contract.endLine};
  const declaration=contract.excerpts[0]?.text.split('\n')[0]?.trim().slice(0,350)??contract.signature;
  const subject=contract.calledAs;
  facts.push({id:'fact-source-'+hash([ref,subject]).slice(0,20),subject,statement:`The project source declares ${contract.symbol}: ${declaration}. Match the caller's arguments against the cited source contract.`,authority:'source',questions:[subject+'.interface',`What is ${subject}'s declared interface?`],evidenceIds:['source:'+contract.sha256],sourceRefs:[ref]});
 }else if(localized?.possibleLocalBinding)packet.unknowns.push(`The call to ${invocation?.callee} may resolve to a local binding. Its callable contract is unresolved.`);
 else if(unresolvedBare)packet.unknowns.push(`No declaration of ${invocation.callee} was resolved from its calling file ${path}.`);
 const subjects=subjectsFor(diagnostic,expression,custom);
 if(route.kind==='output_option')subjects.unshift('optional_output');
 if(localized?.closureSyntax)subjects.unshift('closure_parameters');
 if(!invocation&&!custom&&!subjects.length)subjects.push(...(localized?.callHints??[]).filter(name=>repairRules.some(rule=>rule.subject===name)));
 if(unresolvedBare)subjects.push('includes');
 if(contract?.kind==='workflow'&&!subjects.includes('positional_inputs'))subjects.push('positional_inputs');
 facts.push(...await nextflowRepairFacts(options.version,subjects,options.docsRoot));
 if(!custom&&preliminary[0])facts.sort((a,b)=>Number(b.subject===preliminary[0])-Number(a.subject===preliminary[0]));
 if(localized?.closureSyntax)facts.sort((a,b)=>Number(b.subject==='closure_parameters')-Number(a.subject==='closure_parameters'));
 // Keep one small runnable example; each remaining fact retains exact source authority.
 for(let i=0,exampleSeen=false;i<facts.length;i++){if(facts[i].example){if(exampleSeen)facts[i]={...facts[i],example:undefined};else exampleSeen=true;}}
 const sourceSha=raw?.sha256??(source!==undefined?hash(source):undefined),evidenceIds=[...new Set([...(validation.id?[validation.id]:[]),...packet.priorProbes.flatMap(record=>typeof record.id==='string'?[record.id]:[]),...facts.flatMap(fact=>fact.evidenceIds)])];
 const member=localized?.invocation;
 const filenameAction=localized?.basis==='native_location'&&member?.form==='member_dispatch'&&member.call&&member.receiverExpression&&
  /^(?:getName|getFileName)$/.test(member.callee)&&receiverSubject(member.receiverType)==='collection_methods'&&
  nativePathInProject&&nativePath===validation.entry&&member.call.path===nativePath&&
  validation.id&&validation.entrySourceSha256&&member.call.sha256===validation.entrySourceSha256&&sourceSha===validation.entrySourceSha256
  ?`At ${member.call.path}:${member.call.line}, ${member.receiverExpression.slice(0,100)} received ${member.receiverType}. Apply .${member.callee}() to the intended Path members. Keep their original Path values and record keys in the output.`:undefined;
 const unresolvedQuestion=filenameAction?'Which members of this file list belong in the requested output?':route.kind==='member_value'?`What value reaches the receiver of .${route.symbol} at ${nativePath}:${diagnostic.line}, and does its runtime type support that property?`:runtimeProbe?'Does the nested expression supply a collection to fromList or a channel that emits one?':
  localized?.reportingSite?'Which caller and original exception frame explain the error emitted by the handler?':
  invocation?.form==='missing_symbol'&&!custom&&!currentInvocation?.receiverExpression&&!builtinSubject(invocation.callee)?`Where is ${invocation.callee} declared or imported, and what is its actual interface?`:
  currentInvocation?.receiverExpression&&!contract?`What value reaches ${currentInvocation.callee} at ${path}${line?':'+line:''}, and which method is supported for that receiver?`:
  `Which change to ${path}${line?':'+line:''} satisfies the cited source contract while preserving the requested records?`;
 const contracts=localized?.contracts.length?localized.contracts:undefined;
 const invocationSummary=currentInvocation&&{callee:currentInvocation.callee,form:currentInvocation.form,receiverType:currentInvocation.receiverType,receiverExpression:localized?.invocation?.receiverExpression};
 packet.repairFocus={id:'repair-'+hash([diagnostic.fingerprint,sourceSha,facts.map(fact=>fact.id),contracts?.map(contract=>contract.sha256),...(retrieval?.status==='SELECTED'?[retrieval.nodeId,retrieval.sha256]:[])]).slice(0,20),version:options.version,parser:options.parser,executionIdentity:options.executionIdentity,...(sourceSha?{source:{path,root:options.cwd,sha256:sourceSha,line,column:line===diagnostic.line&&path===diagnostic.path&&localized?.basis!=='cst_error'?diagnostic.column:undefined,expression,declaration,symbol:localized?.source?.symbol}}:{}),facts,contracts,invocation:invocationSummary,argumentCall:localized?.argumentCall,repairSource:retrieval,evidenceIds,unresolvedQuestion,
  ...(validation.id?{diagnostic:{message:diagnostic.message,cause:diagnostic.cause,receiptId:validation.id}}:{}),
  ...(runtimeProbe&&runtimeProbe.candidateExpression.length<=1000?{hypothesis:{status:'HYPOTHESIS',path,expression:runtimeProbe.candidateExpression,symbol:'fromList',receiptId:runtimeProbe.receiptId}}:{})};packet.unresolvedQuestion=unresolvedQuestion;
 // Preserve a compact compatibility view. Complete source, CST and docs remain retained.
 packet.context={...modelContext,items:modelContext.items.map(item=>item.kind==='interface'?{kind:item.kind,path:item.path,sha256:item.sha256,definitions:(item.definitions as any[])?.slice(0,1),source:item.source}:item.kind==='docs'?{...item,text:String(item.text??'').slice(0,900),examples:(item.examples as any[])?.slice(0,1).map(example=>({...example,text:String(example.text??'').slice(0,600)}))}:item).slice(0,3)};
 packet.nextCheck=options.parser==='v1'&&validation.mode==='lint'?'preview':validation.mode??'preview';
 const missingOutput=/Missing workflow output parameter:\s*([A-Za-z_]\w*)/i.exec(diagnostic.message+' '+(diagnostic.cause??''))?.[1];
 const rejectedAlias=/Unknown execution scope\s+['"]([A-Za-z_]\w*):['"]/i.exec(diagnosticText)?.[1];
 const aliasExpression=rejectedAlias&&options.parser==='v1'&&verifiedNativeLine&&new RegExp(`^\\s*${rejectedAlias}\\s*:\\s*([A-Za-z_]\\w*)\\s*$`).exec(verifiedNativeLine);
 const priorScope=diagnostic.line!==undefined?nativeText?.split('\n').slice(0,diagnostic.line-1).reverse().find(text=>/^\s*(?:take|main|emit|publish|onComplete|onError)\s*:/.test(text)):undefined;
 const aliasAction=aliasExpression&&priorScope?.trim()==='emit:'?`At ${nativePath}:${diagnostic.line}, write ${rejectedAlias} = ${aliasExpression[1]} under emit:. Keep the channel binding and all other emit declarations unchanged.`:undefined;
 const joinSite=strictJoin.test(diagnostic.message)&&localized?.invocation?.callee==='join'&&localized.source&&
  (!validation.entrySourceSha256||nativeSha===validation.entrySourceSha256)?localized.source:undefined;
 const keys=diagnostic.cause?.startsWith('Native reported keys: ')?diagnostic.cause.slice('Native reported keys: '.length).split(', '):[];
 const keyGroups=new Map<string,string[]>();
 if(joinSite&&keys.length&&!await datasetIdentityAuthorityIssue()){
  for(const key of keys){
   const dataset=datasetIdentity(key,true);
   if(dataset!==key)keyGroups.set(dataset,[...(keyGroups.get(dataset)??[]),key]);
  }
 }
 const example=[...keyGroups].find(([,members])=>new Set(members).size>1);
 const joinAction=joinSite?`At ${joinSite.path}:${joinSite.line}, ${example?`the reported keys ${example[1].slice(0,2).join(' and ')} represent dataset ${example[0]} under the verified IZS dataset adapter. If the request joins by dataset ID, derive that same key on both input rows before joining and keep the original method files as payload.`:
  /\bduplicate\b/i.test(diagnostic.message)?'Check why the intended join field repeats and preserve strict duplicate detection.':'Compare the actual key field on both inputs at this join. Keep each side’s payload with its owning record.'} Preserve the requested strict flags.`:undefined;
 const structure=packet.fullEvidence.find(item=>item.kind==='failure_structure'&&item.path===path&&!item.reference&&item.sha256===sourceSha)?.result as {status?:string}|undefined;
 const checkedSource=source&&(!validation.entrySourceSha256||path!==validation.entry||validation.entrySourceSha256===sourceSha)?source:undefined;
 const multiMapAction=checkedSource&&multiMapDeliveryAction(diagnostic,checkedSource,structure,path,localized?.source?.symbol,localized?.source?.line);
 const sourceLine=localized?.invocation?.call?.line??localized?.source?.line??diagnostic.line;
 const currentEntry=path===validation.entry&&!!validation.entrySourceSha256&&validation.entrySourceSha256===sourceSha;
 const channelAction=checkedSource&&sourceLine&&(!emptyIndexFailure.test(diagnostic.message)||currentEntry)?
  channelContractAction(diagnostic,checkedSource,structure,path,sourceLine):undefined;
 const indexedFanoutAction=currentEntry&&checkedSource?
  indexedChannelFanoutAction(diagnostic,checkedSource,structure,path,validation.entrySourceSha256!):undefined;
 const nativeTree=packet.fullEvidence.find(item=>item.kind==='failure_structure'&&item.path===nativePath&&!item.reference&&item.sha256===nativeSha)?.result as
  {status?:string;sourceSha256?:string;definitions?:Array<{startLine:number;endLine:number}>}|undefined;
 const matchingClosure=validation.parser==='v1'&&validation.entrySourceSha256&&nativePath===validation.entry&&nativeText!==undefined?
  matchingClosureAction(diagnostic,nativeText,nativeTree,nativePath,validation.entrySourceSha256,options.request):undefined;
 const transposeTuple=validation.entrySourceSha256&&currentEntry&&checkedSource?
  transposeTupleAction(diagnostic,checkedSource,structure,path,validation.entrySourceSha256,options.request):undefined;
 const componentReceiver=nativePathInProject&&nativePath===validation.entry&&validation.entrySourceSha256&&nativeText!==undefined?
  processInputReceiverAction(diagnostic,nativeText,nativeTree,nativePath,validation.entrySourceSha256):undefined;
 const mixReceiver=validation.entrySourceSha256&&nativePath===validation.entry&&nativeText!==undefined?
  multiChannelMixReceiver(diagnostic,nativeText,nativeTree,nativePath,validation.entrySourceSha256):undefined;
 const takeAction=nativePathInProject&&nativePath===validation.entry&&validation.entrySourceSha256&&nativeText!==undefined?
  workflowTakeAction(diagnostic,nativeText,nativeTree,nativePath,validation.entrySourceSha256):undefined;
 const absentTable=missingSampleSheet.exec(diagnostic.message)?.[1]?.trim();
 let tablePathAction:string|undefined;
 if(currentEntry&&checkedSource&&options.cwd&&absentTable&&
    /^(?:[\w-]+\/)*[\w.-]+\.(?:csv|tsv)$/i.test(absentTable)&&
    await readText(options.cwd,absentTable,2_000_000).then(()=>true,()=>false)){
  const bindings=Object.entries(options.parameters??{}).filter(([,value])=>value===absentTable);
  if(bindings.length===1){
   const [key]=bindings[0];
   tablePathAction=`The supplied params.${key} file is present in the project as ${absentTable}. Resolve it at the unnamed entry with Nextflow file(params.${key}, checkIfExists: true) and pass that Path to the workflow. Do not check the relative string with java.io.File against the JVM working directory or wrap an existing channel in fromPath. Keep the requested delimiter, header and join.`;
  }
 }
 const legacySignature=currentEntry&&checkedSource&&validation.parser==='v1'?
  legacyWorkflowSignatureAction(diagnostic,checkedSource,path,validation.entrySourceSha256!):undefined;
 const closureFanout=currentEntry&&checkedSource&&validation.parser==='v1'?
  legacyClosureFanoutAction(diagnostic,checkedSource,structure,path,validation.entrySourceSha256!):undefined;
 const brokenPairs=checkedSource&&validation.entry===path&&validation.entrySourceSha256?
  flattenedRowAction(diagnostic,checkedSource,structure,path,validation.entrySourceSha256):undefined;
 const collectSkip=currentEntry&&checkedSource?
  collectFileSkipAction(diagnostic,checkedSource,structure,path,validation.entrySourceSha256!):undefined;
 const emptyEmitAction=validation.parser==='v1'&&nativePathInProject&&nativePath===validation.entry&&validation.entrySourceSha256&&nativeText!==undefined?
  emptyWorkflowEmitAction(diagnostic,nativeText,nativeTree,nativePath,validation.entrySourceSha256):undefined;
 const commandEmitAction=validation.parser==='v1'&&nativePath===validation.entry&&validation.entrySourceSha256&&nativeText!==undefined?
  commandStyleWorkflowEmitAction(diagnostic,nativeText,nativeTree,nativePath,validation.entrySourceSha256):undefined;
 const emitChannelAction=validation.parser==='v1'&&nativePathInProject&&nativePath===validation.entry&&validation.entrySourceSha256&&nativeText!==undefined?
  workflowEmitChannelAction(diagnostic,nativeText,nativeTree,nativePath,validation.entrySourceSha256):undefined;
 const outputScopeAction=nativePathInProject&&nativePath===validation.entry&&validation.entrySourceSha256&&nativeText!==undefined?
  workflowOutputScopeAction(diagnostic,nativeText,nativeTree,nativePath,validation.entrySourceSha256):undefined;
 const beforeInvocation=validation.entrySourceSha256&&nativePath===validation.entry&&nativeText!==undefined?
  outputBeforeInvocation(diagnostic,nativeText,nativeTree,nativePath,validation.entrySourceSha256):undefined;
 const noOutputAction=validation.entrySourceSha256&&nativePath===validation.entry&&nativeText!==undefined?
  workflowWithoutOutputAction(diagnostic,nativeText,nativeTree,nativePath,validation.entrySourceSha256):undefined;
 const returnedPortAction=validation.entrySourceSha256&&nativePath===validation.entry&&nativeText!==undefined?
  returnedChannelPortAction(diagnostic,nativeText,nativeTree,nativePath,validation.entrySourceSha256):undefined;
 const failureGraph=localized?.fullEvidence.find(item=>item.kind==='failure_origin_graph')?.result as GraphResult|undefined;
 const channelOutAction=verifiedNativeLine!==undefined&&nativePath===validation.entry&&nativePath&&diagnostic.line&&nativeSha===validation.entrySourceSha256&&nativeSha&&failureGraph?.extraction?
  missingChannelOutAction(diagnosticText,{path:nativePath,line:diagnostic.line,sha256:nativeSha},nativeTree,failureGraph.extraction):undefined;
 const rowSortAction=validation.parser==='v1'&&nativePathInProject&&nativePath===validation.entry&&validation.entrySourceSha256&&nativeText!==undefined?
  collectRowSortAction(diagnostic,nativeText,nativeTree,nativePath,validation.entrySourceSha256,options.request):undefined;
 const projectionSortAction=validation.entrySourceSha256&&nativePath===validation.entry&&nativeText!==undefined?
  processPortSortAction(diagnostic,nativeText,nativeTree,nativePath,validation.entrySourceSha256,localized?.source):undefined;
 const decoratedSort=validation.parser==='v1'&&validation.entrySourceSha256&&nativePath===validation.entry&&nativeText!==undefined?
  decoratedChannelSortAction(diagnostic,nativeText,nativeTree,nativePath,validation.entrySourceSha256):undefined;
 const pathIteration=options.cwd&&validation.entrySourceSha256&&nativePath===validation.entry&&nativeText!==undefined?
  pathSegmentIterationAction(diagnostic,nativeText,nativeTree,nativePath,validation.entrySourceSha256,options.cwd):undefined;
 const publishDirective=currentEntry&&checkedSource&&validation.parser==='v1'?
  workflowPublishDirectiveAction(diagnostic,checkedSource,structure,path,validation.entrySourceSha256!,localized?.source):undefined;
 const inputSortAction=validation.entrySourceSha256&&nativePath===validation.entry&&nativeText!==undefined?
  workflowInputSortAction(diagnostic,nativeText,nativeTree,nativePath,validation.entrySourceSha256):undefined;
 const sortedFactoryAction=validation.entrySourceSha256&&path===validation.entry&&checkedSource?
  sortedListFactoryAction({...diagnostic,path:nativePath??diagnostic.path},checkedSource,structure,path,validation.entrySourceSha256):undefined;
 const parsedSortAction=validation.entrySourceSha256&&nativePath===validation.entry&&nativeText!==undefined?
  parsedRecordSortAction({...diagnostic,path:nativePath},nativeText,nativeTree,nativePath,validation.entrySourceSha256):undefined;
 const tsvFactoryAction=validation.entrySourceSha256&&nativePath===validation.entry&&nativeText!==undefined?
  positionalTsvFactoryAction({...diagnostic,path:nativePath},nativeText,nativeTree,nativePath,validation.entrySourceSha256,options.request):undefined;
 const fastqOptionAction=validation.entrySourceSha256&&nativePath===validation.entry&&nativeText!==undefined?
  fastqChunkOptionAction(diagnostic,nativeText,nativeTree,nativePath,validation.entrySourceSha256,options.request):undefined;
 const batchPredicateAction=validation.entrySourceSha256&&nativePath===validation.entry&&nativeText!==undefined?
  collectedPredicateAction(diagnostic,nativeText,nativeTree,nativePath,validation.entrySourceSha256):undefined;
 const reduceAction=validation.entrySourceSha256&&nativePath===validation.entry&&nativeText!==undefined?
  collectedReduceAction(diagnostic,nativeText,nativeTree,nativePath,validation.entrySourceSha256):undefined;
 const configRecordAction=currentEntry&&checkedSource?
  configRecordClosureFinding(diagnostic,checkedSource,structure,path,validation.entrySourceSha256!,options.parameters):undefined;
 const pipeOperation=currentEntry&&checkedSource&&validation.parser==='v1'?
  nativePipeOperationAction(diagnostic,checkedSource,structure,path,validation.entrySourceSha256!,
   validation.findings?.find(finding=>finding.kind==='runtime'&&finding.status==='FAIL')?.observed,localized?.source):undefined;
 const valueFanout=currentEntry&&checkedSource&&validation.parser==='v1'?
  valueFanoutAction(diagnostic,checkedSource,structure,path,validation.entrySourceSha256!):undefined;
 const duplicateAction=validation.entrySourceSha256&&nativePath===validation.entry&&nativeText!==undefined?
  duplicateInvocationAction(diagnostic,nativeText,nativeTree,nativePath,validation.entrySourceSha256):undefined;
 const uniqueAction=validation.entrySourceSha256&&nativePath===validation.entry&&nativeText!==undefined?
  uniqueProjectionInputAction(diagnostic,nativeText,nativeTree,nativePath,validation.entrySourceSha256):undefined;
 const splitRecordAction=currentEntry&&checkedSource?
  splitInputRecordAction(diagnostic,checkedSource,structure,path,validation.entrySourceSha256!):undefined;
 const emptyGlobAction=validation.entrySourceSha256&&nativePath===validation.entry&&nativeText!==undefined?
  emptyGlobInputAction(diagnostic,nativeText,nativeTree,nativePath,validation.entrySourceSha256):undefined;
 const mapPathAction=validation.entrySourceSha256&&nativePath===validation.entry&&nativeText!==undefined?
  mapAtCollectedPathAction(diagnostic,nativeText,nativeTree,nativePath,validation.entrySourceSha256):undefined;
 const filePath=validation.entrySourceSha256&&nativePath===validation.entry&&nativeText!==undefined?
  fileAtProcessPath(diagnostic,nativeText,nativeTree,nativePath,validation.entrySourceSha256):undefined;
 const processEmitAction=nativePathInProject&&nativePath===validation.entry&&validation.entrySourceSha256&&nativeText!==undefined?
  processEmitOptionAction(diagnostic,nativeText,nativeTree,nativePath,validation.entrySourceSha256):undefined;
 const existingWrapper=options.cwd&&options.request&&nativePathInProject&&validation.entry===nativePath&&validation.entrySourceSha256?
  await reuseApprovedWrapperForMissingCall(options.cwd,nativePath,validation.entrySourceSha256,diagnostic,
   {id:'public',text:options.request,sha256:hash(options.request)},nativeTree).catch(()=>undefined):undefined;
 const helperImport=options.cwd&&validation.entrySourceSha256&&nativePathInProject&&nativePath===validation.entry&&nativeText!==undefined?
  await stagedHelperImportAction(options.cwd,nativePath,nativeText,nativeTree,diagnostic,validation.entrySourceSha256,options.request).catch(()=>undefined):undefined;
 const verifiedEntryLine=nativePath===validation.entry&&validation.entrySourceSha256&&nativeTree?.status==='ANALYSED'?verifiedNativeLine:undefined;
 const wrongDsl=verifiedEntryLine&&/^\s*nextflow\s*\.\s*enable\s*\.\s*dsl2\s*=\s*(?:true|false)\s*;?\s*(?:\/\/.*)?$/.test(verifiedEntryLine)&&
  /^(?:ERROR\s*(?:~|:)\s*)?No such variable:\s*dsl2$/i.test(diagnostic.message)&&
  !nativeTree?.definitions?.some(node=>node.startLine<=diagnostic.line!&&node.endLine>=diagnostic.line!);
 const invalidAssignment=verifiedEntryLine&&/^\s*null\s*=(?!=)\s*[^\s]/.test(verifiedEntryLine)&&/\bLHS of an assignment should be a variable or a field accessing expression\b/i.test(diagnosticText);
 const syntaxAction=wrongDsl?`At ${nativePath}:${diagnostic.line}, delete the invalid nextflow.enable.dsl2 assignment. The pinned runtime already uses DSL2. Keep the workflow and settings unchanged.`:
  invalidAssignment?`At ${nativePath}:${diagnostic.line}, null is the left side of the assignment and cannot receive a value. Remove the placeholder assignment if unused, or replace null with the intended variable if the value is needed. Recheck before changing other source.`:undefined;
 const rejectedColumn=transposeElement.exec(diagnostic.message)?.[1];
 const transposeCall=member?.callee==='transpose'&&member.receiverExpression?member.call:undefined;
 const transposeSite=rejectedColumn!==undefined&&transposeCall&&transposeCall.path===validation.entry&&
  nativePathInProject&&nativePath===validation.entry&&validation.entrySourceSha256&&transposeCall.sha256===validation.entrySourceSha256&&
  structure?.status==='ANALYSED'&&sourceSha===validation.entrySourceSha256?transposeCall:undefined;
 const transposeAction=transposeSite?`At ${transposeSite.path}:${transposeSite.line}, inspect the tuple entering .transpose. Nextflow rejected zero-based column ${rejectedColumn}. If that column is meant to expand, supply the intended collection there; if it is an identity field, keep it scalar and select only the intended list columns. Preserve ownership and the requested remainder behavior.`:undefined;
 const tupleInput=diagnostic.inputTuple;
 const tupleInputAction=tupleInput&&`Inspect the channel feeding ${tupleInput.process} and compare each emitted item with its declared input tuple. If the identifier and Path are emitted separately, emit one record containing both in the declared order. Keep the task script and unrelated inputs intact.`;
 const missingTask=diagnostic.missingTaskCommand;
 const approvedStub=missingTask&&validation.mode==='stub'&&!missingTask.outputEvaluation&&validation.entrySourceSha256&&
  options.cwd&&validation.entry&&await readText(options.cwd,validation.entry).then(hash,()=>undefined)===validation.entrySourceSha256&&
  typeof options.context.approvedTaskStub==='function'?
  await options.context.approvedTaskStub(missingTask.command,options.signal).catch(error=>{if(options.signal?.aborted)throw error;return undefined;}):undefined;
 if(approvedStub)packet.fullEvidence.push(...approvedStub.fullEvidence,{kind:'approved_task_stub',reference:true,path:approvedStub.component.path,
  sha256:approvedStub.component.sha256,result:{component:approvedStub.component,files:approvedStub.files,process:approvedStub.process}});
 const missingTaskAction=missingTask&&`Task ${missingTask.process} reported that ${missingTask.command} could not run. ${missingTask.outputEvaluation?
  'It was evaluating a declared output. Check the approved component and its stub-mode output expression before changing the workflow port. Do not write a replacement executable to simulate the approved tool.':
  approvedStub?`For this fixture run, stage ${approvedStub.component.path} with copy_reference if needed and use its ${approvedStub.component.workflow} interface. Its declared stub avoids this executable. ${missingTask.missingOutput?'The missing task output is a separate consequence. Keep its declaration until the task can run. ':'Preserve the existing input and output obligations. '}Functional execution still needs the actual program.`:
  missingTask.missingOutput?'Resolve its approved invocation in the pinned runtime before editing the output declaration. Keep the reported missing output as a separate consequence.':
  'Check whether this task uses the intended source-owned stub for a fixture check or needs the actual program in the functional runtime. Do not write a stand-in executable as proof of the requested computation.'}`;
 const componentOutput=nativePath&&nativePath===validation.entry&&nativeText!==undefined&&validation.entrySourceSha256&&
  nativeTree?.sourceSha256===validation.entrySourceSha256&&typeof options.context.resolveSymbol==='function'?
  await componentEmitAction(options.context,diagnostic,nativePath,nativeText,nativeTree,options.signal).catch(error=>{
   if(options.signal?.aborted)throw error;
  }):undefined;
 if(componentOutput)packet.fullEvidence.push(...componentOutput.fullEvidence);
 packet.nextAction=missingTaskAction??componentOutput?.nextAction??legacySignature??tablePathAction??commandEmitAction??closureFanout??collectSkip??brokenPairs??indexedFanoutAction??componentReceiver?.nextAction??existingWrapper?.nextAction??helperImport?.nextAction??matchingClosure?.nextAction??transposeTuple?.nextAction??localized?.sourceAction??takeAction??emptyEmitAction??emitChannelAction??outputScopeAction??beforeInvocation?.nextAction??noOutputAction??returnedPortAction??channelOutAction??processEmitAction??syntaxAction??aliasAction??joinAction??transposeAction??multiMapAction??mixReceiver?.nextAction??tsvFactoryAction??fastqOptionAction??channelAction??publishDirective?.nextAction??filenameAction??rowSortAction??projectionSortAction??inputSortAction??parsedSortAction??sortedFactoryAction??batchPredicateAction??reduceAction??configRecordAction?.nextAction??pipeOperation?.nextAction??valueFanout?.nextAction??duplicateAction??splitRecordAction??localizedSourceAction(localized,diagnostic)??uniqueAction??emptyGlobAction??mapPathAction??filePath?.nextAction??tupleInputAction??(packet.missingInclude?`Resolve ${packet.missingInclude.literal} in ${packet.missingInclude.importer}. Use workflow_context for the exact module or symbol and copy_reference to stage approved source if missing. If the correct source is already staged, edit the include to use its actual relative path.`:route.kind==='output_option'?`At ${nativePath}:${diagnostic.line}, use optional: ${route.option} on the process output declaration. Keep the existing emit name and verify the edited workflow.`:route.kind==='member_value'?`Inspect ${nativePath}:${diagnostic.line} and the value reaching .${route.symbol}. Check whether the expression receives a file, a string, a list, or another type before choosing the property or method. Preserve the surrounding record structure.`:runtimeProbe?`Inspect ${runtimeProbe.candidate.path}:${diagnostic.line} as a hypothesis. ${runtimeProbe.action}`:missingOutput
  ? `Inspect the called workflow's emit: clause for ${missingOutput} and its corresponding main: binding. If the named emit references an unbound variable, bind the intended channel before emit:. If the caller uses an incorrect name, select the actual emitted channel. Preserve required labels and records, then rerun ${packet.nextCheck}.`
  : line&&facts.length?'Use read if you need more of the affected declaration, then edit the expression using the cited source contract and recheck. For every edit, preserve exact scientist requests and verified behavior.'
  :'Use the diagnostic to narrow the unresolved question. Read the affected source or use workflow_context for the exact interface. Use a scoped Bash probe only when it can answer a specific question that the retained evidence leaves open. For every edit, preserve exact scientist requests.');
 const assignedSet=options.cwd&&nativePathInProject&&nativePath===validation.entry&&nativeText!==undefined&&validation.entrySourceSha256&&
  /Cannot invoke method [A-Za-z_]\w*\(\) on null object/.test(diagnostic.message)?
  assignedTerminalSetAction(diagnostic,nativeText,await inspectNextflowDelivery(options.cwd,nativePath).catch(()=>undefined),nativePath,validation.entrySourceSha256):undefined;
 if(taskStderr&&taskStderr.kind==='invalid_option')packet.nextAction=`${taskStderr.report} Correct that argument at the task command. Keep the existing workflow inputs, outputs, and channel bindings.`;
 else if(assignedSet)packet.nextAction=assignedSet.nextAction;
 else if(decoratedSort)packet.nextAction=decoratedSort.nextAction;
 else if(pathIteration)packet.nextAction=pathIteration.nextAction;
 const receiverAction=[componentOutput,existingWrapper,helperImport,componentReceiver,matchingClosure,transposeTuple,mixReceiver,beforeInvocation,filePath,assignedSet,decoratedSort,pathIteration,configRecordAction,pipeOperation,valueFanout,publishDirective].find(action=>action?.nextAction===packet.nextAction);
 if(receiverAction&&packet.repairFocus){
  packet.repairFocus.source={...receiverAction.source,root:options.cwd};
 }
 packet.unknowns=[...new Set(packet.unknowns)].slice(0,4);if(options.parser==='v1')packet.unknowns.push('Strict lint is not a required check for legacy v1; use preview only when current compilation is not already established.');
 return packet;
}
