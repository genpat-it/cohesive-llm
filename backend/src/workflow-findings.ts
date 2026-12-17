import {lstat,open,readFile,readdir,realpath,stat} from 'node:fs/promises';
import {constants} from 'node:fs';
import {createHash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {basename,dirname,matchesGlob,relative,resolve,sep} from 'node:path';
import type {WorkflowRequest} from './workflow-intent.ts';
import {completeFileRole,datasetRole,executionIdInDatasetBatch,explicitDatasetBranch,outputStructureContracts,publicFastqWindowSize,renamedPublicOutputs,scalarDatasetBatchContract,splitOutputFields,type OutputStructureContract,type OutputStructureReport,type Shape} from './output-structure.ts';
import {datasetIdentity,datasetIdentityAuthority,datasetIdentityAuthorityIssue} from './dataset-identity.ts';
import {checkDatasetIdManifest,manifestDeliveryIds,requestedDatasetManifest} from './dataset-manifest.ts';
import {flattenedTableProjection,intactKeyedTable,keyedTableBinding} from './keyed-table-delivery.ts';
import {checkCompleteFastqRecords,checkFastqFilePreview,pairedDeliveryRow,publicFastqFilePreview,qualityInventoryAlignment,qualityInventoryDiscrepancy,qualityInventoryReceiptKey,readOwnedFastqPairs,requestedQualityInventory,whitespaceFastqPayload} from './fastq-quality-inventory.ts';
import {checkPublicLiteral,publicLiterals} from './public-literals.ts';
import {inspectNextflow,inspectNextflowDelivery,inspectNextflowText} from './cst.ts';
import {openProjectFile,readText,safePath} from './files.ts';
import {config} from './config.ts';
import {firstEntryParameterPreview} from './first-entry-tool.ts';
import {requestedWorkflows} from './workflow-context.ts';
import type {NativeDiagnostic} from './repair-context.ts';
import {controlledObservationInputIdentity,inspectObservedWorkflows,nestedObservationForOutput,observationParametersSha256,relocatePublicParameters,type ControlledInputAudit,type ObserverFixturePin} from './observe.ts';
import {approvedDeclarationPaths} from './sources.ts';
import {observedModuleMatches,observedTaskOrigins,type ObservedExecution} from './observed-task-origin.ts';

import {pairedChunkDiscrepancy,readBatchRequirement,sortedReadBatchDiscrepancy} from './read-batch-delivery.ts';
import {readWorkflowTable} from './workflow-table.ts';
import {inspectNamedInterface} from './requested-workflow-interface.ts';
import type {RequestedWorkflowInterface} from './frozen-score.ts';

export interface WorkflowRepairFinding {
 code:'MISSING_REQUIRED_EMIT'|'REQUIRED_WORKFLOW_NAME_MISMATCH'|'UNBOUND_WORKFLOW_EMIT'|'REQUIRED_RECORDS_MISSING'|'REQUIRED_TASK_FILE_OMITTED'|'DUPLICATE_REQUIRED_KEY'|'EMITTED_PATH_MISSING'|'EMITTED_GZIP_HEADER_INVALID'|'CHANNEL_RELATION_UNVERIFIED'|'CARTESIAN_OUTPUT_USES_CROSS'|'EMPTY_PRODUCER_INPUT'|'WAITING_FOR_PROCESS_INPUT'|'UNIQUE_KEY_CLOSURE'|'MISSING_COMPONENT_IMPORT'|'INPUT_PARAMETER_UNAVAILABLE'|'INPUT_PARAMETER_WARNING'|'TASK_FILE_ARGUMENT_IS_METADATA'|'REQUIRED_LITERAL_MISMATCH'|'PARAMETER_DELIVERY_UNVERIFIED'|'DELIVERY_ROW_MISMATCH'|'DELIVERY_TALLY_MISMATCH'|'DELIVERY_IDENTITY_MISMATCH'|'POSITIONAL_RECEIPT_MISMATCH'|'RAW_IDENTIFIER_IN_PROCESSED_FIELD'|'WRONG_DELIVERY_PRODUCER'|'PROCESSED_INPUT_TO_RAW_WORKFLOW'|'ORDERED_SELECTION'|'PREDICATE_MISMATCH'|'SORTED_PREFIX_CHANNEL_FACTORY'|'PATH_LIST_USED_AS_COLLECT_TARGET'
 | 'PROCESS_INPUT_TUPLE_MISMATCH'|'INVALID_FASTQ_PAYLOAD'|'MODIFIED_APPROVED_COMPONENT';
 status:'FAIL'|'INVESTIGATE';
 output?:string;
 observedOutput?:string;
 workflow?:string;
 requirement?:OutputStructureContract['authority'];
 source?:{path:string;sha256:string;line:number;expression?:string};
 detail:string;
 nextAction:string;
 observed?:unknown;
 evidenceId?:string;
}

const emitted=(workflow:any)=>workflow.sections?.find((section:any)=>section.type==='emit_section')?.entries??[];
const location=(workflow:any,line:number,expression?:string)=>({path:workflow.sourcePath,sha256:workflow.sourceSha256,line,expression:expression?.slice(0,320)});
const namePattern=/^[A-Za-z_]\w*$/;
const portSpelling=(name:string)=>name.replaceAll('_','').toLowerCase();

/** This capture supplies the emitted object's type even when its value is not serializable. */
export async function deferredOperatorFinding(cwd:string,entry:string,observation:any,contracts:OutputStructureContract[]):Promise<WorkflowRepairFinding|undefined>{
 if(observation?.blockingIssue?.code!=='OBSERVATION_DEFERRED_OPERATOR'||observation.execution?.status!=='PASS'||!observation.candidateSourceSha256||
    observation.candidateSourceSha256!==await readText(cwd,entry).then(bytes=>createHash('sha256').update(bytes).digest('hex'),()=>undefined))return;
 for(const contract of contracts){
  const shape=contract.shape.kind;
  if(contract.conflict||!['map','dictionary','tuple','list','path','file','string','number','boolean'].includes(shape))continue;
  const records=observation.observations?.filter((item:any)=>item.output===contract.output);
  if(records?.length!==1)continue;
  const [record]=records;
  if(record.deferredOperator!==true||!record.deferredOperatorRows?.length)continue;
  const owners=observation.interfaces?.filter((item:any)=>item.name===record.workflow);
  if(owners?.length!==1)continue;
  const [owner]=owners;
  if(owner.sourceSha256!==await readText(cwd,owner.sourcePath).then(bytes=>createHash('sha256').update(bytes).digest('hex'),()=>undefined))continue;
  const port=emitted(owner).find((item:any)=>item.name===record.output);
  const bindings=owner.bindings?.filter((item:any)=>item.name===(port?.value??port?.name))??[];
  const binding=bindings.length===1?bindings[0]:undefined;
  const callback=/\.map\s*\{\s*([A-Za-z_]\w*)\s*->\s*([A-Za-z_]\w*)\s*\(\s*\1\s*,[^{}]+\)\s*\}\s*$/.exec(binding?.value??'');
  const merge=/^\s*merge\s*\(\s*([A-Za-z_]\w*)\s*,\s*([A-Za-z_]\w*)\s*\)\s*\{/.exec(binding?.value??'');
  const expectation=shape==='map'?'a record map':shape==='tuple'?'a complete tuple':`a ${shape} value`;
  return {code:'DELIVERY_ROW_MISMATCH',status:'FAIL',output:contract.output,workflow:record.workflow,requirement:contract.authority,
   source:location(owner,binding?.startLine??port?.startLine??owner.startLine,binding?.value??port?.value),
   detail:`${contract.output} emitted a deferred Nextflow operator object at row ${record.deferredOperatorRows[0]+1}, where the request requires ${expectation}.`,
   observed:{row:record.deferredOperatorRows[0],type:'nextflow.extension.OpCall'},
   nextAction:callback?`Replace the .map callback that returns ${callback[2]}(...) with .${callback[2]}(...) on the input channel. Pass the operator options there, and preserve the selected input stream.`:
    merge?`Change merge(${merge[1]}, ${merge[2]}) to ${merge[1]}.merge(${merge[2]}). Keep the two-argument closure and check that any upstream binding passed as a channel also uses a channel receiver.`:
    'Follow this port to the expression returning the operator handle and emit the actual record channel instead.'};
 }
}

/** Localize an observed command file argument whose value is a known input
 * metadata field. Do not infer this from a failed lookup alone. */
export function taskFileArgumentIsMetadata(diagnostic:NativeDiagnostic,source:string,entry:string,entrySha256:string,tree:any,parameters:Record<string,unknown>):WorkflowRepairFinding|undefined{
 if(tree?.status!=='ANALYSED'||tree.sourceSha256!==entrySha256||createHash('sha256').update(source).digest('hex')!==entrySha256||
    diagnostic.path!==entry||!Array.isArray(parameters.input))return;
 const process=/\bError executing process\s*>\s*['"](?:[\w]+:)*([A-Za-z_]\w*)\b/.exec(diagnostic.message)?.[1];
 const value=/\bFailed to open file:\s*['"]?([\w.-]{1,120})['"]?\s*$/.exec(diagnostic.cause??'')?.[1];
 if(!process||!value)return;
 const fields=['cmp','riscd'].filter(field=>parameters.input instanceof Array&&parameters.input.some(record=>record&&typeof record==='object'&&record[field]===value));
 if(fields.length!==1)return;
 const [field]=fields;
 const command=diagnostic.excerpt.split('Command executed:',2)[1]?.split('Command exit status:',1)[0];
 if(!command)return;
 const escaped=value.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
 const args=[...command.matchAll(new RegExp('(?:^|\\s)(-{1,2}[\\w-]+)\\s+["\']?'+escaped+'["\']?(?=\\s|$)','g'))];
 const owners=tree.definitions.filter((owner:any)=>owner.type==='process_definition'&&owner.name===process);
 if(args.length!==1||owners.length!==1)return;
 const [owner]=owners,arg=args[0][1];
 const input=owner.sections.find((section:any)=>section.type==='input_section');
 const script=owner.sections.find((section:any)=>section.type==='script_section');
 if(!input||!script)return;
 const bytes=Buffer.from(source);
 if(!new RegExp('\\bval\\(\\s*'+field+'\\s*\\)').test(bytes.subarray(input.startByte,input.endByte).toString()))return;
 const line=bytes.subarray(script.startByte,script.endByte).toString().split('\n').flatMap((text:string,index:number)=>{
  const expression=new RegExp('(?:^|\\s)'+arg+'\\s+["\']?\\$(?:\\{'+field+'\\}|'+field+')(?![\\w$])');
  return expression.test(text)?[{line:script.startLine+index,text:text.trim().slice(0,200)}]:[];
 });
 if(line.length!==1)return;
 return{code:'TASK_FILE_ARGUMENT_IS_METADATA',status:'FAIL',source:{path:entry,sha256:entrySha256,line:line[0].line,expression:line[0].text},
  detail:`${process} passed the input metadata ${field}=${value} to the file argument ${arg}. The task could not open it.`,
  observed:{parameter:'params.input',field,value,argument:arg},
  nextAction:`Supply the resolved staged file Path to ${arg} from the process input tuple. Keep ${field} for metadata and preserve the record owner.`};
}

/** Localize a casing discrepancy only for an explicitly named workflow and port. */
export function requiredWorkflowNameMismatch(analysis:any,entry:string,expected:string,contract:OutputStructureContract,requests:readonly WorkflowRequest[]):WorkflowRepairFinding|undefined{
 const {tree,entryNode}=analysis;
 if(tree.status!=='ANALYSED'||!entryNode||contract.conflict)return;
 const authority=[...requests].reverse().flatMap(request=>requestedWorkflows([request.text])
  .filter(item=>item.name===expected&&item.emit===contract.output).map(item=>{
   const start=request.text.indexOf(item.requestQuote);
   return {requestId:request.id,sha256:request.sha256,start,end:start+item.requestQuote.length,quote:item.requestQuote};
  }))[0];
 if(!authority||authority.start<0)return;
 const matchesName=(name:string|undefined)=>name?.toLowerCase()===expected.toLowerCase();
 const local=tree.definitions.filter((owner:any)=>matchesName(owner.name));
 if(local.length!==1||local[0].name===expected||local[0].type!=='workflow_definition'||
    tree.includes.some((include:any)=>include.items?.some((item:any)=>matchesName(item.alias??item.name))))return;
 const [owner]=local;
 if(emitted(owner).filter((port:any)=>port.name===contract.output).length!==1)return;
 const reached=new Set(),pending=[entryNode];
 while(pending.length){
  const caller=pending.pop();
  if(reached.has(caller)||caller.controlFlow?.unknown?.length||caller.controlFlow?.returns?.length)continue;
  reached.add(caller);
  for(const call of caller.controlFlow?.calls??[]){
   if(!call.unconditional||!tree.calls.some((item:any)=>item.startByte===call.startByte&&item.endByte===call.endByte&&!item.possibleLocalBinding))continue;
   const targets=tree.definitions.filter((other:any)=>other.type==='workflow_definition'&&other.name===call.function);
   if(targets.length===1)pending.push(targets[0]);
  }
 }
 if(!reached.has(owner))return;
 return {code:'REQUIRED_WORKFLOW_NAME_MISMATCH',status:'FAIL',output:contract.output,workflow:owner.name,
  requirement:authority,source:{path:entry,line:owner.startLine,sha256:tree.sourceSha256},
  detail:`The request names ${expected}. The reachable local workflow exposing ${contract.output} is declared as ${owner.name}.`,
  nextAction:`Rename the declaration and its references from ${owner.name} to ${expected}. Preserve the call arguments and the ${contract.output} port, then recheck its behavior.`};
}

/** Localize a confirmed missing factory argument to a direct parameter read. */
export function missingFactoryArgument(message:string){
 return /\bMissing (`?)(fromPath|fromFilePairs)\1 (?:parameters?|arguments?)\b/.exec(message)?.[2];
}

export const missingFilePattern=/^(?:ERROR\s*~\s*)?Missing file pattern argument\.?$/im;

/** Without a native location, qualify one real use of an absent parameter
 * as an investigation site while leaving the executed branch unresolved. */
export function locationlessFilePattern(entry:string,entrySha256:string,tree:any,parameters:Record<string,unknown>,log:string){
 if(tree.status!=='ANALYSED'||tree.sourceSha256!==entrySha256||tree.parameterWrites||!missingFilePattern.test(log))return;
 const warned=new Set(Array.from(log.matchAll(/^\s*WARN(?:ING)?:\s*Access to undefined parameter\s+[`'"]?([A-Za-z_]\w*)\b/gm),match=>match[1]));
 const candidates=(tree.calls??[]).flatMap((call:any)=>{
  if(!call.inWorkflow||call.hasError||call.possibleLocalBinding||!/^(?:fromPath|fromFilePairs)$/.test(call.callee?.name??'')||
     !/^(?:channel|Channel)$/.test(call.receiver?.text??''))return [];
  const key=/^params\.([A-Za-z_]\w*)$/.exec(call.positionalArguments?.[0]??'')?.[1];
  return key&&warned.has(key)&&!Object.hasOwn(parameters,key)?[{key,call}]:[];
 });
 if(candidates.length!==1)return;
 const [{key,call}]=candidates;
 return {code:'INPUT_PARAMETER_WARNING',status:'INVESTIGATE',source:{path:entry,line:call.startLine,sha256:entrySha256,expression:call.function+'(params.'+key+', …)'},
  detail:`The run reported a missing file pattern and read undefined params.${key}. The current source passes that parameter to ${call.function}.`,
  observed:{parameter:'params.'+key,factory:call.function,suppliedShapes:firstEntryParameterPreview(parameters)},
  nextAction:`At ${entry}:${call.startLine}, inspect the file pattern fed by params.${key}. If this branch should use the supplied files, bind the actual input path or verified loader, with the original pairing intact.`} satisfies WorkflowRepairFinding;
}

export function unavailableInputParameter(factory:string,entry:string,line:number,entrySha256:string,tree:any,parameters:Record<string,unknown>,reportedUndefined?:string):WorkflowRepairFinding|undefined{
 if(tree.status!=='ANALYSED'||tree.sourceSha256!==entrySha256)return;
 const calls=(tree.calls??[]).filter((call:any)=>call.inWorkflow&&!call.hasError&&!call.possibleLocalBinding&&
  call.callee?.name===factory&&/^(?:channel|Channel)$/.test(call.receiver?.text??'')&&call.startLine<=line&&call.endLine>=line);
 if(calls.length!==1)return;
 const [call]=calls;
 const argument=call.positionalArguments?.[0];
 if(typeof argument!=='string')return;
 const parameter=/^params\.([A-Za-z_]\w*)$/;
 const direct=parameter.exec(argument)?.[1];
 if(tree.parameterWrites&&(!direct||reportedUndefined!==direct))return;
 let keys=direct?[direct]:[];
 let bindingLine:number|undefined;
 let expression:string|undefined;
 if(!direct&&namePattern.test(argument)){
  const owners=(tree.definitions??[]).filter((owner:any)=>owner.type==='workflow_definition'&&!owner.hasError&&
   owner.startByte<=call.startByte&&owner.endByte>=call.endByte&&
   owner.controlFlow?.calls.some((site:any)=>site.startByte===call.startByte&&site.unconditional));
  if(owners.length!==1)return;
  const [owner]=owners;
  if(!owner.deliveryFlow||owner.bindings?.some((item:any)=>item.name===argument&&item.kind==='take'))return;
  const head=deliveryBindingBefore(owner.deliveryFlow,argument,call.startByte);
  if(!head||head.transforms!==0)return;
  const bound=head.text.trim();
  const alias=parameter.exec(bound)?.[1];
  const choice=/^params\.([A-Za-z_]\w*)\s*(?:\?:|\?\s*params\.\1\s*:)\s*params\.([A-Za-z_]\w*)$/.exec(bound);
  keys=alias?[alias]:choice?[...new Set(choice.slice(1))]:[];
  bindingLine=head.startLine;
  expression=`${argument} = ${bound}`;
 }
 if(!keys.length||keys.some(key=>Object.hasOwn(parameters,key)&&parameters[key]!==null))return;
 const preview=firstEntryParameterPreview(parameters);
 const unavailable=keys.map(key=>({parameter:'params.'+key,state:Object.hasOwn(parameters,key)?'null':'absent'}));
 const states=unavailable.map(({parameter,state})=>`${parameter} is ${state}`).join(' and ');
 return {code:'INPUT_PARAMETER_UNAVAILABLE',status:'FAIL',source:{path:entry,sha256:entrySha256,line:bindingLine??call.positionalArgumentSpans?.[0]?.startLine??call.startLine,
   expression:expression??call.function+'('+argument+')'},
  detail:`The native ${factory} call has no input. ${direct?'':`${argument} uses unavailable parameters. `}${states} in the supplied parameters.`,
  nextAction:'At this call, bind the required input from the supplied parameter shape. Pass an actual path or pattern for file discovery. If the supplied input is a list of records, construct the input channel from those records and preserve their file ownership.',
  observed:{...(direct?unavailable[0]:{argument,parameters:unavailable}),suppliedShapes:preview}};
}

async function matchesFixturePin(cwd:string,pin:ObserverFixturePin){
 const opened=await openProjectFile(cwd,'fixtures/'+pin.path).catch(()=>undefined);
 if(!opened)return false;
 try{
  return opened.info.size<=2_000_000&&createHash('sha256').update(await opened.handle.readFile()).digest('hex')===pin.sha256;
 }finally{await opened.handle.close();}
}

/** A literal default may miss the case's staged root even when Nextflow can
 * complete. Prove the alternate root against both pinned files. The factory
 * can be conditional, so this finding never claims the branch ran. */
export async function pinnedInputRootMismatch(cwd:string,entry:string,entrySha256:string,analysis:any,audit:ControlledInputAudit|undefined,
 pins:readonly ObserverFixturePin[],requirement:OutputStructureContract['authority']):Promise<WorkflowRepairFinding|undefined>{
 const tree=analysis?.tree,outer=analysis?.invoked;
 if(!audit||audit.status==='MISMATCH'||pins.length!==2||tree?.status!=='ANALYSED'||tree.sourceSha256!==entrySha256||
    outer?.length!==1||outer[0].hasError||outer[0].sourcePath!==entry||
    !analysis.entryNode?.controlFlow?.calls.some((site:any)=>site.function===outer[0].name&&site.unconditional))return;
 const source=await readText(cwd,entry).catch(()=>undefined);
 if(!source||createHash('sha256').update(source).digest('hex')!==entrySha256||
    await readText(audit.copiedRoot,entry).then(text=>createHash('sha256').update(text).digest('hex'),()=>undefined)!==entrySha256)return;
 // Use the positional argument span for a qualified built-in, including
 // legacy calls hidden in a guarded branch. Reparse only this candidate.
 const delivery=await inspectNextflowDelivery(cwd,entry);
 if(delivery.sourceSha256!==entrySha256)return;
 const factories=delivery.calls.filter((call:any)=>call.workflow===outer[0].name&&call.inWorkflow&&
  !call.hasError&&!call.possibleLocalBinding&&call.callee?.name==='fromFilePairs'&&/^(?:channel|Channel)$/.test(call.receiver?.text??'')&&
  call.positionalArguments?.length===1);
 if(factories.length!==1)return;
 const parameter=/^params\.([A-Za-z_]\w*)$/.exec(factories[0].positionalArguments[0]??'')?.[1];
 if(!parameter||Object.hasOwn(audit.parameters.original,parameter))return;
 const parsed=await inspectNextflowText(cwd,source,entry,false,{parameterSetting:parameter});
 const settings=parsed.parameterSettings??[];
 if(parsed.status!=='ANALYSED'||parsed.sourceSha256!==entrySha256||settings.length!==1||!settings[0].topLevel||settings[0].type!=='string')return;
 const [setting]=settings,bytes=Buffer.from(source);
 const expression=bytes.subarray(setting.startByte,setting.endByte).toString().trim();
 const pattern=/^params\.[A-Za-z_]\w*\s*=\s*(['"])([\w.-]+)\/([\w./*?{}.,-]+)\1$/.exec(expression);
 if(!pattern||pattern[3].split('/').some(part=>!part||part==='.'||part==='..')||['.','..'].includes(pattern[2]))return;
 const [,quote,missingRoot,suffix]=pattern;
 const absent=async(root:string)=>lstat(await safePath(root,missingRoot)).then(()=>false,error=>error.code==='ENOENT');
 if(!await absent(cwd)||!await absent(audit.copiedRoot))return;
 const parameters=Object.entries(audit.parameters.original).flatMap(([key,value])=>{
  if(typeof value!=='string'||!/^[A-Za-z_]\w*$/.test(key))return [];
  const root=relative(cwd,resolve(cwd,value));
  if(!root.startsWith('fixtures/')||!root.split('/').every(part=>/^[\w.-]+$/.test(part))||
     !pins.every(pin=>matchesGlob('fixtures/'+pin.path,root+'/'+suffix)))return [];
  return [{key,root}];
 });
 if(parameters.length!==1||!(await Promise.all(pins.flatMap(pin=>[cwd,audit.copiedRoot].map(root=>matchesFixturePin(root,pin))))).every(Boolean))return;
 const [{key,root}]=parameters;
 return {code:'INPUT_PARAMETER_WARNING',status:'INVESTIGATE',requirement,
  source:{path:entry,line:setting.startLine,sha256:entrySha256,expression:expression.slice(0,320)},
  detail:`The default for params.${parameter} looks under the missing ${missingRoot}/ directory. The same pattern finds both pinned files under params.${key} (${root}).`,
  observed:{parameter:'params.'+parameter,missingRoot,stagedRoot:root,suppliedParameter:'params.'+key},
  nextAction:`At ${entry}:${setting.startLine}, use the supplied params.${key} as the root of this pattern. Preserve the pair pattern and recheck which records reach the workflow.`};
}

export const singleInputParameterError=/^\s*(?:(?:ERROR\s*~|Caused by:)\s*)?missing required params \(cmp,riscd\)\s*$/im;
export const nullClosureInputError=/\bInvalid method invocation [`'"]?call[`'"]? with arguments:\s*null on _closure\d+ type\b/;

const izsInputLoader='izs/functions/parameters.nf';
const izsInputLoaderSha256='c6ededf988be19d10b04182c3dc1491059f3db181d5c16dcd2773788ecc2c841';
const structuredIzsInputs=(input:unknown):input is Array<{cmp:string;riscd:string}>=>
 Array.isArray(input)&&input.length>0&&input.every(item=>typeof item?.cmp==='string'&&typeof item?.riscd==='string');

/** A literal project JSON file can prove that a channel reads a missing key,
 * without claiming it was the only possible cause of a native closure error. */
export async function missingJsonInputField(cwd:string,entry:string,entrySha256:string,tree:any,parameters:Record<string,unknown>){
 if(tree.status!=='ANALYSED'||tree.sourceSha256!==entrySha256||tree.parameterWrites||!Array.isArray(parameters.input)||!parameters.input.length)return;
 const entries=tree.definitions.filter((owner:any)=>owner.type==='workflow_definition'&&!owner.name&&!owner.hasError&&
  !owner.controlFlow?.unknown?.length&&!owner.controlFlow?.returns?.length);
 if(entries.length!==1)return;
 const bindings=entries[0].deliveryFlow?.bindings??[];
 const text=await readText(cwd,entry).catch(()=>undefined);
 if(text===undefined||createHash('sha256').update(text).digest('hex')!==entrySha256)return;
 const bytes=Buffer.from(text),expression=(span:any)=>bytes.subarray(span.startByte,span.endByte).toString().trim();
 const uniqueBefore=(name:string,span:any)=>{
  const matches=bindings.filter((item:any)=>item.name===name);
  if(matches.length===1&&matches[0].endByte<=span.startByte)return matches[0];
 };
 const calls=(tree.calls??[]).filter((call:any)=>call.inWorkflow&&call.workflow===null&&!call.hasError&&!call.possibleLocalBinding&&
  /^(?:Channel|channel)$/.test(call.receiver?.text??'')&&/^(?:from|fromList|of)$/.test(call.callee?.name??''));
 const findings=[];
 for(const call of calls){
  const arg=/^\(\s*([A-Za-z_]\w*)\.([A-Za-z_]\w*)\s*\)$/.exec(bytes.subarray(call.callee.endByte,call.endByte).toString());
  if(!arg)continue;
  const [ ,parsedName,field]=arg,parsed=uniqueBefore(parsedName,call);
  if(!parsed)continue;
  const parser=new RegExp(`^(?:def\\s+)?${parsedName}\\s*=\\s*new (?:groovy\\.json\\.)?JsonSlurper\\(\\)\\.parseText\\(\\s*([A-Za-z_]\\w*)\\.text\\s*\\)$`).exec(expression(parsed));
  const file=parser&&uniqueBefore(parser[1],parsed);
  if(!file)continue;
  const literal=/=\s*file\(\s*(?:params\.([A-Za-z_]\w*)\s*\?:\s*)?(['"])([A-Za-z_][\w.-]*\.json)\2\s*\)$/.exec(expression(file));
  if(!literal||literal[1]&&parameters[literal[1]]!=null||literal[3]!=='public-inputs.json')continue;
  const packet=await readText(cwd,literal[3],64_000).then(JSON.parse).catch(()=>undefined);
  if(!packet||typeof packet!=='object'||Array.isArray(packet)||Object.hasOwn(packet,field))continue;
  const keys=Object.keys(packet).sort().slice(0,12);
  findings.push({code:'INPUT_PARAMETER_UNAVAILABLE',status:'FAIL',
   source:{path:entry,line:call.startLine,sha256:entrySha256,expression:expression(call)},
   detail:`${parsedName}.${field} is absent from ${literal[3]}, but this channel factory uses it. The effective parameters contain an input list with ${parameters.input.length} entries.`,
   observed:{file:literal[3],missingField:field,keys,suppliedShapes:firstEntryParameterPreview(parameters)},
   nextAction:`At ${entry}:${call.startLine}, build the channel from the supplied params.input records using the verified input interface. Preserve the full identity and file fields. The public JSON is a description packet and does not provide ${field}.`} satisfies WorkflowRepairFinding);
 }
 return findings.length===1?findings[0]:undefined;
}

/** Point to a staged input loader only for an unambiguous original-read input. */
export async function groundedInputParameter(cwd:string,entry:string,line:number,entrySha256:string,tree:any,
 parameters:Record<string,unknown>,factory:string,requests:readonly WorkflowRequest[],pins:readonly ObserverFixturePin[]=[],reportedUndefined?:string){
 const finding=unavailableInputParameter(factory,entry,line,entrySha256,tree,parameters,reportedUndefined);
 if(finding&&factory==='fromPath'&&pins.length===1){
  const [pin]=pins,target=resolve(cwd,'fixtures',pin.path);
  const keys=Object.entries(parameters).filter(([key,value])=>/^[A-Za-z_]\w*$/.test(key)&&typeof value==='string'&&resolve(cwd,value)===target);
  if(keys.length===1&&await matchesFixturePin(cwd,pin)){
   const [[key]]=keys,parameter='params.'+key;
   return {...finding,detail:finding.detail+` The sole pinned input file is supplied by ${parameter}.`,
    nextAction:`At ${entry}:${finding.source?.line??line}, use ${parameter} for the supplied file. Keep its identifier and the receiving tuple shape required by the component.`,
    observed:{...(finding.observed as object),suppliedFileParameter:parameter,pinnedFile:pin.path}};
  }
 }
 if(finding&&pins.length===2&&requests.some(request=>/\bpaired(?:-end|\s+Illumina)\b/i.test(request.text))){
  const [first,second]=[...pins].sort((a,b)=>a.path.localeCompare(b.path));
  const mate=/^(.*[_\-.][Rr])1(\.(?:fq|fastq)(?:\.gz)?)$/.exec(first.path);
  if(mate&&second.path===mate[1]+'2'+mate[2]){
   const files=pins.map(pin=>resolve(cwd,'fixtures',pin.path));
   const keys=Object.entries(parameters).filter(([key,value])=>{
    if(!/^[A-Za-z_]\w*$/.test(key)||typeof value!=='string'||!value.trim())return false;
    const root=resolve(cwd,value);
    return root.startsWith(resolve(cwd)+sep)&&files.every(file=>file.startsWith(root+sep));
   });
   if(keys.length===1&&(await Promise.all(pins.map(pin=>matchesFixturePin(cwd,pin)))).every(Boolean)){
    const [[key]]=keys,parameter='params.'+key;
    return {...finding,detail:finding.detail+` The verified pair is supplied under ${parameter}.`,
     nextAction:`At ${entry}:${finding.source?.line??line}, use the supplied ${parameter} directory to load paired records. Keep both mate paths under the same identifier and pass the declared shape to the component.`,
     observed:{...(finding.observed as object),suppliedDirectoryParameter:parameter,pinnedMates:pins.map(pin=>basename(pin.path))}};
   }
  }
 }
 const input=parameters.input,producer=finding&&requestedComponentPort(requests);
 if(!finding||!producer||producer.library.toLowerCase()!=='izs'||!structuredIzsInputs(input)||typeof parameters.inputdir!=='string')return finding;
 const rule=requestedWorkflows(requests.map(request=>request.text)).find(owner=>owner.name===producer.workflow&&
  /^raw_reads\b/.test(owner.takes??''));
 const entries=(tree.definitions??[]).filter((owner:any)=>owner.type==='workflow_definition'&&!owner.name&&!owner.hasError&&
  owner.startLine<=line&&owner.endLine>=line);
 const calls=entries[0]?.controlFlow?.calls?.filter((item:any)=>item.unconditional&&item.function===rule?.name&&
  item.startLine>line)??[];
 const source=await readText(cwd,entry).catch(()=>undefined);
 const bytes=Buffer.from(source??'');
 const binding=entries[0]?.deliveryFlow?.bindings?.filter((item:any)=>item.startLine<=line&&item.endLine>=line&&
  namePattern.test(item.name)&&new RegExp(`\\b${factory}\\s*\\(`).test(bytes.subarray(item.startByte,item.endByte).toString()))??[];
 if(!rule||entries.length!==1||calls.length!==1||binding.length!==1||!source||
    createHash('sha256').update(source).digest('hex')!==entrySha256||
    !new RegExp('^'+rule.name+'\\s*\\(\\s*'+binding[0].name+'\\b').test(bytes.subarray(calls[0].startByte,calls[0].endByte).toString()))return finding;
 const loader=await readText(cwd,izsInputLoader).catch(()=>undefined);
 if(!loader||createHash('sha256').update(loader).digest('hex')!==izsInputLoaderSha256)return finding;
 const target=relative(dirname(entry),izsInputLoader);
 const include=target.startsWith('.')?target:'./'+target;
 const imported=(tree.includes??[]).flatMap((item:any)=>item.items.map((binding:any)=>({...binding,module:item.module})));
 const supplied=imported.filter((item:any)=>item.name==='getInput'&&[include,include.slice(0,-3)].includes(item.module));
 if(supplied.length>1)return finding;
 const alias=supplied[0]?.alias??'getInput';
 if((tree.definitions??[]).some((item:any)=>item.name===alias)||
    imported.some((item:any)=>(item.alias??item.name)===alias&&!supplied.includes(item))||
    (entries[0].bindings??[]).some((item:any)=>item.name===alias))return finding;
 return {...finding,detail:finding.detail+' The supplied params.input contains '+input.length+' input records, and the staged IZS helper can build the raw-read tuples from them.',
  nextAction:`At ${entry}:${binding[0].startLine}, replace the ${binding[0].name} factory chain with ${binding[0].name} = ${alias}(). ${supplied.length?'Reuse the existing import.':`Import getInput from '${include}'.`} Keep the other workflow arguments and their positions.`};
}

/** Localize a one-mate glob only after a completed, source-matched capture
 * shows a required nonempty delivery received no rows and ran no tasks. */
export async function pairedFixtureMaskFinding(cwd:string,entry:string,observation:ObservedExecution&{
 inputAudit?:ControlledInputAudit;probeParametersSha256?:string;observations?:Array<{output:string;workflow?:string;values:unknown[];truncated?:boolean;count?:number}>},
 contracts:readonly OutputStructureContract[],pins:readonly ObserverFixturePin[]):Promise<WorkflowRepairFinding|undefined>{
 if(!pins.length||pins.length>64||observation.execution?.entry!==entry||!observation.candidateSourceSha256||
    !observation.inputAudit||observation.inputAudit.status==='MISMATCH')return;
 const empty=contracts.filter(contract=>{
  if(contract.conflict||contract.emptyAllowed||!contract.minRecords||!contract.requiredName)return false;
  const rows=observation.observations?.filter(row=>row.output===contract.output)??[];
  return rows.length===1&&rows[0].truncated!==true&&Array.isArray(rows[0].values)&&rows[0].values.length===0&&(rows[0].count??0)===0;
 });
 if(empty.length!==1)return;
 const {original,relocated,originalSha256,relocatedSha256}=observation.inputAudit.parameters;
 const origins=await observedTaskOrigins(cwd,observation).catch(()=>undefined);
 if(!origins||origins.traceRows!==0||
    observationParametersSha256(original)!==originalSha256||observationParametersSha256(relocated)!==relocatedSha256||
    observationParametersSha256(relocatePublicParameters(original,observation.inputAudit.sourceRoot,observation.inputAudit.copiedRoot))!==relocatedSha256)return;
 const effective=await readText(origins.copy,'probe-params.json',64_000).then(JSON.parse).catch(()=>undefined);
 if(!effective||observationParametersSha256(effective)!==observation.probeParametersSha256)return;
 const tree=await inspectNextflowDelivery(cwd,entry),source=await readText(cwd,entry),bytes=Buffer.from(source);
 if(tree.status!=='ANALYSED'||tree.parameterWrites||tree.sourceSha256!==observation.candidateSourceSha256||
    createHash('sha256').update(bytes).digest('hex')!==tree.sourceSha256)return;
 const definitions=tree.definitions.filter((owner:any)=>owner.type==='workflow_definition'&&!owner.hasError);
 const entries=definitions.filter((owner:any)=>!owner.name);
 if(entries.length!==1||entries[0].controlFlow?.unknown?.length)return;
 const [contract]=empty;
 const workflow=observation.observations?.find(row=>row.output===contract.output)?.workflow;
 const unconditional=(owner:any,call:any)=>owner.controlFlow?.calls.some((site:any)=>
  site.unconditional&&site.startByte===call.startByte&&site.endByte===call.endByte);
 const owners=[entries[0]];
 if(workflow){
  const named=definitions.filter((owner:any)=>owner.name===workflow);
  const caller=tree.calls.filter((call:any)=>call.inWorkflow&&call.workflow===null&&!call.hasError&&!call.possibleLocalBinding&&
   !call.receiver&&call.callee?.name===workflow&&unconditional(entries[0],call));
  const emits=named[0]?.sections?.filter((section:any)=>section.type==='emit_section')
   .flatMap((section:any)=>section.entries?.filter((port:any)=>port.name===contract.output)??[]);
  if(named.length!==1||caller.length!==1||emits?.length!==1||named[0].controlFlow?.unknown?.length)return;
  owners.push(named[0]);
 }
 const factories=tree.calls.filter((call:any)=>call.inWorkflow&&!call.hasError&&!call.possibleLocalBinding&&
  /^(?:channel|Channel)$/.test(call.receiver?.text??'')&&call.callee?.name==='fromFilePairs'&&
  owners.some(owner=>(owner.name??null)===call.workflow&&unconditional(owner,call)));
 if(factories.length!==1)return;
 const [call]=factories,arg=call.positionalArgumentSpans?.[0];
 if(!arg||call.positionalArgumentSpans.length!==1)return;
 const pattern=bytes.subarray(arg.startByte,arg.endByte).toString();
 const fixed=/^"\$\{params\.([A-Za-z_]\w*)\}\/((?:(?:\*{1,2}|[A-Za-z0-9_.-]+|\$\{params\.[A-Za-z_]\w*\})\/)*)\*([_\-.][Rr])([12])(\.(?:fq|fastq)(?:\.gz)?)"$/.exec(pattern);
 const options=bytes.subarray(arg.endByte,call.endByte).toString();
 if(!fixed||!/^\s*(?:,\s*(?:size:\s*2|checkIfExists:\s*(?:true|false|params\.[A-Za-z_]\w*))\s*){0,2}\)$/.test(options))return;
 const [,key,directories,suffix,mate,extension]=fixed,other=mate==='1'?'2':'1';
 if(typeof original[key]!=='string'||typeof effective[key]!=='string'||effective[key]!==relocated[key])return;
 const parent=relative(cwd,resolve(cwd,original[key]));
 if(!parent||parent.startsWith('..')||/[?*\[\]{}\\]/.test(parent)||relative(origins.copy,resolve(origins.copy,effective[key]))!==parent)return;
 const glob=[parent];
 for(const directory of directories.split('/').filter(Boolean)){
  if(directory==='.'||directory==='..')return;
  const parameter=/^\$\{params\.([A-Za-z_]\w*)\}$/.exec(directory)?.[1];
  if(!parameter){glob.push(directory);continue;}
  const value=original[parameter];
  if(typeof value!=='string'||value==='.'||value==='..'||!/^[A-Za-z0-9_.-]+$/.test(value)||
     effective[parameter]!==value||relocated[parameter]!==value)return;
  glob.push(value);
 }
 const byPath=new Map(pins.map(pin=>['fixtures/'+pin.path,pin]));
 const pin=Array.from(byPath.keys()).find(path=>matchesGlob(path,glob.join('/')+'/*'+suffix+mate+extension)&&
  byPath.has(path.slice(0,-extension.length-1)+other+extension));
 if(!pin)return;
 const companion=pin.slice(0,-extension.length-1)+other+extension;
 if(!(await Promise.all([pin,companion].flatMap(path=>[cwd,origins.copy].map(root=>matchesFixturePin(root,byPath.get(path)!))))).every(Boolean))return;
 return {code:'EMPTY_PRODUCER_INPUT',status:'FAIL',output:contract.output,requirement:contract.authority,
  source:{path:entry,line:arg.startLine,sha256:tree.sourceSha256,expression:pattern},
  detail:`${contract.output} captured zero rows and the same run submitted no tasks. This file mask selects only mate ${mate}; both mates are present in the pinned inputs.`,
  observed:{outputRecords:0,submittedTasks:0,selectedMate:basename(pin),unmatchedMate:basename(companion)},
  nextAction:`At ${entry}:${arg.startLine}, use a two-mate pattern such as ${pattern.slice(0,-extension.length-2)}{1,2}${extension}" or a verified paired-input loader. Keep both files together in each input record.`};
}

/** Match the pinned IZS scalar loader's actual guard and the supplied list. */
export async function listPassedToSingleInput(cwd:string,entry:string,entrySha256:string,tree:any,parameters:Record<string,unknown>):Promise<WorkflowRepairFinding|undefined>{
 if(tree.status!=='ANALYSED'||tree.sourceSha256!==entrySha256||tree.parameterWrites||
    Object.hasOwn(parameters,'cmp')&&Object.hasOwn(parameters,'riscd'))return;
 const input=parameters.input;
 if(!structuredIzsInputs(input))return;
 const imports=(tree.includes??[]).flatMap((include:any)=>(include.items??[]).filter((item:any)=>item.name==='getSingleInput')
  .map((item:any)=>({module:include.module,name:item.alias??item.name})));
 if(imports.length!==1||!imports[0].module?.startsWith('.'))return;
 const [imported]=imports;
 const module=relative(cwd,resolve(cwd,dirname(entry),imported.module));
 const path=module.endsWith('.nf')?module:module+'.nf';
 const helper=await readText(cwd,path).catch(()=>undefined);
 if(!helper||createHash('sha256').update(helper).digest('hex')!==izsInputLoaderSha256)return;
 const calls=(tree.calls??[]).filter((call:any)=>call.inWorkflow&&!call.hasError&&!call.receiver&&!call.possibleLocalBinding&&
  call.callee?.name===imported.name);
 if(calls.length!==1)return;
 const [call]=calls;
 return {code:'INPUT_PARAMETER_UNAVAILABLE',status:'FAIL',source:{path:entry,sha256:entrySha256,line:call.startLine,expression:imported.name+'()'},
  detail:`${imported.name} requires scalar params.cmp and params.riscd. The effective parameters instead supply ${input.length} input records under params.input. The pinned ${path} declares getInput() for this list.`,
  nextAction:'Import getInput and build the source channel once in the entry. Pass it to the reusable workflow and share the original path-bearing records between the requested component and the input delivery.',
  observed:{inputCount:input.length,parameter:'params.input'}};
}

/** Warnings can explain where to look even when execution evidence is
 * incomplete. Optional defaults and no-work cases remain possible. */
export function unavailableParameterWarning(stdout:string,stderr:string,parameters:Record<string,unknown>){
 const warnings=[...new Set(Array.from((stdout+'\n'+stderr).matchAll(/^\s*WARN(?:ING)?:\s*Access to undefined parameter\s+[`'"]?([A-Za-z_]\w*)\b/gm),match=>match[1]))];
 const missing=warnings.filter(key=>!Object.hasOwn(parameters,key));
 return missing.length===1?missing[0]:undefined;
}

export function observedParameterWarning(key:string,entry:string,entrySha256:string,tree:any,parameters:Record<string,unknown>):
 WorkflowRepairFinding&{observed:{parameter:string;factory?:string;suppliedShapes?:string}}|undefined{
 if(tree.status!=='ANALYSED'||tree.sourceSha256!==entrySha256||tree.parameterWrites||Object.hasOwn(parameters,key))return;
 const matches=(tree.parameterReads??[]).filter((read:any)=>read.name===key);
 if(matches.length!==1)return;
 const [read]=matches;
 const factories=(tree.calls??[]).filter((call:any)=>call.inWorkflow&&!call.hasError&&
  /^(?:channel|Channel)$/.test(call.receiver?.text??'')&&
  ['from','fromList','of','fromPath','fromFilePairs'].includes(call.callee?.name)&&
  call.callee.endByte<=read.startByte&&read.endByte<=call.endByte);
 const factory=factories.length===1?factories[0].receiver.text+'.'+factories[0].callee.name:undefined;
 const expression='params.'+key;
 return{code:'INPUT_PARAMETER_WARNING',status:'INVESTIGATE',source:{path:entry,sha256:entrySha256,line:read.startLine,expression},
  detail:`Nextflow read ${expression}${factory?' inside '+factory:''}, which is absent from the supplied parameters.`,
  nextAction:factory?`At ${entry}:${read.startLine}, check the ${factory} input against the supplied keys and shapes. For a record list, use the staged record loader or build the complete records explicitly before calling the workflow. Preserve any intentional fallback.`:
   'Check whether this read feeds a required input on this path. Use the supplied input key and shape if it does. Preserve any intentional fallback.',
  observed:{parameter:expression,...(factory?{factory}:{}),suppliedShapes:firstEntryParameterPreview(parameters)}};
}

/** A first-draft warning about an unconditional direct factory argument.
 * The supplied packet is public evidence. Native behavior remains untested. */
export function draftInputParameterWarning(entry:string,tree:any,parameters:Record<string,unknown>):WorkflowRepairFinding|undefined{
 if(tree.status!=='ANALYSED'||tree.parameterWrites||tree.includes?.length||!Object.keys(parameters).length)return;
 const entries=tree.definitions.filter((owner:any)=>owner.type==='workflow_definition'&&owner.name===null);
 if(entries.length!==1||entries[0].controlFlow?.unknown?.length||entries[0].controlFlow?.returns?.length)return;
 const unconditional=new Set(entries[0].controlFlow?.calls?.filter((site:any)=>site.unconditional).map((site:any)=>site.startByte));
 const missing=(tree.calls??[]).flatMap((call:any)=>{
  if(!call.inWorkflow||call.workflow!==null||call.hasError||call.possibleLocalBinding||!unconditional.has(call.startByte)||
     !/^(?:channel|Channel)$/.test(call.receiver?.text??'')||!['from','fromList','fromPath','fromFilePairs'].includes(call.callee?.name)||
     call.positionalArguments?.length!==1)return [];
  const expression=call.positionalArguments[0];
  const key=typeof expression==='string'?/^params\.([A-Za-z_]\w*)$/.exec(expression)?.[1]:undefined;
  return key&&!Object.hasOwn(parameters,key)?[{key,call}]:[];
 });
 if(missing.length!==1)return;
 const [{key,call}]=missing;
 const finding=observedParameterWarning(key,entry,tree.sourceSha256,tree,parameters);
 if(!finding)return;
 const factory=call.receiver.text+'.'+call.callee.name;
 return {...finding,detail:`${factory} takes params.${key}, which is absent from the supplied parameter file.`,
  nextAction:`At ${entry}:${finding.source?.line}, wire ${factory} to the supplied input and adapt the receiving projection to its actual record shape. Run the draft after that change.`};
}

/** Nextflow reports the workflow invocation when a bare emit has no value.
 * The native failure establishes the defect; exact CST ownership locates it. */
export function unboundWorkflowEmit(analysis:any,message:string,parser?:string):WorkflowRepairFinding|undefined{
 const output=/^\s*(?:(?:ERROR\s*~|Caused by:|-\s*cause:)\s*)?Missing workflow output parameter:\s*([A-Za-z_]\w*)\s*$/im.exec(message)?.[1];
 if(!output||analysis?.tree?.status!=='ANALYSED'||analysis.entryNode?.hasError)return;
 const matches=(analysis.invoked??[]).flatMap((owner:any)=>{
  if(owner.hasError||!analysis.entryNode?.controlFlow?.calls?.some((call:any)=>call.unconditional&&call.function===owner.name))return [];
  const ports=emitted(owner).filter((port:any)=>port.name===output);
  if(ports.length!==1||ports[0].value)return [];
  const bindings=(owner.bindings??[]).filter((item:any)=>item.name===output);
  if(bindings.length&&!(bindings.length===1&&parser==='v1'&&bindings[0].local))return [];
  return [{owner,port:ports[0],local:bindings[0]}];
 });
 if(matches.length!==1)return;
 const [{owner,port,local}]=matches;
 const visible=(owner.bindings??[]).filter((item:any)=>item.kind==='binding').slice(-5).map((item:any)=>item.name);
 return {code:'UNBOUND_WORKFLOW_EMIT',status:'FAIL',output,workflow:owner.name,
  source:location(owner,local?.startLine??port.startLine,local?`def ${output} = ${local.value}`:output),
  detail:local?`The legacy parser could not expose ${owner.name}.out.${output}. Line ${local.startLine} declares a local def. The bare emit at line ${port.startLine} requires a workflow binding.`:
   `Nextflow could not produce ${owner.name}.out.${output}. The bare emit at ${owner.sourcePath}:${port.startLine} has no corresponding top-level binding.`,
  observed:{nearbyBindings:visible},
  nextAction:local?`Bind ${output} in the main workflow scope (without def for this v1 bare emit). Keep the channel expression and label, then recheck the requested projection.`:
   `At that emit, assign ${output} = <intended existing channel>, or bind the requested projection in main: before emitting it. Preserve the output label and check the actual producer port.`};
}

const memberReceiver=(expression:string)=>/^\s*([A-Za-z_]\w*)\s*\.\s*([A-Za-z_]\w*)\b\s*(?=$|\.(?:map|flatMap|filter|view|distinct|unique)\b)/.exec(expression);
export const diagnosticMatchingOperators=new Set(['join','cross','combine']);
export const diagnosticOperators=new Set(['filter','branch',...diagnosticMatchingOperators,'groupTuple','multiMap','toSortedList','first','min','last','max']);

/** Some lexer-compatible multiline assignments are retained only as
 * statements. Match the exact branch call to the original assignment bytes. */
async function branchPredicate(cwd:string,owner:any,member:RegExpExecArray,bindingStart:number){
 const source=await readText(cwd,owner.sourcePath).catch(()=>undefined);
 if(!source||createHash('sha256').update(source).digest('hex')!==owner.sourceSha256)return;
 const bytes=Buffer.from(source);
 const sites=(owner.calls??[]).flatMap((call:any)=>{
  if(call.hasError||call.callee?.name!=='branch'||!call.ports?.includes(member[2])||call.endByte>bindingStart)return [];
  const statements=(owner.controlFlow?.statements??[]).filter((item:any)=>item.startByte<=call.startByte&&item.endByte>=call.endByte);
  if(statements.length!==1)return [];
  const prefix=bytes.subarray(statements[0].startByte,call.startByte).toString().trim();
  const tail=bytes.subarray(call.endByte,statements[0].endByte).toString().trim();
  const assigned=new RegExp('^(?:def\\s+)?'+member[1]+'\\s*=\\s*$').test(prefix)&&!tail;
  const set=/^\.set\s*\{\s*([A-Za-z_]\w*)\s*\}$/.exec(tail)?.[1]===member[1]&&!prefix;
  if(!(assigned||set))return [];
  return [{startLine:call.callee.startLine,value:bytes.subarray(call.callee.startByte-1,call.endByte).toString()}];
 });
 if(sites.length===1)return sites[0];
}

function outputBinding(workflow:any,output:string){
 const ports=emitted(workflow).filter((port:any)=>port.name===output);
 if(ports.length!==1)return;
 const [port]=ports;
 if(port.value)return port;
 const bindings=(workflow.bindings??[]).filter((item:any)=>item.name===port.name);
 return bindings.length===1?bindings[0]:undefined;
}

/** Follow a direct re-export when a verified cohort row has already lost
 * its per-delivery list boundaries. Do not infer the upstream item count. */
export async function nestedCohortPayloadFinding(cwd:string,entry:string,observation:any,contracts:OutputStructureContract[],request?:WorkflowRequest){
 if(!request||createHash('sha256').update(request.text).digest('hex')!==request.sha256||
    !/\bnested list of actual delivery file lists\b/i.test(request.text)||
    !/\buse recursive flatten to emit every individual actual Path separately\b/i.test(request.text)||
    observation?.status!=='OBSERVED'||observation.execution?.status!=='PASS'||observation.observationCoverage?.complete!==true||
    !observation.directory||observation.execution.entrySourceSha256!==observation.probeSourceSha256)return;
 const typed=contracts.filter(contract=>!contract.conflict&&contract.shape.kind==='tuple'&&contract.shape.items.length===2&&
  contract.shape.items[1].kind==='list'&&contract.shape.items[1].item.kind==='list'&&contract.shape.items[1].item.item.kind==='path');
 if(typed.length!==1)return;
 const [contract]=typed,owners=requestedWorkflows([request.text]).filter(item=>item.emit===contract.output);
 const observed=(observation.observations??[]).filter((record:any)=>record.output===contract.output&&
  record.truncated!==true&&(record.count===undefined||record.count===record.values?.length)&&record.values?.length===1);
 if(owners.length!==1||observed.length!==1)return;
 const [record]=observed,[row]=record.values;
 if(!Array.isArray(row)||row.length!==2||typeof row[0]!=='string'||!Array.isArray(row[1])||
    !row[1].length||!row[1].every(file=>file&&typeof file.__path==='string'))return;
 const tree=await inspectNextflowDelivery(cwd,entry).catch(()=>undefined);
 if(tree?.status!=='ANALYSED'||tree.sourceSha256!==observation.candidateSourceSha256||
    !await observedModuleMatches(resolve(observation.directory,'project'),entry,observation.probeSourceSha256,observation))return;
 const names=[owners[0].name,record.workflow];
 const loaded=tree.definitions.filter((item:any)=>item.type==='workflow_definition'&&!item.hasError&&names.includes(item.name));
 const target=loaded.filter((item:any)=>item.name===names[0]),wrapper=loaded.filter((item:any)=>item.name===names[1]);
 if(target.length!==1||wrapper.length!==1)return;
 if(target[0]!==wrapper[0]){
  const alias=outputBinding(wrapper[0],contract.output)?.value;
  const calls=wrapper[0].controlFlow?.calls?.filter((item:any)=>item.unconditional&&item.function===names[0]);
  if(alias!==names[0]+'.out.'+contract.output||calls?.length!==1||
     tree.includes?.some((item:any)=>item.items.some((binding:any)=>(binding.alias??binding.name)===names[0])))return;
 }
 const binding=outputBinding(target[0],contract.output);
 if(!binding||typeof binding.value!=='string')return;
 return {code:'DELIVERY_ROW_MISMATCH',status:'FAIL',output:contract.output,workflow:names[0],requirement:contract.authority,
  source:{path:entry,line:binding.startLine,sha256:tree.sourceSha256,expression:binding.value.slice(0,320)},
  observed:{expected:'List<List<Path>>',actual:'List<Path>',pathCount:row[1].length},
  detail:`${contract.output} contains a flat list of ${row[1].length} Paths where the request requires one intact file list per actual delivery. The visible port reuses the grouped payload of ${names[0]}.`,
  nextAction:`At ${entry}:${binding.startLine}, build [cohort label, all delivery lists] from the producer's complete file-list fields. Collect the lists without flattening them, keep the full collected list as the second field, then recursively flatten only that field for the individual Path output.`} satisfies WorkflowRepairFinding;
}

/** Localize a directly emitted cross without guessing the unseen input counts. */
function directCartesianCross(workflow:any,contract:OutputStructureContract,request:WorkflowRequest|undefined,rows:unknown[]):WorkflowRepairFinding|undefined{
 if(!request||request.sha256!==createHash('sha256').update(request.text).digest('hex')||
    contract.authority.requestId!==request.id||contract.authority.sha256!==request.sha256||contract.emptyAllowed||
    contract.shape.kind!=='tuple'||contract.shape.items.length<3||contract.shape.items.some(field=>!['scalar','string','number','boolean','path','file'].includes(field.kind)))return;
 const section=contract.authority;
 const quote=request.text.slice(section.start,section.end);
 const product=/\b(?:emit|export|return)\s+\[[^\[\]\n]{1,180}\]\s+for all (?:possible |[\w-]+\/[\w-]+ )?combinations\b/i;
 const independent=/\b(?:regardless of (?:[\w-]+\s+){0,2}(?:identity|key|id)s?|without matching\s+(?:on|by)\s+(?:[\w-]+\s+){0,2}keys?)\b/i;
 if(quote!==section.quote||!product.test(quote)||!independent.test(quote)||
    /\b(?:exclude|skip|filter out|only include)\s+(?:some|any|the)\s+combinations\b/i.test(request.text))return;
 const owners=new Set(requestedWorkflows([request.text]).filter(item=>item.emit===contract.output).map(item=>item.name));
 if(owners.size!==1||!owners.has(workflow.exportedName??workflow.name)||workflow.hasError)return;
 const ports=emitted(workflow).filter((port:any)=>port.name===contract.output);
 const assignments=ports.filter((port:any)=>typeof port.value==='string');
 // Legacy v1 may parse a bare emit followed by its one assignment in the same section.
 let binding=ports.length===2&&assignments.length===1&&ports[0].value==null?assignments[0]:outputBinding(workflow,contract.output);
 for(let depth=0;depth<4&&typeof binding?.value==='string'&&namePattern.test(binding.value.trim());depth++){
  const targets=(workflow.bindings??[]).filter((item:any)=>item.name===binding.value.trim());
  if(targets.length!==1||targets[0].endByte>binding.startByte)return;
  [binding]=targets;
 }
 if(!binding||typeof binding.value!=='string')return;
 const sites=(workflow.calls??[]).filter((call:any)=>!call.hasError&&call.callee?.name==='cross'&&call.defaultMatchKey===true&&
  call.endByte===binding.endByte&&call.startByte>=binding.startByte&&call.arguments?.length===1&&
  namePattern.test(call.arguments[0].text??'')&&/^[A-Za-z_]\w*(?:\.\w+)*$/.test(call.receiver?.text??'')&&
  binding.value.replace(/\s+/g,'')===`${call.receiver.text}.cross(${call.arguments[0].text})`);
 if(sites.length!==1)return;
 const [site]=sites;
 if(rows.length&&!rows.every(row=>Array.isArray(row)&&row.length===2))return;
 const source=location(workflow,site.callee.startLine,binding.value);
 return{code:'CARTESIAN_OUTPUT_USES_CROSS',status:rows.length?'FAIL':'INVESTIGATE',output:contract.output,observedOutput:contract.output,
  workflow:workflow.name,source,requirement:section,
  detail:`${contract.output} ${rows.length?'emitted two-field pairs':'captured 0 rows'}. This binding uses cross, which matches keys and returns a pair of input items. The request asks for every combination as one flat ${contract.shape.items.length}-field row.`,
  observed:{operator:'cross',rows:rows.length,resultFields:rows.length?2:undefined},
  nextAction:`At ${source.path}:${source.line}, replace the terminal cross with an unkeyed combine for these two inputs. Keep each complete delivery and its file together and emit the requested flat row. Verify coverage of every combination.`};
}

/** Localize a product reaching an exported receipt through a single stable
 * binding or a same-owner task invoked with that binding. */
function positionalProductSite(workflow:any,output:string,bytes:Buffer){
 let binding=outputBinding(workflow,output);
 if(!binding||typeof binding.value!=='string')return;
 const assignments=(name:string,before:number)=>(workflow.bindings??[]).filter((item:any)=>item.name===name&&item.endByte<=before);
 const exported=/^([A-Za-z_]\w*)\.out\.[A-Za-z_]\w*$/.exec(binding.value.trim());
 if(exported){
  const invocations=(workflow.calls??[]).filter((item:any)=>!item.hasError&&!item.receiver&&item.function===exported[1]&&item.endByte<=binding.startByte&&
   workflow.controlFlow?.calls?.some((site:any)=>site.unconditional&&site.startByte===item.startByte));
  if(invocations.length!==1)return;
  const [call]=invocations;
  const input=/^\(\s*([A-Za-z_]\w*)\s*\)$/.exec(bytes.subarray(call.callee.endByte,call.endByte).toString())?.[1];
  if(!input)return;
  const candidates=assignments(input,call.startByte);
  if(candidates.length!==1)return;
  [binding]=candidates;
 }else if(namePattern.test(binding.value.trim())){
  const candidates=assignments(binding.value.trim(),binding.startByte);
  if(candidates.length!==1)return;
  [binding]=candidates;
 }
 const sites=(workflow.calls??[]).filter((item:any)=>!item.hasError&&item.callee?.name==='combine'&&namePattern.test(item.receiver?.text??'')&&
  item.startByte>=binding.startByte&&item.endByte<=binding.endByte&&
  /^\(\s*[A-Za-z_]\w*\s*\)$/.test(bytes.subarray(item.callee.endByte,item.endByte).toString()));
 if(sites.length===1)return location(workflow,sites[0].callee.startLine,bytes.subarray(sites[0].startByte,sites[0].endByte).toString().trim());
}

async function crossedPositionalReceipt(cwd:string,workflow:any,record:any,contract:OutputStructureContract,request:WorkflowRequest|undefined,observation:any,source:WorkflowRepairFinding['source']):Promise<WorkflowRepairFinding|undefined>{
 if(!request||request.sha256!==createHash('sha256').update(request.text).digest('hex')||!explicitlyPositionalSourceReceipts(request.text)||
    !requestedWorkflows([request.text]).some(item=>item.emit===contract.output))return;
 const shape=contract.shape;
 const [key,original,files]=shape.kind==='map'&&Object.keys(shape.fields).length===3?
  [shape.fields.dataset,shape.fields.execution,shape.fields.files]:shape.kind==='tuple'&&shape.items.length===3?shape.items:[];
 if(!key||!datasetRole(key)||original?.kind!=='scalar'||!/^original RISCD$/i.test(original.label??'')||files?.kind!=='list'||files.item.kind!=='path')return;
 const audit=observation.inputAudit,params=audit?.parameters;
 if(!['MATCH','PARTIAL'].includes(audit?.status)||!params||!Array.isArray(params.original?.input)||!Array.isArray(params.relocated?.input)||
    observationParametersSha256(params.original)!==params.originalSha256||observationParametersSha256(params.relocated)!==params.relocatedSha256||
    JSON.stringify(params.original.input)!==JSON.stringify(params.relocated.input))return;
 if(observation.probeParametersSha256!==params.relocatedSha256){
  // Older observations added an observer parameter after the copy audit.
  // Qualify the exact retained probe and the input property used here.
  const probe=await readText(resolve(observation.directory,'project'),'probe-params.json',64000).then(JSON.parse).catch(()=>undefined);
  if(!probe||observationParametersSha256(probe)!==observation.probeParametersSha256||
     JSON.stringify(probe.input)!==JSON.stringify(params.relocated.input))return;
 }
 const input=new Set(params.original.input.flatMap((item:any)=>typeof item?.riscd==='string'?[item.riscd]:[]));
 if(!input.size||await datasetIdentityAuthorityIssue())return;
 for(const row of record.values){
  const [dataset,execution]=shape.kind==='map'?[row?.dataset,row?.execution]:Array.isArray(row)?row:[];
  if(typeof dataset!=='string'||!/^DS\d+$/.test(dataset)||typeof execution!=='string'||!/^[0-9]+-[0-9]+-[^-]+-.+$/.test(execution)||!input.has(execution))continue;
  const expected=datasetIdentity(execution);
  if(dataset===expected)continue;
  const bytes=Buffer.from(await readText(cwd,workflow.sourcePath));
  if(createHash('sha256').update(bytes).digest('hex')!==workflow.sourceSha256)return;
  const product=positionalProductSite(workflow,record.output,bytes);
  return {code:'POSITIONAL_RECEIPT_MISMATCH',status:'FAIL',output:contract.output,observedOutput:record.output,workflow:record.workflow,
   requirement:contract.authority,source:product??source,observed:{dataset,execution,expected},
   detail:`${record.output} labels the original execution ${execution} as ${dataset}, but that audited input belongs to ${expected}.`+
    (product?' An unkeyed combine feeds the receipt and generates a product of the two views.':''),
   nextAction:product?`At ${product.path}:${product.line}, use a two-input merge with a two-argument closure on the two order-preserving views of the same original stream. Retain the execution and file list together. Then check publication again.`:
    'Pair the two order-preserving projections of the same original stream at corresponding positions. Keep the original execution ID and file list together and recheck the separate processed delivery.'};
 }
}

export const sortedPrefixFactoryError=/Argument of ['"]channel\.from['"] method cannot be a channel object/i;

/** Localize the two edits implied by feeding a sorted channel to an export
 * predicate. The factory's native error alone does not establish row granularity. */
export function sortedPrefixFactoryFinding(diagnostic:NativeDiagnostic,entry:string,source:string,tree:any,receiptSha256:string,
 contracts:OutputStructureContract[],requests:readonly WorkflowRequest[]):WorkflowRepairFinding|undefined{
 if(!diagnostic.line||!sortedPrefixFactoryError.test([diagnostic.message,diagnostic.cause].join('\n'))||
    tree.status!=='ANALYSED'||tree.sourceSha256!==receiptSha256||createHash('sha256').update(source).digest('hex')!==receiptSha256)return;
 const request=requests.at(-1);
 const cutoff=request&&/\bthen use until to export only records before [^.!?\n]{1,90}\./i.exec(request.text);
 if(!cutoff||!request||/\b(?:do not|never)\s*$/i.test(request.text.slice(Math.max(0,cutoff.index-20),cutoff.index)))return;
 const owners=requestedWorkflows(requests.map(item=>item.text));
 const bytes=Buffer.from(source);
 const matches=contracts.flatMap(contract=>{
  if(contract.conflict||contract.shape.kind!=='tuple')return [];
  const publicNames=new Set(owners.filter(item=>item.emit===contract.output).map(item=>item.name.toLowerCase()));
  if(publicNames.size!==1)return [];
  return tree.definitions.filter((owner:any)=>owner.type==='workflow_definition'&&owner.name&&
   !owner.hasError&&publicNames.has(owner.name.toLowerCase())).flatMap((owner:any)=>{
   const binding=outputBinding(owner,contract.output);
   if(!binding?.value)return [];
   const calls=tree.calls.filter((call:any)=>call.inWorkflow&&call.workflow===owner.name&&!call.hasError&&call.receiver);
   const predicates=calls.filter((call:any)=>call.callee?.name==='until'&&call.endByte===binding.endByte&&
    bytes.subarray(call.startByte,call.endByte).toString().trim()===binding.value.trim());
   if(predicates.length!==1)return [];
   const {receiver}=predicates[0];
   const factory=/^(?:Channel|channel)\s*\.\s*from\s*\(\s*([A-Za-z_]\w*)\s*\)$/.exec(receiver.text);
   if(!factory||receiver.startLine!==diagnostic.line)return [];
   const sorted=factory[1];
   const named=owner.bindings.filter((item:any)=>item.name===sorted);
   const writes=[...bytes.subarray(owner.startByte,owner.endByte).toString().matchAll(new RegExp('\\b'+sorted+'\\s*=(?!=)','g'))];
   if(named.length!==1||writes.length!==1||named[0].endByte>receiver.startByte)return [];
   const sort=calls.filter((call:any)=>call.callee?.name==='toSortedList'&&call.endByte===named[0].endByte&&
    bytes.subarray(call.startByte,call.endByte).toString().trim()===named[0].value?.trim());
   if(sort.length!==1)return [];
   return [{contract,owner,receiver,sorted}];
  });
 });
 if(matches.length!==1)return;
 const [{contract,owner,receiver,sorted}]=matches;
 return {code:'SORTED_PREFIX_CHANNEL_FACTORY',status:'FAIL',output:contract.output,workflow:owner.name,
  requirement:{requestId:request.id,sha256:request.sha256,start:cutoff.index,end:cutoff.index+cutoff[0].length,quote:cutoff[0]},
  source:{path:entry,sha256:receiptSha256,line:receiver.startLine,expression:receiver.text},
  detail:`${receiver.text} passes a channel to Channel.from. ${sorted} emits a single sorted list, and the requested until boundary operates on each complete record.`,
  nextAction:`Replace ${receiver.text} with ${sorted}.flatMap { rows -> rows } before the existing .until. Keep each complete tuple and its file list together, and keep the cutoff predicate.`};
}

function branchProjection(workflow:any,output:string){
 let binding=outputBinding(workflow,output);
 while(binding){
  const expression=binding.value?.trim()??'';
  const member=memberReceiver(expression);
  if(member)return {binding,member};
  if(!namePattern.test(expression))return;
  const aliases=(workflow.bindings??[]).filter((item:any)=>item.name===expression&&item.startByte<binding.startByte&&item.endByte<=binding.startByte);
  binding=aliases.length===1?aliases[0]:undefined;
 }
}

/** Match a requested role to an actual port only for diagnosis, from the
 * source member selected by that emit. Similar port names alone prove nothing. */
function branchRoleCandidates(observation:any,output:string){
 return (observation.observations??[]).filter((record:any)=>{
  const owners=(observation.interfaces??[]).filter((owner:any)=>owner.name===record.workflow&&!owner.hasError);
  if(owners.length!==1)return false;
  const [owner]=owners;
  const projection=branchProjection(owner,record.output);
  if(!projection||projection.member[2]!==output)return false;
  const {binding,member}=projection;
  const producers=(owner.bindings??[]).filter((item:any)=>item.name===member[1]&&item.endByte<=binding.startByte);
  if(producers.length!==1)return false;
  const [producer]=producers;
  return (owner.calls??[]).some((call:any)=>call.callee?.name==='branch'&&call.startByte>=producer.startByte&&
   call.endByte===producer.endByte&&call.ports?.includes(output));
 });
}

/** Absence claims require a completely parsed and uniquely invoked owner. */
export function missingRequiredEmits(analysis:any,contracts:OutputStructureContract[]):WorkflowRepairFinding[]{
 if(analysis?.tree?.status!=='ANALYSED'||!analysis.entryNode?.controlFlow||analysis.entryNode.controlFlow.unknown?.length)return [];
 const owners=analysis.invoked??[];
 const flow=analysis.entryNode.controlFlow,calls=flow.calls;
 if(flow.returns?.length)return [];
 if(owners.length!==1||owners[0].hasError||calls.filter((call:any)=>call.unconditional&&call.function===owners[0].name).length!==1)return [];
 const [owner]=owners,ports=emitted(owner);
 const declaredPorts=ports.flatMap((port:any)=>typeof port.name==='string'?[port.name]:[]).slice(0,5);
 // Other existing ports can implement a public role under an equivalent name.
 // Require the exact name only when the public contract requires it, or when
 // there are no emitted ports at all to implement the requested roles.
 return contracts.filter(contract=>(contract.requiredName||!contract.conflict&&!ports.length)&&!ports.some((port:any)=>port.name===contract.output))
  .slice(0,4).map(contract=>{
   const matches=(owner.bindings??[]).filter((binding:any)=>binding.kind==='binding'&&binding.name===contract.output);
   const binding=matches.length===1?matches[0]:undefined;
   const alternate=ports.length===1&&typeof ports[0].name==='string'&&!contracts.some(other=>other.output===ports[0].name)&&
    (contract.replaces||portSpelling(contract.output)===portSpelling(ports[0].name))?ports[0]:undefined;
   return {code:'MISSING_REQUIRED_EMIT',status:'FAIL',output:contract.output,requirement:contract.nameAuthority??contract.authority,
    source:location(owner,binding?.startLine??alternate?.startLine??owner.startLine,binding?.value??alternate?.value),detail:`${owner.name} is invoked, but has no emit for ${contract.output}.`+
     (declaredPorts.length?' Declared ports include '+declaredPorts.join(', ')+'.':''),
    ...(declaredPorts.length?{observed:{declaredPorts}}:{}),
    nextAction:binding?`Expose the existing ${contract.output} binding in the workflow emit section. Preserve the existing outputs and entry call.`:
     alternate?'If '+alternate.name+' is already the requested projection, bind that channel to the required emit '+contract.output+'. Preserve the projection and other outputs.':
     `Resolve the channel for ${contract.output} and expose it in the invoked workflow's emit section.`};
  });
}

/** Localize a warning where an invoked process passes a named tuple port to a single input. */
export function processTupleWarning(entry:string,analysis:any,log:string):WorkflowRepairFinding|undefined{
 if(analysis?.tree?.status!=='ANALYSED'||analysis.entryNode?.hasError)return;
 const warnings=[...new Set(log.match(/^\s*WARN(?:ING)?:\s*Input tuple does not match tuple declaration in process `[\w:]+`\s*--\s*offending value: \[[^\r\n]{1,8192}\]\s*$/gm)??[])];
 if(warnings.length!==1)return;
 const match=/process `([A-Za-z_]\w*):([A-Za-z_]\w*)`\s*--\s*offending value: \[([^\r\n]+)\]/.exec(warnings[0]);
 if(!match)return;
 const [,scope,receiver,rendered]=match;
 const row=splitOutputFields(rendered);
 if(!/^[\w.-]+$/.test(row[0])||row.length<2||row.slice(1).some(field=>!/^\/[\w./ -]+$/.test(field)))return;
 const owners=analysis.invoked.filter((owner:any)=>owner.name===scope&&owner.sourcePath===entry&&!owner.hasError);
 if(owners.length!==1||!analysis.entryNode?.controlFlow?.calls?.some((call:any)=>call.function===scope&&call.unconditional))return;
 const [owner]=owners,bytes=Buffer.from(analysis.source);
 const calls=owner.controlFlow?.calls.filter((call:any)=>call.function===receiver&&call.unconditional)??[];
 if(calls.length!==1)return;
 const [call]=calls,expression=bytes.subarray(call.startByte,call.endByte).toString();
 const input=/^[A-Za-z_]\w*\(\s*([A-Za-z_]\w*)\s*\.\s*([A-Za-z_]\w*)\s*\)$/.exec(expression);
 if(!input)return;
 const [,handle,port]=input;
 const assignment=new RegExp('^\\s*(?:def\\s+)?'+handle+'\\s*=(?!=)\\s*');
 const bindings=owner.controlFlow.statements.filter((item:any)=>['assignment','variable_declaration'].includes(item.type)&&
  assignment.test(bytes.subarray(item.startByte,item.endByte).toString()));
 if(bindings.length!==1||bindings[0].endByte>=call.startByte)return;
 const [binding]=bindings,producer=/^([A-Za-z_]\w*)\([^()]*\)$/.exec(bytes.subarray(binding.startByte,binding.endByte).toString().replace(assignment,''))?.[1];
 if(!producer||!owner.controlFlow.calls.some((site:any)=>site.function===producer&&site.unconditional&&site.statementStartByte===binding.startByte&&site.endByte===binding.endByte))return;
 const section=(symbol:string,type:string)=>{
  const definitions=analysis.tree.definitions.filter((item:any)=>item.name===symbol);
  return definitions.length===1&&definitions[0].type==='process_definition'&&!definitions[0].hasError?
   definitions[0].sections.find((item:any)=>item.type===type&&!item.hasError)?.entries??[]:[];
 };
 const takes=section(receiver,'input_section'),emits=section(producer,'output_section').filter((item:any)=>item.port===port);
 if(takes.length!==1||emits.length!==1)return;
 const fields=(item:any)=>{
  const declaration=bytes.subarray(item.startByte,item.endByte).toString().trim();
  if(!/^tuple\s+/.test(declaration))return [];
  const slots=splitOutputFields(declaration.replace(/^tuple\s+/,''));
  if(/^emit\s*:/.test(slots.at(-1)??''))slots.pop();
  return slots.every(slot=>/^(?:val|path)\s*\([\s\S]+\)$/.test(slot))?slots:[];
 };
 const expected=fields(takes[0]),produced=fields(emits[0]);
 if(expected.length<2||produced.length!==row.length||expected.length===row.length)return;
 return {code:'PROCESS_INPUT_TUPLE_MISMATCH',status:'INVESTIGATE',workflow:scope,
  source:location(owner,call.startLine,expression),detail:`${producer}.${port} delivers ${row.length} tuple fields to ${receiver}; its single input declares ${expected.length}. Nextflow warned about this record despite completing execution.`,
  observed:{producer:`${producer}.${port}`,produced,expected,record:[row[0],...row.slice(1).map(path=>basename(path))]},
  nextAction:`Check the ${receiver} call at ${entry}:${call.startLine}. Match its declared input with the actual producer record and keep every required file with its identifier. Verify file ownership after the repair.`};
}

/** Only explicit positive requirements. A selector or empty stream alone
 * never implies that records should exist. An edit's latest wording governs
 * new multiplicity findings, while structural contracts track ordered edits. */
function requestedRecords(requests:WorkflowRequest[],contracts:OutputStructureContract[]){
 const request=requests.at(-1),rules=new Map<string,{min:number;unique:boolean;only:boolean;keys?:string[];authority:OutputStructureContract['authority']}>();
 if(!request)return rules;
 const identifier='([A-Za-z0-9][A-Za-z0-9_.-]*[A-Za-z0-9]|[A-Za-z0-9])';
 for(const contract of contracts){
  const named=contract.output.replace(/[^\w]/g,'');
  if(!namePattern.test(named)||named!==contract.output||contract.conflict)continue;
  const selected=new RegExp(`\\b${named}\\s+(?:(?:channel|port|output|stream)\\s+)?(?:contains|must contain|includes|keeps|retains)\\s+(?:only\\s+)?(?:the\\s+)?(?:selected\\s+)?(?:dataset|sample|group)\\s+[\x60'"]?${identifier}\\b`,'i').exec(request.text);
  const single=contracts.length===1?/\b(?:return|produce|emit|export)\b[^.!?\n]{0,80}\bonly for\s+[`'"]?([A-Za-z0-9][\w.-]*)\b/i.exec(request.text):null;
  const other=new RegExp(`\\b${named}\\s+(?:contains|must contain|includes|keeps|retains)\\s+the other (?:dataset|sample|group)\\b`,'i').exec(request.text);
  const explicit=new RegExp(`\\b${named}\\s+must\\s+(?:contain|emit|have)\\s+at\\s+least\\s+(\\d+)\\s+records?\\b`,'i').exec(request.text);
  const once=contracts.length===1?/\beach supplied (?:dataset|sample|group) (?:appears|occurs) once\b/i.exec(request.text):null;
  const IDs=once&&/\b(?:datasets|samples|groups)\s+([A-Za-z0-9][\w.-]*(?:\s*,\s*[A-Za-z0-9][\w.-]*)*\s+(?:and|&)\s+[A-Za-z0-9][\w.-]*)\b/i.exec(request.text);
  const clause=selected??single??(other&&/\bselected (?:dataset|sample|group)\s+[A-Za-z0-9_-]+\b/i.test(request.text)?other:null)??(IDs?once:null)??explicit;
  if(!clause||/^(?:only|from|into|and|rather|not|that|with|values|the|input|as|IDs?|keys?|names?|identifiers?|files?|records?)$/i.test(clause[1]??''))continue;
  if(/\b(?:do not|never|no longer|may|optionally)\s*$/i.test(request.text.slice(Math.max(0,clause.index-25),clause.index)))continue;
  const keys=IDs?[...new Set(IDs[1].split(/\s*,\s*|\s+(?:and|&)\s+/).filter(Boolean))]:selected||single?[clause[1]]:undefined;
  const declaredMinimum=clause===explicit?Number(explicit[1]):1;
  if(!Number.isSafeInteger(declaredMinimum)||declaredMinimum<1)continue;
  rules.set(named,{min:keys?.length??declaredMinimum,unique:!!IDs,only:!!single||!!selected&&/\bonly\b/i.test(selected[0]),keys,
   authority:{requestId:request.id,sha256:request.sha256,start:clause.index,end:clause.index+clause[0].length,quote:clause[0]}});
 }
 return rules;
}

function orderedDatasetRequest(request:WorkflowRequest|undefined){
 if(!request||createHash('sha256').update(request.text).digest('hex')!==request.sha256)return;
 const matches=[...request.text.matchAll(/\b(?:export|emit|return|select)\s+only\s+the\s+(earliest|first|lowest|latest|last|highest|final)\s+dataset\s+(?:by\s+ascending\s+dataset[- ](?:ID|key|identifier)\b|(?:in|from)\s+(?:an?\s+|the\s+)?ascending\s+dataset[- ](?:ID|key|identifier)\s+(?:(?:manifest|record|delivery)\s+)?stream\b)/gi)];
 if(matches.length!==1)return;
 const [clause]=matches;
 const lead=request.text.slice(0,clause.index).split(/[.!?;\n]/).at(-1)??'';
 const tail=request.text.slice(clause.index+clause[0].length).split(/[.!?;\n]/,1)[0];
 if(/\b(?:do\s+not|don['’]t|never|may|optionally|could|if)\b/i.test(lead)||
    /\b(?:if|unless|or|where possible)\b/i.test(tail))return;
 const ids=/\bdatasets\s+((?:DS\d+\s*,\s*)*DS\d+\s+(?:and|&)\s+DS\d+)\b/i.exec(request.text)?.[1].match(/DS\d+/g);
 const direction=/^(?:latest|last|highest|final)$/i.test(clause[1])?'last':'first';
 return {ids,direction,authority:{requestId:request.id,sha256:request.sha256,start:clause.index,end:clause.index+clause[0].length,quote:clause[0]}};
}

function exclusiveBoundary(request:WorkflowRequest|undefined){
 if(!request)return;
 const clause=/\b(?:up to,?\s+but\s+excluding,?|strictly before)\s+(?:the\s+)?(?:[`]?([A-Za-z_]\w*)[`]?\s*(?:=\s*|\s+))?[`'"]?([A-Za-z0-9][\w.-]*)/i.exec(request.text);
 if(!clause||/\b(?:not|never|may|optionally)\s*$/i.test(request.text.slice(Math.max(0,clause.index-25),clause.index)))return;
 return {key:clause[2].replace(/\.$/,''),parameter:/^(?:sample|dataset|group|key|record)$/i.test(clause[1]??'')?undefined:clause[1],dataset:/\bdataset[- ]ID\b/i.test(request.text),
  authority:{requestId:request.id,sha256:request.sha256,start:clause.index,end:clause.index+clause[0].length,quote:clause[0]}};
}

const publicKey=(row:unknown)=>Array.isArray(row)&&typeof row[0]==='string'?datasetIdentity(row[0],true):undefined;
async function selectionFinding(rule:NonNullable<ReturnType<typeof orderedDatasetRequest>>,ordinary:any,trace:any,record:any,workflow:any,contract:OutputStructureContract,source:WorkflowRepairFinding['source']){
 const base={code:'ORDERED_SELECTION' as const,output:contract.output,observedOutput:record.output,workflow:record.workflow,source,requirement:rule.authority};
 const expectsOneRow=contract.shape.kind==='tuple'&&contract.shape.items.length===2&&contract.shape.items[1].kind==='list'&&
  (contract.minRecords??1)<=1&&(contract.exactRecords??1)===1;
 const values:unknown[]=record.values,rows=values.length;
 const excessManifestRows=expectsOneRow&&rows>1;
 // Counting complete manifest rows requires no domain-specific decoder. The
 // parsed identifier adapter is needed only to prove a dataset-key claim.
 const keys=excessManifestRows||await datasetIdentityAuthorityIssue()?[]:values.map(publicKey);
 const datasetKeys=[...new Set(keys.filter((key):key is string=>typeof key==='string'&&/^DS\d+$/.test(key)))];
 if(excessManifestRows||datasetKeys.length>1){
  const rawKeys=values.map(row=>Array.isArray(row)?row[0]:undefined);
  const literalKeys=[...new Set(rawKeys.filter((key):key is string=>typeof key==='string').map(key=>key.slice(0,120)))];
  const at=source?`At ${source.path}:${source.line}, bind`:'Bind';
  return {...base,status:'FAIL' as const,
   detail:`${record.output} emitted ${rows} rows. The request selects only the ${rule.direction} dataset by ascending dataset ID.`,
   observed:{rows,observedKeys:literalKeys.slice(0,8),...(datasetKeys.length?{datasetKeys:datasetKeys.slice(0,8)}:{}),...(expectsOneRow?{expectedRows:1}:{})},
   nextAction:`${at} ${record.output} to the selected dataset delivery inside the reusable workflow. Apply the declared order to complete records before selection and preserve file ownership.`};
 }
 const observedKey=keys.length===1&&/^DS\d+$/.test(keys[0]??'')?keys[0]:undefined;
 if(!observedKey)return;
 const nextAction='Compare ascending dataset keys explicitly at the ordering/selection expression. Preserve each full row and its file list, and verify the selected dataset.';
 const unresolved={...base,status:'INVESTIGATE' as const,observedOutput:record.output,detail:`${record.output} selected ${observedKey}. Verifying it is the ${rule.direction} dataset needs a complete upstream key population.`,nextAction};
 if(!trace||trace.status!=='OBSERVED'||trace.execution?.status!=='PASS'||trace.observationCoverage?.complete!==true||
    trace.inputAudit?.status==='MISMATCH'||
    trace.candidateSourceSha256!==ordinary.candidateSourceSha256||trace.probeParametersSha256!==ordinary.probeParametersSha256||
    trace.execution?.mode!==ordinary.execution?.mode||trace.execution?.version!==ordinary.execution?.version||trace.execution?.parser!==ordinary.execution?.parser)return unresolved;
 if(!rule.ids){
  const replayed=trace.observations?.filter((item:any)=>item.workflow===record.workflow&&item.output===record.output);
  if(replayed?.length!==1||replayed[0].values?.length!==1||publicKey(replayed[0].values[0])!==observedKey)return unresolved;
 }
 const operators=rule.direction==='last'?['toSortedList','last','max']:['toSortedList','first','min'];
 const evidence=(trace.intermediates??[]).filter((item:any)=>item.location?.source_sha256===workflow?.sourceSha256&&
  item.location.source_file===workflow?.sourcePath&&item.location.workflow===(workflow?.exportedName??workflow?.name)&&
  item.location.role==='input'&&operators.includes(item.location.operator)&&item.scope==='channel'&&
  item.truncated===false&&item.count===item.values?.length&&item.count>1);
 const populations:string[][]=evidence.map((item:any)=>item.values.map(publicKey).sort());
 const eligible=populations.filter(keys=>new Set(keys).size===keys.length&&keys.every(key=>/^DS\d+$/.test(key))&&keys.includes(observedKey)&&
  (!rule.ids||JSON.stringify(keys)===JSON.stringify([...new Set(rule.ids)].sort())));
 if(!eligible.length||new Set(eligible[0].map(key=>key.length)).size!==1||eligible.some(keys=>JSON.stringify(keys)!==JSON.stringify(eligible[0])))return unresolved;
 const expected=rule.direction==='last'?eligible[0].at(-1):eligible[0][0];
 if(expected===observedKey)return;
 const witness=evidence[populations.indexOf(eligible[0])].location;
 return {...base,status:'FAIL' as const,source:{path:witness.source_file,sha256:witness.source_sha256,line:Number(witness.source_location.match(/\d+/)?.[0]),expression:witness.expression},
  detail:`${record.output} selected ${observedKey}; the complete traced input contains ${expected}, the ${rule.direction==='last'?'last':'earliest'} ascending dataset key.`,
  observed:{selected:observedKey,expected,population:eligible[0].slice(0,8)},nextAction};
}

/** Check existence only inside the actual controlled copy. An unavailable
 * historical workspace or unresolved external path gives no defect verdict. */
export async function missingOwnedArtifact(path:string,project:string){
 const absolute=resolve(path),root=resolve(project);
 const physical=await realpath(root).catch(()=>undefined);
 if(!physical)return false;
 const owned=absolute.startsWith(root+sep)?root:absolute.startsWith(physical+sep)?physical:undefined;
 if(!owned)return false;
 try{await stat(absolute);return false;}catch(error:any){if(!['ENOENT','ENOTDIR'].includes(error.code))return false;}
 for(let parent=dirname(absolute);parent!==owned;parent=dirname(parent)){
  const current=await realpath(parent).catch(()=>undefined);
  if(current)return current===physical||current.startsWith(physical+sep);
 }
 return true;
}

/** Identify a misplaced input only from a unique trusted pin verified in both
 * projects. A basename match alone never validates the emitted Path. */
export async function misplacedInputPath(path:string,cwd:string,project:string,pins:readonly ObserverFixturePin[]){
 const original=relative(project,path);
 if(!original.startsWith('fixtures'+sep)||!await missingOwnedArtifact(path,project))return;
 const named=pins.filter(pin=>basename(pin.path)===basename(path));
 if(named.length!==1)return;
 const [pin]=named,staged='fixtures/'+pin.path;
 if(staged===original||!await matchesFixturePin(cwd,pin)||!await matchesFixturePin(project,pin))return;
 return {original,staged};
}

function* observedPaths(value:unknown,fields:string[]=[]):Generator<{path:string;fields:string[]}>{
 if(!value||typeof value!=='object')return;
 if('__path' in value&&typeof value.__path==='string'){yield {path:value.__path,fields};return;}
 for(const [key,item] of Object.entries(value))yield* observedPaths(item,[...fields,key]);
}

function declaredPathField(shape:Shape|undefined,fields:string[]):boolean{
 if(!shape)return false;
 if(!fields.length)return shape.kind==='path'||shape.kind==='file';
 const [key,...rest]=fields;
 if(shape.kind==='tuple'&&/^\d+$/.test(key))return declaredPathField(shape.items[Number(key)],rest);
 if(shape.kind==='list'&&/^\d+$/.test(key))return declaredPathField(shape.item,rest);
 if(shape.kind==='dictionary')return declaredPathField(shape.item,rest);
 return shape.kind==='map'&&Object.hasOwn(shape.fields,key)&&declaredPathField(shape.fields[key],rest);
}

async function invalidObservedGzipHeader(path:string,project:string){
 try{
  const [physical,artifact]=await Promise.all([realpath(project),realpath(path)]);
  if(!(path.startsWith(physical+sep)||path.startsWith(project+sep))||!artifact.startsWith(physical+sep))return;
  const handle=await open(artifact,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{
   const stat=await handle.stat();if(!stat.isFile())return;
   const header=Buffer.alloc(3),read=await handle.read(header,0,3,0);
   if(read.bytesRead!==Math.min(header.length,stat.size))return;
   if(stat.size<18||!header.equals(Buffer.from([0x1f,0x8b,8])))return stat.size;
  }finally{await handle.close();}
 }catch{return;}
}

/** Prove that a specifically forbidden raw ID occupies a processed field. */
function rawIdentifierInProcessedField(observation:any,contract:OutputStructureContract,requests:WorkflowRequest[],record:any,source:WorkflowRepairFinding['source']):WorkflowRepairFinding|undefined{
 const request=requests.at(-1),shape=contract.shape;
 if(!request||record.output!==contract.output||contract.conflict||!['tuple','dictionary'].includes(shape.kind)||
    observation.observationCoverage?.complete!==true||record.truncated===true||
    (record.count!==undefined&&record.count!==record.values.length))return;
 const requirements=[...request.text.matchAll(/\bdo not replace (?:the )?processed RISCD with (?:the )?(?:original|raw) input identifier(?: on ([A-Za-z_]\w*) rows labelled ([\w-]+) in the stage field| for ([A-Za-z_]\w*))?(?=\s*(?:[.!?;]|$))/gi)];
 if(requirements.length!==1)return;
 const [requirement]=requirements;
 const scopedOutput=requirement[1]??requirement[3],stage=requirement[2];
 if(scopedOutput&&scopedOutput!==contract.output)return;
 // Generic execution-ID slots on two named outputs do not establish which
 // output the scientist meant. An explicitly processed field can still bind it.
 const ports=new Set(requestedWorkflows([request.text]).map(item=>item.emit));
 if(!scopedOutput&&ports.size>1&&!(shape.kind==='tuple'&&shape.items.some(slot=>
    slot.kind==='scalar'&&/^processed RISCD$/i.test(slot.label??''))))return;
 const slots=shape.kind==='tuple'?shape.items:[];
 const stageSlots=slots.flatMap((slot,index)=>slot.kind==='scalar'&&/^stage$/i.test(slot.label??'')?[index]:[]);
 const executionSlots=slots.flatMap((slot,index)=>slot.kind==='scalar'&&/^(?:execution ID|RISCD|processed RISCD)$/i.test(slot.label??'')?[index]:[]);
 if(stage&&(stageSlots.length!==1||executionSlots.length!==1))return;
 const scopedField=stage?`the RISCD field of a ${stage} row`:undefined;
 const executionId=(slot:Shape)=>slot.kind==='scalar'&&/^(?:execution ID|(?:processed )?RISCD)$/i.test(slot.label??'');
 const [first,second,third]=slots;
 const dictionary=shape.kind==='dictionary'&&shape.item.kind==='map'&&Object.hasOwn(shape.item.fields,'riscd')&&
  shape.item.fields.riscd.kind==='scalar'&&/^(?:processed )?RISCD$/i.test(shape.item.fields.riscd.label??'');
 const field=scopedField??(dictionary?'inventory value riscd':slots.length===2?(second.kind==='map'&&Object.hasOwn(second.fields,'riscd')?'riscd':
  executionId(first)?'tuple slot 1':datasetRole(first)&&executionId(second)?'tuple slot 2':undefined):
  slots.length===3?
   datasetRole(first)&&executionId(second)&&(third.kind==='path'||third.kind==='list'&&third.item.kind==='path')?'tuple slot 2':
   third.kind==='list'&&executionId(first)&&second.kind==='list'&&third.item.kind==='path'?'tuple slot 1':
   third.kind==='list'&&datasetRole(first)&&second.kind==='list'&&third.item.kind==='tuple'&&third.item.items.length===2&&executionId(third.item.items[0])?'trimmed stage record':undefined:undefined);
 if(!field)return;
 const owned=requestedWorkflows([request.text]).some(item=>item.name===record.workflow&&item.emit===contract.output);
 if(!owned)return;
 const audit=observation.inputAudit,original=audit?.parameters?.original?.input,relocated=audit?.parameters?.relocated?.input;
 if(!['MATCH','PARTIAL'].includes(audit?.status)||!Array.isArray(original)||JSON.stringify(original)!==JSON.stringify(relocated)||
    !original.every(item=>typeof item?.riscd==='string'&&item.riscd.length<=120&&item.riscd.length>0))return;
 const rawKeys=new Set(original.map(item=>item.riscd));
 const identifier=(row:unknown)=>{
  if(!Array.isArray(row)||row.length!==slots.length)return;
  if(stage)return row[stageSlots[0]]===stage?row[executionSlots[0]]:undefined;
  if(field==='riscd')return row[1]?.riscd;
  if(field==='tuple slot 1')return row[0];
  if(field==='tuple slot 2')return row[1];
  if(!Array.isArray(row[1])||!Array.isArray(row[2])||row[1].length!==row[2].length||row[1].filter(stage=>stage==='trimmed').length!==1)return;
  const member=row[2][row[1].indexOf('trimmed')];
  if(Array.isArray(member)&&member.length===2)return member[0];
 };
 const inventory=record.values.length===1&&record.values[0];
 const invalid=dictionary&&inventory&&typeof inventory==='object'&&!Array.isArray(inventory)?
  Object.entries(inventory).find(([,value])=>value&&typeof value==='object'&&Object.hasOwn(value,'riscd')&&rawKeys.has((value as {riscd:unknown}).riscd)):undefined;
 const example=invalid?(invalid[1] as {riscd:string}).riscd:record.values.map(identifier).find((value:unknown)=>rawKeys.has(value));
 if(!example)return;
 const observedField=invalid?`inventory[${JSON.stringify(invalid[0])}].riscd`:field;
 return{code:'RAW_IDENTIFIER_IN_PROCESSED_FIELD',status:'FAIL',output:contract.output,workflow:record.workflow,source,
  requirement:{requestId:request.id,sha256:request.sha256,start:requirement.index,end:requirement.index+requirement[0].length,quote:requirement[0]},
  detail:`${contract.output} reports ${example} in ${observedField}. That exact identifier belongs to a supplied raw input record.`,
  observed:{field:observedField,rawIdentifier:example,...(stage?{stage}:{})},
  nextAction:stage?`In the ${stage} projection, carry the processed RISCD from the producer record that supplied its files. Keep the original rows unchanged.`:
   'At this projection, carry the processed identity from the same producer record as the files. Keep the dataset owner and Path, and check the new receipt.'};
}

/** Use the original execution ID in this same row as a witness for its dataset key. */
async function abbreviatedRawDataset(observation:any,contract:OutputStructureContract,record:any,source:WorkflowRepairFinding['source']):Promise<WorkflowRepairFinding|undefined>{
 const shape=contract.shape;
 if(contract.conflict||record.output!==contract.output||record.truncated===true||
    (record.count!==undefined&&record.count!==record.values.length)||observation.observationCoverage?.complete!==true||
    shape.kind!=='tuple'||shape.items.length!==3)return;
 const [key,originalId,files]=shape.items;
 if(!datasetRole(key)||originalId.kind!=='scalar'||!/^(?:original|raw) RISCD$/i.test(originalId.label??'')||
    files.kind!=='list'||!['path','file'].includes(files.item.kind))return;
 const audit=observation.inputAudit,original=audit?.parameters?.original?.input,relocated=audit?.parameters?.relocated?.input;
 if(!['MATCH','PARTIAL'].includes(audit?.status)||!Array.isArray(original)||JSON.stringify(original)!==JSON.stringify(relocated))return;
 for(const row of record.values){
  if(!Array.isArray(row)||row.length!==3||typeof row[0]!=='string'||!/^\d{1,20}$/.test(row[0])||typeof row[1]!=='string'||
     !Array.isArray(row[2])||row[2].length===0||original.filter(input=>input?.riscd===row[1]).length!==1)continue;
  const expected=datasetIdentity(row[1],true);
  if(expected!=='DS'+row[0]||await datasetIdentityAuthorityIssue())continue;
  return {code:'DELIVERY_IDENTITY_MISMATCH',status:'FAIL',output:contract.output,observedOutput:record.output,workflow:record.workflow,
   requirement:contract.authority,source,detail:`${record.output} emitted the abbreviated key ${row[0]}. The verified source identifier in the same row resolves to ${expected}.`,
   observed:{field:'[0]',actual:row[0],expected,originalIdentifier:row[1]},
   nextAction:'Use the dataset key from the verified extractKey interface for the first field. Keep the original execution identifier and its file list unchanged.'};
 }
}

interface DeliveryPort {port:string;line:number;declaration:string}
interface ProducerOutput {path:string;sha256:string;component:string;definitionName:string;definitionStart:number;kind:'process_definition'|'workflow_definition';consumed:DeliveryPort;otherNamedPorts:DeliveryPort[];receiver:NonNullable<WorkflowRepairFinding['source']>;passthrough:boolean;legacyEmitBody:boolean;upstream?:ProducerOutput}
interface PredicateSite {
 operator:'filter'|'until'|'branch';operation:'=='|'!='|'contains';key:string;field:(number|string)[];
 selector:string;expression:string;startByte:number;startLine:number;
}
interface DeliveryHead {
 text:string;startByte:number;startLine:number;transforms:number;component?:string;port?:string;
 selector?:PredicateSite;branch?:{port:string;site:PredicateSite};
 mixedPorts?:{binding:string;ports:string[]};multiMapPorts?:string[];pairedInputs?:[DeliveryHead,DeliveryHead];
}
interface DeliveryBinding {name:string;startByte:number;endByte:number;head?:DeliveryHead|null}
interface DeliveryFlow {bindings:DeliveryBinding[];emissions:DeliveryBinding[];conditional:string[]}
const portReceiver=/^([A-Za-z_]\w*)\s*(?:\.\s*out|\([^()\r\n]*\))\s*\.\s*([A-Za-z_]\w*)\b/;
function deliveryBindingBefore(flow:DeliveryFlow,name:string,before:number){
 if(flow.conditional.includes(name))return;
 const found=flow.bindings.filter(item=>item.name===name);
 if(found.length===1&&found[0].endByte<=before)return found[0].head;
}
/** A matching logged guard can prove that a successful native exit bypassed
 * the requested workflow. Unobserved and allowed empty deliveries are separate. */
export async function observedEntryInputGuard(cwd:string,entry:string,entrySha256:string,analysis:any,parameters:Record<string,unknown>,
 stdout:string,stderr:string,contracts:readonly OutputStructureContract[],request=''):Promise<WorkflowRepairFinding|undefined>{
 if(analysis.invoked?.length!==1)return;
 const [owner]=analysis.invoked??[];
 const required=contracts.filter(contract=>!contract.conflict&&!contract.emptyAllowed&&contract.requiredName&&
  (contract.minRecords??0)>0&&emitted(owner).some((port:any)=>port.name===contract.output));
 if(!required.length)return;
 const lines=new Set((stdout+'\n'+stderr).split(/\r?\n/).flatMap(line=>/^\s*WARN(?:ING)?:\s*(.+?)\s*$/.exec(line)?.[1]??[]));
 if(!lines.size)return;
 const tree=await inspectNextflowDelivery(cwd,entry);
 if(tree.status!=='ANALYSED'||!Array.isArray(tree.guardParameterDefaults)||tree.sourceSha256!==entrySha256)return;
 const entries=tree.definitions.filter((item:any)=>item.type==='workflow_definition'&&!item.name&&!item.hasError);
 const flow=entries.length===1?entries[0].controlFlow:undefined;
 const calls=flow?.calls.filter((call:any)=>call.function===owner.name);
 if(calls?.length!==1||!calls[0].unconditional||flow.unknown.length||!entries[0].deliveryFlow)return;
 const guards=flow.inputGuards?.filter((guard:any)=>guard.endByte<=calls[0].startByte&&lines.has(guard.message));
 if(guards?.length!==1)return;
 const [guard]=guards;
 const text=await readText(cwd,entry);
 if(createHash('sha256').update(text).digest('hex')!==entrySha256||text.split(guard.message).length!==2)return;
 const referenced=guard.operands.map((operand:string)=>{
  if(operand.includes('.'))return operand;
  const head=deliveryBindingBefore(entries[0].deliveryFlow,operand,guard.startByte);
  return head?.transforms===0?head.text:undefined;
 });
 if(referenced.some((value:unknown)=>typeof value!=='string'||!/^params\.[A-Za-z_]\w*$/.test(value)))return;
 const missing=[...new Set<string>(referenced.filter((name:string)=>{
  const key=name.slice(7);
  const defaults=tree.guardParameterDefaults.filter((setting:any)=>setting.name===key);
  return parameters[key]==null&&(defaults.length===0||defaults.length===1&&defaults[0].type==='null_literal');
 }))];
 if(!missing.length)return;
 const draft=Buffer.from(text),[contract]=required;
 return {code:'INPUT_PARAMETER_UNAVAILABLE',status:'FAIL',output:contract.output,workflow:owner.name,
  source:{path:entry,line:guard.startLine,sha256:entrySha256,expression:draft.subarray(guard.startByte,guard.endByte).toString().slice(0,320)},
  requirement:contract.authority,
  detail:`The entry logged its missing-input guard and returned before calling ${owner.name}. The supplied run has no value for ${missing.join(', ')}.`,
  observed:{missing,suppliedShapes:firstEntryParameterPreview(parameters,request)},
  nextAction:`Bind the caller to the actual supplied inputs before invoking ${owner.name}. Retain a meaningful guard for genuinely missing inputs and verify the required ${contract.output} delivery.`};
}
async function producerOutput(cwd:string,workflow:any,output:string,remaining=3,expressionOverride?:string|DeliveryHead,parsed?:any):Promise<ProducerOutput|undefined>{
 if(!remaining||!workflow.sourcePath)return;
 const importer=parsed??await inspectNextflowDelivery(cwd,workflow.sourcePath).catch(()=>undefined);
 if(importer?.status!=='ANALYSED'||importer.sourceSha256!==workflow.sourceSha256)return;
 const definition=importer.definitions?.find((item:any)=>item.type==='workflow_definition'&&item.startByte===workflow.startByte&&item.name===(workflow.exportedName??workflow.name));
 const flow:DeliveryFlow|undefined=definition?.deliveryFlow;
 if(!flow||definition.hasError)return;
 const bindingBefore=(name:string,before:number)=>{
  if(definition.bindings?.some((item:any)=>item.kind==='take'&&item.name===name))return;
  return deliveryBindingBefore(flow,name,before);
 };
 const ports=flow.emissions.filter(item=>item.name===output);
 const emit=ports.length===1?ports[0]:undefined;
 const start=typeof expressionOverride==='string'?
  {text:expressionOverride,startByte:definition.endByte,startLine:definition.startLine,transforms:0}:expressionOverride;
 let head:DeliveryHead|null|undefined=start??(emit&&
  (emit.head??(emitted(definition).some((item:any)=>item.name===output&&item.value)?undefined:bindingBefore(output,definition.endByte))));
 let passthrough=true;
 for(let depth=0;head&&depth<8;depth++){
  passthrough&&=head.transforms===0;
  const expression=head.text.trim();
  const before=head===emit?.head?definition.endByte:head.startByte;
  if(head.mixedPorts){
   const mix=head.mixedPorts;
   const input=bindingBefore(mix.binding,before);
   if(!input?.multiMapPorts||mix.ports.some(name=>!input.multiMapPorts!.includes(name)))return;
   head=input;
   continue;
  }
  const member=/^([A-Za-z_]\w*)\s*\.\s*([A-Za-z_]\w*)$/.exec(expression);
  const handle=member&&bindingBefore(member[1],before);
  if(member&&handle&&handle.multiMapPorts?.includes(member[2])){
   // Follow a declared projection to its input; observation still has to
   // establish the actual delivered task-owned files.
   passthrough=false;
   head=handle;
   continue;
  }
  const componentHead=head.port?head:handle?.transforms===0&&!handle.port?handle:undefined;
  const component=componentHead?.component&&importer.calls?.some((site:any)=>site.startByte===componentHead.startByte&&
   site.function===componentHead.component&&!site.possibleLocalBinding)?componentHead.component:undefined;
  const literal=portReceiver.exec(expression);
  const port=literal?.[0]===expression?literal:component&&head.port?[expression,component,head.port]:
   component&&member?[expression,component,member[2]]:undefined;
  if(port){
   const matches=(importer.includes??[]).flatMap((include:any)=>!include.hasError&&include.module?.startsWith('.')?
    include.items.filter((item:any)=>(item.alias??item.name)===port[1]).map((item:any)=>({module:include.module,name:item.name})):[]);
   if(matches.length>1)return;
   const base=matches.length?relative(cwd,resolve(cwd,dirname(workflow.sourcePath),matches[0].module)):workflow.sourcePath;
   const paths=matches.length?[base,base+'.nf',base+'/main.nf']:[base];
   for(const path of paths){
    const source=await readText(cwd,path).catch(()=>undefined);
    if(!source)continue;
    const tree=path===workflow.sourcePath?importer:await inspectNextflowDelivery(cwd,path).catch(()=>undefined);
    if(tree?.status!=='ANALYSED'||tree.sourceSha256!==createHash('sha256').update(source).digest('hex'))return;
    const definitions=tree.definitions?.filter((item:any)=>item.name===(matches[0]?.name??port[1])&&['process_definition','workflow_definition'].includes(item.type));
    if(definitions?.length!==1)return;
    const [producer]=definitions;
    const section=producer.sections.find((item:any)=>['emit_section','output_section'].includes(item.type));
    const bytes=Buffer.from(source);
    const declared=(section?.entries??[]).flatMap((entry:any)=>{
     const declaration=bytes.subarray(entry.startByte,entry.endByte).toString('utf8');
     const label=entry.port??entry.name??/[,\s]emit\s*:\s*([A-Za-z_]\w*)\s*\)?\s*$/.exec(declaration)?.[1];
     return label?[{port:label,line:entry.startLine,declaration:declaration.trim().slice(0,320)}]:[];
    });
    const consumed=declared.filter((item:any)=>item.port===port[2]);
    if(consumed.length!==1)return;
    const upstream=producer.type==='workflow_definition'?
     await producerOutput(cwd,{...producer,sourcePath:path,sourceSha256:tree.sourceSha256},port[2],remaining-1,undefined,tree):undefined;
    const legacyEmitBody=definition.sections.some((section:any)=>section.type==='emit_section'&&section.entries?.some((item:any)=>
     item.type==='expression_statement'&&item.startByte<=head!.startByte&&head!.startByte<item.endByte));
    return {path,sha256:tree.sourceSha256,component:port[1],definitionName:producer.name,definitionStart:producer.startByte,
     kind:producer.type,consumed:consumed[0],receiver:location(workflow,head.startLine,expression),passthrough,legacyEmitBody,
     otherNamedPorts:declared.filter((item:any)=>item.port!==port[2]),upstream};
   }
   return;
  }
  head=namePattern.test(expression)?bindingBefore(expression,before):undefined;
 }
}

/** Qualify both arms of a directly bound cross. Task receipts determine file
 * ownership later, so this never infers which output values survived. */
async function pairedDeliveryProducers(cwd:string,workflow:any,output:string){
 const parsed=await inspectNextflowDelivery(cwd,workflow.sourcePath).catch(()=>undefined);
 if(parsed?.status!=='ANALYSED'||parsed.sourceSha256!==workflow.sourceSha256)return [];
 const owner=parsed.definitions?.find((item:any)=>item.type==='workflow_definition'&&item.startByte===workflow.startByte&&
  item.name===(workflow.exportedName??workflow.name)&&!item.hasError);
 const flow:DeliveryFlow|undefined=owner?.deliveryFlow;
 if(!flow)return [];
 const ports=flow.emissions.filter(item=>item.name===output);
 if(ports.length!==1)return [];
 const emit=ports[0];
 let head=emit.head??deliveryBindingBefore(flow,output,owner.endByte),before=owner.endByte;
 for(let depth=0;head&&depth<8;depth++){
  if(head.pairedInputs){
   const arms=await Promise.all(head.pairedInputs.map(input=>producerOutput(cwd,workflow,output,4,input,parsed)));
   const [left,right]=arms;
   return left&&right&&left.component!==right.component?[left,right]:[];
  }
  if(!namePattern.test(head.text)||head.startByte>=before)return [];
  before=head.startByte;
  head=deliveryBindingBefore(flow,head.text,before);
 }
 return [];
}

interface RequestedComponentPort {
 library:string;
 component:string;
 port?:string;
 peer:string;
 projectionOutput?:string;
 workflow:string;
 allowAlias:boolean;
 allowEmptyDelivery?:boolean;
 parseFromPort:boolean;
 completeFastqAuthority?:OutputStructureContract['authority'];
 parseOnly?:boolean;
 excludeOriginalPaths?:boolean;
 stage?:{label:string;stageIndex:number;fileIndex:number;arity:number};
 dictionaryField?:string;
 originalProcessedPair?:boolean;
 authority:OutputStructureContract['authority'];
}

/** Absence is conclusive only when the reachable public owner exposes the
 * peer alone. A differently named companion may still be a valid alias. */
export function missingComponentCompanion(rule:RequestedComponentPort,owner:RequestedWorkflowInterface|undefined):WorkflowRepairFinding|undefined{
 if(!rule.port||rule.projectionOutput||rule.parseOnly||owner?.status!=='RESOLVED'||
    owner.name!==rule.workflow||!owner.sourceLine)return;
 const outputs=[...new Set(owner.outputs.filter(name=>namePattern.test(name)))];
 if(outputs.length!==1||outputs[0]!==rule.peer)return;
 return {code:'MISSING_REQUIRED_EMIT',status:'FAIL',output:rule.port,workflow:owner.name,requirement:rule.authority,
  source:{path:owner.sourcePath,sha256:owner.sourceSha256,line:owner.sourceLine},
  detail:`${owner.name} emits ${rule.peer} but provides no separate delivery from ${rule.component}.${rule.port}.`,
  nextAction:`In ${owner.name}, expose the actual ${rule.component}.${rule.port} channel as a second emit beside ${rule.peer}. Preserve the existing projection and forward the same producer channel through the caller.`};
}

/** A documented raw workflow interface cannot be satisfied by its caller
 * passing a processed port. Resolve only one direct caller and pinned source. */
export async function processedInputToRawWorkflow(cwd:string,entry:string,entrySha256:string,requests:readonly WorkflowRequest[],rule:RequestedComponentPort,analysis?:any):Promise<WorkflowRepairFinding|undefined>{
 const request=requests.at(-1);
 if(!request||!rule.port||createHash('sha256').update(request.text).digest('hex')!==request.sha256)return;
 const declarations=[...request.text.matchAll(/(?:^|[.!?]\s+|\n\nPublic interface clarification:\s*)(Pass raw records to ([A-Za-z_]\w*) as ([A-Za-z_]\w*))(?=\.|$)/g)];
 if(declarations.length!==1||declarations[0][2]!==rule.workflow)return;
 const [ ,quote,workflow,take]=declarations[0];
 const takesAuthority=requestedWorkflows([request.text]).filter(item=>item.name===workflow).map(item=>item.takes.trim())
  .filter(text=>/^[A-Za-z_]\w*(?:(?:\s+(?:then|and)\s+|,\s*(?:and\s+)?)[A-Za-z_]\w*)*$/.test(text))
  .map(text=>text.split(/\s+(?:then|and)\s+|,\s*(?:and\s+)?/));
 if(!takesAuthority.some(names=>names.includes(take)))return;
 const tree=await inspectNextflowDelivery(cwd,entry);
 if(tree.status!=='ANALYSED'||tree.sourceSha256!==entrySha256)return;
 const entries=tree.definitions.filter((item:any)=>item.type==='workflow_definition'&&!item.name&&!item.hasError);
 const flow=entries.length===1?entries[0].controlFlow:undefined;
 if(!flow||flow.unknown.length||flow.returns.length)return;
 const sites=flow.calls.filter((call:any)=>call.function===workflow);
 const matching=tree.calls.filter((call:any)=>call.function===workflow&&call.workflow===null&&!call.hasError&&!call.possibleLocalBinding);
 if(sites.length!==1||!sites[0].unconditional||matching.length!==1||sites[0].startByte!==matching[0].startByte)return;
 const resolved=analysis??await inspectObservedWorkflows(cwd,entry);
 const owners=resolved?.invoked?.filter((item:any)=>item.name===workflow&&!item.hasError)??[];
 const takes=owners.length===1?owners[0].bindings?.filter((item:any)=>item.kind==='take'):[];
 if(!takes?.length||takes.filter((item:any)=>item.name===take).length!==1||
    !takesAuthority.some(names=>names.length===takes.length&&names.every((name,index)=>name===takes[index].name)))return;
 const source=await readText(cwd,entry);
 if(createHash('sha256').update(source).digest('hex')!==entrySha256)return;
 const [call]=matching,bytes=Buffer.from(source);
 const span=call.positionalArgumentSpans?.length===takes.length?call.positionalArgumentSpans[takes.findIndex((item:any)=>item.name===take)]:undefined;
 const argument=span?bytes.subarray(span.startByte,span.endByte).toString().trim():undefined;
 if(!argument||!/^\w+(?:\.\w+)*$/.test(argument))return;
 const producer=await producerOutput(cwd,{...entries[0],sourcePath:entry,sourceSha256:entrySha256},'',4,
  {text:argument,startByte:call.startByte,startLine:call.startLine,transforms:0},tree);
 if(!producer||producer.consumed.port!==rule.port)return;
 let component:ProducerOutput|undefined=producer;
 while(component&&component.definitionName.toLowerCase()!==rule.component.toLowerCase())component=component.upstream;
 if(!component)return;
 const approved=[...new Set((await Promise.all([rule.component,component.definitionName].map(name=>
  approvedDeclarationPaths(name,config.publicSources,rule.library.toLowerCase())))).flatMap(paths=>paths??[]))];
 if(approved.length!==1||await readText(config.publicSources,approved[0]).then(text=>createHash('sha256').update(text).digest('hex'),()=>undefined)!==component.sha256)return;
 const start=declarations[0].index!+declarations[0][0].indexOf(quote);
 return {code:'PROCESSED_INPUT_TO_RAW_WORKFLOW',status:'FAIL',output:rule.projectionOutput??rule.peer,workflow,
  source:{path:entry,line:call.startLine,sha256:entrySha256,expression:bytes.subarray(call.startByte,call.endByte).toString().slice(0,320)},
  requirement:{requestId:request.id,sha256:request.sha256,start,end:start+quote.length,quote},
  observed:{take,argument,producer:component.definitionName,port:producer.consumed.port},
  detail:`${workflow} takes ${take}, but this caller passes the processed ${producer.consumed.port} output instead of the requested raw records.`,
  nextAction:`Pass the original input channel to ${workflow} in the ${take} position. Keep the other inputs in place. Have ${workflow} invoke or delegate to the approved producer and expose the requested views from its processed result.`};
}

/** Give reusable workflows the records supplied by their caller. Match the
 * exact loader call and verified staged loader rather than a spelling. */
export async function ignoredRawWorkflowInput(cwd:string,entry:string,entrySha256:string,request:WorkflowRequest,analysis:any):Promise<WorkflowRepairFinding|undefined>{
 const producer=/\b(?:run|trim|prepare) IZS ([A-Za-z_]\w*) on (?:both|all|the supplied)\b/i.exec(request.text);
 if(!producer||createHash('sha256').update(request.text).digest('hex')!==request.sha256)return;
 const specs=requestedWorkflows([request.text]).filter(item=>/^raw_(?:reads|inputs|records)(?:\s+then\s+[A-Za-z_]\w*)*$/.test(item.takes));
 const names=new Set(specs.map(item=>item.name));
 if(names.size!==1)return;
 const [spec]=specs,owners=analysis?.invoked?.filter((item:any)=>(item.exportedName??item.name)===spec.name&&!item.hasError)??[];
 if(owners.length!==1||analysis.tree?.sourceSha256!==entrySha256)return;
 const [owner]=owners;
 const declared=owner.bindings?.filter((item:any)=>item.kind==='take').map((item:any)=>item.name);
 const takes=spec.takes.split(/\s+then\s+/),[raw]=takes;
 if(JSON.stringify(declared)!==JSON.stringify(takes))return;
 const path=owner.sourcePath,tree=analysis.sourceTrees.get(path),text=await readText(cwd,path);
 if(tree?.status!=='ANALYSED'||tree.sourceSha256!==owner.sourceSha256||createHash('sha256').update(text).digest('hex')!==owner.sourceSha256)return;
 const bytes=Buffer.from(text),body=owner.sections?.filter((section:any)=>section.type!=='take_section')
  .map((section:any)=>bytes.subarray(section.startByte,section.endByte).toString()).join('\n');
 if(!body||new RegExp('\\b'+raw+'\\b').test(body)||owner.controlFlow?.unknown?.length)return;
 const imports=tree.includes.flatMap((item:any)=>item.items.map((binding:any)=>({...binding,module:item.module})));
 const loaders=imports.filter((item:any)=>item.name==='getInput'&&item.module?.startsWith('.'));
 if(loaders.length!==1)return;
 const [loader]=loaders,alias=loader.alias??loader.name;
 if(imports.filter((item:any)=>(item.alias??item.name)===alias).length!==1||
    tree.definitions.some((item:any)=>item.name===alias)||owner.bindings?.some((item:any)=>item.name===alias))return;
 const helper=relative(cwd,resolve(cwd,dirname(path),loader.module));
 if(await readText(cwd,helper.endsWith('.nf')?helper:helper+'.nf').then(value=>createHash('sha256').update(value).digest('hex'),()=>undefined)!==izsInputLoaderSha256)return;
 const deliveryTree=await inspectNextflowDelivery(cwd,path);
 if(deliveryTree.status!=='ANALYSED'||deliveryTree.sourceSha256!==owner.sourceSha256)return;
 const calls=deliveryTree.calls.filter((call:any)=>call.workflow===(owner.exportedName??owner.name)&&!call.hasError&&!call.possibleLocalBinding&&!call.receiver);
 const loadersCalled=calls.filter((call:any)=>call.callee?.name===alias&&call.positionalArgumentSpans?.length===0);
 if(loadersCalled.length!==1)return;
 const [call]=loadersCalled;
 const consumers=calls.filter((item:any)=>item.positionalArgumentSpans?.some((span:any)=>span.startByte===call.startByte&&span.endByte===call.endByte));
 if(consumers.length!==1)return;
 const target=imports.filter((item:any)=>(item.alias??item.name)===consumers[0].callee?.name&&item.module?.startsWith('.'));
 if(target.length!==1)return;
 const symbol=String(target[0].name).toLowerCase(),tool=producer[1].toLowerCase();
 if(symbol!==tool&&!symbol.endsWith('__'+tool))return;
 const component=relative(cwd,resolve(cwd,dirname(path),target[0].module));
 const staged=await readText(cwd,component.endsWith('.nf')?component:component+'.nf');
 const approved=await approvedDeclarationPaths(target[0].name,config.publicSources,'izs');
 if(approved?.length!==1||staged!==await readText(config.publicSources,approved[0]))return;
 const expression=bytes.subarray(call.startByte,call.endByte).toString(),start=request.text.indexOf(spec.requestQuote);
 if(start<0||await readText(cwd,entry).then(source=>createHash('sha256').update(source).digest('hex'),()=>undefined)!==entrySha256)return;
 return {code:'PROCESSED_INPUT_TO_RAW_WORKFLOW',status:'FAIL',output:spec.emit,workflow:spec.name,
  source:location(owner,call.startLine,expression),
  requirement:{requestId:request.id,sha256:request.sha256,start,end:start+spec.requestQuote.length,quote:spec.requestQuote},
  detail:`${spec.name} declares ${raw} but bypasses that argument by loading project-wide inputs inside the workflow.`,
  nextAction:`Replace ${expression} inside ${spec.name} with ${raw}. Keep the caller’s input setup and the other workflow arguments.`};
}

export function directComponentRequirement(request:WorkflowRequest|undefined){
 if(!request||createHash('sha256').update(request.text).digest('hex')!==request.sha256)return;
 const matches=[...request.text.matchAll(/(?:^|(?:[.!?]\s+)|\n\nPublic interface clarification:\s*)((Return records unchanged|Repeat each complete record exactly twice|Select the final complete arrival using last) from the ([A-Za-z][\w-]*) ([A-Za-z_]\w*) port ([A-Za-z_]\w*) as ([A-Za-z_]\w*))(?=\.|$)/g)];
 if(matches.length!==1)return;
 const [whole,quote,action,library,component,port,output]=matches[0];
 const start=matches[0].index+whole.indexOf(quote);
 return {library:library.toLowerCase(),component,port,output,copies:action.startsWith('Repeat')?2:undefined,
  arrival:action.startsWith('Select')?'last' as const:undefined,
  authority:{requestId:request.id,sha256:request.sha256,start,end:start+quote.length,quote}};
}

export function requestedComponentConnections(request:WorkflowRequest|undefined){
 if(!request||createHash('sha256').update(request.text).digest('hex')!==request.sha256)return [];
 const matches=[...request.text.matchAll(/(?:^|[.!?]\s+|\n\nPublic interface clarification:\s*)(Connect the ([A-Za-z][\w-]*) ([A-Za-z_]\w*) port ([A-Za-z_]\w*) to ([A-Za-z_]\w*) take ([A-Za-z_]\w*))(?=\.|$)/g)];
 if(matches.length>6)return [];
 return matches.map(match=>{
  const [whole,quote,library,producer,port,consumer,take]=match;
  const start=match.index+whole.indexOf(quote);
  return {library:library.toLowerCase(),producer,port,consumer,take,
   authority:{requestId:request.id,sha256:request.sha256,start,end:start+quote.length,quote}};
 }).filter((rule,_,rules)=>rules.filter(other=>other.consumer===rule.consumer&&other.take===rule.take).length===1);
}

export function requestedComponentUse(request:WorkflowRequest|undefined){
 if(!request||createHash('sha256').update(request.text).digest('hex')!==request.sha256)return [];
 const matches=[...request.text.matchAll(/(?:^|[.!?]\s+|\n\nPublic interface clarification:\s*)(Use the ([A-Za-z][\w-]*) ([A-Za-z_]\w*) component for the requested report)(?=\.|$)/g)];
 if(matches.length>6)return [];
 return matches.map(match=>{
  const [whole,quote,library,component]=match,start=match.index+whole.indexOf(quote);
  return {library:library.toLowerCase(),component,authority:{requestId:request.id,sha256:request.sha256,start,end:start+quote.length,quote}};
 });
}

type ComponentConnection=ReturnType<typeof requestedComponentConnections>[number];
type ConnectionProof={rule:ComponentConnection;status:'PASS'|'FAIL'|'BLOCKED';detail:string;finding?:WorkflowRepairFinding};

/** Qualify an explicit producer-to-take connection. Scope this check to
 * source wiring. Native execution and report artifacts still need receipts. */
export async function inspectComponentConnections(cwd:string,entry:string,entrySha256:string,rules:readonly ComponentConnection[],analysis?:any,
 observed?:{copy:string;receipt:ObservedExecution}):Promise<ConnectionProof[]>{
 if(!rules.length)return [];
 const inspected=analysis??await inspectObservedWorkflows(cwd,entry);
 const results:ConnectionProof[]=[];
 const entryTree=inspected.tree;
 const sourceSha=(project:string,path:string)=>readText(project,path).then(text=>createHash('sha256').update(text).digest('hex'),()=>undefined);
 const matches=async(path:string,sha256:string)=>await sourceSha(cwd,path)===sha256&&
  (!observed||path===entry||await observedModuleMatches(observed.copy,path,sha256,observed.receipt));
 if(entryTree?.status!=='ANALYSED'||entryTree.sourceSha256!==entrySha256||await sourceSha(cwd,entry)!==entrySha256)return results;
 const sources=new Map<string,Promise<{path:string;sha256:string}|undefined>>();
 const approved=(library:string,name:string)=>{
  const key=library+':'+name;
  if(!sources.has(key))sources.set(key,(async()=>{
   const paths=await approvedDeclarationPaths(name,config.publicSources,library);
   if(paths?.length!==1)return;
   const [path]=paths,sha256=await sourceSha(config.publicSources,path);
   if(sha256)return {path,sha256};
  })());
  return sources.get(key)!;
 };
 // Keep the search on direct, unconditional workflow scopes. A more complex
 // delegating wrapper remains unverified unless its call is resolved here.
 const outer=inspected.entryNode,flow=outer?.controlFlow;
 if(!outer||flow?.unknown?.length||flow?.returns?.length)return results;
 const owners=[
  {...outer,sourcePath:entry,sourceSha256:entrySha256},
  ...inspected.invoked.filter((owner:any)=>flow?.calls?.filter((site:any)=>site.function===owner.name).length===1&&
   flow.calls.some((site:any)=>site.function===owner.name&&site.unconditional)),
 ];
 const parsed=new Map<string,Promise<any>>();
 const declared=async(path:string)=>{if(!parsed.has(path))parsed.set(path,inspectNextflowDelivery(cwd,path));return parsed.get(path)!;};
 for(const rule of rules){
  const blocked:ConnectionProof={rule,status:'BLOCKED',detail:`The direct source connection to ${rule.consumer}.${rule.take} could not be resolved.`};
  const [from,to]=await Promise.all([approved(rule.library,rule.producer),approved(rule.library,rule.consumer)]);
  if(!from||!to){results.push(blocked);continue;}
  const locations=[];
  for(const owner of owners){
   const tree=await declared(owner.sourcePath);
   if(tree.status!=='ANALYSED'||tree.sourceSha256!==owner.sourceSha256||owner.hasError)continue;
   const imports=tree.includes.flatMap((group:any)=>group.items.filter((item:any)=>item.name===rule.consumer)
    .map((item:any)=>({module:group.module,alias:item.alias??item.name,hasError:group.hasError})));
   for(const binding of imports){
    if(binding.hasError||typeof binding.module!=='string'||!binding.module.startsWith('.'))continue;
    if(tree.definitions.some((definition:any)=>definition.name===binding.alias)||
       tree.includes.flatMap((group:any)=>group.items).filter((item:any)=>(item.alias??item.name)===binding.alias).length!==1)continue;
    const base=relative(cwd,resolve(cwd,dirname(owner.sourcePath),binding.module));
    const options=await Promise.all([base,base+'.nf',base+'/main.nf'].map(async path=>({path,sha256:await sourceSha(cwd,path)})));
    const resolved=options.filter(candidate=>candidate.sha256);
    if(resolved.length!==1||!resolved[0].sha256)continue;
    const sites=tree.calls.filter((call:any)=>call.inWorkflow&&call.workflow===(owner.exportedName??owner.name)&&
     !call.hasError&&!call.receiver&&!call.possibleLocalBinding&&call.function===binding.alias);
    for(const call of sites)if(owner.controlFlow?.calls?.some((site:any)=>site.startByte===call.startByte&&site.unconditional))
     locations.push({call,owner,tree,module:{path:resolved[0].path,sha256:resolved[0].sha256}});
   }
  }
  if(locations.length!==1){
   if(!locations.length){
    const closed=await closedSourceWithoutComponent(cwd,entry,entryTree,rule.consumer);
    if(closed&&(await Promise.all([...closed].map(([path,sha256])=>matches(path,sha256)))).every(Boolean)){
     const detail=`The resolved source has no approved ${rule.consumer} call required by the request.`;
     results.push({rule,status:'FAIL',detail,finding:{code:'MISSING_COMPONENT_IMPORT',status:'FAIL',
      requirement:rule.authority,detail,source:location(owners[0],outer.startLine),
      nextAction:`Stage ${to.path}. Connect the approved ${rule.producer}.${rule.port} result to its ${rule.take} input.`}});
     continue;
    }
   }
   results.push(blocked);continue;
  }
  const [{call,owner,tree,module}]=locations;
  const {path,sha256}=module;
  const consumer=await declared(path);
  const definitions=consumer.definitions?.filter((item:any)=>item.type==='workflow_definition'&&item.name===rule.consumer&&!item.hasError)??[];
  if(sha256!==to.sha256){
   if(definitions.length!==1||consumer.status!=='ANALYSED'||consumer.sourceSha256!==sha256||
      !await matches(owner.sourcePath,owner.sourceSha256)||!await matches(path,sha256)){results.push(blocked);continue;}
   const detail=`The ${rule.consumer} call resolves to ${path}, whose source differs from the approved module ${to.path}.`;
   results.push({rule,status:'BLOCKED',detail,finding:{code:'MODIFIED_APPROVED_COMPONENT',status:'INVESTIGATE',
    requirement:rule.authority,detail,source:location(owner,call.startLine,rule.consumer),
    nextAction:`Check the module against ${to.path}. If this is an unrequested rewrite, restore the approved source and adapt the ${rule.take} argument at the caller. Keep the existing inputs and outputs.`}});
   continue;
  }
  const takes=definitions.length===1&&consumer.status==='ANALYSED'&&consumer.sourceSha256===to.sha256?
   definitions[0].bindings.filter((binding:any)=>binding.kind==='take'):[];
  const index=takes.findIndex((take:any)=>take.name===rule.take);
  const argument=index>=0&&call.positionalArgumentSpans?.length===takes.length?call.positionalArgumentSpans[index]:undefined;
  const bytes=argument&&Buffer.from(await readText(cwd,owner.sourcePath));
  if(!bytes||createHash('sha256').update(bytes).digest('hex')!==owner.sourceSha256){results.push(blocked);continue;}
  const expression=bytes.subarray(argument.startByte,argument.endByte).toString().trim().replace(/\s*\.\s*/g,'.');
  const plain=/^[A-Za-z_]\w*(?:\.\w+)*$/.test(expression);
  const inline=/^[A-Za-z_]\w*\([^()\r\n]*\)\.[A-Za-z_]\w*$/.test(expression);
  if(!plain&&!inline){results.push(blocked);continue;}
  const source=await producerOutput(cwd,owner,'',4,{text:expression,startByte:argument.startByte,startLine:argument.startLine,transforms:0},tree);
  if(!source?.passthrough){results.push(blocked);continue;}
  const producerSites=owner.controlFlow?.calls?.filter((site:any)=>site.function===source.component)??[];
  const prior=producerSites.length===1&&producerSites[0].unconditional&&producerSites[0].endByte<=call.startByte;
  const nested=inline&&producerSites.length===1&&producerSites[0].unconditional&&producerSites[0].startByte===argument.startByte&&
   producerSites[0].endByte<argument.endByte;
  if(!prior&&!nested){results.push(blocked);continue;}
  const revisions=new Map([[owner.sourcePath,owner.sourceSha256],[path,to.sha256]]);
  for(let link:ProducerOutput|undefined=source;link;link=link.upstream)revisions.set(link.path,link.sha256);
  if(!(await Promise.all([...revisions].map(([path,sha256])=>matches(path,sha256)))).every(Boolean)){results.push(blocked);continue;}
  const locationForCall=location(owner,call.startLine,expression);
  let link:ProducerOutput|undefined=source;
  while(link?.passthrough&&!(link.definitionName===rule.producer&&link.consumed.port===rule.port&&link.sha256===from.sha256))link=link.upstream;
  if(link?.passthrough){
   results.push({rule,status:'PASS',detail:`The source wires ${rule.producer}.${rule.port} to ${rule.consumer}.${rule.take}.`});
   continue;
  }
  if(link){results.push(blocked);continue;}
  const detail=`${rule.consumer} takes ${expression} for ${rule.take}, from ${source.definitionName}.${source.consumed.port}. The request requires ${rule.producer}.${rule.port}.`;
  results.push({rule,status:'FAIL',detail,finding:{code:'WRONG_DELIVERY_PRODUCER',status:'FAIL',requirement:rule.authority,source:locationForCall,detail,
   nextAction:`At this call, pass the approved ${rule.producer}.${rule.port} channel in the ${rule.take} position. Keep the remaining inputs and outputs.`}});
 }
 return results;
}

export async function observedComponentConnections(cwd:string,observation:ObservedExecution|undefined,rules:readonly ComponentConnection[]){
 if(!rules.length||observation?.status!=='OBSERVED'||observation.execution?.status!=='PASS'||
    observation.observationCoverage?.complete!==true||!observation.directory||!observation.candidateSourceSha256||
    !observation.probeSourceSha256||observation.execution.entrySourceSha256!==observation.probeSourceSha256)return [];
 const entry=observation.execution.entry,copy=resolve(observation.directory,'project');
 if(!await observedModuleMatches(copy,entry,observation.probeSourceSha256,observation))return [];
 return inspectComponentConnections(cwd,entry,observation.candidateSourceSha256,rules,undefined,{copy,receipt:observation});
}

export function sourceIntegerRequirement(request:WorkflowRequest|undefined){
 if(!request||createHash('sha256').update(request.text).digest('hex')!==request.sha256)return;
 const matches=[...request.text.matchAll(/(?:^|[.!?]\s+|\n\nPublic interface clarification:\s*)(Set params\.([A-Za-z_]\w*) to integer (-?(?:0|[1-9]\d*)) in the workflow source\.)/g)];
 if(matches.length!==1)return;
 const [whole,quote,parameter,value]=matches[0];
 const expected=Number(value),start=matches[0].index+whole.indexOf(quote);
 if(!Number.isInteger(expected)||expected<-2147483648||expected>2147483647)return;
 return {parameter,expected,authority:{requestId:request.id,sha256:request.sha256,start,end:start+quote.length,quote}};
}

/** Qualifies a declared integer, independent of the runtime parameter value. */
export async function observedSourceInteger(cwd:string,entry:string,entrySha256:string|undefined,rule:NonNullable<ReturnType<typeof sourceIntegerRequirement>>){
 const blocked={status:'BLOCKED' as const,detail:`A unique unconditional source assignment of params.${rule.parameter} could not be established.`};
 if(!entrySha256)return blocked;
 const text=await readText(cwd,entry);
 if(createHash('sha256').update(text).digest('hex')!==entrySha256)return blocked;
 const tree=await inspectNextflowText(cwd,text,entry,false,{parameterSetting:rule.parameter});
 if(tree.status!=='ANALYSED'||tree.sourceSha256!==entrySha256||tree.parameterSettings?.length!==1)return blocked;
 const [setting]=tree.parameterSettings;
 if(!setting.topLevel)return blocked;
 const plainInteger=setting.integer!==null;
 const nonIntegerLiteral=['string','decimal_literal','float_literal','boolean_literal','null_literal'].includes(setting.type);
 if(!plainInteger&&!nonIntegerLiteral)return blocked;
 const source={path:entry,line:setting.startLine,sha256:entrySha256,expression:`params.${rule.parameter} = ${setting.value}`};
 if(plainInteger&&Number(setting.integer)===rule.expected)
  return {status:'PASS' as const,detail:`The entry declares params.${rule.parameter} as integer ${rule.expected}.`,source};
 return {status:'FAIL' as const,detail:`The request requires integer ${rule.expected} for params.${rule.parameter}. The entry declares ${setting.value}.`,source};
}

/** A rename-only edit preserves the existing source obligation under the
 * new public name. Other edits need their own authority for the projection. */
export function activeComponentRequirement(requests:readonly WorkflowRequest[]){
 let current:ReturnType<typeof directComponentRequirement>;
 for(const request of requests){
  const direct=directComponentRequirement(request);
  if(direct){current=direct;continue;}
  const [rename,...remaining]=renamedPublicOutputs(request.text);
  if(!current||!rename||remaining.length||!/^rename\s+only\b/i.test(rename[0])||rename[1]!==current.output||
     createHash('sha256').update(request.text).digest('hex')!==request.sha256){
   current=undefined;
   continue;
  }
  const start=rename.index;
  current={...current,output:rename[2],authority:{requestId:request.id,sha256:request.sha256,start,end:start+rename[0].length,quote:rename[0]}};
 }
 return current;
}

/** Follow only literal local includes to show the named public component is
 * absent. A namesake, unresolved include, or dynamic scope can never prove
 * absence. Recheck all inspected bytes before returning a source finding. */
async function closedSourceWithoutComponent(cwd:string,entry:string,root:any,component:string){
 const queue=[{path:entry,tree:root}],seen=new Map<string,string>();
 for(let index=0;index<queue.length;index++){
  const {path,tree}=queue[index];
  if(seen.has(path))continue;
  if(seen.size>=8||tree.status!=='ANALYSED'||tree.definitions?.some((def:any)=>def.hasError||def.name===component)||
     tree.calls?.some((call:any)=>/^(?:evaluate|eval|load|invokeMethod)$/.test(call.callee?.name??call.function)))return;
  seen.set(path,tree.sourceSha256);
  for(const include of tree.includes??[]){
   if(include.hasError||!/^\.\.?\/[\w./-]+$/.test(include.module))return;
   const base=relative(cwd,resolve(cwd,dirname(path),include.module));
   const matches:string[]=[];
   for(const target of [base,base+'.nf',base+'/main.nf']){
    const info=await safePath(cwd,target).then(lstat).catch(error=>{
     if(['ENOENT','ENOTDIR'].includes(error.code))return;
     throw error;
    });
    if(info?.isFile())matches.push(target);
   }
   if(matches.length!==1)return;
   const [target]=matches;
   if(seen.has(target)||queue.some(item=>item.path===target))continue;
   if(queue.length>=8)return;
   queue.push({path:target,tree:await inspectNextflow(cwd,target)});
  }
 }
 return seen;
}

/** An explicit publication component can be required even without a public
 * channel name. A closed source tree proves absence only, never invocation. */
export async function missingRequestedComponent(cwd:string,entry:string,entrySha256:string,
 rule:ReturnType<typeof requestedComponentUse>[number],analysis:any):Promise<WorkflowRepairFinding|undefined>{
 const tree=analysis?.tree,outer=analysis?.entryNode;
 if(!outer||outer.hasError||tree?.status!=='ANALYSED'||tree.sourceSha256!==entrySha256)return;
 const sources=await closedSourceWithoutComponent(cwd,entry,tree,rule.component);
 if(!sources)return;
 const approvedRoot=config.publicSources;
 const paths=await approvedDeclarationPaths(rule.component,approvedRoot,rule.library);
 if(paths?.length!==1)return;
 const [path]=paths,declaration=await inspectNextflow(approvedRoot,path);
 if(declaration.status!=='ANALYSED'||declaration.definitions.filter((item:any)=>item.name===rule.component&&
    (item.type==='workflow_definition'||item.type==='process_definition')&&!item.hasError).length!==1)return;
 const hash=(root:string,file:string)=>readText(root,file).then(text=>createHash('sha256').update(text).digest('hex'),()=>undefined);
 for(const [file,sha256] of sources)if(await hash(cwd,file)!==sha256)return;
 if(await hash(approvedRoot,path)!==declaration.sourceSha256)return;
 return {code:'MISSING_COMPONENT_IMPORT',status:'FAIL',requirement:rule.authority,
  source:location({sourcePath:entry,sourceSha256:entrySha256},outer.startLine),
  detail:`The resolved workflow source has no ${rule.component} declaration or import for the requested report.`,
  observed:{component:rule.component,approvedPath:path,sourceSha256:declaration.sourceSha256},
  nextAction:`Stage ${path} with its dependencies and use its ${rule.component} interface for the requested report. Preserve the existing upstream delivery and the component's publication.`};
}

export async function selfContainedComponentSubstitution(cwd:string,entry:string,entrySha256:string,
 rule:NonNullable<ReturnType<typeof directComponentRequirement>>,analysis:any,
 observed?:{copy:string;receipt:ObservedExecution}):Promise<WorkflowRepairFinding|undefined>{
 const tree=analysis?.tree;
 if(tree?.status!=='ANALYSED'||tree.sourceSha256!==entrySha256)return;
 const invoked=analysis?.invoked??[];
 const owners=invoked.filter((owner:any)=>emitted(owner).some((port:any)=>port.name===rule.output));
 if(owners.length>1)return;
 const namedOwner=owners[0]??(await nestedObservationForOutput(cwd,analysis,entry,rule.output))?.target;
 const calls=analysis.entryNode?.controlFlow?.calls?.filter((site:any)=>site.function===invoked[0]?.name)??[];
 const soleOwner=!observed&&invoked.length===1&&calls.length===1&&calls[0].unconditional?invoked[0]:undefined;
 const owner=namedOwner??soleOwner;
 if(!owner)return;
 const binding=namedOwner?outputBinding(owner,rule.output):undefined;
 if(namedOwner&&!binding)return;
 const sourcesRead=await closedSourceWithoutComponent(cwd,entry,tree,rule.component).catch(()=>undefined);
 if(!sourcesRead||sourcesRead.get(owner.sourcePath)!==owner.sourceSha256)return;
 const approved=await approvedDeclarationPaths(rule.component,config.publicSources,rule.library);
 if(approved?.length!==1)return;
 const declaration=await inspectNextflow(config.publicSources,approved[0]);
 if(declaration.status!=='ANALYSED'||await readText(config.publicSources,approved[0]).then(text=>createHash('sha256').update(text).digest('hex'))!==declaration.sourceSha256)return;
 const sources=declaration.definitions.filter((item:any)=>item.name===rule.component&&!item.hasError&&
  (item.type==='workflow_definition'&&emitted(item).some((port:any)=>port.name===rule.port)||
   item.type==='process_definition'&&item.sections.some((section:any)=>section.type==='output_section'&&section.entries?.some((port:any)=>port.port===rule.port))));
 if(sources.length!==1)return;
 for(const [path,sha256] of sourcesRead){
  if(await readText(cwd,path).then(text=>createHash('sha256').update(text).digest('hex'),()=>undefined)!==sha256)return;
  if(observed&&path!==entry&&!await observedModuleMatches(observed.copy,path,sha256,observed.receipt))return;
 }
 const alias=relative(dirname(entry),approved[0]);
 const include=alias.startsWith('.')?alias:'./'+alias;
 return {code:'WRONG_DELIVERY_PRODUCER',status:'FAIL',output:rule.output,workflow:owner.name,
  requirement:rule.authority,source:location(owner,binding?.startLine??owner.startLine,binding?.value),
  detail:namedOwner?
   `${rule.output} is defined in a workflow whose resolved source does not contain or import the required ${rule.component} component.`:
   `The invoked workflow has no ${rule.output} emit and its resolved source lacks the required ${rule.component} component.`,
  observed:{component:rule.component,port:rule.port,approvedPath:approved[0],sourceSha256:declaration.sourceSha256},
  nextAction:`Stage the approved ${approved[0]} source with its dependencies, include ${rule.component} from '${include}', and ${rule.copies?
   `duplicate each complete record from its ${rule.port} port only at the ${rule.output} export.`:
   rule.arrival?`apply last to its ${rule.port} stream and emit the selected complete record as ${rule.output}.`:
   `emit its ${rule.port} port unchanged as ${rule.output}.`}`};
}

export function compareRecordCopies(input:unknown[],output:unknown[],copies:number){
 if(input.length>100||output.length>200||!input.length||!Number.isSafeInteger(copies)||copies<1||copies>10)return;
 const expected=input.flatMap(row=>Array.from({length:copies},()=>row)),remaining=[...output];
 for(const [index,row] of expected.entries()){
  const position=remaining.findIndex(actual=>isDeepStrictEqual(row,actual));
  if(position<0)return {status:'FAIL' as const,detail:`Complete producer record ${Math.floor(index/copies)+1} has fewer than ${copies} copies, or a copy changes its fields or order.`};
  remaining.splice(position,1);
 }
 if(remaining.length)return {status:'FAIL' as const,detail:'The exported stream has additional rows beyond the required complete record copies.'};
 return {status:'PASS' as const,detail:`Every complete observed producer record appears exactly ${copies} times in the export.`};
}

/** A matching row is insufficient when the request binds it to a specific
 * public component. Require same-run source and port evidence independently. */
export async function observedDirectComponentDelivery(cwd:string,observation:any,rule:NonNullable<ReturnType<typeof directComponentRequirement>>){
 const blocked={status:'BLOCKED' as const,detail:`The provenance of ${rule.output} from the approved ${rule.component}.${rule.port} port could not be established.`};
 if(observation?.status!=='OBSERVED'||observation.execution?.status!=='PASS'||observation.observationCoverage?.complete!==true||
    observation.inputAudit?.status==='MISMATCH'||!observation.directory||!observation.candidateSourceSha256||
    !observation.probeSourceSha256||observation.execution.entrySourceSha256!==observation.probeSourceSha256)return blocked;
 const entry=observation.execution.entry??'main.nf',copy=resolve(observation.directory,'project');
 const sourceSha256=await readText(cwd,entry).then(text=>createHash('sha256').update(text).digest('hex'));
 if(sourceSha256!==observation.candidateSourceSha256||!await observedModuleMatches(copy,entry,observation.probeSourceSha256,observation))return blocked;
 const rows=observation.observations?.filter((item:any)=>item.output===rule.output)??[];
 const owners=observation.interfaces?.filter((item:any)=>item.name===rows[0]?.workflow)??[];
 if(rows.length!==1||owners.length!==1||rows[0].truncated===true||!Array.isArray(rows[0].values)||
    rows[0].count!==undefined&&rows[0].count!==rows[0].values.length)return blocked;
 if(rule.copies||rule.arrival){
  const complete=await observedProducerInput(cwd,observation,
   {output:rule.output,producer:{...rule,workflow:owners[0].exportedName??owners[0].name}},rule.copies?'repeatedDelivery':'arrivalSelection');
  if(complete&&rule.copies){
   const decision=compareRecordCopies(complete.input,complete.output.values,rule.copies);
   if(decision)return {...decision,source:location(complete.owner,complete.site.operatorLine,complete.site.expression)};
  }else if(complete&&rule.arrival&&complete.site.operator==='last'&&complete.input.length){
   const expected=complete.input.at(-1);
   const matches=complete.output.values.length===1&&isDeepStrictEqual(complete.output.values[0],expected);
   return {status:matches?'PASS' as const:'FAIL' as const,
    detail:matches?'The emitted record is the last complete arrival on the approved port in this observation.':
     'The export differs from the last complete arrival on the approved port in this observation.',
    source:location(complete.owner,complete.site.operatorLine,complete.site.expression)};
  }
 }else{
  const producer=await producerOutput(cwd,owners[0],rule.output,6);
  if(producer&&await sameRunProducer(observation,copy,producer)){
   for(let link:ProducerOutput|undefined=producer;link?.passthrough;link=link.upstream){
    if(link.definitionName!==rule.component||link.consumed.port!==rule.port)continue;
    const approved=await approvedDeclarationPaths(rule.component,config.publicSources,rule.library);
    if(approved?.length===1&&await readText(config.publicSources,approved[0]).then(text=>createHash('sha256').update(text).digest('hex'))===link.sha256){
     return {status:'PASS' as const,detail:`${rule.output} forwards the approved ${rule.component}.${rule.port} from this observed workflow.`};
    }
   }
  }
  const [owner]=owners;
  if(rule.port===rule.output&&(owner.exportedName??owner.name)===rule.component&&emitted(owner).some((port:any)=>port.name===rule.port)){
   const approved=await approvedDeclarationPaths(rule.component,config.publicSources,rule.library);
   if(approved?.length===1&&owner.sourcePath&&owner.sourceSha256&&
      await readText(config.publicSources,approved[0]).then(text=>createHash('sha256').update(text).digest('hex'))===owner.sourceSha256&&
      await readText(cwd,owner.sourcePath).then(text=>createHash('sha256').update(text).digest('hex'))===owner.sourceSha256&&
      await observedModuleMatches(copy,owner.sourcePath,owner.sourceSha256,observation))
    return {status:'PASS' as const,detail:`The observation captures the approved component’s own ${rule.port} port.`};
  }
 }
 const analysis=await inspectObservedWorkflows(cwd,entry);
 const wrong=await selfContainedComponentSubstitution(cwd,entry,sourceSha256,rule,analysis,{copy,receipt:observation});
 if(wrong)return {status:'FAIL' as const,detail:wrong.detail};
 return blocked;
}

/** A complete capture can show missing owners even when a candidate binds
 * the approved producer under its original port name instead of the alias. */
export async function observedSharedInputDeliveries(cwd:string,observation:any,request:WorkflowRequest):Promise<WorkflowRepairFinding|undefined>{
 const rule=directComponentRequirement(request);
 if(!rule||rule.arrival||rule.copies)return;
 const clause=/\bKeep one delivery on ([A-Za-z_]\w*) for each distinct dataset owner from (params\.[A-Za-z_]\w*(?: and params\.[A-Za-z_]\w*)+)\. Use the same reference for these deliveries\./.exec(request.text);
 if(!clause||clause[1]!==rule.output||!controlledObservationInputIdentity(observation)||await datasetIdentityAuthorityIssue())return;
 const supplied=observation.inputAudit.parameters.original;
 const keys=clause[2].split(' and ').map(name=>name.slice(7));
 if(keys.length>12||!keys.every(key=>typeof supplied[key]==='string'))return;
 const expected=keys.map(key=>datasetIdentity(supplied[key],true));
 if(!expected.every(key=>/^DS\d+$/.test(key))||new Set(expected).size!==expected.length)return;
 const declared=observation.observations?.filter((item:any)=>item.output===rule.output);
 const observed=declared?.length===1?declared[0]:declared?.length===0&&observation.observations?.length===1&&
  observation.observations[0].output===rule.port?observation.observations[0]:undefined;
 if(!observed||!Array.isArray(observed.values)||observed.truncated===true||
    observed.count!==undefined&&observed.count!==observed.values.length)return;
 const scope=await observedDirectComponentDelivery(cwd,observation,{...rule,output:observed.output});
 if(scope.status!=='PASS')return;
 const actual=observed.values.flatMap((row:unknown)=>Array.isArray(row)&&row.length===2&&typeof row[0]==='string'&&typeof row[1]?.__path==='string'?
  [datasetIdentity(row[0],true)]:[]);
 if(actual.length!==observed.values.length||!actual.every((key:string)=>/^DS\d+$/.test(key)))return;
 const missing=expected.filter(key=>!actual.includes(key)),extra=actual.filter((key:string,index:number)=>actual.indexOf(key)!==index||!expected.includes(key));
 if(!missing.length&&!extra.length)return;
 return {code:'DELIVERY_ROW_MISMATCH',status:'FAIL',output:rule.output,observedOutput:observed.output,workflow:observed.workflow,
  requirement:{requestId:request.id,sha256:request.sha256,start:clause.index,end:clause.index+clause[0].length,quote:clause[0]},
  detail:`The approved ${rule.port} port produced ${actual.length} rows for ${expected.length} requested owners.${missing.length?' Missing: '+missing.join(', ')+'.':''}${extra.length?' Extra or repeated: '+extra.join(', ')+'.':''}`,
  observed:{expected,actual,missing,extra},
  nextAction:`Pass every requested read tuple to the approved component. If its shared reference is a one-item queue, pass the same tuple via a value channel so every read can use it. Emit ${rule.output} from the same port.`};
}

export function requestedComponentPort(requests:readonly WorkflowRequest[]):RequestedComponentPort|undefined{
 const request=requests.at(-1);
 if(!request||createHash('sha256').update(request.text).digest('hex')!==request.sha256)return;
 const companion=[...request.text.matchAll(/\bEmit the actual ([A-Za-z][\w-]*) ([A-Za-z_]\w*) port ([A-Za-z_]\w*) separately from ([A-Za-z_]\w*)\./gi)];
 const projection=[...request.text.matchAll(/\bEmit the actual ([A-Za-z][\w-]*) ([A-Za-z_]\w*) port ([A-Za-z_]\w*) as ([A-Za-z_]\w*) rows\./gi)];
 const table=[...request.text.matchAll(/\bCollect the actual ([A-Za-z][\w-]*) ([A-Za-z_]\w*) port ([A-Za-z_]\w*) into ([A-Za-z_]\w*)\./gi)];
 const parser=[...request.text.matchAll(/\bParse FASTQ records for ([A-Za-z_]\w*) from the actual ([A-Za-z][\w-]*) ([A-Za-z_]\w*) port ([A-Za-z_]\w*)\./gi)];
 const paired=[...request.text.matchAll(/\bPair original inputs with the actual ([A-Za-z][\w-]*) ([A-Za-z_]\w*) port ([A-Za-z_]\w*) in ([A-Za-z_]\w*), original tuple first\./gi)];
 const stages=[...request.text.matchAll(/\bUse actual ([A-Za-z][\w-]*) ([A-Za-z_]\w*) files on ([A-Za-z_]\w*) rows labelled ([\w-]+) in the stage field\./gi)];
 const dictionaries=[...request.text.matchAll(/\bUse actual ([A-Za-z][\w-]*) ([A-Za-z_]\w*) files in the ([A-Za-z_]\w*) field of each ([A-Za-z_]\w*) value\./gi)];
 if(companion.length+projection.length+table.length+parser.length+paired.length+stages.length+dictionaries.length!==1)return;
 if(paired.length){
  const [match,library,component,port,output]=paired[0],start=paired[0].index;
  if(/\b(?:do not|never|optionally)\s*$/i.test(request.text.slice(Math.max(0,start-28),start))||
     !/\bby dataset ID extracted from RISCD\b/i.test(request.text)||
     !/\beach source has unique dataset keys\b/i.test(request.text))return;
  const owners=new Set(requestedWorkflows(requests.map(item=>item.text)).filter(item=>item.emit===output).map(item=>item.name));
  const contract=outputStructureContracts(requests).find(item=>item.output===output&&!item.conflict);
  const [original,processed]=contract?.shape.kind==='tuple'&&contract.shape.items.length===2?contract.shape.items:[];
  if(owners.size!==1||original?.kind!=='tuple'||processed?.kind!=='tuple'||
     ![original,processed].every(tuple=>tuple.items.length===2&&tuple.items[0].kind==='scalar'&&
      /^(?:(?:original|processed) )?RISCD$/i.test(tuple.items[0].label??'')))return;
  const [,files]=original.items;
  if(files.kind!=='list'||files.item.kind!=='path'||processed.items[1].kind!=='path')return;
  return {library,component,port,peer:output,projectionOutput:output,workflow:[...owners][0],allowAlias:false,parseFromPort:false,
   originalProcessedPair:true,authority:{requestId:request.id,sha256:request.sha256,start,end:start+match.length,quote:match}};
 }
 if(parser.length){
  const [match,peer,library,component,port]=parser[0];
  if(/\b(?:do not|never|optionally)\s*$/i.test(request.text.slice(Math.max(0,parser[0].index-28),parser[0].index))||
     !/\bsplitFastq\s*\(/i.test(request.text))return;
  const owners=new Set(requestedWorkflows(requests.map(item=>item.text)).filter(item=>item.emit===peer).map(item=>item.name));
  if(owners.size!==1)return;
  const start=parser[0].index;
  return {library,component,port,peer,workflow:[...owners][0],allowAlias:false,parseFromPort:true,parseOnly:true,
   authority:{requestId:request.id,sha256:request.sha256,start,end:start+match.length,quote:match}};
 }
 if(stages.length||dictionaries.length){
  const match=stages[0]??dictionaries[0];
  const [library,component]=match.slice(1);
  const output=stages.length?match[3]:match[4];
  if(/\b(?:do not|never|optionally)\s*$/i.test(request.text.slice(Math.max(0,match.index-28),match.index)))return;
  const owners=new Set(requestedWorkflows(requests.map(item=>item.text)).filter(item=>item.emit===output).map(item=>item.name));
  const [contract,...extra]=outputStructureContracts([...requests]).filter(item=>item.output===output&&!item.conflict);
  if(owners.size!==1||extra.length||!contract)return;
  const scope={library,component,port:undefined,peer:output,projectionOutput:output,workflow:[...owners][0],allowAlias:false,parseFromPort:false,
   authority:{requestId:request.id,sha256:request.sha256,start:match.index,end:match.index+match[0].length,quote:match[0]}};
  if(dictionaries.length){
   const field=match[3];
   if(contract.shape.kind!=='dictionary'||contract.shape.item.kind!=='map'||
      !Object.hasOwn(contract.shape.item.fields,field)||contract.shape.item.fields[field].kind!=='path')return;
   return {...scope,dictionaryField:field};
  }
  if(contract.shape.kind!=='tuple')return;
  const fields=contract.shape.items;
  const stageSlots=fields.flatMap((slot,index)=>slot.kind==='scalar'&&/^stage$/i.test(slot.label??'')?[index]:[]);
  const fileSlots=fields.flatMap((slot,index)=>slot.kind==='list'&&['path','file'].includes(slot.item.kind)?[index]:[]);
  if(stageSlots.length!==1||fileSlots.length!==1)return;
  return {...scope,stage:{label:match[4],stageIndex:stageSlots[0],fileIndex:fileSlots[0],arity:fields.length}};
 }
 const match=companion[0]??projection[0]??table[0];
 const [library,component,port,peer]=match.slice(1);
 const projectionOutput=projection.length||table.length?peer:undefined;
 if(table.length&&!outputStructureContracts(requests).some(contract=>
  contract.output===peer&&!contract.conflict&&contract.shape.kind==='list'&&['tuple','path'].includes(contract.shape.item.kind)))return;
 if((!projectionOutput&&port===peer)||/\b(?:do not|never|optionally)\s*$/i.test(request.text.slice(Math.max(0,match.index-28),match.index)))return;
 const owners=new Set(requestedWorkflows(requests.map(item=>item.text)).filter(item=>item.emit===peer).map(item=>item.name));
 if(owners.size!==1)return;
 const end=match.index+match[0].length;
 const tail=request.text.slice(end);
 const alias=!projectionOutput?/^\s*The wrapper alias for this port may vary\./i.exec(tail):undefined;
 const parse=!projectionOutput?/^\s*Parse ([A-Za-z_]\w*) from that same port\./i.exec(tail.slice(alias?.[0].length??0)):undefined;
 const parseFromPort=parse?.[1]===peer&&/\bsplitFastq\b|\b(?:parse|split)\b[^.!?;\n]{0,100}\bFASTQ\b/i.test(request.text);
 const keep=parseFromPort?/(?:^|[.!?]\s+)(Keep every (?:processed|filtered|parsed) record, including repeated headers across datasets)\./i.exec(request.text):undefined;
 const fields=keep?outputStructureContracts(requests).find(contract=>contract.output===peer&&!contract.conflict)?.shape:undefined;
 const completeFastqAuthority=keep&&fields?.kind==='map'&&Object.keys(fields.fields).length===4&&
  ['readHeader','readString','qualityHeader','qualityString'].every(name=>fields.fields[name]?.kind==='string')?
  {requestId:request.id,sha256:request.sha256,start:keep.index+keep[0].indexOf(keep[1]),end:keep.index+keep[0].length,quote:keep[1]+'.'}:undefined;
 const inputBan=!projectionOutput&&!alias&&!parse?/^\s*Do not emit original input Paths on ([A-Za-z_]\w*)\./i.exec(tail):undefined;
 const exclusionQuote=inputBan?.[1]===port?inputBan?.[0]:undefined;
 const excludeOriginalPaths=!!exclusionQuote;
 const extent=end+(alias?.[0].length??0)+(parseFromPort?parse[0].length:0)+(exclusionQuote?.length??0);
 const allowEmptyDelivery=projectionOutput&&outputStructureContracts(requests).some(contract=>
  contract.output===projectionOutput&&contract.emptyAllowed&&!contract.conflict);
 return {library,component,port,peer,projectionOutput,workflow:[...owners][0],allowAlias:!!alias,parseFromPort,completeFastqAuthority,
  ...(excludeOriginalPaths?{excludeOriginalPaths}:{}),...(allowEmptyDelivery?{allowEmptyDelivery}:{}),
  authority:{requestId:request.id,sha256:request.sha256,start:match.index,end:extent,quote:request.text.slice(match.index,extent)}};
}

/** An unimported process may already be available through an approved
 * workflow on the same input. Prefer reusing a proven existing delivery. */
export async function reuseApprovedWrapperForMissingCall(cwd:string,entry:string,entrySha256:string,diagnostic:NativeDiagnostic,request:WorkflowRequest,tree:any){
 const expected=requestedComponentPort([request]);
 const symbol=/^(?:ERROR\s*~\s*)?Missing process or function ([A-Za-z_]\w*)\(\)/i.exec(diagnostic.message)?.[1];
 if(!symbol||!expected?.port||expected.component.toLowerCase()!==symbol.toLowerCase()||
    diagnostic.path!==entry||!diagnostic.line||tree?.status!=='ANALYSED'||tree.sourceSha256!==entrySha256)return;
 if((tree.includes??[]).some((item:any)=>item.items.some((entry:any)=>(entry.alias??entry.name)===symbol))||
    (tree.definitions??[]).some((item:any)=>item.name===symbol))return;
 const owners=tree.definitions.filter((item:any)=>item.type==='workflow_definition'&&item.name===expected.workflow&&!item.hasError);
 const takes=owners.length===1?owners[0].bindings.filter((item:any)=>item.kind==='take'):[];
 if(!takes.length)return;
 const [owner]=owners,flow=owner.controlFlow;
 if(!flow||flow.unknown.length||flow.returns.length)return;
 const direct=flow.calls.filter((call:any)=>call.function===symbol&&call.unconditional);
 if(direct.length!==1||!flow.statements.some((item:any)=>item.type==='expression_statement'&&
    item.startByte===direct[0].startByte&&item.endByte===direct[0].endByte))return;
 const touches=(call:any)=>call.startLine<=diagnostic.line!&&call.endLine>=diagnostic.line!;
 if(!touches(direct[0])){
  const calls=tree.calls.filter((call:any)=>call.inWorkflow&&call.function===owner.name&&!call.receiver&&!call.hasError&&!call.possibleLocalBinding&&touches(call));
  if(calls.length!==1)return;
 }
 const bytes=Buffer.from(await readText(cwd,entry));
 if(createHash('sha256').update(bytes).digest('hex')!==entrySha256)return;
 const invocation=(call:any)=>bytes.subarray(call.startByte,call.endByte).toString();
 const [missing]=direct;
 const take=takes.find((item:any)=>new RegExp(`^${symbol}\\s*\\(\\s*${item.name}\\s*(?:,|\\))`).test(invocation(missing)))?.name;
 if(!take)return;
 const source=bytes.subarray(owner.startByte,owner.endByte).toString();
 const used=[...source.matchAll(new RegExp(`\\b${symbol}\\s*\\.\\s*out\\s*\\.\\s*([A-Za-z_]\\w*)`,'g'))];
 if(used.some(match=>match[1]!==expected.port))return;
 const approved=[...new Set((await Promise.all([symbol,expected.component].map(name=>
  approvedDeclarationPaths(name,config.publicSources,expected.library.toLowerCase())))).flatMap(paths=>paths??[]))];
 if(approved.length!==1)return;
 const approvedHash=await readText(config.publicSources,approved[0]).then(text=>createHash('sha256').update(text).digest('hex'),()=>undefined);
 const imported=new Set((tree.includes??[]).flatMap((item:any)=>item.items.map((entry:any)=>entry.alias??entry.name)));
 const prior=flow.calls.filter((call:any)=>call.unconditional&&call.endByte<missing.startByte&&imported.has(call.function)&&
  invocation(call).replace(/\s/g,'')===`${call.function}(${take})`);
 const detached=invocation(missing).replace(/\s/g,'')===`${symbol}(${take})`&&
  source.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g,'').match(new RegExp('\\b'+symbol+'\\b','g'))?.length===2;
 const future=detached&&!used.length?flow.calls.filter((call:any)=>call.unconditional&&call.startByte>missing.endByte&&imported.has(call.function)&&
  new RegExp(`^${call.function}\\s*\\(\\s*${symbol}\\s*(?:,\\s*[A-Za-z_]\\w*\\s*:[^()]*)?\\)$`).test(invocation(call))):[];
 const peers=used.length?prior:future;
 if(!peers.length)return;
 const deliveryTree=owner.deliveryFlow?tree:await inspectNextflowDelivery(cwd,entry);
 if(deliveryTree.status!=='ANALYSED'||deliveryTree.sourceSha256!==entrySha256)return;
 const qualified=[];
 for(const peer of peers){
  const expression=peer.function+'.out.'+expected.port;
  const link=await producerOutput(cwd,{...owner,sourcePath:entry,sourceSha256:entrySha256},'',3,
   {text:expression,startByte:peer.endByte,startLine:peer.startLine,transforms:0},deliveryTree);
  if(link?.kind==='workflow_definition'&&link.passthrough&&link.sha256===approvedHash&&link.upstream?.definitionName===symbol&&
     link.upstream.passthrough&&link.upstream.sha256===approvedHash&&link.upstream.consumed.port===expected.port){
   if(!used.length){
    const parsed=await inspectNextflowDelivery(cwd,link.path);
    const wrappers=parsed.definitions.filter((item:any)=>item.name===link.definitionName&&item.type==='workflow_definition'&&!item.hasError);
    if(parsed.sourceSha256!==approvedHash||wrappers.length!==1||wrappers[0].bindings.filter((item:any)=>item.kind==='take').length!==1)continue;
   }
   qualified.push({peer,expression});
  }
 }
 if(qualified.length!==1)return;
 const [{peer,expression}]=qualified,[call]=direct;
 return {source:{path:entry,line:call.startLine,sha256:entrySha256,expression:invocation(call).slice(0,320),symbol},
  nextAction:used.length?`At ${entry}:${call.startLine}, remove the redundant ${symbol} call. Line ${peer.startLine} already invokes the approved ${peer.function} on ${take}. Use ${expression} wherever this call’s ${expected.port} output was consumed. Keep the public filter parameters and existing emits.`:
   `At ${entry}:${call.startLine}, remove the redundant ${symbol} call. At line ${peer.startLine}, call the approved one-input wrapper as ${peer.function}(${take}) and use ${expression}. Pass the requested settings through the wrapper's documented public parameters.`};
}

export function componentPortTrace(requests:readonly WorkflowRequest[]){
 const repeated=activeComponentRequirement(requests);
 if(repeated?.copies)return {trace:true,traceOutputs:[repeated.output],traceOperator:'repeatedDelivery' as const};
 if(repeated?.arrival)return {trace:true,traceOutputs:[repeated.output],traceOperator:'arrivalSelection' as const};
 const required=requestedComponentPort(requests);
 if(required?.parseFromPort)return {trace:true,traceOutputs:[required.peer],traceOperator:'splitFastq' as const};
 const selection=arrivalSelectionRequirement(requests,required);
 if(selection)return {trace:true,traceOutputs:[selection.output],traceOperator:'arrivalSelection' as const};
 const inventory=fileInventoryRequirement(requests,required);
 return inventory?{trace:true,traceOutputs:[inventory.output],traceOperator:inventory.grouped?'fileBasenames' as const:'fileInventory' as const}:undefined;
}

/** A source-relative selection differs from a fixed ID or a lexical rank. */
export function arrivalSelectionRequirement(requests:readonly WorkflowRequest[],producer=requestedComponentPort(requests)){
 const request=requests.at(-1);
 if(!request||!producer?.projectionOutput||createHash('sha256').update(request.text).digest('hex')!==request.sha256)return;
 const rules=[
  {position:'first' as const,pattern:/\bexport only the earliest complete processed result emitted by the actual [\w-]+ stream\b/i},
  {position:'last' as const,pattern:/\bonce (?:its|the) actual result stream completes,\s*retain only the final delivery that arrived\b/i},
 ];
 const found=rules.flatMap(rule=>[...request.text.matchAll(new RegExp(rule.pattern.source,'gi'))].map(match=>({position:rule.position,match})))
  .filter(({match})=>!/\b(?:do not|never|avoid|optionally)\s*$/i.test(request.text.slice(Math.max(0,match.index-28),match.index)));
 const contracts=outputStructureContracts(requests).filter(item=>item.output===producer.projectionOutput&&!item.conflict);
 const shape=contracts.length===1?contracts[0].shape:undefined;
 const matches=[...request.text.matchAll(/(?:^|[.!?]\s+)(Use first with a boolean predicate to (?:export|emit|select) the earliest actual (?:trimmed|processed|filtered|prepared) (?:tuple|record|delivery) whose dataset ID matches ([A-Za-z_]\w*)(?:=DS\d+)?)\s*(?=\.|$)/gi)];
 const predicate=matches.length===1?matches[0]:undefined;
 if(predicate&&found.length===0&&shape?.kind==='tuple'&&shape.items.length===2&&shape.items[0].kind==='scalar'&&
    /^processed RISCD$/i.test(shape.items[0].label??'')&&shape.items[1].kind==='path'&&contracts[0].emptyAllowed&&
    requestedWorkflows([request.text]).some(owner=>owner.name===producer.workflow&&
     owner.takes?.split(/\W+/).includes(predicate[2]))){
  const start=predicate.index+predicate[0].indexOf(predicate[1]);
  return {position:'first' as const,output:producer.projectionOutput,producer,parameter:predicate[2],
   authority:{requestId:request.id,sha256:request.sha256,start,end:start+predicate[1].length,quote:predicate[1]}};
 }
 if(found.length!==1||shape?.kind!=='tuple'||shape.items.length!==2||shape.items[0].kind!=='scalar'||
    !/^processed RISCD$/i.test(shape.items[0].label??'')||shape.items[1].kind!=='list'||shape.items[1].item.kind!=='path')return;
 const [{position,match}]=found;
 return {position,output:producer.projectionOutput,producer,authority:{requestId:request.id,sha256:request.sha256,
  start:match.index,end:match.index+match[0].length,quote:match[0]}};
}

/** Bind one complete operator input and the corresponding public output to
 * a verified passthrough of the approved producer's named port. */
async function observedProducerInput(cwd:string,observation:any,rule:{output:string;producer:Pick<RequestedComponentPort,'component'|'library'|'port'|'workflow'>},
 operator:'arrivalSelection'|'fileInventory'|'fileBasenames'|'repeatedDelivery'){
 const copy=observation?.directory&&resolve(observation.directory,'project');
 const audit=observation?.inputAudit as ControlledInputAudit|undefined;
 const params=audit?.parameters;
 // A basename projection can compare the actual source and result of the
 // same map even if a separate input path could not be inventoried.
 const scoped=(operator==='fileBasenames'||operator==='repeatedDelivery')&&audit?.status==='PARTIAL'&&audit.version===1&&audit.unknowns.length===0&&
  audit.sourceRoot===resolve(cwd)&&audit.copiedRoot===copy&&params&&
  audit.inputs.every(file=>file.status==='UNAVAILABLE'||file.status==='MATCH'&&file.originalSha256&&file.copiedSha256===file.originalSha256)&&
  observationParametersSha256(params.original)===params.originalSha256&&
  observationParametersSha256(params.relocated)===params.relocatedSha256&&
  observationParametersSha256(relocatePublicParameters(params.original,audit.sourceRoot,audit.copiedRoot))===params.relocatedSha256&&
  observation.probeParametersSha256===params.relocatedSha256;
 if(observation?.status!=='OBSERVED'||observation?.execution?.status!=='PASS'||observation.observationCoverage?.complete!==true||
    !(scoped||controlledObservationInputIdentity(observation))||observation.traceSelection?.operator!==operator||
    JSON.stringify(observation.traceSelection.outputs)!==JSON.stringify([rule.output])||!copy)return;
 const owners=(observation.interfaces??[]).filter((owner:any)=>(owner.exportedName??owner.name)===rule.producer.workflow);
 const outputs=(observation.observations??[]).filter((record:any)=>record.output===rule.output&&record.workflow===owners[0]?.name);
 if(owners.length!==1||outputs.length!==1||!Array.isArray(outputs[0].values)||outputs[0].truncated===true||
    outputs[0].count!==undefined&&outputs[0].count!==outputs[0].values.length)return;
 const [owner]=owners,[output]=outputs;
 const scope=(site:any)=>site?.kind==='operator'&&site.role==='input'&&site.workflow===(owner.exportedName??owner.name)&&
  site.source_file===owner.sourcePath&&site.source_sha256===owner.sourceSha256;
 const sites=(observation.tracePlan??[]).filter(scope);
 const frames=(observation.intermediates??[]).filter((item:any)=>scope(item.location)&&sites.some((site:any)=>
  site.operatorId===item.location.operatorId&&site.receiver===item.location.receiver&&site.expression===item.location.expression));
 if(sites.length!==1||frames.length!==1||!completeTraceRows(frames[0]))return;
 const site=sites[0],entry=observation.execution.entry??'main.nf';
 if(typeof site.receiver!=='string'||!/^[A-Za-z_]\w*(?:\.\w+)*$/.test(site.receiver)||
    await readText(cwd,entry).then(text=>createHash('sha256').update(text).digest('hex'),()=>undefined)!==observation.candidateSourceSha256||
    observation.execution.entrySourceSha256!==observation.probeSourceSha256||
    !await observedModuleMatches(copy,entry,observation.probeSourceSha256,observation))return;
 const [start]=site.operatorId.split(':').map(Number);
 if(!Number.isSafeInteger(start)||!Number.isSafeInteger(site.operatorLine))return;
 const linked=await producerOutput(cwd,owner,rule.output,4,{text:site.receiver,startByte:start,startLine:site.operatorLine,transforms:0});
 if(!linked||!await sameRunProducer(observation,copy,linked))return;
 let source=linked;
 while(source.passthrough&&source.upstream&&source.definitionName.toLowerCase()!==rule.producer.component.toLowerCase())source=source.upstream;
 if(!source.passthrough||source.definitionName.toLowerCase()!==rule.producer.component.toLowerCase()||
    source.consumed.port!==rule.producer.port)return;
 const candidates=await approvedDeclarationPaths(source.definitionName,config.publicSources,rule.producer.library.toLowerCase());
 if(candidates?.length!==1||await readText(config.publicSources,candidates[0]).then(text=>createHash('sha256').update(text).digest('hex'),()=>undefined)!==source.sha256)return;
 if(scoped){
  const root=await realpath(copy);
  const paths=[...observedPaths(frames[0].values)];
  if(paths.length>4000||!(await Promise.all(paths.map(async ({path})=>
   (await realpath(path).catch(()=>undefined))?.startsWith(root+sep)&&(await stat(path).catch(()=>undefined))?.isFile()))).every(Boolean))return;
 }
 return {owner,output,site,input:frames[0].values as unknown[]};
}

/** Compare the selected whole record to that producer's order in this same
 * controlled run. Another run's scheduler cannot witness this relation. */
export async function observedArrivalSelection(cwd:string,observation:any,rule:NonNullable<ReturnType<typeof arrivalSelectionRequirement>>){
 const blocked={status:'BLOCKED' as const,detail:`The ${rule.position} arrival needs a complete, source-matched capture of the actual producer port and the selected output in one run.`};
 const evidence=await observedProducerInput(cwd,observation,rule,'arrivalSelection');
 if(!evidence||!evidence.input.length&&!rule.parameter)return blocked;
 const {owner,output,site,input}=evidence;
 const receipt=(value:unknown)=>{
  if(!Array.isArray(value)||value.length!==2||typeof value[0]!=='string'||!value[0].length)return;
  const files=rule.parameter?[value[1]]:value[1];
  if(Array.isArray(files)&&files.length&&files.every(file=>file&&typeof file.__path==='string'))
   return [value[0],files.map(file=>file.__path)] as const;
 };
 const receipts=input.flatMap(row=>{const parsed=receipt(row);return parsed?[parsed]:[];});
 if(receipts.length!==input.length)return blocked;
 let eligible=receipts;
 let key:string|undefined;
 if(rule.parameter){
  key=observation.inputAudit.parameters.original[rule.parameter];
  if(typeof key!=='string'||!/^DS\d+$/.test(key)||await datasetIdentityAuthorityIssue()||
     receipts.some(row=>!/^\d+-\d+-[^-]+-.+$/.test(row[0])))return blocked;
  eligible=receipts.filter(row=>datasetIdentity(row[0])===key);
 }
 const expected=eligible[rule.position==='first'?0:eligible.length-1],actual=output.values.length===1?receipt(output.values[0]):undefined;
 const matches=expected?JSON.stringify(expected)===JSON.stringify(actual):output.values.length===0;
 const detail=expected?matches?`The emitted whole receipt matches the ${rule.position} observed arrival${key?' for '+key:''} on the approved ${rule.producer.port} producer.`:
  `Expected the complete ${rule.position} delivery ${expected[0]} (${expected[1].length} Paths)${key?' for '+key:''}. ${actual?`Observed ${actual[0]} (${actual[1].length} Paths) with a different identity or file list.`:`Observed ${output.values.length} rows, without one complete execution and file receipt.`}`:
  `No delivery matched ${key} on the observed producer stream. ${output.values.length} rows were emitted; the request requires an empty output.`;
 return {status:matches?'PASS' as const:'FAIL' as const,detail,source:location(owner,site.operatorLine,site.expression),
  observed:{sourceRows:receipts.length,selectedRows:output.values.length,expectedExecution:expected?.[0],actualExecution:actual?.[0],...(key?{parameter:rule.parameter,key}:{})}};
}

export function fileInventoryRequirement(requests:readonly WorkflowRequest[],producer=requestedComponentPort(requests)){
 const request=requests.at(-1);
 const grouped=!!request&&/\bone inventory tuple per delivery\b/i.test(request.text)&&
  /\bbasename strings only, sorted lexicographically\b/i.test(request.text);
 const match=request&&(grouped?/\bone inventory tuple per delivery\b/i:/\bone inventory record for every file in each actual [\w-]+ delivery\b/i).exec(request.text);
 if(!request||!producer?.projectionOutput||!match||/\b(?:do not|never|avoid|optionally)\s*$/i.test(request.text.slice(Math.max(0,match.index-28),match.index)))return;
 const contract=outputStructureContracts(requests).find(item=>item.output===producer.projectionOutput&&!item.conflict);
 if(grouped){
  const [key,names]=contract?.shape.kind==='tuple'&&contract.shape.items.length===2?contract.shape.items:[];
  if(!key||!datasetRole(key)||names?.kind!=='list'||names.item.kind!=='string')return;
  return {output:producer.projectionOutput,producer,authority:contract!.authority,grouped:true};
 }
 const [dataset,execution,filename,path]=contract?.shape.kind==='tuple'&&contract.shape.items.length===4?contract.shape.items:[];
 if(!dataset||!datasetRole(dataset)||execution?.kind!=='scalar'||!/^processed RISCD$/i.test(execution.label??'')||filename?.kind!=='string'||path?.kind!=='path')return;
 return {output:producer.projectionOutput,producer,authority:contract!.authority,grouped:false};
}

/** Verify the whole-row multiset of Paths delivered by this port. Other task
 * files outside the port never become expected inventory rows. */
export async function observedFileInventory(cwd:string,observation:any,rule:NonNullable<ReturnType<typeof fileInventoryRequirement>>){
 const evidence=await observedProducerInput(cwd,observation,rule,rule.grouped?'fileBasenames':'fileInventory');
 if(!evidence||await datasetIdentityAuthorityIssue())return;
 const {owner,output,site,input}=evidence;
 const expected=new Map<string,number>(),actual=new Map<string,number>();
 const add=(rows:Map<string,number>,key:string)=>rows.set(key,(rows.get(key)??0)+1);
 const pathValue=(value:any)=>typeof value?.__path==='string'?value.__path:undefined;
 for(const row of input){
  if(!Array.isArray(row)||row.length!==2||typeof row[0]!=='string'||!/^[0-9]+-[0-9]+-[^-]+-.+$/.test(row[0]))return;
  const paths=Array.isArray(row[1])?row[1]:[row[1]];
  if(paths.some(file=>!pathValue(file)))return;
  if(rule.grouped){
   add(expected,JSON.stringify([datasetIdentity(row[0]),paths.map(file=>basename(pathValue(file)!)).sort()]));
   continue;
  }
  for(const file of paths){const path=pathValue(file)!;add(expected,JSON.stringify([datasetIdentity(row[0]),row[0],basename(path),path]));}
 }
 for(const row of output.values){
  if(rule.grouped){
   if(!Array.isArray(row)||row.length!==2||typeof row[0]!=='string'||!Array.isArray(row[1])||row[1].some((item:unknown)=>typeof item!=='string'))return;
   add(actual,JSON.stringify([datasetIdentity(row[0],true),row[1]]));
   continue;
  }
  const path=Array.isArray(row)&&row.length===4?pathValue(row[3]):undefined;
  if(!path||!row.slice(0,3).every((item:unknown)=>typeof item==='string'))return;
  add(actual,JSON.stringify([row[0],row[1],row[2],path]));
 }
 const missing=[...expected].find(([key,count])=>(actual.get(key)??0)<count);
 const extra=[...actual].find(([key,count])=>(expected.get(key)??0)<count);
 const difference=missing??extra;
 if(!difference)return {status:'PASS' as const,detail:rule.grouped?'The inventory preserves each complete sorted basename list and owner.':
  'The inventory preserves the complete producer Path multiset and the owner and filename of each item.'};
 const row=JSON.parse(difference[0]) as [string,string[]]|[string,string,string,string];
 const multiplicity={expected:expected.get(difference[0])??0,actual:actual.get(difference[0])??0};
 if(rule.grouped){
  const examples=[...actual.keys()].map(row=>JSON.parse(row) as [string,string[]])
   .filter(([owner,names])=>datasetIdentity(owner,true)===row[0]||JSON.stringify(names)===JSON.stringify(row[1]));
  const actualRow=examples.length===1?JSON.stringify(examples[0]).slice(0,180):undefined;
  const expectedRow=JSON.stringify(row).slice(0,180);
  const finding:WorkflowRepairFinding={code:'DELIVERY_ROW_MISMATCH',status:'FAIL',output:rule.output,workflow:owner.name,
   source:location(owner,site.operatorLine,site.expression),requirement:rule.authority,
   detail:`The producer ${missing?'requires':'does not contain'} inventory row ${expectedRow} at the observed multiplicity.${actualRow?' Candidate row: '+actualRow+'.':''}`,
   observed:{...multiplicity,row:expectedRow,example:actualRow},
   nextAction:'For each actual producer delivery, use its dataset ID and sort the complete list of Path basenames. Preserve one inventory row per delivery and keep repeated basenames.'};
  return {status:'FAIL' as const,detail:finding.detail,finding};
 }
 const finding:WorkflowRepairFinding={code:'DELIVERY_ROW_MISMATCH',status:'FAIL',output:rule.output,observedOutput:rule.output,workflow:owner.name,
  source:location(owner,site.operatorLine,site.expression),requirement:rule.authority,
  detail:`The complete producer capture ${missing?'requires':'does not contain'} this inventory row at its observed multiplicity: ${row[0]} / ${row[1]} / ${row[2]}.`,
  observed:{dataset:row[0],execution:row[1],filename:row[2],...multiplicity},
  nextAction:'Expand the exact delivered Path collection once. Emit one row per Path with the same processed execution, its dataset ID, and the basename of that Path. Preserve extra Paths returned on this port.'};
 return {status:'FAIL' as const,detail:finding.detail,finding};
}

function componentParseCapture(observation:any,owner:any,peer:string){
 const predicate=(site:any)=>site?.kind==='operator'&&site.operator==='splitFastq'&&site.role==='input'&&
  site.workflow===(owner.exportedName??owner.name)&&site.source_file===owner.sourcePath&&site.source_sha256===owner.sourceSha256;
 if(observation.traceSelection?.operator!=='splitFastq'||observation.traceSelection.outputs?.length!==1||
    observation.traceSelection.outputs[0]!==peer)return;
 const plan=(observation.tracePlan??[]).filter(predicate);
 const captures=(observation.intermediates??[]).filter((item:any)=>predicate(item.location)&&
  plan.some((site:any)=>site.operatorId===item.location.operatorId&&site.expression===item.location.expression));
 if(plan.length!==1||captures.length!==1||captures[0].truncated!==false||
    !Array.isArray(captures[0].values)||captures[0].count!==captures[0].values.length||!captures[0].values.length)return;
 return captures[0];
}

async function componentParseInput(observation:any,owner:any,record:any,peer:string,copy:string){
 const capture=componentParseCapture(observation,owner,peer);
 if(!capture)return;
 const root=await realpath(copy);
 const paths=async(rows:unknown[])=>{
  const found=rows.map(row=>[...observedPaths(row)].map(item=>item.path));
  if(found.some(paths=>!paths.length))return;
  const resolved=await Promise.all(found.flat().map(path=>realpath(path)));
  return resolved.every(path=>path.startsWith(root+sep))?resolved:undefined;
 };
 const [expected,actual]=await Promise.all([paths(record.values),paths(capture.values)]).catch(()=>[]);
 if(!expected?.length||!actual?.length)return;
 return {expected,actual,location:capture.location};
}

/** Prove that the emitted Path names the exact audited input in the copy.
 * Equal payloads, basename matches and links from task work directories do not count. */
async function copiedOriginalPath(path:string,audit:ControlledInputAudit,copy:string){
 const absolute=resolve(path),roots=[resolve(audit.copiedRoot),copy];
 const root=roots.find(candidate=>absolute.startsWith(candidate+sep));
 if(!root)return;
 const name=relative(root,absolute);
 const copied=resolve(copy,name);
 if(await realpath(absolute).catch(()=>undefined)!==copied)return;
 const matches=audit.inputs.filter(input=>input.path===name&&input.kind==='file'&&input.status==='MATCH'&&
  resolve(input.copiedPath)===resolve(audit.copiedRoot,name));
 if(matches.length===1)return name;
 // A loader can resolve files lazily from a declared input directory. Qualify
 // that exact relative file in both roots, including its bytes after execution.
 const directory=audit.inputs.filter(input=>input.kind==='directory'&&input.status==='MATCH'&&
  name.startsWith(input.path+sep)&&resolve(input.copiedPath)===resolve(audit.copiedRoot,input.path)&&
  resolve(input.originalPath)===resolve(audit.sourceRoot,input.path));
 if(directory.length!==1)return;
 const digestMember=async(path:string)=>{
  const handle=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{
   const stat=await handle.stat();if(!stat.isFile()||stat.size>8_388_608)return;
   const bytes=Buffer.alloc(stat.size+1),{bytesRead}=await handle.read(bytes,0,bytes.length,0);
   if(bytesRead===stat.size)return createHash('sha256').update(bytes.subarray(0,bytesRead)).digest('hex');
  }finally{await handle.close();}
 };
 try{
  const original=resolve(await realpath(audit.sourceRoot),name);
  if(await realpath(original)!==original)return;
  const [before,observed]=await Promise.all([digestMember(original),digestMember(copied)]);
  if(before!==undefined&&before===observed)return name;
 }catch{return;}
}

function declaredPathMatches(declaration:string,paths:string[]){
 const literals=[...declaration.matchAll(/\bpath\s*\(\s*(['"])([A-Za-z0-9._?*-]+)\1\s*\)/g)];
 return literals.length===1&&paths.every(path=>matchesGlob(basename(path),literals[0][2]));
}

/** Use a required port's simple filename pattern only to exclude impossible
 * members. An interpolated prefix cannot prove positive membership. */
function impossiblePortMember(declaration:string,paths:string[]){
 const match=/\bpath\s*\(\s*(?:(['"])([A-Za-z0-9._?*-]+)\1|"\$\{[A-Za-z_]\w*\}([A-Za-z0-9._?*-]+)")\s*\)/.exec(declaration);
 if(!match||[...declaration.matchAll(/\bpath\s*\(/g)].length!==1)return;
 const glob=match[2]??'*'+match[3];
 const superset=new RegExp('^'+glob.replaceAll('.','\\.').replaceAll('*','.*').replaceAll('?','.')+'$','s');
 return paths.find(path=>!superset.test(basename(path)));
}

function namedProcessOutputs(declaration:any,bytes:Buffer):Array<{port:string;text:string}>{
 return (declaration.sections.find((section:any)=>section.type==='output_section')?.entries??[]).flatMap((entry:any)=>{
  const text=bytes.subarray(entry.startByte,entry.endByte).toString('utf8');
  const port=/[,\s]emit\s*:\s*([A-Za-z_]\w*)\s*\)?\s*$/.exec(text)?.[1];
  return port?[{port,text}]:[];
 });
}

/** Match the observed wrapper to the public port, then tie its files and
 * source binding to the same approved producer. Wrapper aliases are legal. */
export async function observedComponentPort(cwd:string,observation:any,rule:RequestedComponentPort){
 const result=(detail:string)=>({status:'BLOCKED' as const,detail});
 if(observation?.status!=='OBSERVED'||observation?.observationCoverage?.complete!==true||
    observation?.execution?.status!=='PASS'||observation?.inputAudit?.status==='MISMATCH')return result('A complete same-run component output observation is required.');
 const owners=(observation.interfaces??[]).filter((owner:any)=>(owner.exportedName??owner.name)===rule.workflow);
 if(owners.length!==1)return result('The requested output owner could not be resolved.');
 const [owner]=owners;
 const stage=rule.stage,field=rule.dictionaryField,pair=rule.originalProcessedPair,scoped=!!stage||!!field||!!pair;
 const parseInput=rule.parseOnly?componentParseCapture(observation,owner,rule.peer):undefined;
 if(rule.parseOnly&&!parseInput)return result('The requested FASTQ parser input lacks one complete, scoped Path capture.');
 const ports=rule.parseOnly?[{...parseInput,output:rule.peer}]:(observation.observations??[]).filter((item:any)=>item.workflow===owner.name&&
  (rule.projectionOutput?item.output===rule.projectionOutput:item.output!==rule.peer)&&
  Array.isArray(item.values)&&(item.values.length&&(scoped||item.values.every((row:unknown)=>[...observedPaths(row)].length))||
   rule.allowEmptyDelivery&&item.values.length===0));
 if(ports.length!==1){
  if(ports.length===0&&!rule.projectionOutput&&!rule.parseOnly&&rule.port&&typeof owner.sourceSha256==='string'){
   const entry=observation.execution.entry??'main.nf';
   const current=await readText(cwd,entry).then(text=>createHash('sha256').update(text).digest('hex'),()=>undefined);
   if(current&&current===observation.candidateSourceSha256){
    const resolved=await inspectNamedInterface(cwd,entry,{name:rule.workflow});
    if(resolved.status==='RESOLVED'&&resolved.sourcePath===owner.sourcePath&&resolved.sourceSha256===owner.sourceSha256&&
       await readText(cwd,resolved.sourcePath).then(text=>createHash('sha256').update(text).digest('hex'),()=>undefined)===resolved.sourceSha256){
     const finding=missingComponentCompanion(rule,resolved);
     if(finding)return {status:'FAIL' as const,detail:finding.detail,finding};
    }
   }
  }
  return result(rule.projectionOutput?'No complete file rows were observed at '+rule.projectionOutput+'.':
   'No unique file-carrying output alongside '+rule.peer+' was observed.');
 }
 const [record]=ports,output=String(record.output);
 const empty=record.values.length===0;
 if((scoped||empty)&&(record.truncated===true||(record.count!==undefined&&record.count!==record.values.length)))
  return result('The named delivery has incomplete recorded rows.');
 if(stage&&!record.values.every((row:unknown)=>Array.isArray(row)&&row.length===stage.arity&&typeof row[stage.stageIndex]==='string'))
  return result('The named stage could not be separated from a complete, typed delivery.');
 let rows=stage?record.values.filter((row:unknown[])=>row[stage.stageIndex]===stage.label).map((row:unknown[])=>row[stage.fileIndex]):record.values;
 if(stage&&(!rows.length||rows.some((files:unknown)=>!Array.isArray(files)||!files.length||files.some(file=>typeof file?.__path!=='string'))))
  return result(`No complete file lists were observed on rows labelled ${stage.label}.`);
 if(field){
  const inventory=rows[0];
  if(rows.length!==1||!inventory||typeof inventory!=='object'||Array.isArray(inventory)||typeof inventory.__path==='string')
   return result('A single observed inventory dictionary is required.');
  const paths=Object.values(inventory).map(value=>value&&typeof value==='object'&&Object.hasOwn(value,field)?(value as Record<string,any>)[field]:undefined);
  if(!paths.length||paths.some(path=>typeof path?.__path!=='string'))return result(`Inventory values lack complete Paths at ${field}.`);
  rows=paths;
 }
 const symbol=rule.component.toLowerCase(),library=rule.library.toLowerCase();
 const paths=[...new Set((await Promise.all([...new Set([rule.component,symbol])].map(name=>
  approvedDeclarationPaths(name,config.publicSources,library)))).flatMap(choices=>choices??[]))];
 if(paths.length!==1)return result('The requested approved component has no unique public declaration.');
 const [path]=paths;
 const source=await readText(config.publicSources,path);
 const tree=await inspectNextflow(config.publicSources,path);
 const definitions=tree.definitions?.filter((item:any)=>item.type==='process_definition'&&item.name.toLowerCase()===symbol&&!item.hasError)??[];
 const bytes=Buffer.from(source);
 if(tree.status!=='ANALYSED'||tree.sourceSha256!==createHash('sha256').update(bytes).digest('hex')||definitions.length!==1)
  return result('The approved component process could not be qualified.');
 const [decl]=definitions;
 const approvedSha256=createHash('sha256').update(bytes.subarray(decl.startByte,decl.endByte)).digest('hex');
 const prefix=`${rule.library} ${rule.component}${rule.port?'.'+rule.port:''}`;
 let unknown=false;
 const origins=await observedTaskOrigins(cwd,observation).catch(()=>undefined);
 if(!origins)return result('The completed tasks could not be tied to the observed source.');
 const copyRoot=(rule.parseOnly||scoped||rule.projectionOutput||rule.excludeOriginalPaths&&output===rule.port)&&controlledObservationInputIdentity(observation)?
  await realpath(origins.copy).catch(()=>undefined):undefined;
 const ownerMatches=(rule.parseOnly||scoped||empty||copyRoot)&&typeof owner.sourcePath==='string'&&typeof owner.sourceSha256==='string'&&
  (owner.sourcePath===(observation.execution.entry??'main.nf')?owner.sourceSha256===observation.candidateSourceSha256:
   await readText(cwd,owner.sourcePath).then(text=>createHash('sha256').update(text).digest('hex')===owner.sourceSha256,()=>false)&&
   await observedModuleMatches(origins.copy,owner.sourcePath,owner.sourceSha256,observation));
 if((rule.parseOnly||scoped||empty)&&!ownerMatches)return result('The named delivery owner could not be tied to the current source and observation.');
 if(empty)return {status:'PASS' as const,detail:`${output} permits an empty delivery. Its complete observation contains no file Paths to attribute.`,output};
 const inputAudit=ownerMatches&&copyRoot&&await realpath(observation.inputAudit.copiedRoot).catch(()=>undefined)===copyRoot?
  observation.inputAudit as ControlledInputAudit:undefined;
 const binding=outputBinding(owner,output);
 const deliverySource=parseInput?location(owner,parseInput.location.operatorLine,parseInput.location.expression):
  location(owner,binding?.startLine??emitted(owner).find((port:any)=>port.name===output)?.startLine??owner.startLine,binding?.value);
 const delivery=stage?`${output} row labelled ${stage.label}`:field?`${output} value field ${field}`:output;
 if(pair){
  const problem=(code:'DELIVERY_ROW_MISMATCH'|'DELIVERY_IDENTITY_MISMATCH'|'WRONG_DELIVERY_PRODUCER',detail:string,nextAction:string)=>{
   const finding:WorkflowRepairFinding={code,status:'FAIL',output,observedOutput:output,workflow:owner.name,
    requirement:rule.authority,source:deliverySource,detail,nextAction};
   return {status:'FAIL' as const,detail,output,finding};
  };
  if(!inputAudit||!copyRoot||await datasetIdentityAuthorityIssue())return result('Paired deliveries require audited originals and the pinned dataset identity adapter.');
  const unmatched=new Set<string>(),seen=new Set<string>();
  const declared=namedProcessOutputs(decl,bytes).filter(item=>item.port===rule.port);
  if(declared.length!==1)return result('The named processed file port is not uniquely declared.');
  for(const row of rows){
   const [original,processed]=Array.isArray(row)&&row.length===2?row:[];
   if(!Array.isArray(original)||original.length!==2||!Array.isArray(processed)||processed.length!==2||
      typeof original[0]!=='string'||typeof processed[0]!=='string'||!Array.isArray(original[1])||
      !original[1].length||original[1].some((file:any)=>typeof file?.__path!=='string')||typeof processed[1]?.__path!=='string')
    return problem('DELIVERY_ROW_MISMATCH',output+' emitted a row without an original RISCD/Path list and a processed RISCD/single Path.',
     'Keep the two full tuples in their original and processed positions. Preserve the list of original Paths and the single processed Path.');
   const [left,right]=[datasetIdentity(original[0],true),datasetIdentity(processed[0],true)];
   if(![left,right].every(key=>/^DS\d+$/.test(key)))return result('A paired row used an unrecognized RISCD encoding.');
   if(left!==right)return problem('DELIVERY_IDENTITY_MISMATCH',`${output} paired ${left} with ${right}.`,
    'Use the same dataset-key extraction on both inputs to the matching expression. Keep both full execution IDs in the emitted pair.');
   if(seen.has(left))return problem('DELIVERY_ROW_MISMATCH',`${output} delivered more than one pair for ${left}.`,
    'Check the two inputs for duplicate dataset rows before matching. Keep the requested original and processed records together.');
   seen.add(left);
   if(!(await Promise.all(original[1].map((file:any)=>copiedOriginalPath(file.__path,inputAudit,copyRoot)))).every(Boolean))unmatched.add('original inputs');
   const path=processed[1].__path;
   if(await copiedOriginalPath(path,inputAudit,copyRoot))return problem('WRONG_DELIVERY_PRODUCER',
    `${output} delivered the audited original file ${basename(path)} in the processed tuple for ${left}.`,
    `Match the original record to the actual ${prefix} tuple. Keep its processed RISCD and Path together.`);
   const task=await origins.find(path);
   if(!task||task.sha256!==approvedSha256||task.name!==decl.name||!declaredPathMatches(declared[0].text,[path]))unmatched.add('processed port files');
  }
  if(unmatched.size)return result('The current observation cannot qualify these paired Paths: '+[...unmatched].join(', ')+'.');
  return {status:'PASS' as const,detail:output+' pairs audited original Paths with actual '+prefix+' task files by dataset.',output};
 }
 if(parseInput&&rows.some((row:unknown)=>[...observedPaths(row)].length!==1))
  return result('The parser input does not establish one unambiguous Path per row.');
 for(const row of rows){
  for(const file of observedPaths(row)){
   const original=inputAudit&&copyRoot&&await copiedOriginalPath(file.path,inputAudit,copyRoot);
   if(original){
    const detail=parseInput?`${output} parsed the audited original input ${basename(original)}. The request names ${prefix} as its FASTQ source.`:
     scoped?`${delivery} delivered the audited original input ${basename(original)} at the same Path.`:
     rule.projectionOutput?`${output} delivered the audited original input ${basename(original)}. The request names ${prefix} as its source.`:
     `${output} delivered the audited original input ${basename(original)} at the same Path. The request keeps original inputs on ${rule.peer}.`;
    const finding:WorkflowRepairFinding={code:'WRONG_DELIVERY_PRODUCER',status:'FAIL',output,observedOutput:output,workflow:owner.name,
     requirement:rule.authority,source:deliverySource,detail,observed:{originalInput:original,requiredSource:path,requiredPort:rule.port},
     nextAction:parseInput?`Build the parser input from ${rule.port} on the approved component in ${path}. Keep the processed identifiers with their file Paths.`:
      stage?`Project files and their identifiers for ${stage.label} from the approved producer in ${path}. Keep original rows unchanged.`:
      field?`Build each inventory value from the approved producer in ${path}. Keep the dataset key and carry the processed identity with its Path.`:
      rule.projectionOutput?`Build each ${output} row from the actual ${prefix} tuple. Preserve its processed identity and file together.`:
      `Bind ${output} to the actual ${rule.port} output from the approved component in ${path}. Keep ${rule.peer} as the separate original-file delivery.`};
    return {status:'FAIL' as const,detail,output,finding};
   }
   const task=await origins.find(file.path);
   if(!task){unknown=true;continue;}
   if(task.sha256!==approvedSha256||task.name!==decl.name){
    // At a mixed output this could be a valid downstream copy. Without the
    // upstream Path relation, only a verified original input proves a bypass.
    if(scoped){unknown=true;continue;}
    const detail=`${output} ${parseInput?'parsed':'delivered'} ${basename(file.path)} from ${task.name} in ${task.path}:${task.line}. The requested producer is ${prefix}.`;
    const finding:WorkflowRepairFinding={code:'WRONG_DELIVERY_PRODUCER',status:'FAIL',output:parseInput?rule.peer:rule.projectionOutput??rule.port,observedOutput:output,workflow:owner.name,
     requirement:rule.authority,source:deliverySource,detail,observed:{owner:task.name,path:task.path,requiredSource:path,requiredPort:rule.port},
     nextAction:parseInput||rule.projectionOutput?`Use the approved component in ${path} and start the ${output} projection from its ${rule.port} port. Preserve each file's identifiers.`:
      `Stage the declared component from ${path}, wire its ${rule.port} port to ${output}, and preserve the separate ${rule.peer} delivery.`};
    return {status:'FAIL' as const,detail,output,finding};
   }
  }
 }
 if(unknown)return result(stage?`The same-run task evidence does not establish that every ${stage.label} file came from ${prefix}.`:
  field?`The same-run task evidence does not establish that every ${field} value came from ${prefix}.`:
  'One or more delivered files have no qualified task owner.');
 if(stage)return {status:'PASS' as const,detail:`${output} rows labelled ${stage.label} carry files from the requested ${prefix} producer.`,output};
 if(field)return {status:'PASS' as const,detail:`${output} values at ${field} carry files from the requested ${prefix} producer.`,output};
 if(rule.projectionOutput&&ownerMatches&&record.truncated!==true&&(record.count===undefined||record.count===rows.length)){
  const declared=namedProcessOutputs(decl,bytes).filter(item=>item.port===rule.port);
  const invalid=declared.length===1&&impossiblePortMember(declared[0].text,rows.flatMap((row:unknown)=>[...observedPaths(row)].map(file=>file.path)));
  if(invalid){
   const filename=basename(invalid);
   const detail=`${output} contains ${filename} from a completed ${rule.component} task, but the declared ${rule.port} output cannot emit that filename.`;
   const finding:WorkflowRepairFinding={code:'WRONG_DELIVERY_PRODUCER',status:'FAIL',output,observedOutput:output,workflow:owner.name,
    requirement:rule.authority,source:deliverySource,detail,observed:{filename,requiredPort:rule.port},
    nextAction:`Build the ${output} projection from the actual ${prefix} output. Keep each file attached to its original processed identifier.`};
   return {status:'FAIL' as const,detail,output,finding};
  }
 }
 const analysis=parseInput?await inspectNextflowDelivery(cwd,owner.sourcePath):undefined;
 const parseCalls=(analysis?.calls??[]).filter((call:any)=>call.callee?.name==='splitFastq'&&
  call.workflow===(owner.exportedName??owner.name)&&`${call.startByte}:${call.endByte}`===parseInput?.location.operatorId);
 const receiver=parseCalls.length===1?parseCalls[0].deliveryReceiver:undefined;
 if(parseInput&&!receiver)return result('The current source could not resolve the observed parser receiver.');
 let producer=await producerOutput(cwd,owner,output,3,receiver,analysis);
 if(!producer||!await sameRunProducer(observation,origins.copy,producer)){
  // A projection may combine the approved file queue with caller metadata.
  // A single literal named output and the owned task Paths can still identify
  // that delivery even when the static graph cannot follow the operator.
  if(rule.projectionOutput&&ownerMatches&&record.truncated!==true&&(record.count===undefined||record.count===rows.length)){
   const named=namedProcessOutputs(decl,bytes);
   const files=rows.flatMap((row:unknown)=>[...observedPaths(row)].map(file=>file.path));
   if(named.length===1&&named[0].port===rule.port&&declaredPathMatches(named[0].text,files))
    return {status:'PASS' as const,detail:output+' carries task-owned Paths matching the sole named '+prefix+' output.',output};
  }
  return {...result('The delivered task files are owned, but the exact consumed port remains uncertain.'),taskOwned:true as const};
 }
 while(producer.upstream)producer=producer.upstream;
 if(producer.definitionName!==decl.name||producer.consumed.port!==rule.port)return result('The source could not establish delivery from the requested component port.');
 if(parseInput){
  const files=rows.flatMap((row:unknown)=>[...observedPaths(row)].map(file=>file.path));
  if(!declaredPathMatches(producer.consumed.declaration,files))
   return result('The parsed task-owned Paths could not be matched to the requested port declaration.');
  return {status:'PASS' as const,detail:`${output} parses same-run task-owned FASTQ Paths from ${prefix}.`,output};
 }
 if(rule.parseFromPort){
  const parsed=await componentParseInput(observation,owner,record,rule.peer,origins.copy);
  const full=rule.completeFastqAuthority;
  if(full&&ownerMatches&&record.truncated!==true&&(record.count===undefined||record.count===rows.length)){
   const outputs=(observation.observations??[]).filter((item:any)=>item.workflow===owner.name&&item.output===rule.peer&&
    Array.isArray(item.values)&&item.truncated!==true&&(item.count===undefined||item.count===item.values.length));
   const delivered=rows.map((row:unknown)=>[...observedPaths(row)]);
   if(outputs.length===1&&delivered.every((paths:unknown[])=>paths.length===1)){
    const detail=await checkCompleteFastqRecords(origins.copy,delivered.map((paths:any[])=>paths[0].path),outputs[0].values);
    if(detail){
     const binding=outputBinding(owner,rule.peer);
     const source=parsed?location(owner,parsed.location.operatorLine,parsed.location.expression):
      location(owner,binding?.startLine??owner.startLine,binding?.value);
     const finding:WorkflowRepairFinding={code:'DELIVERY_ROW_MISMATCH',status:'FAIL',output:rule.peer,workflow:owner.name,
      requirement:full,source,detail,nextAction:`Check ${rule.peer} from the parser through its emit. Keep every parsed record, including repeats, and preserve the separate ${output} delivery.`};
     return {status:'FAIL' as const,detail,output,finding};
    }
   }
  }
  if(!parsed)return result('The component port is observed, but the parser input lacks one complete, scoped Path capture.');
  if(JSON.stringify([...parsed.expected].sort())!==JSON.stringify([...parsed.actual].sort())){
   const wrong=parsed.actual.find(path=>!parsed.expected.includes(path));
   const detail=wrong?`${rule.peer} parsed ${basename(wrong)}, which was not emitted from the requested ${prefix} port in this run.`:
    `${rule.peer} parsed a different file multiset than the ${parsed.expected.length} file deliveries from ${prefix}.`;
   const finding:WorkflowRepairFinding={code:'WRONG_DELIVERY_PRODUCER',status:'FAIL',output:rule.peer,observedOutput:rule.peer,workflow:owner.name,
    requirement:rule.authority,source:location(owner,parsed.location.operatorLine,parsed.location.expression),detail,
    observed:{parsedFiles:parsed.actual.length,requiredFiles:parsed.expected.length,unexpectedFile:wrong&&basename(wrong)},
    nextAction:`Feed the actual files from ${prefix} to the record parser. Keep the emitted ${output} tuples unchanged and preserve every parsed record.`};
   return {status:'FAIL' as const,detail,output,finding};
  }
 }
 return {status:'PASS' as const,detail:output+' exposes the requested task-owned '+prefix+' port.',output};
}

export async function observedFastqFilePreview(observation:any,request:WorkflowRequest,producer:RequestedComponentPort,companion:string){
 const limit=publicFastqFilePreview(request.text),owner=(observation.interfaces??[]).filter((item:any)=>(item.exportedName??item.name)===producer.workflow);
 if(!limit||createHash('sha256').update(request.text).digest('hex')!==request.sha256||!producer.parseFromPort||owner.length!==1||
    observation.status!=='OBSERVED'||observation.execution?.status!=='PASS'||observation.observationCoverage?.complete!==true||
    observation.inputAudit?.status==='MISMATCH'||!observation.directory)return;
 const captures=[companion,producer.peer].map(port=>(observation.observations??[]).filter((item:any)=>
  item.workflow===owner[0].name&&item.output===port&&Array.isArray(item.values)&&item.truncated!==true&&
  (item.count===undefined||item.count===item.values.length)));
 if(captures.some(items=>items.length!==1))return;
 const [delivery,preview]=captures.map(([item])=>item.values);
 const parser=componentParseCapture(observation,owner[0],producer.peer);
 if(!parser)return;
 const checked=await checkFastqFilePreview(resolve(observation.directory,'project'),delivery,preview,limit);
 return {...checked,output:producer.peer,source:location(owner[0],parser.location.operatorLine,parser.location.expression),
  nextAction:`At the parser, use splitFastq(record: true, limit: ${limit}) on each actual Path from ${producer.port}. Keep all four record fields in file order. Do not mix the owners or apply one limit to the merged output.`};
}

/** A completed empty capture is compatible with many workflows. Report a
 * literal empty queue only when the scientist requires this delivery and the
 * capture binds unambiguously to the likely producing call. */
async function emptyProducerInput(cwd:string,observation:any,contracts:OutputStructureContract[],requests:WorkflowRequest[]):Promise<WorkflowRepairFinding|undefined>{
 if(observation.observationCoverage?.complete!==true||observation.inputAudit?.status==='MISMATCH'||observation.sourceParserStatus==='PARTIAL')return;
 const request=requests.at(-1);
 const direct=request&&/(?:^|[.!?]\s+)((?:Export|Return|Deliver|Emit) only the `?([A-Za-z_]\w*)`?)(?=\s*[.;!]|\s*$)/i.exec(request.text);
 const candidates=(observation.observations??[]).flatMap((record:any)=>{
  if(!Array.isArray(record.values)||record.values.length)return [];
  const contract=contracts.find(item=>item.output===record.output);
  if(contract?.conflict||contract?.emptyAllowed)return [];
  if(direct&&record.output===direct[2]&&request&&
     new RegExp(`\\b${direct[2]}\\s+(?:output\\s+)?(?:may|can|is allowed to)\\s+be empty\\b`,'i').test(request.text))return [];
  const start=direct?direct.index+direct[0].length-direct[1].length:undefined;
  const authority=contract?.minRecords?contract.authority:
   direct&&record.output===direct[2]&&request&&start!==undefined?
    {requestId:request.id,sha256:request.sha256,start,end:start+direct[1].length,quote:direct[1]}:undefined;
  return authority?[{record,authority}]:[];
 });
 if(candidates.length!==1)return;
 const [{record,authority}]=candidates;
 const owners=(observation.interfaces??[]).filter((owner:any)=>owner.name===record.workflow&&!owner.hasError&&owner.sourcePath);
 if(owners.length!==1)return;
 const [owner]=owners;
 const source=await readText(cwd,owner.sourcePath).catch(()=>undefined);
 if(!source||createHash('sha256').update(source).digest('hex')!==owner.sourceSha256)return;
 const tree=await inspectNextflowDelivery(cwd,owner.sourcePath).catch(()=>undefined);
 if(tree?.status!=='ANALYSED'||tree.sourceSha256!==owner.sourceSha256)return;
 const bytes=Buffer.from(source);
 let producer=await producerOutput(cwd,owner,record.output,1,undefined,tree);
 for(let hops=0;producer&&hops<3;hops++){
  const component=producer.component;
  const calls=(tree.calls??[]).filter((call:any)=>!call.hasError&&!call.receiver&&!call.possibleLocalBinding&&call.callee?.name===component&&
   owner.controlFlow?.calls?.some((site:any)=>site.unconditional&&site.startByte===call.startByte&&site.endByte===call.endByte));
  if(calls.length!==1)return;
  const [call]=calls;
  const args=(call.positionalArgumentSpans??[]).map((arg:any)=>({line:arg.startLine,text:bytes.subarray(arg.startByte,arg.endByte).toString('utf8').trim()}));
  const empty=args.flatMap((arg:{line:number;text:string},index:number)=>/^(?:channel|Channel)\s*\.\s*empty\s*\(\s*\)$/.test(arg.text)?[{...arg,index}]:[]);
  if(empty.length===1){
   const [arg]=empty;
   return {code:'EMPTY_PRODUCER_INPUT',status:'INVESTIGATE',output:record.output,workflow:record.workflow,requirement:authority,
    source:location(owner,arg.line,arg.text),detail:`${record.output} captured zero records. ${component} receives the empty queue ${arg.text} at argument ${arg.index+1}.`,
    observed:{outputRecords:0,argument:arg.index+1,component,consumedPort:producer.consumed.port},
    nextAction:`Inspect argument ${arg.index+1} of ${component}. If the declaration supports an absent optional value, supply that value once instead of a queue with no emissions. Preserve the other arguments and recheck the requested delivery.`};
  }
  if(empty.length)return;
  const upstream=args.filter((arg:{text:string})=>portReceiver.exec(arg.text)?.[0]===arg.text);
  if(upstream.length!==1)return;
  producer=await producerOutput(cwd,owner,record.output,1,upstream[0].text,tree);
 }
}

function completeDeliveryClause(requests:WorkflowRequest[]){
 const request=requests.at(-1);
 const clause=request&&completeFileRole(request.text,true);
 if(!request||!clause)return;
 const complete=/\b(?:retain|keep|include|deliver|emit)\s+(?:every|all)\s+(?:actual\s+)?(?:trimmed|processed|produced|returned)\s+(?:FASTQ\s+)?files?\b/i.exec(request.text);
 const allFiles=complete&&!/\b(?:do not|never|may|optionally)\s*$/i.test(request.text.slice(Math.max(0,complete.index-25),complete.index));
 const start=allFiles?Math.min(complete.index,clause.start):clause.start;
 const end=allFiles?Math.max(complete.index+complete[0].length,clause.end):clause.end;
 return {role:clause.role,allFiles:!!allFiles,authority:{requestId:request.id,sha256:request.sha256,start,end,quote:request.text.slice(start,end)}};
}

function completeMatchedDelivery(request:WorkflowRequest|undefined){
 if(!request)return;
 const matches=[...request.text.matchAll(/\b(Cross\s+(?:their|the)\s+complete\s+trimmed\s+records)\b/gi)];
 if(matches.length!==1)return;
 const [clause]=matches;
 const sentence=request.text.slice(0,clause.index).split(/[.!?;\n]/).at(-1)??'';
 if(/\b(?:do not|never|may|optionally|without)\b/i.test(sentence)||
    /\b(?:exclude|omit|skip|ignore|without|do not (?:include|keep|retain))\b[^.!?;\n]{0,50}\b(?:unpaired|files?)\b/i.test(request.text))return;
 return {requestId:request.id,sha256:request.sha256,start:clause.index,end:clause.index+clause[0].length,quote:clause[0]};
}

/** A shortened execution identifier can survive a native match on both
 * sides. Qualify the required dataset key using the audited input records
 * and the owning completed tasks, never a private expected row. */
async function matchedDatasetKeyFinding(cwd:string,observation:any,contract:OutputStructureContract,request:WorkflowRequest,record:any,
 source:WorkflowRepairFinding['source'],sourceMatches:()=>Promise<boolean>):Promise<WorkflowRepairFinding|undefined>{
 const shape=contract.shape;
 if(shape.kind!=='tuple'||!datasetRole(shape.items[0])||
    !/\bIZS\b/i.test(request.text)||!controlledObservationInputIdentity(observation))return;
 const processed=(field:Shape|undefined)=>field?.kind==='scalar'&&/^processed RISCD$/i.test(field.label??'');
 const slots=shape.items.length===3?[1,2]:shape.items.length===5&&processed(shape.items[1])&&processed(shape.items[3])?[2,4]:[];
 if(!slots.length||!slots.every(index=>{const field=shape.items[index];return field?.kind==='list'&&field.item.kind==='path';}))return;
 const match=/\b(?:join|match)\s+[^.!?;\n]{0,80}?\b(?:by|on)\s+dataset\s+(?:ID|key|identifier)\b/i.exec(request.text);
 if(!match||/\b(?:do not|never|may|optionally|without)\b/i.test(request.text.slice(0,match.index).split(/[.!?;\n]/).at(-1)??'')||
    await datasetIdentityAuthorityIssue())return;
 const inputs=observation.inputAudit.parameters.original.input;
 if(!Array.isArray(inputs)||!inputs.length||!inputs.every(input=>typeof input?.riscd==='string'))return;
 const admitted=new Set(inputs.map(input=>datasetIdentity(input.riscd,true)).filter(key=>/^DS\d+$/.test(key)));
 const row=record.values.find((value:unknown)=>Array.isArray(value)&&value.length===shape.items.length&&typeof value[0]==='string'&&
  value[0].length>0&&value[0].length<=100&&datasetIdentity(value[0],true)===value[0]&&!/^DS\d+$/.test(value[0])&&
  slots.every(index=>{const files=value[index];return Array.isArray(files)&&files.length&&
   files.every(file=>typeof file?.__path==='string');}));
 if(!row)return;
 const files:string[]=slots.flatMap(index=>row[index].map((file:{__path:string})=>file.__path));
 const owner=datasetIdentity(basename(files[0]),true);
 if(!admitted.has(owner)||!files.every(path=>/^DS\d+\D/.test(basename(path))&&datasetIdentity(basename(path),true)===owner)||!await sourceMatches())return;
 if(shape.items.length===5&&/\bApply the public IZS extractKey to each full execution ID for the canonical dataset ID\b/.test(request.text)){
  if(![row[1],row[3]].every(execution=>typeof execution==='string'&&/^[0-9]+-[0-9]+-/.test(execution)&&
     datasetIdentity(execution,true)===owner)||row[1]===row[3])return;
 }else{
  const origins=await observedTaskOrigins(cwd,observation).catch(()=>undefined);
  if(!origins)return;
  const tasks=await Promise.all(files.map(path=>origins.find(path)));
  if(tasks.some(task=>!task||!task.path.startsWith('izs/'))||new Set(tasks.map(task=>task?.task)).size!==2)return;
 }
 return {code:'DELIVERY_IDENTITY_MISMATCH',status:'FAIL',output:contract.output,observedOutput:record.output,
  workflow:record.workflow,source,requirement:{requestId:request.id,sha256:request.sha256,start:match.index,end:match.index+match[0].length,quote:match[0]},
  detail:`${record.output} emitted key ${JSON.stringify(row[0])}, which the public dataset adapter cannot resolve. The supplied records and both completed file deliveries identify ${owner}.`,
  observed:{field:'[0]',actual:row[0],expected:owner,file:basename(files[0])},
  nextAction:'At both inputs to the match, use the public IZS extractKey on each complete execution ID to compute the shared dataset key. Keep each execution ID, file list, and requested key guard unchanged.'};
}

/** A positive lineage finding requires both a resolved public producer and
 * an observed Path from the declared, copied input namespace. */
async function wrongDeliveryProducer(cwd:string,workflow:any,record:any,observation:any,contract:OutputStructureContract,requests:WorkflowRequest[]):Promise<WorkflowRepairFinding|undefined>{
 if(workflow.hasError||observation.observationCoverage?.complete!==true||
    observation.inputAudit?.status==='MISMATCH'||typeof observation.directory!=='string')return;
 const request=requests.find(item=>item.id===contract.authority.requestId&&item.sha256===contract.authority.sha256);
 if(!request||request!==requests.at(-1))return;
 const components=[...request.text.matchAll(/\b(?:with|via|using)\s+(?:the\s+)?([A-Za-z][\w-]*)\s+([A-Za-z][\w-]*)\s+(?:component|module|process)\b/gi)];
 const deliveries=[...request.text.matchAll(/\b(?:keep|retain|deliver|include|emit|export)\s+(?:every|all)\s+(?:actual\s+)?([A-Za-z][\w-]*)\s+(?:FASTQ|FASTA|BAM|CRAM|VCF|output)\s+files?\b/gi)];
 if(components.length!==1||deliveries.length!==1||/\b(?:raw|original|input)\s+(?:files?|reads?)\s+(?:in|on|alongside|as)\b/i.test(request.text))return;
 const [component]=components,[delivery]=deliveries;
 if(delivery.index<contract.authority.start||delivery.index+delivery[0].length>contract.authority.end)return;
 if([component,delivery].some(match=>/\b(?:do not|never|instead of|rather than|without|optionally)\b/i.test(request.text.slice(0,match.index).split(/[.!?;\n]/).at(-1)??'')))return;
 const [,library,symbol]=component,label=delivery[1];
 const output=outputBinding(workflow,record.output);
 const bindings=(workflow.bindings??[]) as Array<{name:string;kind:string;value?:string;startByte:number;endByte:number;startLine:number}>;
 let binding=output;
 let receiver:string|undefined;
 for(let depth=0;binding&&depth<6;depth++){
  receiver=/^\s*([A-Za-z_]\w*)\s*(?=\.|$)/.exec(binding.value??'')?.[1];
  if(!receiver||portReceiver.test(binding.value??''))return;
  const prior=bindings.filter(item=>item.name===receiver&&item.endByte<=binding.startByte);
  if(prior.length!==1)return;
  if(prior[0].kind==='take')break;
  binding=prior[0];receiver=undefined;
 }
 if(!receiver||!binding)return;
 const project=resolve(observation.directory,'project');
 const inputRoots=(observation.inputAudit?.inputs??[]).filter((item:any)=>item.roles?.some((role:string)=>['declared','referenced','pinned'].includes(role))&&
  typeof item.copiedPath==='string'&&resolve(item.copiedPath).startsWith(project+sep)).map((item:any)=>resolve(item.copiedPath));
 const delivered=[...record.values.flatMap((row:unknown)=>[...observedPaths(row)])];
 const witness=delivered.find(path=>inputRoots.some((root:string)=>path.path===root||path.path.startsWith(root+sep)));
 if(!witness)return;
 const importer=await inspectNextflow(cwd,workflow.sourcePath).catch(()=>undefined);
 if(importer?.status!=='ANALYSED'||importer.sourceSha256!==workflow.sourceSha256)return;
 const imported=(importer.includes??[]).flatMap((include:any)=>!include.hasError&&include.module?.startsWith('.')?
  include.items.filter((item:any)=>item.name.toLowerCase().split(/[_-]+/).includes(symbol.toLowerCase())).map((item:any)=>item.alias??item.name):[]);
 if(imported.length!==1)return;
 const [alias]=imported;
 if(!workflow.controlFlow?.calls?.some((call:any)=>call.function===alias&&call.unconditional))return;
 const producer=await producerOutput(cwd,workflow,record.output,2,alias+'.out.'+label);
 if(!producer||producer.path.split('/')[0]?.toLowerCase()!==library.toLowerCase())return;
 const approved=await readText(config.publicSources,producer.path).catch(()=>undefined);
 if(!approved||createHash('sha256').update(approved).digest('hex')!==producer.sha256)return;
 const path=relative(project,witness.path);
 return {code:'WRONG_DELIVERY_PRODUCER',status:'FAIL',output:contract.output,observedOutput:record.output,
  workflow:record.workflow,source:location(workflow,binding.startLine,binding.value),
  requirement:{requestId:request.id,sha256:request.sha256,start:delivery.index,end:delivery.index+delivery[0].length,quote:delivery[0]},
  detail:record.output+' emitted '+basename(witness.path)+' from the declared input namespace. The manifest receiver is '+receiver+'; the request requires files returned by '+alias+'.out.'+label+'.',
  observed:{receiver,inputPath:path,field:witness.fields.join('.'),producer:producer.path,port:label},
  nextAction:'Start the delivery projection from '+alias+'.out.'+label+' instead of '+receiver+'. Keep the requested file ownership and grouping, then verify the changed receiver.'};
}

function declaresCompanion(declaration:string,name:string){
 // Only static relative output patterns support a task-membership claim.
 const patterns=[...declaration.matchAll(/\bpath\s*\(\s*(['"])([\w.*?-]+)\1\s*(?=[,)])/g)];
 return patterns.some(match=>new RegExp('^'+match[2].split('').map(char=>char==='*'?'[^/]*':char==='?'?'[^/]':char==='.'?'\\.':char).join('')+'$').test(name));
}

function compatibleFilePorts(first:DeliveryPort,second:DeliveryPort){
 const shape=(port:DeliveryPort)=>port.declaration.replace(/\bpath\s*\(\s*(['"])[^'"\r\n]*\1\s*\)/g,'path(<files>)')
  .replace(/,?\s*\bemit\s*:\s*[A-Za-z_]\w*\b/g,'').replace(/,\s*optional\s*:\s*(?:true|false)\b/g,'').replace(/\s+/g,'');
 const original=shape(first);
 return original.includes('path(<files>)')&&shape(second)===original;
}

const selectPort=(producer:ProducerOutput,port:string)=>producer.receiver.expression?.replace(/[A-Za-z_]\w*$/,port)??`${producer.component}.out.${port}`;

async function completeDeliveryAction(cwd:string,producer:ProducerOutput,completePort:string|undefined,preserveSource:boolean,allowAdapter=false){
 const at=`${producer.receiver.path}:${producer.receiver.line}`;
 if(!completePort)return `At ${at}, use a delivery that exposes the proven missing file and preserves the existing record fields and ownership.`;
 if(producer.kind==='process_definition')return `At ${at}, replace ${selectPort(producer,producer.consumed.port)} with ${selectPort(producer,completePort)}. Keep the existing projection.`;
 const upstream=producer.upstream;
 if(upstream?.kind!=='process_definition'||!upstream.passthrough)return `At ${at}, consume an export of the producer's ${completePort} port that preserves the wrapper's existing projection and ownership.`;
 const tree=await inspectNextflowDelivery(cwd,producer.path).catch(()=>undefined);
 const wrapper=tree?.sourceSha256===producer.sha256&&tree.definitions?.find((item:any)=>item.name===producer.definitionName&&item.startByte===producer.definitionStart);
 if(!wrapper)return `At ${at}, verify the wrapper's complete ${completePort} export before changing the delivery.`;
 const owner={...wrapper,sourcePath:producer.path,sourceSha256:producer.sha256};
 for(const {port} of producer.otherNamedPorts){
  const alternative=await producerOutput(cwd,owner,port,1,undefined,tree);
  if(alternative?.passthrough&&alternative.path===upstream.path&&alternative.sha256===upstream.sha256&&
     alternative.component===upstream.component&&alternative.consumed.port===completePort){
   return `At ${at}, consume ${selectPort(producer,port)}. It exposes the complete file list while keeping the existing projection.`;
  }
 }
 const source=await readText(cwd,producer.path).catch(()=>undefined);
 if(source===undefined||createHash('sha256').update(source).digest('hex')!==producer.sha256)return `At ${at}, verify the wrapper's complete ${completePort} export before changing the delivery.`;
 const approved=await readText(config.publicSources,producer.path).catch(()=>undefined);
 if(preserveSource||approved===source&&!allowAdapter)return `At ${at}, the unchanged component has no complete wrapper export. Use an approved interface exposing ${selectPort(upstream,completePort)} from the same task, or report that the required file cannot be reached with the available interface.`;
 const name=['complete_files','complete_delivery'].find(candidate=>!new RegExp(`\\b${candidate}\\b`).test(source));
 const existingCall=`${upstream.component}.out.${completePort}`;
 const layout=producer.legacyEmitBody?` In ${producer.receiver.path}, put the producer call and projection in main: after take:, with only the declared outputs in emit:.`:'';
 if(approved===source&&name)return `In a local adapter of ${producer.path}, add ${name} = ${existingCall} under emit:. Point the local include to that adapter, then consume ${selectPort(producer,name)} at ${at}. Keep the existing task, stub, ports and record projection.`;
 return name?`Add ${name} = ${existingCall} under emit: in ${producer.path}, then consume ${selectPort(producer,name)} at ${at}.${layout} Keep the existing producer call, exports and projection.`:
  `Expose ${existingCall} under an unused name in ${producer.path} and consume that export at ${at}. Keep the existing producer call, exports and projection.`;
}

/** Use the source bytes from this observation, including staged modules. */
async function sameRunProducer(observation:any,project:string,producer:ProducerOutput){
 if(observation.observationCoverage?.complete!==true||observation.inputAudit?.status==='MISMATCH'||observation.execution?.status!=='PASS')return false;
 const entry=observation.execution.entry??'main.nf';
 for(let link:ProducerOutput|undefined=producer;link;link=link.upstream){
  for(const {path,sha256} of [link,link.receiver]){
   if(path===entry){if(sha256!==observation.candidateSourceSha256)return false;continue;}
   if(!await observedModuleMatches(project,path,sha256,observation))return false;
  }
 }
 return true;
}

function emittedPredicate(definition:any,output:string):PredicateSite|undefined{
 const flow:DeliveryFlow|undefined=definition.deliveryFlow;
 const ports=flow?.emissions.filter(item=>item.name===output);
 if(!flow||ports?.length!==1)return;
 const start=ports[0].head;
 let head=start??(emitted(definition).some((item:any)=>item.name===output&&item.value)?undefined:deliveryBindingBefore(flow,output,definition.endByte));
 for(let depth=0;head&&depth<8;depth++){
  if(head.selector)return head.selector;
  if(head.transforms)return;
  const before=head===start?definition.endByte:head.startByte;
  const member=/^([A-Za-z_]\w*)\.([A-Za-z_]\w*)$/.exec(head.text.replace(/\s+/g,''));
  if(member){
   const branch=deliveryBindingBefore(flow,member[1],before)?.branch;
   return branch?.port===member[2]?branch.site:undefined;
  }
  head=namePattern.test(head.text)?deliveryBindingBefore(flow,head.text,before):undefined;
 }
}

/** Source binding plus effective public override. Dynamic defaults, calls
 * and reassigned selectors require runtime evidence instead. */
async function predicateParameter(cwd:string,entry:string,ordinary:any,workflow:any,tree:any,definition:any,site:PredicateSite){
 const audit=ordinary.inputAudit;
 if(audit?.status==='MISMATCH'||!audit?.parameters?.originalSha256||tree.parameterWrites||
    tree.calls?.some((call:any)=>/^params\./.test(call.function??'')))return;
 const parameters=audit.parameters;
 const resolveBinding=(owner:any,expression:string,before:number)=>{
  for(let i=0;i<8;i++){
   if(/^params\.[A-Za-z_]\w*$/.test(expression))return expression;
   if(!namePattern.test(expression)||owner.deliveryFlow.conditional.includes(expression))return;
   const taken=owner.bindings?.filter((item:any)=>item.kind==='take'&&item.name===expression);
   if(taken?.length===1&&!owner.deliveryFlow.bindings.some((item:any)=>item.name===expression))return expression;
   const bound=deliveryBindingBefore(owner.deliveryFlow,expression,before);
   if(!bound||bound.transforms||bound.component)return;
   expression=bound.text.trim();before=bound.startByte;
  }
 };
 let expression=resolveBinding(definition,site.selector,site.startByte);
 if(expression&&!expression.startsWith('params.')){
  const parsed=entry===workflow.sourcePath?tree:await inspectNextflowDelivery(cwd,entry).catch(()=>undefined);
  if(parsed?.status!=='ANALYSED'||parsed.sourceSha256!==ordinary.candidateSourceSha256||parsed.parameterWrites||
     parsed.calls?.some((call:any)=>/^params\./.test(call.function??'')))return;
  const entries=parsed.definitions?.filter((item:any)=>item.type==='workflow_definition'&&item.name===null);
  if(entries?.length!==1||!entries[0].deliveryFlow||entries[0].controlFlow?.returns?.length)return;
  const caller=entries[0];
  const calls=parsed.calls.filter((item:any)=>item.inWorkflow&&item.workflow===null&&item.function===workflow.name);
  if(calls.length!==1||calls[0].possibleLocalBinding||!caller.controlFlow?.calls?.some((call:any)=>call.unconditional&&call.startByte===calls[0].startByte))return;
  const takes=(definition.bindings??[]).filter((item:any)=>item.kind==='take');
  const index=takes.findIndex((item:any)=>item.name===expression);
  const args=calls[0].positionalArguments;
  if(index<0||args?.length!==takes.length||typeof args[index]!=='string')return;
  expression=resolveBinding(caller,args[index],calls[0].startByte);
 }
 const path=/^params\.([A-Za-z_]\w*)$/.exec(expression??'')?.[1];
 if(!path||!Object.hasOwn(parameters.original??{},path)||!Object.hasOwn(parameters.relocated??{},path))return;
 const value=parameters.original[path];
 if(JSON.stringify(parameters.relocated[path])!==JSON.stringify(value))return;
 return {path:'params.'+path,value,site:site.selector};
}

type PredicateAuthority={key:string;authority:OutputStructureContract['authority'];dataset:boolean;parameter?:string};
async function predicateContext(cwd:string,entry:string,ordinary:any,workflow:any,output:string){
 if(ordinary.observationCoverage?.complete!==true)return;
 const tree=await inspectNextflowDelivery(cwd,workflow.sourcePath).catch(()=>undefined);
 if(tree?.status!=='ANALYSED'||tree.sourceSha256!==workflow.sourceSha256)return;
 if(workflow.sourcePath===entry?tree.sourceSha256!==ordinary.candidateSourceSha256:
   typeof ordinary.directory!=='string'||await readText(resolve(ordinary.directory,'project'),workflow.sourcePath)
    .then(text=>createHash('sha256').update(text).digest('hex')!==tree.sourceSha256,()=>true))return;
 const definition=tree.definitions?.find((item:any)=>item.type==='workflow_definition'&&item.startByte===workflow.startByte&&
   item.name===(workflow.exportedName??workflow.name));
 const site=definition&&emittedPredicate(definition,output);
 if(!site)return;
 const parameter=await predicateParameter(cwd,entry,ordinary,workflow,tree,definition,site);
 if(parameter)return {site,parameter,tree};
}

async function predicateDeliveryFinding(cwd:string,entry:string,ordinary:any,workflow:any,record:any,contract:OutputStructureContract,
 rule:{kind:'only'|'before'|'route';predicateOutput?:string;requirement:PredicateAuthority}):Promise<WorkflowRepairFinding|undefined>{
 if(!record.values.length||record.truncated||record.count!==undefined&&record.count!==record.values.length)return;
 const {key:expected}=rule.requirement;
 const kind=rule.kind;
 const shape=contract.shape;
 const shouldMatch=kind==='before'||kind==='route'&&rule.predicateOutput!==record.output;
 const keyField=shape.kind==='tuple'?shape.items[0]:shape;
 const dataset=(rule.requirement.dataset||datasetRole(keyField))&&!await datasetIdentityAuthorityIssue();
 const normalize=(key:string)=>dataset?datasetIdentity(key,true):key;
 const key=record.values.map((row:unknown)=>shape.kind==='tuple'&&Array.isArray(row)?row[0]:row)
  .find((value:unknown)=>typeof value==='string'&&value.length>0&&value.length<=110&&
   (normalize(value)===expected)===shouldMatch);
 if(typeof key!=='string')return;
 const context=await predicateContext(cwd,entry,ordinary,workflow,rule.predicateOutput??record.output);
 if(!context)return;
 const {site,parameter,tree}=context;
 if(!site||site.operator!==(kind==='before'?'until':kind==='route'?'branch':'filter'))return;
 // Only compare the public key in the position the predicate actually
 // receives. A filename or an unrelated field cannot establish the key.
 if(!(shape.kind==='tuple'?site.field.length===1&&site.field[0]===0:shape.kind==='scalar'&&site.field.length===0))return;
 if(rule.requirement.parameter&&parameter.path!=='params.'+rule.requirement.parameter)return;
 const selector=site.operation==='contains'&&Array.isArray(parameter.value)&&parameter.value.length===1?parameter.value[0]:parameter.value;
 if(selector!==expected)return;
 const domainMismatch=shouldMatch&&key!==expected&&normalize(key)===expected&&['==','contains'].includes(site.operation);
 const inverted=site.operation==='!='&&(!shouldMatch||key===expected);
 if(!domainMismatch&&!inverted)return;
 const producer=await producerOutput(cwd,workflow,record.output,3,undefined,tree);
 const lineage=producer&&typeof ordinary.directory==='string'&&await sameRunProducer(ordinary,resolve(ordinary.directory,'project'),producer)?
  producer.component+'.out.'+producer.consumed.port:undefined;
 const value=JSON.stringify(parameter.value);
 return {code:'PREDICATE_MISMATCH',status:'FAIL',output:contract.output,observedOutput:record.output,workflow:record.workflow,
  source:location(workflow,site.startLine,site.expression),requirement:rule.requirement.authority,
  detail:`${record.workflow}.out.${record.output} emitted key ${JSON.stringify(key)}; ${parameter.path} = ${value} is supplied to ${site.selector}.`+
   (domainMismatch?` The observed key represents dataset ${expected}.`:' The current inequality selects the opposite match condition.')+
   (lineage?` Source port: ${lineage}.`:''),
  observed:{key,parameter,operator:site.operator,operation:site.operation,emittedPort:record.output,producerPort:lineage},
  nextAction:domainMismatch?`At ${workflow.sourcePath}:${site.startLine}, replace the key operand ${site.key} with ${datasetIdentityAuthority.symbol}(${site.key}), using the public helper in ${datasetIdentityAuthority.source}. Keep ${site.selector}, the original rows and the emit.`:
   `At ${workflow.sourcePath}:${site.startLine}, use equality for ${site.key} and ${site.selector}. Preserve the existing records, Paths and emit.`};
}

async function onlySymlinkStaging(task:string){
 const wrapper=resolve(task,'.command.run'),info=await lstat(wrapper).catch(()=>undefined);
 if(!info?.isFile()||info.size>1_000_000)return false;
 const script=await readFile(wrapper,'utf8').catch(()=>undefined);
 const staging=/^nxf_stage\(\) \{\n([\s\S]*?)^\}/m.exec(script??'')?.[1];
 return staging!==undefined&&staging.split('\n').every(line=>/^(?:|true|#.*|rm -f .+|ln -s .+)$/.test(line.trim()));
}

async function taskMembers(observation:any,paths:string[],role:string|undefined,producers:ProducerOutput[],allFiles=false){
 if(typeof observation.directory!=='string'||!['functional','stub'].includes(observation.execution?.mode)||
    !/^[\w-]+$/.test(observation.execution?.id??'')||paths.length>256)return [];
 const project=resolve(observation.directory,'project'),state='.izs/validation/'+observation.execution.id;
 const work=resolve(project,state,'work');
 const physical=await realpath(work).catch(()=>undefined);
 if(!physical||!physical.startsWith((await realpath(project).catch(()=>project))+sep))return [];
 const tracePath=resolve(physical,'../trace.tsv');
 const traceInfo=await lstat(tracePath).catch(()=>undefined);
 const trace=traceInfo?.isFile()&&traceInfo.size<=2_000_000?await readFile(tracePath,'utf8').catch(()=>undefined):undefined;
 const [header,...lines]=(trace??'').trim().split(/\r?\n/);
 const fields=header.split('\t'),hashColumn=fields.indexOf('hash'),nameColumn=fields.indexOf('name'),statusColumn=fields.indexOf('status'),exitColumn=fields.indexOf('exit');
 const completed=lines.map(line=>line.split('\t')).filter(row=>['COMPLETED','CACHED'].includes(row[statusColumn])&&row[exitColumn]==='0');
 const current=await Promise.all(producers.map(producer=>sameRunProducer(observation,project,producer)));
 const owners=producers.filter((_,index)=>current[index]).flatMap(producer=>{
  const names=[producer.component];let terminal=producer;
  while(terminal.upstream){terminal=terminal.upstream;names.push(terminal.component);}
  return terminal.kind==='process_definition'?[{names,terminal,producer}]:[];
 });
 const groups=new Map<string,Set<string>>();
 for(const path of paths){
  const parent=dirname(path);
  if(!(parent.startsWith(work+sep)||parent.startsWith(physical+sep)))continue;
  const group=groups.get(parent)??new Set<string>();
  group.add(basename(path));groups.set(parent,group);
 }
 if(groups.size>32)return [];
 const members:Array<{directory:string;companion:string;missing:string[];task?:string;declaredPort?:string;completePort?:string;qualified:boolean;projectionLoss?:boolean;producer?:ProducerOutput}>=[];
 for(const [parent,names] of groups){
  const task=await realpath(parent).catch(()=>undefined);
  if(!task?.startsWith(physical+sep))continue;
  const taskHash=task.slice(physical.length+1);
  if(!/^[a-f0-9]{2}\/[a-f0-9]{6,}$/i.test(taskHash))continue;
  const rows=completed.filter(row=>/^[a-f0-9]{2}\/[a-f0-9]{6,}$/i.test(row[hashColumn]??'')&&taskHash.startsWith(row[hashColumn]));
  const taskName=rows.length===1?rows[0][nameColumn]?.split(' (')[0]:undefined;
  const owner=owners.filter(item=>taskName===item.names.join(':')||taskName?.endsWith(':'+item.names.join(':')));
  const siblings=await readdir(task,{withFileTypes:true}).catch(()=>[]);
  const actual=siblings.filter(file=>file.isFile()).map(file=>file.name);
  const resolved=owner.length===1?owner[0]:undefined;
  if(!role){
   if(!resolved||!await onlySymlinkStaging(task))continue;
   const {terminal,producer}=resolved;
   // For complete matched FASTQ records, only a uniquely declared compatible
   // port can establish additional task-owned files. Do not count logs,
   // staged input links, or files from a different task or output layout.
   const ports=[terminal.consumed,...terminal.otherNamedPorts].filter(port=>
    /\bpath\s*\(\s*(['"])(?:\*\.)(?:fastq|fq)(?:\.gz)?\1/i.test(port.declaration)&&
    compatibleFilePorts(terminal.consumed,port)&&[...names].every(name=>declaresCompanion(port.declaration,name)));
   if(ports.length!==1)continue;
   const [port]=ports,missing=actual.filter(name=>declaresCompanion(port.declaration,name)&&!names.has(name));
   if(missing.length)members.push({directory:parent,companion:[...names][0],missing,task:taskName,declaredPort:port.port,
    completePort:port.port,projectionLoss:port.port===terminal.consumed.port,qualified:true,producer});
   continue;
  }
  const paired=actual.flatMap(name=>{const match=/^(.+?)([_\.-])(?:[Rr])?([12])(\.[A-Za-z0-9.]+)$/.exec(name);return match?[{name,stem:match[1],separator:match[2],mate:match[3],extension:match[4]}]:[];});
  const terminal=resolved?.terminal;
  const matching=paired.flatMap(a=>a.mate==='1'?paired.filter(b=>b.mate==='2'&&a.stem===b.stem&&a.separator===b.separator&&a.extension===b.extension)
   .map(b=>[a,b] as const):[]);
  const symlinks=allFiles&&terminal&&matching.some(pair=>pair.filter(item=>names.has(item.name)).length===1)&&await onlySymlinkStaging(task);
  const pairs=matching.filter(([a,b])=>names.has(a.name)&&names.has(b.name)||
   symlinks&&terminal&&(names.has(a.name)||names.has(b.name))&&[a,b].every(item=>declaresCompanion(terminal.consumed.declaration,item.name)));
  if(pairs.length!==1)continue;
  const [first,second]=pairs[0],{stem,separator,extension}=first;
  const anchor=names.has(first.name)?first.name:second.name;
  const wanted=(stem+separator+role+extension).toLowerCase();
  const companion=actual.find(name=>name.toLowerCase()===wanted);
  const declared=terminal&&companion?[terminal.consumed,...terminal.otherNamedPorts].filter(port=>declaresCompanion(port.declaration,companion)):[];
  const port=declared[0];
  const alternatives=terminal?declared.filter(port=>port.port!==terminal.consumed.port&&compatibleFilePorts(terminal.consumed,port)&&
   [first,second].every(mate=>declaresCompanion(port.declaration,mate.name))):[];
  const missingMate=[first,second].find(mate=>!names.has(mate.name))?.name;
  const projectionLoss=!!missingMate&&!!terminal;
  const missing=projectionLoss?[missingMate,...(companion&&port?.port===terminal.consumed.port&&!names.has(companion)?[companion]:[])]:companion&&!names.has(companion)?[companion]:[];
  members.push({directory:parent,companion:anchor,missing,task:taskName,declaredPort:projectionLoss?terminal.consumed.port:port?.port,
   completePort:alternatives.length===1?alternatives[0].port:undefined,
   qualified:!!terminal&&(projectionLoss||!companion||!!port),projectionLoss,producer:resolved?.producer});
 }
 return members;
}

/** A captured Path certifies delivery of the artifact, not its contents. */
export function fileInventoryTsvIssue(text:string,requiredRows:readonly string[]){
 const lines=text.replace(/\r\n/g,'\n').replace(/\n$/,'').split('\n');
 let malformed:number|undefined;
 for(const [index,line] of lines.entries()){
  const fields=line.split('\t');
  if(fields.length!==3||fields.some(field=>!field.trim())||!fields[2]||basename(fields[2])!==fields[2]){
   malformed=index+1;
   break;
  }
 }
 const missing=requiredRows.find(row=>!lines.includes(row));
 return malformed||missing?{malformed,missing,rows:lines.filter(line=>line.trim()).length}:undefined;
}

async function observedFileInventoryTable(cwd:string,entry:string,observation:any,request:WorkflowRequest|undefined):Promise<WorkflowRepairFinding|undefined>{
 if(!request||observation?.status!=='OBSERVED'||observation.execution?.status!=='PASS'||
    observation.execution.entry!==entry||observation.observationCoverage?.complete!==true||
    observation.inputAudit?.status==='MISMATCH'||createHash('sha256').update(request.text).digest('hex')!==request.sha256)return;
 const columns=/\bEach line must contain dataset ID, processed RISCD and filename in that order\./i.exec(request.text);
 const report=/\bUse collectFile to create ([\w.-]+\.tsv)\b/i.exec(request.text);
 const ports=/\bemit the generated Path as ([A-Za-z_]\w*) plus the unchanged processed channel as ([A-Za-z_]\w*)\./i.exec(request.text);
 if(!columns||!report||!ports||ports[1]===ports[2]||
    !/\bone line for every actual emitted FASTQ file\b/i.test(request.text)||await datasetIdentityAuthorityIssue())return;
 const [manifest,...others]=observation.observations.filter((item:any)=>item.output===ports[1]);
 const [paired,...ambiguous]=observation.observations.filter((item:any)=>item.output===ports[2]&&item.workflow===manifest?.workflow);
 const file=manifest?.values?.length===1&&manifest.values[0]?.__path;
 if(!manifest||!paired||others.length||ambiguous.length||!completeRows(manifest)||!completeRows(paired)||typeof file!=='string'||basename(file)!==report[1]||
    !paired.values.length||paired.values.length>32)return;
 const rows:Array<{execution:string;dataset:string;files:string[]}>=paired.values.flatMap((row:unknown)=>Array.isArray(row)&&row.length===2&&typeof row[0]==='string'&&
  Array.isArray(row[1])&&row[1].length&&row[1].length<=16&&row[1].every(file=>typeof file?.__path==='string')?
  [{execution:row[0],dataset:datasetIdentity(row[0],true),files:row[1].map(file=>file.__path as string)}]:[]);
 if(rows.length!==paired.values.length||rows.some(row=>!/^DS\d+$/.test(row.dataset)))return;
 const [owner,...owners]=observation.interfaces?.filter((item:any)=>item.name===manifest.workflow&&!item.hasError)??[];
 const table=owner&&!owners.length&&outputBinding(owner,manifest.output);
 const producer=table&&await producerOutput(cwd,owner,paired.output);
 if(!producer||!table)return;
 const origins=await observedTaskOrigins(cwd,observation).catch(()=>undefined);
 if(!origins||!await sameRunProducer(observation,origins.copy,producer))return;
 const allPaths=rows.flatMap(row=>row.files);
 const completed=await Promise.all(allPaths.map(path=>origins.find(path)));
 if(completed.some(task=>!task))return;
 const copy=await realpath(origins.copy),owned=await realpath(file);
 if(!owned.startsWith(copy+sep)||!file.startsWith(origins.copy+sep)&&!file.startsWith(copy+sep))return;
 const handle=await open(owned,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
 let contents:string;
 try{const info=await handle.stat();if(!info.isFile()||info.size>256_000)return;contents=await handle.readFile('utf8');}
 finally{await handle.close();}
 const role=completeFileRole(request.text);
 const additional=role&&await taskMembers(observation,allPaths,undefined,[producer],true);
 const omitted=additional&&additional.find(member=>member.qualified&&member.missing.length&&member.completePort);
 const expected=rows.flatMap(row=>[
  ...row.files.map(path=>basename(path)),
  ...(additional||[]).filter(member=>member.qualified&&row.files.every(path=>dirname(path)===member.directory)).flatMap(member=>member.missing),
 ].map(name=>[row.dataset,row.execution,name].join('\t')));
 const issue=fileInventoryTsvIssue(contents,expected);
 if(!issue)return;
 const projected=issue.missing?.split('\t');
 const formatting='Expand the file list into intact [dataset ID, processed RISCD, Path] rows, then format each complete row with tabs and use the Path basename for the filename.';
 const detail=issue.malformed?
  `${report[1]} contains ${issue.rows} nonblank lines. Line ${issue.malformed} is missing the required three tab-separated values or has a full path instead of a filename.`:
  `${report[1]} omits ${projected?.[2]} for ${projected?.[0]} (${projected?.[1]}), witnessed in the same execution.`;
 const adapter=omitted&&(issue.malformed||projected&&omitted.missing.includes(projected[2]))?
  await completeDeliveryAction(cwd,producer,omitted.completePort,false,true):undefined;
 const nextAction=adapter?adapter.replace(` at ${producer.receiver.path}:${producer.receiver.line}`,' in the inventory projection')+
  ' Keep the existing paired export unchanged. '+formatting:formatting;
 return {code:'DELIVERY_ROW_MISMATCH',status:'FAIL',output:manifest.output,workflow:manifest.workflow,
  source:location(owner,table.startLine,table.value),
  requirement:{requestId:request.id,sha256:request.sha256,start:columns.index,end:columns.index+columns[0].length,quote:columns[0]},
  detail,observed:issue,nextAction};
}

/** Reuse a complete trace of the exact tally input. Only a direct mixture of
 * resolved output ports establishes the population for this narrow check. */
async function tallyDeliveryFinding(observation:any,ordinary:any,contract:OutputStructureContract,requests:WorkflowRequest[],record:any,workflow:any,cwd:string):Promise<WorkflowRepairFinding|undefined>{
 const clause=completeDeliveryClause(requests),result=record.values?.[0];
 if(!clause||!contract.deliveryTally||record.values.length!==1||!Array.isArray(result)||result.length!==2||!result.every(Number.isSafeInteger)||!workflow)return;
 const problem=()=>({code:'CHANNEL_RELATION_UNVERIFIED' as const,status:'INVESTIGATE' as const,output:contract.output,workflow:workflow.name,
  requirement:clause.authority,detail:'The tally was observed but the complete population feeding it is unverified.',
  nextAction:'Verify the tally against complete file deliveries from the resolved producer ports. Retain the delivery count and file count separately.'});
 const binding=outputBinding(workflow,record.output),alias=binding?.value?.trim();
 const aliases=alias&&namePattern.test(alias)?(workflow.bindings??[]).filter((item:any)=>item.name===alias&&item.endByte<=binding.startByte):[];
 const output=aliases.length===1?aliases[0]:binding;
 const receiver=/^([A-Za-z_]\w*)\s*\.\s*reduce\s*\(/.exec(output?.value?.trim()??'')?.[1];
 const inputs=(workflow.bindings??[]).filter((item:any)=>item.name===receiver&&item.endByte<=output?.startByte);
 if(inputs.length!==1)return problem();
 const [input]=inputs;
 const mix=/^([A-Za-z_]\w*\.out\.[A-Za-z_]\w*)\s*\.mix\s*\(\s*([A-Za-z_]\w*\.out\.[A-Za-z_]\w*)\s*\)$/.exec(input.value.trim());
 if(!mix||mix[1]===mix[2])return problem();
 const producers=(await Promise.all(mix.slice(1).map(expression=>producerOutput(cwd,workflow,record.output,3,expression)))).filter((item):item is ProducerOutput=>!!item);
 if(producers.length!==2)return problem();
 const focus={...problem(),observedOutput:record.output,source:location(workflow,output.startLine,output.value),
  observed:{actual:result,input:receiver},detail:record.output+' emitted ['+result+']. The complete file population feeding the reduction still needs a witness.'};
 if(observation?.candidateSourceSha256!==ordinary.candidateSourceSha256||observation?.status!=='OBSERVED'||observation.execution?.status!=='PASS')return focus;
 const pairedResult=(observation.observations??[]).find((item:any)=>item.workflow===record.workflow&&item.output===record.output);
 if(JSON.stringify(pairedResult?.values)!==JSON.stringify(record.values))return focus;
 const streams=(observation.intermediates??[]).filter((item:any)=>item.location?.binding===receiver&&item.location.source_file===workflow.sourcePath&&
  item.location.source_sha256===workflow.sourceSha256&&item.location.source_location===`L${input.startLine}-L${input.endLine}`&&
  item.location.workflow===(workflow.exportedName??workflow.name)&&item.scope==='channel'&&item.truncated===false&&item.count===item.values?.length);
 if(streams.length!==1||!streams[0].count)return problem();
 const rows=streams[0].values as unknown[];
 const rowPaths=rows.map(row=>Array.isArray(row)&&row.length===2&&typeof row[0]==='string'&&Array.isArray(row[1])&&row[1].length&&
  row[1].every((item:unknown)=>item&&typeof item==='object'&&'__path' in item&&typeof item.__path==='string')?
  row[1].map((item:{__path:string})=>item.__path) as string[]:undefined);
 const paths=rowPaths.flatMap(row=>row??[]);
 if(rowPaths.some(row=>!row||new Set(row.map(dirname)).size!==1)||new Set(paths).size!==paths.length)return problem();
 const members=await taskMembers(observation,paths,clause.role,producers);
 if(members.length!==rows.length||members.some(member=>!member.qualified))return problem();
 const expected=[rows.length,paths.length+members.reduce((total,member)=>total+member.missing.length,0)];
 if(expected.every((value,index)=>value===result[index]))return;
 return {code:'DELIVERY_TALLY_MISMATCH',status:'FAIL',output:contract.output,workflow:workflow.name,requirement:clause.authority,
  source:location(workflow,output.startLine,output.value),observed:{expected,actual:result,companion:members.find(member=>member.missing.length)?.missing[0]},
  detail:`${record.output} emitted [${result}] for [delivery count, file count]. The verified input and completed task deliveries establish [${expected}] on this run.`,
  nextAction:'Count each witnessed delivery once and use its complete file list. Preserve the separation of producer methods and repair the reduction or the consumed ports that omitted files.'};
}

/** In the pinned runtime, collectFile interprets a list's first member as a
 * destination. A directly collected public Path list risks changing its own files. */
async function collectedPublicPaths(cwd:string,entry:string,observation:any,contracts:OutputStructureContract[]):Promise<WorkflowRepairFinding|undefined>{
 if(observation.observationCoverage?.complete!==true||observation.execution?.version!=='26.04.6'||!Array.isArray(observation.observations))return;
 const confirmed=new Map<string,OutputStructureContract>();
 for(const contract of contracts){
  if(contract.conflict||contract.shape.kind!=='list'||!['path','file'].includes(contract.shape.item.kind))continue;
  const records=observation.observations.filter((record:any)=>record.output===contract.output);
  if(records.length!==1)continue;
  const [record]=records;
  if(record.truncated===true||!record.values?.length||record.count!==undefined&&record.count!==record.values.length)continue;
  if(record.values.some((row:any)=>Array.isArray(row)&&row.length>=2&&row.every(item=>typeof item?.__path==='string'&&item.__path.startsWith('/'))&&row[0].__path!==row[1].__path))
   confirmed.set(record.workflow+'.'+contract.output,contract);
 }
 if(!confirmed.size)return;
 const source=await readText(cwd,entry).catch(()=>undefined);
 if(!source?.includes('.collectFile')||createHash('sha256').update(source).digest('hex')!==observation.candidateSourceSha256)return;
 const tree=await inspectNextflowDelivery(cwd,entry).catch(()=>undefined);
 if(tree?.status!=='ANALYSED'||tree.sourceSha256!==observation.candidateSourceSha256)return;
 const entries=tree.definitions.filter((owner:any)=>owner.type==='workflow_definition'&&!owner.name);
 if(entries.length!==1||entries[0].controlFlow?.unknown?.length)return;
 const flow=entries[0].controlFlow;
 const bytes=Buffer.from(source);
 const quoted=String.raw`(?:'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*")`;
 const options=new RegExp(String.raw`^\(\s*name\s*:\s*${quoted}(?:\s*,\s*storeDir\s*:\s*${quoted})?\s*\)$`);
 for(const call of tree.calls??[]){
  if(!call.inWorkflow||call.workflow!==null||call.hasError||call.callee?.name!=='collectFile'||!call.receiver||
     !options.test(bytes.subarray(call.callee.endByte,call.endByte).toString().trim())||
     !flow?.calls?.some((site:any)=>site.unconditional&&site.startByte===call.startByte&&site.endByte===call.endByte))continue;
  const access=/^([A-Za-z_]\w*)(\.out)?\.([A-Za-z_]\w*)$/.exec(call.receiver.text);
  if(!access)continue;
  const [,receiver,component,port]=access;
  const earlier=flow.statements.filter((item:any)=>item.endByte<=call.startByte);
  const assignments=earlier.filter((item:any)=>new RegExp('^(?:def\\s+)?'+receiver+'\\s*=(?!=)').test(bytes.subarray(item.startByte,item.endByte).toString().trim()));
  if(component?assignments.length!==0:assignments.length!==1)continue;
  const candidates=flow.calls.filter((site:any)=>site.unconditional&&site.endByte<call.startByte&&
   (component?site.function===receiver:site.statementStartByte===assignments[0].startByte&&site.endByte===assignments[0].endByte));
  if(candidates.length!==1)continue;
  const [invocation]=candidates;
  if(!component&&!new RegExp('^(?:def\\s+)?'+receiver+'\\s*=\\s*$').test(bytes.subarray(assignments[0].startByte,invocation.startByte).toString().trimStart()))continue;
  const contract=confirmed.get(invocation.function+'.'+port);
  if(!contract)continue;
  return {code:'PATH_LIST_USED_AS_COLLECT_TARGET',status:'FAIL',output:port,workflow:invocation.function,
   requirement:contract.authority,source:{path:entry,sha256:tree.sourceSha256,line:call.callee.startLine,expression:call.receiver.text+'.collectFile(...)'},
   detail:`${call.receiver.text} emits complete Path lists. This collectFile call uses the first Path in each list as an output destination and writes the remaining content into it.`,
   nextAction:'Remove the extra collection if only channels are requested. For a separate file-list report, map each list to text before collectFile so the original Paths retain their contents.'};
 }
}

/** Count only complete four-line records in small, same-run output files.
 * Unsupported encodings or layouts cannot establish a failed window count. */
async function fastqPopulation(observation:any,deliveries:unknown[]){
 if(!observation.directory)return;
 const paths=deliveries.map(row=>[...observedPaths(row)]);
 if(paths.some(paths=>paths.length!==1))return;
 const records=await readOwnedFastqPairs(resolve(observation.directory,'project'),paths.map(([file])=>file.path));
 if(records){
  const pairs=records.flat();
  return {total:pairs.length,described:pairs.filter(([header])=>/\S\s+\S/.test(header)).length,files:records.length};
 }
}

function requestedFastaBlocks(request:WorkflowRequest|undefined){
 if(!request)return;
 const matches=[...request.text.matchAll(/(?:^|[.!?]\s+|\n\s*)(?:Public interface clarification:\s*)?(Use splitFasta\(by:\s*(\d+)\) on the single supplied params\.([A-Za-z_]\w*) Path for ([A-Za-z_]\w*))\s*(?=[.!?]|$)/gi)];
 if(matches.length!==1||createHash('sha256').update(request.text).digest('hex')!==request.sha256)return;
 const match=matches[0],[clause,quote,size,parameter,output]=match;
 const by=Number(size),start=match.index+clause.indexOf(quote);
 if(!Number.isSafeInteger(by)||by<1||by>10000)return;
 return {by,parameter,output,authority:{requestId:request.id,sha256:request.sha256,start,end:start+quote.length,quote}};
}

/** Qualify only the exact file parameter. Other inputs may remain unresolved. */
async function auditedFastaRecordCount(observation:any,copy:string,parameter:string){
 const audit:ControlledInputAudit|undefined=observation.inputAudit;
 const params=audit?.parameters;
 if(audit?.version!==1||!['MATCH','PARTIAL'].includes(audit.status)||!params?.original||!params.relocated||
    !Array.isArray(audit.inputs)||audit.copiedRoot!==copy||typeof audit.sourceRoot!=='string')return;
 const hash=observationParametersSha256;
 if(hash(params.original)!==params.originalSha256||hash(params.relocated)!==params.relocatedSha256)return;
 const original=params.original[parameter],relocated=params.relocated[parameter];
 if(typeof original!=='string'||typeof relocated!=='string')return;
 const path=relative(audit.sourceRoot,resolve(audit.sourceRoot,original));
 if(!path||path==='..'||path.startsWith('..'+sep)||/[?*{}\[\]]/.test(path)||resolve(copy,relocated)!==resolve(copy,path))return;
 const matches=audit.inputs.filter(item=>item.path===path&&item.status==='MATCH'&&
  item.originalPath===resolve(audit.sourceRoot,path)&&item.copiedPath===resolve(copy,path)&&
  item.originalSha256&&item.originalSha256===item.copiedSha256);
 if(matches.length!==1)return;
 try{
  // Older probes also passed a private observer parameter. Qualify the actual
  // probe packet when it differs from the public parameter audit.
  if(observation.probeParametersSha256!==params.relocatedSha256){
   const actual=JSON.parse(await readText(copy,'probe-params.json',256_000));
   if(hash(actual)!==observation.probeParametersSha256||actual[parameter]!==relocated)return;
  }
  const contents=await readText(copy,path,256_000);
  if(createHash('sha256').update(contents).digest('hex')!==matches[0].copiedSha256)return;
  let count=0,hasSequence=false;
  for(const rawLine of contents.split(/\r?\n/)){
   const line=rawLine.trimEnd();
   if(!line)continue;
   if(/^>\s*\S/.test(line)){
    if(count&&!hasSequence)return;
    count++;
    hasSequence=false;
   }else{
    if(!count||!/^[A-Za-z*.-]+$/.test(line))return;
    hasSequence=true;
   }
  }
  if(count&&hasSequence)return count;
 }catch{return;}
}

function indexedDeliveryDatasetRequest(request:WorkflowRequest|undefined){
 if(!request)return;
 const matches=[...request.text.matchAll(/(?:^|[.!?]\s+|\n\s*)(Use the dataset key returned by IZS extractKey on each processed execution ID as the outer key of ([A-Za-z_]\w*))\s*(?=[.!?]|$)/gi)];
 if(matches.length!==1||createHash('sha256').update(request.text).digest('hex')!==request.sha256)return;
 const match=matches[0],[clause,quote,output]=match;
 const start=match.index+clause.indexOf(quote);
 return {output,authority:{requestId:request.id,sha256:request.sha256,start,end:start+quote.length,quote}};
}

function indexedDeliveryKeyMismatch(shape:Shape,values:unknown[]){
 const dictionary=values[0];
 if(shape.kind!=='dictionary'||shape.item.kind!=='map'||values.length!==1||
    !dictionary||typeof dictionary!=='object'||Array.isArray(dictionary)||Object.hasOwn(dictionary,'__path'))return;
 const roles=Object.entries(shape.item.fields).flatMap(([label,member])=>{
  if(member.kind!=='map')return [];
  const fields=Object.entries(member.fields).filter(([,field])=>field.kind==='scalar'&&/^processed RISCD$/i.test(field.label??''));
  return fields.length===1?[{label,field:fields[0][0]}]:[];
 });
 if(!roles.length||roles.length!==Object.keys(shape.item.fields).length)return;
 for(const [actual,group] of Object.entries(dictionary)){
  if(!group||typeof group!=='object'||Array.isArray(group))continue;
  for(const {label,field} of roles){
   const member=Object.hasOwn(group,label)?group[label]:undefined;
   const execution=member&&typeof member==='object'&&Object.hasOwn(member,field)?member[field]:undefined;
   if(typeof execution!=='string'||!/^\d+-\d+-[^-]+-.+$/.test(execution))continue;
   const expected=datasetIdentity(execution,true);
   if(actual!==expected)return {actual,expected,field,label,execution};
  }
 }
}

async function observedDatasetManifest(cwd:string,entry:string,observation:any,request:WorkflowRequest|undefined){
 const rule=requestedDatasetManifest(request);
 if(!rule||observation.observationCoverage?.complete!==true||typeof observation.directory!=='string'||
    observation.execution.entry!==entry||!observation.probeSourceSha256||
    observation.execution.entrySourceSha256!==observation.probeSourceSha256)return;
 const valid=(row:any)=>Array.isArray(row.values)&&row.truncated!==true&&(row.count===undefined||row.values.length===row.count);
 const streams=observation.observations.filter((row:any)=>row.output===rule.sibling&&valid(row));
 if(streams.length!==1)return;
 const [stream]=streams;
 const isPath=(value:unknown):value is {__path:string}=>!!value&&typeof value==='object'&&Object.hasOwn(value,'__path')&&typeof (value as {__path:unknown}).__path==='string';
 const possible=observation.observations.filter((row:any)=>row.workflow===stream.workflow&&row.output!==stream.output&&valid(row)&&
  row.values.length===1&&isPath(row.values[0])&&basename(row.values[0].__path)===rule.filename);
 if(possible.length!==1)return;
 const [manifest]=possible,ids=manifestDeliveryIds(stream.values,isPath);
 const owners=observation.interfaces?.filter((item:any)=>item.name===manifest.workflow);
 if(!ids||owners?.length!==1)return;
 const [owner]=owners;
 const ports=emitted(owner).filter((item:any)=>item.name===manifest.output);
 const bindings=ports.length===1?owner.bindings?.filter((item:any)=>item.name===(ports[0].value??ports[0].name))??[]:[];
 if(bindings.length!==1||typeof bindings[0].value!=='string'||!bindings[0].value.includes('.collectFile'))return;
 const [binding]=bindings;
 try{
  const copy=resolve(observation.directory,'project');
  const currentEntry=await readText(cwd,entry);
  if(createHash('sha256').update(currentEntry).digest('hex')!==observation.candidateSourceSha256||
     !await observedModuleMatches(copy,entry,observation.probeSourceSha256,observation))return;
  const ownerBytes=owner.sourcePath===entry?currentEntry:await readText(cwd,owner.sourcePath);
  if(createHash('sha256').update(ownerBytes).digest('hex')!==owner.sourceSha256||
     owner.sourcePath!==entry&&!await observedModuleMatches(copy,owner.sourcePath,owner.sourceSha256,observation))return;
  const file=await realpath(manifest.values[0].__path);
  if(!file.startsWith(await realpath(copy)+sep)||basename(file)!==rule.filename||await datasetIdentityAuthorityIssue())return;
  const handle=await open(file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  let text:string;
  try{
   const before=await handle.stat();
   if(!before.isFile()||before.size>100_000)return;
   const buffer=Buffer.alloc(before.size+1),{bytesRead}=await handle.read({buffer,position:0}),after=await handle.stat();
   if(bytesRead!==before.size||after.size!==before.size||after.mtimeMs!==before.mtimeMs||after.ctimeMs!==before.ctimeMs)return;
   text=new TextDecoder('utf-8',{fatal:true}).decode(buffer.subarray(0,bytesRead));
  }finally{await handle.close();}
  const checked=checkDatasetIdManifest(text,rule.header,ids);
  if(checked.status==='PASS')return;
  const writeManifest=`Pass one newline-terminated dataset ID per delivery to collectFile(name: '${rule.filename}', sort: true, seed: '${rule.header}\\n', newLine: false). Keep the separate trimmed output.`;
  return {code:'DELIVERY_ROW_MISMATCH',status:'FAIL',output:manifest.output,observedOutput:manifest.output,workflow:manifest.workflow,
   source:location(owner,binding.startLine,binding.value),requirement:rule.authority,detail:checked.detail,
   observed:checked.observed??{file:rule.filename,deliveryCount:ids.length},
   nextAction:checked.kind==='execution'?
    `Project each actual trimmed execution ID through IZS extractKey. ${writeManifest}`:writeManifest} satisfies WorkflowRepairFinding;
 }catch{return;}
}

async function auditedTableBytes(observation:any,outputDirectory:string,parameter:string){
 const audit=observation.inputAudit as ControlledInputAudit|undefined;
 const parameters=audit?.parameters,file=parameters?.relocated[parameter];
 if(audit?.status==='MISMATCH'||audit?.version!==1||audit.copiedRoot!==outputDirectory||!parameters||typeof file!=='string'||
    observationParametersSha256(parameters.relocated)!==parameters.relocatedSha256)return;
 if(observation.probeParametersSha256!==parameters.relocatedSha256){
  // Older probes added one observer-owned parameter. Bind the original
  // public parameters to the retained probe without that observer key.
  const probe=JSON.parse(await readText(outputDirectory,'probe-params.json'));
  if(observationParametersSha256(probe)!==observation.probeParametersSha256)return;
  const observerKeys=Object.keys(probe).filter(key=>/^__izs_[a-f0-9]{32}$/.test(key)&&!Object.hasOwn(parameters.relocated,key));
  if(observerKeys.length!==1)return;
  delete probe[observerKeys[0]];
  if(observationParametersSha256(probe)!==parameters.relocatedSha256)return;
 }
 const path=resolve(outputDirectory,file);
 const files=audit.inputs.filter(input=>input.copiedPath===path&&input.status==='MATCH'&&
  input.originalSha256&&input.copiedSha256===input.originalSha256);
 if(files.length!==1||!path.startsWith(outputDirectory+sep))return;
 const {handle,info}=await openProjectFile(outputDirectory,relative(outputDirectory,path));
 try{
  if(info.size>250_000)return;
  const buffer=Buffer.alloc(info.size+1);
  const {bytesRead}=await handle.read({buffer,position:0});
  const bytes=buffer.subarray(0,bytesRead);
  if(bytesRead===info.size&&createHash('sha256').update(bytes).digest('hex')===files[0].copiedSha256)return bytes;
 }finally{await handle.close();}
}

async function observedKeyedTableValue(observation:any,cwd:string,entry:string,request:WorkflowRequest,contracts:OutputStructureContract[]){
 const binding=keyedTableBinding(request.text);
 const contract=binding&&contracts.find(item=>item.output===binding.output&&!item.conflict);
 if(!binding||contract?.shape.kind!=='tuple'||!contract.shape.items[binding.keyIndex]||!contract.shape.items[binding.valueIndex]||
    observation.observationCoverage?.complete!==true||typeof observation.directory!=='string')return;
 const records=observation.observations.filter((item:any)=>item.output===binding.output);
 if(!records.length){
  // A unique near-spelling match on the expressly named workflow supports
  // a value diagnosis only. The exact-name check remains independent.
  const owners=[...new Set(requestedWorkflows([request.text]).filter(item=>item.emit===binding.output).map(item=>item.name))];
  if(owners.length!==1)return;
  const outputs=observation.observations.filter((item:any)=>item.workflow===owners[0]);
  if(outputs.length===1&&portSpelling(outputs[0].output)===portSpelling(binding.output))records.push(outputs[0]);
 }
 if(records.length!==1)return;
 const [record]=records;
 const owners=(observation.interfaces??[]).filter((owner:any)=>owner.name===record.workflow);
 if(owners.length!==1||!Array.isArray(record.values)||record.truncated===true||
    record.count!==undefined&&record.count!==record.values.length)return;
 const [owner]=owners,port=emitted(owner).find((item:any)=>item.name===record.output);
 const outputDirectory=resolve(observation.directory,'project');
 if(!port||observation.execution.entry!==entry||observation.execution.entrySourceSha256!==observation.probeSourceSha256||
    !await observedModuleMatches(outputDirectory,entry,observation.probeSourceSha256,observation)||
    await readText(cwd,entry).then(text=>createHash('sha256').update(text).digest('hex')!==observation.candidateSourceSha256,()=>true)||
    owner.sourcePath!==entry&&(!await observedModuleMatches(outputDirectory,owner.sourcePath,owner.sourceSha256,observation)||
     await readText(cwd,owner.sourcePath).then(text=>createHash('sha256').update(text).digest('hex')!==owner.sourceSha256,()=>true)))return;
 if(owner.sourcePath===entry&&owner.sourceSha256!==observation.candidateSourceSha256)return;
 const bytes=await auditedTableBytes(observation,outputDirectory,binding.parameter);
 if(!bytes)return;
 const table=intactKeyedTable(bytes,binding.key,binding.value);
 if(!table)return;
 const values=new Map(table.map(row=>[row[binding.key],row[binding.value]]));
 for(const row of record.values){
  if(!Array.isArray(row)||row.length!==contract.shape.items.length)continue;
  const key=row[binding.keyIndex],value=row[binding.valueIndex];
  if(typeof key!=='string'||value!==null&&typeof value!=='string'||!values.has(key)||value===values.get(key))continue;
  const expected=values.get(key)!;
  const target=(owner.bindings??[]).filter((item:any)=>item.name===(port.value??port.name)&&item.kind==='binding');
  return {code:'REQUIRED_LITERAL_MISMATCH',status:'FAIL',output:binding.output,observedOutput:record.output,workflow:record.workflow,
   source:location(owner,target.length===1?target[0].startLine:port.startLine,target.length===1?target[0].value:port.name),
   requirement:{requestId:request.id,sha256:request.sha256,start:binding.start,end:binding.start+binding.quote.length,quote:binding.quote},
   observed:{key:key.slice(0,120),field:binding.valueIndex,expected:expected.slice(0,160),actual:value===null?null:value.slice(0,160),parameter:binding.parameter},
   detail:'For '+JSON.stringify(key).slice(0,100)+', the supplied CSV has '+binding.value+'='+JSON.stringify(expected).slice(0,120)+
    '. '+record.output+' emitted '+JSON.stringify(value).slice(0,120)+' at tuple index '+binding.valueIndex+'.',
   nextAction:'Trace only '+binding.value+' from the keyed CSV match to tuple index '+binding.valueIndex+
    '. A join with one shared key emits that key once, then the left and right payloads. Keep each complete file list tied to its key.'} satisfies WorkflowRepairFinding;
 }
}

async function boundObservedOutput(cwd:string,entry:string,observation:any,request:WorkflowRequest,output:string){
 if(observation.status!=='OBSERVED'||observation.execution?.status!=='PASS'||observation.observationCoverage?.complete!==true||
    observation.inputAudit?.status==='MISMATCH'||observation.execution.entry!==entry||!observation.directory||
    !observation.probeSourceSha256||observation.execution.entrySourceSha256!==observation.probeSourceSha256||
    createHash('sha256').update(request.text).digest('hex')!==request.sha256)return;
 const names=new Set(requestedWorkflows([request.text]).filter(item=>item.emit===output).map(item=>item.name));
 if(names.size!==1)return;
 const owners=observation.interfaces?.filter((item:any)=>names.has(item.exportedName??item.name))??[];
 if(owners.length!==1)return;
 const [owner]=owners;
 const records=observation.observations?.filter((item:any)=>item.workflow===owner.name&&item.output===output)??[];
 if(records.length!==1||!Array.isArray(records[0].values)||records[0].truncated===true||
    records[0].count!==undefined&&records[0].count!==records[0].values.length)return;
 const copy=resolve(observation.directory,'project');
 if(await readText(cwd,entry).then(text=>createHash('sha256').update(text).digest('hex'))!==observation.candidateSourceSha256||
    !await observedModuleMatches(copy,entry,observation.probeSourceSha256,observation))return;
 if(owner.sourcePath===entry?owner.sourceSha256!==observation.candidateSourceSha256:
   await readText(cwd,owner.sourcePath).then(text=>createHash('sha256').update(text).digest('hex'))!==owner.sourceSha256||
    !await observedModuleMatches(copy,owner.sourcePath,owner.sourceSha256,observation))return;
 const binding=outputBinding(owner,output);
 if(!binding)return;
 return {owner,copy,rows:records[0].values as unknown[],source:location(owner,binding.startLine,binding.value)};
}

export async function observedHeaderedTableRows(cwd:string,entry:string,observation:any,request:WorkflowRequest){
 const rules=[...request.text.matchAll(/\bRead headered TSV params\.([A-Za-z_]\w*) into ([A-Za-z_]\w*) as named string fields ([A-Za-z_]\w*(?: and [A-Za-z_]\w*)+)\./g)];
 if(rules.length!==1)return;
 const [match,parameter,output,fieldList]=rules[0],fields=fieldList.split(' and ');
 if(new Set(fields).size!==fields.length)return;
 const delivery=await boundObservedOutput(cwd,entry,observation,request,output);
 if(!delivery)return;
 const bytes=await auditedTableBytes(observation,delivery.copy,parameter);
 if(!bytes)return;
 const text=new TextDecoder('utf-8',{fatal:true}).decode(bytes);
 // A blank delimited row can be meaningful. The shared table reader drops
 // entirely empty rows, so this check cannot establish their multiplicity.
 if(/^(?:"")?(?:\t(?:"")?)+\r?$/m.test(text))return;
 const table=readWorkflowTable(text);
 if(!fields.every(field=>table.columns.includes(field)))return;
 const encode=(row:unknown)=>JSON.stringify(fields.map(field=>row&&typeof row==='object'&&Object.hasOwn(row,field)?(row as Record<string,unknown>)[field]:null));
 const remaining=new Map<string,number>();
 for(const row of table){
  const key=encode(row);
  remaining.set(key,(remaining.get(key)??0)+1);
 }
 let unexpected:string|undefined;
 for(const row of delivery.rows){
  const key=encode(row),count=remaining.get(key)??0;
  if(!count){unexpected=key;break;}
  remaining.set(key,count-1);
 }
 const missing=[...remaining].find(([,count])=>count>0)?.[0];
 if(!missing&&!unexpected)return;
 const start=rules[0].index;
 return {code:'DELIVERY_ROW_MISMATCH',status:'FAIL',output,workflow:delivery.owner.name,source:delivery.source,
  requirement:{requestId:request.id,sha256:request.sha256,start,end:start+match.length,quote:match},
  detail:`${output} must preserve the TSV data rows in fields ${fields.join(', ')}. ${unexpected?'Unexpected row '+unexpected.slice(0,120)+'. ':''}${missing?'Unmatched input row '+missing.slice(0,120)+'.':''}`,
  observed:{parameter,fields,rows:delivery.rows.length,expected:table.length,unexpected:unexpected?.slice(0,180),missing:missing?.slice(0,180)},
  nextAction:`Read params.${parameter} with a tab separator and header: true. For each data row, project its named columns (${fields.map(field=>'row.'+field).join(', ')}); preserve the string values and one output map per row.`} satisfies WorkflowRepairFinding;
}

export async function observedReadBatchDelivery(cwd:string,entry:string,observation:any,request:WorkflowRequest,producer:RequestedComponentPort|undefined,companion:string|undefined){
 const rule=readBatchRequirement(request.text);
 if(!rule)return;
 const specs=requestedWorkflows([request.text]),outputs=new Set(specs.map(spec=>spec.emit));
 const output=producer?.peer??(outputs.size===1?[...outputs][0]:undefined);
 if(!output)return;
 const delivery=await boundObservedOutput(cwd,entry,observation,request,output);
 if(!delivery)return;
 let detail:string,nextAction:string,observed:unknown;
 if(rule.kind==='sorted-batches'){
  if(!companion||!producer||companion===output)return;
  const records=observation.observations.filter((item:any)=>item.workflow===delivery.owner.name&&item.output===companion);
  if(records.length!==1||!Array.isArray(records[0].values)||records[0].truncated===true||
     records[0].count!==undefined&&records[0].count!==records[0].values.length)return;
  const paths=records[0].values.flatMap((row:unknown)=>[...observedPaths(row)].map(item=>item.path));
  const discrepancy=await sortedReadBatchDiscrepancy(delivery.copy,paths,delivery.rows,rule.size,rule.allowsText);
  if(!discrepancy)return;
  observed=discrepancy;
  detail=discrepancy.kind==='count'?`The observed ${producer.port} FASTQ files contain ${discrepancy.sourceRecords} complete reads. ${output} emitted ${discrepancy.actual} batches; ${discrepancy.expected} are required.`:
   discrepancy.kind==='length'?`Batch ${discrepancy.index} on ${output} contains ${discrepancy.actual} reads; its required width is ${discrepancy.expected}.`:
   discrepancy.kind==='order'?`The full read header goes backwards at record ${discrepancy.index} on ${output}.`:
   `${output} does not retain the complete FASTQ record multiset from the observed ${producer.port} files.`;
  nextAction=`Parse each actual file from ${producer.port} into complete records, then pool and sort by full read header before batching ${rule.size} at a time with the short tail retained. Keep all record fields and duplicate headers.`;
 }else{
  const discrepancy=await pairedChunkDiscrepancy(delivery.copy,delivery.rows,rule.size);
  if(!discrepancy)return;
  observed=discrepancy;
  detail=discrepancy.kind==='size'?`Row ${discrepancy.row} for ${discrepancy.key} has ${discrepancy.counts[0]} R1 reads and ${discrepancy.counts[1]} R2 reads. Each paired chunk needs equal mate counts, with ${rule.size} pairs per full chunk.`:
   `Row ${discrepancy.row} for ${discrepancy.key} has incompatible mate headers at record ${discrepancy.record}.`;
  nextAction=`Split the two original mates at the same boundaries, with ${rule.size} reads per file in every full pair of chunks. Retain the short tail and pair chunk Paths by original owner and ordinal.`;
 }
 const start=request.text.indexOf(rule.quote);
 return {code:'DELIVERY_ROW_MISMATCH',status:'FAIL',output,workflow:delivery.owner.name,source:delivery.source,detail,nextAction,observed,
  requirement:{requestId:request.id,sha256:request.sha256,start,end:start+rule.quote.length,quote:rule.quote}} satisfies WorkflowRepairFinding;
}

export async function observedFastqQuality(cwd:string,entry:string,observation:any,quality:NonNullable<ReturnType<typeof requestedQualityInventory>>,producer:RequestedComponentPort,ownedOutput?:string){
 if(observation.status!=='OBSERVED'||observation.observationCoverage?.complete!==true||
    observation.execution?.status!=='PASS'||observation.execution.entry!==entry||observation.inputAudit?.status==='MISMATCH'||
    observation.execution.entrySourceSha256!==observation.probeSourceSha256||!observation.directory||
    await datasetIdentityAuthorityIssue())return;
 const copy=resolve(observation.directory,'project');
 if(await readText(cwd,entry).then(text=>createHash('sha256').update(text).digest('hex'),()=>undefined)!==observation.candidateSourceSha256||
    !await observedModuleMatches(copy,entry,observation.probeSourceSha256,observation))return;
 const owners=(observation.interfaces??[]).filter((owner:any)=>(owner.exportedName??owner.name)===producer.workflow);
 if(owners.length!==1)return;
 const [owner]=owners;
 if(owner.sourcePath===entry?owner.sourceSha256!==observation.candidateSourceSha256:
    !await observedModuleMatches(copy,owner.sourcePath,owner.sourceSha256,observation)||
    await readText(cwd,owner.sourcePath).then(text=>createHash('sha256').update(text).digest('hex'),()=>undefined)!==owner.sourceSha256)return;
 const find=(output:string)=>{
  const records=observation.observations.filter((item:any)=>item.workflow===owner.name&&item.output===output&&
   Array.isArray(item.values)&&item.truncated!==true&&(item.count===undefined||item.count===item.values.length));
  return records.length===1?records[0]:undefined;
 };
 const delivery=find(quality.output);
 if(!delivery)return;
 const trimmed=find(quality.companion);
 let observed:ReturnType<typeof qualityInventoryDiscrepancy>=qualityInventoryAlignment(delivery.values)??
  (quality.keyAuthority?qualityInventoryReceiptKey(delivery.values,trimmed?.values):undefined);
 if(!observed){
  if(ownedOutput!==quality.companion)return;
  if(!trimmed?.values.length)return;
  const files=trimmed.values.flatMap((row:unknown)=>{
   if(!Array.isArray(row)||row.length!==2||typeof row[0]!=='string'||typeof row[1]?.__path!=='string')return [];
   const key=datasetIdentity(row[0],true);
   return /^DS\d+$/.test(key)?[{key,path:row[1].__path}]:[];
  });
  if(files.length!==trimmed.values.length)return;
  const reads=await readOwnedFastqPairs(copy,files.map((file:{path:string})=>file.path));
  if(!reads)return;
  const inventory=new Map<string,[string,string][]>();
  for(const [index,file] of files.entries()){
   const records=inventory.get(file.key)??[];
   for(const record of reads[index])records.push(record);
   inventory.set(file.key,records);
  }
  observed=qualityInventoryDiscrepancy(delivery.values,inventory);
 }
 if(!observed)return;
 const outputPort=emitted(owner).find((port:any)=>port.name===quality.output);
 const bindings=(owner.bindings??[]).filter((item:any)=>item.kind==='binding'&&item.name===(outputPort?.value??outputPort?.name));
 const binding=bindings.length===1?bindings[0]:outputBinding(owner,quality.output);
 const source=location(owner,binding?.startLine??outputPort?.startLine??owner.startLine,binding?.value);
 const detail=observed.reason==='empty-quality'?
  `For ${observed.key}, ${quality.output} has ${observed.empty} empty quality strings. The actual filtered FASTQ has a ${observed.expectedLength}-character quality string for ${JSON.stringify(observed.example)}.`:
  observed.reason==='dataset'?`${quality.output} keys a dataset by ${observed.observedKey}. The verified source dataset ID is ${observed.key}.`:
  observed.reason==='duplicate'?`${quality.output} emits more than one inventory for ${observed.key}.`:
  observed.reason==='alignment'?`${quality.output} has ${observed.headers} headers and ${observed.qualities} quality strings for ${observed.key}.`:
  observed.reason==='unexpected'?`${quality.output} emits an inventory for ${observed.key}, with no same-run filtered FASTQ delivery for that dataset.`:
  observed.reason==='missing'?`${quality.output} lacks ${observed.key}, which has ${observed.expected} actual filtered records.`:
  `The emitted header and quality pairs for ${observed.key} differ from its ${observed.expected} complete filtered FASTQ records. The inventory has ${observed.actual} pairs.`;
 const nextAction=observed.reason==='dataset'?`Use the approved IZS extractKey(receipt) as the first field of ${quality.output}. Apply it to the emitted execution ID already bound by the parser. Keep the aligned read pairs and leave ${quality.companion} unchanged.`:
  `Parse the actual ${quality.companion} Path with splitFastq(record: true). Project readHeader and qualityString together before grouping by dataset ID. Retain every pair, including repeated reads and qualities beginning with @ or +.`;
 return {code:'DELIVERY_ROW_MISMATCH',status:'FAIL',output:quality.output,observedOutput:quality.output,workflow:owner.name,
  source,requirement:observed.reason==='dataset'&&quality.keyAuthority?quality.keyAuthority:quality.authority,detail,observed,nextAction} satisfies WorkflowRepairFinding;
}

/** Localize a public paired delivery that recombines the same mate streams
 * without the key already used by the enclosing workflow. */
export async function observedPairedExportCombine(cwd:string,entry:string,observation:any,request:WorkflowRequest){
 const match=/\bKeep both mates together under the same identifier in ([A-Za-z_]\w*)\./.exec(request.text);
 if(!match||createHash('sha256').update(request.text).digest('hex')!==request.sha256||
    /\b(?:Cartesian|cross.product|every possible pair|all combinations)\b/i.test(request.text)||
    observation.status!=='OBSERVED'||observation.execution?.status!=='PASS'||observation.execution.entry!==entry||
    observation.execution.entrySourceSha256!==observation.probeSourceSha256||observation.observationCoverage?.complete!==true||
    observation.inputAudit?.status==='MISMATCH'||!observation.directory)return;
 const [,output]=match,records=(observation.observations??[]).filter((record:any)=>record.output===output);
 if(records.length!==1)return;
 const [record]=records;
 if(record.truncated||!Array.isArray(record.values)||!record.values.length||record.values.length>64||
    (record.count??record.values.length)!==record.values.length||!record.values.every((row:any)=>Array.isArray(row)&&row.length===4&&
     typeof row[0]==='string'&&typeof row[2]==='string'&&typeof row[1]?.__path==='string'&&typeof row[3]?.__path==='string'))return;
 const owners=(observation.interfaces??[]).filter((owner:any)=>owner.name===record.workflow&&!owner.hasError&&owner.sourcePath===entry);
 if(owners.length!==1)return;
 const [owner]=owners,ports=emitted(owner).filter((port:any)=>port.name===output);
 if(ports.length!==1||owner.sourceSha256!==observation.candidateSourceSha256)return;
 const [port]=ports,expression=/^\s*([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)+)\.combine\(\s*([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)+)\s*\)\s*$/.exec(port.value??'');
 if(!expression||expression[1]===expression[2])return;
 const join=`${expression[1]}.join(${expression[2]})`,bindings=(owner.bindings??[]).filter((binding:any)=>
  binding.kind==='binding'&&typeof binding.value==='string'&&binding.value.replace(/\s/g,'')===join&&binding.startLine<port.startLine);
 if(bindings.length!==1||!namePattern.test(bindings[0].name)||
    createHash('sha256').update(await readText(cwd,entry)).digest('hex')!==owner.sourceSha256||
    !await observedModuleMatches(resolve(observation.directory,'project'),entry,observation.probeSourceSha256,observation))return;
 const [binding]=bindings,mismatch=record.values.find((row:any)=>row[0]!==row[2]);
 const detail=mismatch?`${output} pairs two different identifiers. Its unkeyed combine forms a cross-product of the mate streams.`:
  `${output} uses unkeyed combine on the same mate streams joined at line ${binding.startLine}. The observed rows repeat the identifier; distinct owners would generate cross-pairs.`;
 return {code:'DELIVERY_ROW_MISMATCH',status:mismatch?'FAIL':'INVESTIGATE',output,observedOutput:output,workflow:owner.name,
  source:location(owner,port.startLine,port.value),detail,
  requirement:{requestId:request.id,sha256:request.sha256,start:match.index,end:match.index+match[0].length,quote:match[0]},
  observed:{rows:record.values.length,existingKeyedBinding:binding.name,...(mismatch?{differentIdentifiers:[mismatch[0],mismatch[2]]}:{})},
  nextAction:`At ${entry}:${port.startLine}, use the existing keyed ${binding.name} delivery for ${output} if its records match the requested interface. Preserve the identifier and both ordered mate paths.`} satisfies WorkflowRepairFinding;
}

const completeRows=(record:any)=>Array.isArray(record.values)&&record.truncated!==true&&(record.count===undefined||record.count===record.values.length);

/** Match an explicit artifact filename to an emitted binding separately from
 * the public channel label. The witness localizes an edit, not a file-content
 * or preservation verdict. */
export async function observedArtifactPortName(cwd:string,entry:string,observation:any,request:WorkflowRequest|undefined){
 if(!request||observation?.status!=='OBSERVED'||observation.execution?.status!=='PASS'||
    observation.execution.entry!==entry||observation.observationCoverage?.complete!==true||
    !observation.candidateSourceSha256||
    await readText(cwd,entry).then(bytes=>createHash('sha256').update(bytes).digest('hex'),()=>undefined)!==observation.candidateSourceSha256)return;
 const matches=[...request.text.matchAll(/\bEmit ([A-Za-z_]\w*) as Path\.\s+The \1 filename is ([A-Za-z0-9_][\w.-]*\.(?:tsv|csv|txt|json))\./gi)];
 if(matches.length!==1)return;
 const [match]=matches,[quote,output,filename]=match;
 const records=observation.observations??[];
 if(records.some((record:any)=>record.output===output))return;
 const alternatives=records.filter((record:any)=>record.workflow&&completeRows(record)&&
  record.values.length===1&&typeof record.values[0]?.__path==='string'&&basename(record.values[0].__path)===filename);
 if(alternatives.length!==1)return;
 const [record]=alternatives,owners=observation.interfaces?.filter((item:any)=>item.name===record.workflow);
 if(owners?.length!==1)return;
 const [owner]=owners;
 if(await readText(cwd,owner.sourcePath).then(bytes=>createHash('sha256').update(bytes).digest('hex'),()=>undefined)!==owner.sourceSha256)return;
 const ports=emitted(owner).filter((port:any)=>port.name===record.output);
 const binding=ports.length===1?(ports[0].value??ports[0].name):undefined;
 if(!namePattern.test(binding??''))return;
 return {code:'DELIVERY_ROW_MISMATCH',status:'FAIL',output,observedOutput:record.output,workflow:record.workflow,
  source:location(owner,ports[0].startLine,binding),
  requirement:{requestId:request.id,sha256:request.sha256,start:match.index,end:match.index+quote.length,quote},
  observed:{filename,port:record.output},detail:`${filename} is emitted as ${record.workflow}.out.${record.output}. The public port ${output} is missing.`,
  nextAction:`At ${owner.sourcePath}:${ports[0].startLine}, expose the existing file binding with ${output} = ${binding} in emit:. Keep the file name, serialization and other required ports.`
 } satisfies WorkflowRepairFinding;
}

export function requestedNonemptyChannel(request:WorkflowRequest|undefined){
 if(!request||createHash('sha256').update(request.text).digest('hex')!==request.sha256)return;
 const matches=[...request.text.matchAll(/(?:^|[.!?]\s+|\n\nPublic interface clarification:\s*)(Return at least one record through a named workflow on the supplied inputs?)(?=\.|$)/g)];
 if(matches.length!==1)return;
 const [whole,quote]=matches[0],start=matches[0].index+whole.indexOf(quote);
 return {requestId:request.id,sha256:request.sha256,start,end:start+quote.length,quote};
}

/** Complete capture of an all-empty interface can disprove a minimum without
 * inventing a port name. An input receipt gap supports investigation only. */
async function observeEmptyRequiredChannel(cwd:string,entry:string,observation:any,
 requirement:NonNullable<ReturnType<typeof requestedNonemptyChannel>>):Promise<WorkflowRepairFinding|undefined>{
 const coverage=observation.observationCoverage,execution=observation.execution;
 if(coverage?.complete!==true||coverage.strategy!=='reachable-entry-end'||observation.sourceParserStatus!=='ANALYSED'||
    execution?.entry!==entry||!observation.directory||!observation.candidateSourceSha256||!observation.probeSourceSha256||
    execution.entrySourceSha256!==observation.probeSourceSha256||observation.inputAudit?.status==='MISMATCH')return;
 const records=observation.observations??[],outputs=coverage.outputs??[];
 if(!outputs.length||outputs.length!==records.length||new Set(outputs.map((port:any)=>port.workflow)).size!==1||
    !outputs.every((port:any)=>port.subscribed===true&&port.captured===true&&records.filter((row:any)=>
      row.workflow===port.workflow&&row.output===port.output&&completeRows(row)&&row.values.length===0&&row.deferredOperator!==true).length===1)||
    new Set(outputs.map((port:any)=>port.output)).size!==outputs.length)return;
 const copy=resolve(observation.directory,'project'),source=await readText(cwd,entry).catch(()=>undefined);
 if(source===undefined||createHash('sha256').update(source).digest('hex')!==observation.candidateSourceSha256||
    !await observedModuleMatches(copy,entry,observation.probeSourceSha256,observation))return;
 const workflow=outputs[0].workflow,owners=observation.interfaces?.filter((item:any)=>item.name===workflow&&!item.hasError)??[];
 if(owners.length!==1)return;
 const [owner]=owners;
 if(owner.sourcePath===entry?owner.sourceSha256!==observation.candidateSourceSha256:
    await readText(cwd,owner.sourcePath).then(text=>createHash('sha256').update(text).digest('hex'),()=>undefined)!==owner.sourceSha256||
    !await observedModuleMatches(copy,owner.sourcePath,owner.sourceSha256,observation))return;
 const tree=await inspectNextflowDelivery(cwd,entry).catch(()=>undefined);
 const unnamed=tree?.definitions?.filter((item:any)=>item.type==='workflow_definition'&&!item.name&&!item.hasError)??[];
 const factories=tree?.status==='ANALYSED'&&tree.sourceSha256===observation.candidateSourceSha256&&unnamed.length===1?
  tree.calls.filter((call:any)=>!call.hasError&&!call.possibleLocalBinding&&['fromFilePairs','fromPath'].includes(call.callee?.name)&&
   /^(?:channel|Channel)$/.test(call.receiver?.text??'')&&unnamed[0].controlFlow?.calls.some((site:any)=>
    site.startByte===call.startByte&&site.endByte===call.endByte&&site.unconditional)):[];
 const factory=factories.length===1?factories[0]:undefined;
 const qualified=observation.inputAudit?.status==='MATCH'&&observation.inputAudit.inputs?.length>0&&
  observation.inputAudit.inputs.every((item:any)=>item.status==='MATCH');
 return {code:'REQUIRED_RECORDS_MISSING',status:qualified?'FAIL':'INVESTIGATE',workflow,requirement,
  source:factory?location({sourcePath:entry,sourceSha256:observation.candidateSourceSha256},factory.callee.startLine,
   Buffer.from(source).subarray(factory.startByte,factory.endByte).toString().trim()):location(owner,owner.startLine),
  detail:`The complete capture of ${workflow} returned zero records across ${outputs.length} ${outputs.length===1?'port':'ports'}. The request needs at least one record.`+
   (qualified?'':' The supplied input delivery is not fully attested, so the cause of the empty result remains unverified.'),
  observed:{count:0,minimum:1,inputAudit:observation.inputAudit?.status,ports:outputs.map((port:any)=>port.output).slice(0,6)},
  nextAction:factory?`Check the staged input matches at ${entry}:${factory.callee.startLine} before changing later stages. Confirm which records reach the first component.`:
   `Check the staged inputs reaching ${workflow} and identify the first producer with zero records before editing the output projection.`};
}

/** Qualify an unnamed paired-file role without imposing a channel label or a
 * particular owner encoding. Only proven malformed, nonempty payloads fail. */
export async function observedPairedFastqPlaceholder(cwd:string,entry:string,observation:any,request:WorkflowRequest){
 const clause='Deliver both actual mate files in the paired FASTQ delivery.';
 const start=request.text.indexOf(clause);
 if(start<0||request.text.indexOf(clause,start+1)>=0||createHash('sha256').update(request.text).digest('hex')!==request.sha256||
    observation?.execution?.entry!==entry||observation?.inputAudit?.status==='MISMATCH')return;
 const fastqPath=(file:any)=>typeof file?.__path==='string'&&/\.(?:fq|fastq)(?:\.gz)?$/i.test(file.__path);
 const records=observation.observations??[];
 const pairs=records.flatMap((record:any)=>{
  if(!completeRows(record)||!record.values.length||record.values.length>8)return [];
  const rows=record.values.map(pairedDeliveryRow);
  if(rows.some((row:any)=>!row?.files.every(fastqPath)))return [];
  return [{record,rows}];
 });
 if(pairs.length!==1||records.filter((record:any)=>completeRows(record)&&record.values.length&&record.values.every(fastqPath)).length>=2)return;
 const origins=await observedTaskOrigins(cwd,observation).catch(()=>undefined);
 if(!origins)return;
 const [{record,rows}]=pairs;
 for(const row of rows){
  for(const file of row.files){
   const bytes=await whitespaceFastqPayload(origins.copy,file.__path);
   if(!bytes)continue;
   const filename=basename(file.__path);
   const owner=observation.interfaces?.filter((item:any)=>item.name===record.workflow);
   const port=owner?.length===1&&emitted(owner[0]).find((item:any)=>item.name===record.output);
   return {code:'INVALID_FASTQ_PAYLOAD',status:'FAIL',output:record.output,observedOutput:record.output,workflow:record.workflow,
    requirement:{requestId:request.id,sha256:request.sha256,start,end:start+clause.length,quote:clause},
    ...(port?{source:location(owner[0],port.startLine,port.value)}:{}),
    detail:`${record.output} emitted ${filename}, whose ${bytes.decodedBytes} decoded bytes are only whitespace. This is not a valid FASTQ file.`,
    observed:{filename,...bytes,mode:observation.execution.mode},
    nextAction:'Verify the file produced by the selected component and fixture execution mode. Deliver the actual mate Paths from that production step. Keep the two files associated with their dataset.'} satisfies WorkflowRepairFinding;
  }
 }
}

export async function observedWorkflowFindings(observation:any,structure:OutputStructureReport|undefined,contracts:OutputStructureContract[],requests:WorkflowRequest[],cwd?:string,trace?:any,entry='main.nf',pins:readonly ObserverFixturePin[]=[]){
 const findings:WorkflowRepairFinding[]=[];
 if(observation?.status!=='OBSERVED'||observation?.execution?.status!=='PASS')return findings;
 const artifactPort=cwd&&structure?.evidenceUse!=='last_observed'&&await observedArtifactPortName(cwd,entry,observation,requests.at(-1));
 if(artifactPort)findings.push(artifactPort);
 const requestedPort=requestedComponentPort(requests);
 const componentCheck=cwd&&requestedPort?await observedComponentPort(cwd,observation,requestedPort).catch(()=>undefined):undefined;
 if(componentCheck?.status==='FAIL')findings.push(componentCheck.finding);
 const projection=activeComponentRequirement(requests);
 if(cwd&&(projection?.copies||projection?.arrival)&&structure?.evidenceUse!=='last_observed'){
  const checked=await observedDirectComponentDelivery(cwd,observation,projection).catch(()=>undefined);
  if(checked?.status==='FAIL'&&'source' in checked)findings.unshift({
   code:'DELIVERY_ROW_MISMATCH',status:'FAIL',output:projection.output,requirement:projection.authority,
   source:checked.source,detail:checked.detail,
   nextAction:projection.arrival?'Apply last to the actual emitted producer stream. Preserve the selected complete tuple and leave producer inputs unchanged.':
    'At the export, flatMap each unchanged complete delivery to two copies. Preserve the identifier, ordered file paths and all other fields. Leave producer calls and inputs unchanged.'});
 }
 const active=requests.at(-1);
 const nonempty=requestedNonemptyChannel(active);
 if(!findings.length&&cwd&&nonempty&&structure?.evidenceUse!=='last_observed'){
  const empty=await observeEmptyRequiredChannel(cwd,entry,observation,nonempty).catch(()=>undefined);
  if(empty)findings.push(empty);
 }
 if(cwd&&active&&structure?.evidenceUse!=='last_observed'){
  const placeholder=await observedPairedFastqPlaceholder(cwd,entry,observation,active);
  if(placeholder)findings.unshift(placeholder);
 }
 const setting=sourceIntegerRequirement(active);
 if(cwd&&setting&&structure?.evidenceUse!=='last_observed'){
  const check=await observedSourceInteger(cwd,entry,observation.candidateSourceSha256,setting).catch(()=>undefined);
  if(check?.status==='FAIL'&&'source' in check)findings.unshift({
   code:'REQUIRED_LITERAL_MISMATCH',status:'FAIL',source:check.source,requirement:setting.authority,
   detail:check.detail,nextAction:`Set params.${setting.parameter} = ${setting.expected} in the entry. Keep the other supplied settings and workflow wiring.`});
 }
 if(cwd&&active&&structure?.evidenceUse!=='last_observed'){
  const mateDelivery=await observedPairedExportCombine(cwd,entry,observation,active).catch(()=>undefined);
  if(mateDelivery)findings.unshift(mateDelivery);
  const delivery=await observedSharedInputDeliveries(cwd,observation,active).catch(()=>undefined);
  if(delivery)findings.unshift(delivery);
 }
 const inventory=fileInventoryRequirement(requests,requestedPort);
 if(cwd&&inventory&&structure?.evidenceUse!=='last_observed'&&componentCheck?.status!=='FAIL'){
  const checked=await observedFileInventory(cwd,observation,inventory).catch(()=>undefined);
  if(checked?.status==='FAIL')findings.push(checked.finding);
 }
 const arrival=arrivalSelectionRequirement(requests,requestedPort);
 if(cwd&&arrival&&structure?.evidenceUse!=='last_observed'&&componentCheck?.status!=='FAIL'){
  const decision=await observedArrivalSelection(cwd,observation,arrival).catch(()=>undefined);
  if(decision?.status!=='PASS')findings.push({code:'ORDERED_SELECTION',status:decision?.status==='FAIL'?'FAIL':'INVESTIGATE',output:arrival.output,
   requirement:arrival.authority,source:decision&&'source' in decision?decision.source:undefined,
   observed:decision&&'observed' in decision?decision.observed:undefined,
   detail:decision?.detail??'No complete source-relative arrival witness was available.',
   nextAction:arrival.parameter?
    `Apply first with a boolean predicate to the actual ${arrival.producer.port} stream. Match the dataset derived from each execution ID against ${arrival.parameter}; return the selected execution ID and Path together, or no row if none match.`:
    `Select the ${arrival.position} complete receipt directly from the actual ${arrival.producer.port} producer stream and keep its execution ID and entire file list together. A comparison from another run cannot establish this arrival position.`});
 }
 const manifest=cwd&&structure?.evidenceUse!=='last_observed'&&await observedDatasetManifest(cwd,entry,observation,requests.at(-1));
 if(manifest)findings.push(manifest);
 const fileInventory=cwd&&structure?.evidenceUse!=='last_observed'&&
  await observedFileInventoryTable(cwd,entry,observation,requests.at(-1)).catch(()=>undefined);
 if(fileInventory)findings.unshift(fileInventory);
 const windowSize=requests.length?publicFastqWindowSize(requests.at(-1)!.text):undefined;
 const fastaBlocks=requestedFastaBlocks(requests.at(-1));
 const indexedDeliveryKeys=indexedDeliveryDatasetRequest(requests.at(-1));
 const activeRequest=requests.at(-1),quality=requestedQualityInventory(activeRequest);
 const cohort=cwd&&structure?.evidenceUse!=='last_observed'&&
  await nestedCohortPayloadFinding(cwd,entry,observation,contracts,activeRequest);
 if(cohort)findings.unshift(cohort);
 const preview=cwd&&requestedPort&&activeRequest&&componentCheck?.status==='PASS'&&structure?.evidenceUse!=='last_observed'&&
  await observedFastqFilePreview(observation,activeRequest,requestedPort,componentCheck.output).catch(()=>undefined);
 if(preview&&preview.status==='FAIL')findings.unshift({code:'DELIVERY_ROW_MISMATCH',status:'FAIL',output:preview.output,
  requirement:requestedPort?.authority,detail:preview.detail,source:preview.source,nextAction:preview.nextAction});
 const qualityFinding=cwd&&requestedPort&&quality&&structure?.evidenceUse!=='last_observed'&&
  await observedFastqQuality(cwd,entry,observation,quality,requestedPort,componentCheck?.status==='PASS'?componentCheck.output:undefined).catch(()=>undefined);
 if(qualityFinding)findings.unshift(qualityFinding);
 const tableFinding=cwd&&activeRequest&&structure?.evidenceUse!=='last_observed'&&
  await observedKeyedTableValue(observation,cwd,entry,activeRequest,contracts).catch(()=>undefined);
 if(tableFinding)findings.unshift(tableFinding);
 if(cwd&&activeRequest&&structure?.evidenceUse!=='last_observed'){
  const delivery=await observedHeaderedTableRows(cwd,entry,observation,activeRequest).catch(()=>undefined)||
   await observedReadBatchDelivery(cwd,entry,observation,activeRequest,requestedPort,
    componentCheck?.status==='PASS'?componentCheck.output:undefined).catch(()=>undefined);
  if(delivery)findings.unshift(delivery);
 }
 const outputDirectory=typeof observation.directory==='string'?resolve(observation.directory,'project'):undefined;
 let observedEntry:Promise<boolean>|undefined;
 const entryMatches=()=>observedEntry??=(async()=>!!(cwd&&outputDirectory&&observation.execution.entry===entry&&observation.execution.entrySourceSha256&&
  observation.execution.entrySourceSha256===observation.probeSourceSha256&&
  await readText(cwd,entry).then(text=>createHash('sha256').update(text).digest('hex')===observation.candidateSourceSha256,()=>false)&&
  await observedModuleMatches(outputDirectory,entry,observation.probeSourceSha256,observation)))();
 const collectedPaths=cwd&&await collectedPublicPaths(cwd,entry,observation,contracts);
 if(collectedPaths)findings.push(collectedPaths);
 const emptyQueue=cwd&&await emptyProducerInput(cwd,observation,contracts,requests);
 if(emptyQueue)findings.push(emptyQueue);
 const rules=requestedRecords(requests,contracts),literals=publicLiterals(requests);
 const scalarInputs=literals.some(rule=>rule.parameter)&&controlledObservationInputIdentity(observation)?
  observation.inputAudit.parameters.original:undefined;
 const route=explicitDatasetBranch(requests.at(-1)),ordered=contracts.length===1&&orderedDatasetRequest(requests.at(-1));
 const boundary=contracts.length===1&&exclusiveBoundary(requests.at(-1));
 let identityAuthority:ReturnType<typeof datasetIdentityAuthorityIssue>|undefined;
 for(const check of structure?.checks??[]){
  if(findings.length>=4)break;
  const rule=rules.get(check.output);
  const exact=observation.observations.filter((output:any)=>output.output===(check.observedOutput??check.output)&&output.workflow===check.workflow);
  const tentative=!check.workflow&&!check.contract.requiredName&&!check.contract.conflict&&!!rule?branchRoleCandidates(observation,check.output):[];
  const records=exact.length?exact:tentative;
  if(records.length!==1||!Array.isArray(records[0].values))continue;
  const [record]=records,workflow=observation.interfaces?.find((owner:any)=>owner.name===record.workflow);
  const port=workflow&&emitted(workflow).find((item:any)=>item.name===record.output);
  const bindingName=port?.value??port?.name;
  const bindings=workflow?.bindings?.filter((item:any)=>item.name===bindingName)??[];
  const source=check.source?{path:check.source.path,sha256:check.source.sha256,line:check.source.bindingLine??check.source.emitLine??1,
   expression:check.source.expression.slice(0,320)}:workflow&&location(workflow,bindings.length===1?bindings[0].startLine:port?.startLine??workflow.startLine,bindings.length===1?bindings[0].value:bindingName);
  const shape=check.contract.shape;
  const currentCompleteOutput=structure?.evidenceUse!=='last_observed'&&!check.contract.conflict&&record.output===check.output&&
   completeRows(record)&&observation.observationCoverage?.complete===true;
  const textBlocks=currentCompleteOutput&&shape.kind==='string';
  const outputSourceMatches=async()=>!!(cwd&&outputDirectory&&source&&await entryMatches()&&
   (source.path===entry?source.sha256===observation.candidateSourceSha256:
    await readText(cwd,source.path).then(text=>createHash('sha256').update(text).digest('hex')===source.sha256,()=>false)&&
    await observedModuleMatches(outputDirectory,source.path,source.sha256,observation)));
  if(currentCompleteOutput&&workflow&&activeRequest&&shape.kind==='tuple'){
   const explicitOriginal=[...activeRequest.text.matchAll(/\bIn ([A-Za-z_]\w*), field (\d{1,2}) is the original RISCD from the actual input\./g)]
    .filter(clause=>clause[1]===record.output&&shape.items[Number(clause[2])]?.kind==='scalar');
   const originalSlots=explicitOriginal.length===1?[Number(explicitOriginal[0][2])]:
    shape.items.flatMap((field,index)=>field.kind==='scalar'&&/^original RISCD$/i.test(field.label??'')?[index]:[]);
   const idSlots=shape.items.flatMap((field,index)=>datasetRole(field)?[index]:[]);
   const inputs=controlledObservationInputIdentity(observation)?observation.inputAudit.parameters.original.input:undefined;
   if(originalSlots.length===1&&idSlots.length===1&&Array.isArray(inputs)&&!await (identityAuthority??=datasetIdentityAuthorityIssue())){
    const [original]=originalSlots,[dataset]=idSlots;
    const row=record.values.find((value:unknown)=>Array.isArray(value)&&value.length===shape.items.length&&
     typeof value[dataset]==='string'&&typeof value[original]==='string'&&/^DS\d+$/.test(value[original])&&
     datasetIdentity(value[dataset],true)===value[original]);
    const owners=row?inputs.filter(item=>typeof item?.riscd==='string'&&item.riscd!==row[original]&&datasetIdentity(item.riscd,true)===row[original]):[];
    if(row&&owners.length===1&&await outputSourceMatches()){
     findings.unshift({code:'DELIVERY_IDENTITY_MISMATCH',status:'FAIL',output:check.output,workflow:record.workflow,source,
      requirement:check.contract.authority,detail:`${record.output} puts the dataset key ${row[original]} in original execution field ${original}. The audited original RISCD for that dataset is ${owners[0].riscd}.`,
      observed:{field:original,actual:row[original],expected:owners[0].riscd},
      nextAction:'At the final projection keep the matching key and original execution ID in separate slots. Inspect the complete matched row before reordering fields; retain both intact Path lists.'});
     continue;
    }
   }
   const clauses=[...activeRequest.text.matchAll(/\bIn ([A-Za-z_]\w*), fields (\d{1,2}) and (\d{1,2}) are distinct processed RISCD values\./g)];
   const [clause]=clauses;
   if(clauses.length===1&&clause[1]===record.output&&clause[2]!==clause[3]){
    const [left,right]=clause.slice(2).map(Number);
    const execution=(field:Shape|undefined)=>field?.kind==='scalar'&&/\bprocessed RISCD$/i.test(field.label??'');
    const repeated=execution(shape.items[left])&&execution(shape.items[right])&&record.values.find((row:unknown)=>
     Array.isArray(row)&&row.length===shape.items.length&&typeof row[left]==='string'&&row[left]===row[right]);
    if(repeated&&await outputSourceMatches())findings.unshift({code:'DELIVERY_IDENTITY_MISMATCH',status:'FAIL',output:check.output,workflow:record.workflow,source,
     requirement:{requestId:activeRequest.id,sha256:activeRequest.sha256,start:clause.index,end:clause.index+clause[0].length,quote:clause[0]},
     detail:`${record.output} uses ${JSON.stringify(repeated[left])} in both processed execution fields (${left} and ${right}).`,
     observed:{fields:[left,right],identifier:repeated[left]},
     nextAction:'Carry each original processed execution ID alongside its own file list through the match. Use the separate dataset key for matching; do not copy it into either execution field.'});
   }
  }
  if(currentCompleteOutput&&workflow&&activeRequest&&outputDirectory&&shape.kind==='tuple'&&shape.items.length===2&&datasetRole(shape.items[0])&&
     shape.items[1].kind==='map'&&/\bboth supplied paired-end datasets\b/i.test(activeRequest.text)&&
     /\boriginal file lists from the same raw input stream\b/i.test(activeRequest.text)&&controlledObservationInputIdentity(observation)){
   const fields=Object.entries(shape.items[1].fields).filter(([,field])=>field.kind==='list'&&field.item.kind==='path');
   if(fields.length===1&&await outputSourceMatches()){
    const [[field]]=fields;
    const copy=await realpath(outputDirectory).catch(()=>undefined);
    for(const row of record.values.slice(0,8)){
     const paths=Array.isArray(row)?row[1]?.[field]:undefined;
     const file=Array.isArray(paths)&&paths.length===1&&typeof paths[0]?.__path==='string'?paths[0].__path:undefined;
     const mate=file?.replace(/([_.-])R([12])(?=\.(?:fq|fastq)(?:\.gz)?$)/i,(_match:string,sep:string,index:string)=>sep+'R'+(index==='1'?'2':'1'));
     if(!copy||!file||!mate||mate===file||
        !(await Promise.all([file,mate].map(path=>copiedOriginalPath(path,observation.inputAudit,copy)))).every(Boolean))continue;
     findings.unshift({code:'DELIVERY_ROW_MISMATCH',status:'FAIL',output:check.output,observedOutput:record.output,workflow:record.workflow,
      source,requirement:check.contract.authority,detail:`${record.output} delivered only ${basename(file)} for ${row[0]}; its original mate ${basename(mate)} is present in the same audited input pair.`,
      observed:{key:row[0],file:basename(file),missingMate:basename(mate)},
      nextAction:`At the raw-file projection, present each intact file list as one channel item. Bind ${field} to that list directly after the merge; keep the two projections from the same input stream.`});
     break;
    }
   }
  }
  if(currentCompleteOutput&&workflow&&activeRequest&&shape.kind==='tuple'&&shape.items.length===2&&datasetRole(shape.items[0])&&
     shape.items[1].kind==='list'&&shape.items[1].item.kind==='string'&&
     /\b(?:actual filenames|(?:actual delivered |every )?basenames)\b/i.test(activeRequest.text)){
   const names=record.values.flatMap((row:unknown)=>Array.isArray(row)&&Array.isArray(row[1])?row[1]:[]);
   const displayedList=names.find((name:unknown)=>typeof name==='string'&&
    (/^\[.*\.(?:fq|fastq)\b.*\.(?:fq|fastq)\b.*\]$/i.test(name)||name.includes('/')));
   let projection=bindings.length===1?bindings[0]:undefined;
   let fn:RegExpExecArray|null=null;
   for(let depth=0;typeof projection?.value==='string'&&depth<5;depth++){
    fn=/\.getBaseName\s*\(\s*\)|\.baseName\b/.exec(projection.value);
    if(fn)break;
    const name=/^\s*([A-Za-z_]\w*)\s*\./.exec(projection.value)?.[1];
    const upstream=workflow.bindings.filter((item:any)=>item.name===name&&item.endByte<=projection.startByte);
    projection=upstream.length===1?upstream[0]:undefined;
   }
   if((displayedList||fn)&&await outputSourceMatches()){
    const example=String(displayedList??names[0]??'').slice(0,200);
    findings.unshift({code:'DELIVERY_ROW_MISMATCH',status:'FAIL',output:check.output,observedOutput:record.output,workflow:record.workflow,
     source:fn?location(workflow,projection.startLine+projection.value.slice(0,fn.index).split('\n').length-1,projection.value):source,
     requirement:check.contract.authority,detail:displayedList?
      `${record.output} emitted ${JSON.stringify(example)} instead of a separate filename for each Path.`:
      `${record.output} uses ${fn&&fn[0]} and emits ${JSON.stringify(example)}. The requested delivered basename includes its file suffix.`,
     observed:{example},
     nextAction:'At this projection, iterate the emitted file list itself and use file.getFileName().toString() on each Path. Preserve the file suffix, whole list and dataset key.'});
    continue;
   }
  }
  if(currentCompleteOutput&&workflow&&activeRequest&&shape.kind==='list'&&datasetRole(shape.item)&&
     controlledObservationInputIdentity(observation)){
   const scalarBatch=scalarDatasetBatchContract(contracts,activeRequest);
   const fullExecution=scalarBatch?.output===record.output&&executionIdInDatasetBatch(record.values);
   if(scalarBatch&&fullExecution&&await outputSourceMatches()&&!await (identityAuthority??=datasetIdentityAuthorityIssue())){
    const key=datasetIdentity(fullExecution);
    findings.unshift({code:'DELIVERY_IDENTITY_MISMATCH',status:'FAIL',output:check.output,observedOutput:record.output,workflow:record.workflow,
     requirement:scalarBatch.authority,source,detail:`${record.output} contains the full execution ID ${JSON.stringify(fullExecution)} where the request requires the scalar dataset ID ${key}.`,
     observed:{execution:fullExecution,expected:key},
     nextAction:'Apply the approved extractKey helper to each actual processed execution ID before collecting the scalar dataset IDs. Preserve record count and the requested arrival order.'});
    continue;
   }
   const cutoff=/\buntil to stop before the first ID greater than ([A-Za-z_]\w*)\s*=\s*['"]?(DS\d+)\b/i.exec(activeRequest.text);
   const values=record.values.length===1&&Array.isArray(record.values[0])?record.values[0]:[];
   if(cutoff&&observation.inputAudit.parameters.original[cutoff[1]]===cutoff[2]&&
      !await (identityAuthority??=datasetIdentityAuthorityIssue())){
    const wrong=values.find((item:unknown)=>typeof item==='string'&&
     /^DS\d+$/.test(datasetIdentity(item,true))&&datasetIdentity(item,true).length===cutoff[2].length&&datasetIdentity(item,true)>cutoff[2]);
    if(wrong&&await outputSourceMatches()){
     const [quote,parameter,value]=cutoff;
     findings.unshift({code:'PREDICATE_MISMATCH',status:'FAIL',output:check.output,observedOutput:record.output,workflow:record.workflow,source,
      requirement:{requestId:activeRequest.id,sha256:activeRequest.sha256,start:cutoff.index,end:cutoff.index+quote.length,quote},
      detail:`${record.output} retained ${JSON.stringify(wrong)}, which resolves to ${datasetIdentity(wrong,true)} after the inclusive cutoff ${value}.`,
      observed:{key:wrong,parameter,value},
      nextAction:`Before until, emit one scalar dataset ID per item, derived from the actual delivery. Compare each scalar to params.${parameter} passed as a scalar in the caller, then collect the retained prefix.`});
     continue;
    }
   }
  }
  if(cwd&&activeRequest&&currentCompleteOutput){
   const mismatch=await matchedDatasetKeyFinding(cwd,observation,check.contract,activeRequest,record,source,outputSourceMatches);
   if(mismatch){findings.unshift(mismatch);continue;}
  }
  const product=workflow&&currentCompleteOutput&&directCartesianCross(workflow,check.contract,activeRequest,record.values);
  if(product&&await outputSourceMatches()){
   findings.push(product);
   continue;
  }
  if(cwd&&workflow&&currentCompleteOutput&&record.values.length&&activeRequest&&explicitlyPositionalSourceReceipts(activeRequest.text)&&await outputSourceMatches()){
   const crossed=await crossedPositionalReceipt(cwd,workflow,record,check.contract,activeRequest,observation,source);
   if(crossed){findings.unshift(crossed);continue;}
  }
  const minimum=rule?.min??check.contract.minRecords??check.contract.exactRecords??0;
  const emptyFactory='(?:channel|Channel)\\.empty\\(\\s*\\)';
  const explicitEmpty=typeof port?.value==='string'&&new RegExp(`^(?:${emptyFactory}|[A-Za-z_]\\w*\\s*\\?:\\s*${emptyFactory})$`).test(port.value.trim());
  if(currentCompleteOutput&&minimum>0&&!record.values.length&&explicitEmpty&&await outputSourceMatches()){
   const emitSource=location(workflow,port.startLine,port.value);
   findings.push({code:'REQUIRED_RECORDS_MISSING',status:'FAIL',output:check.output,observedOutput:record.output,workflow:record.workflow,
    requirement:rule?.authority??check.contract.authority,source:emitSource,
    detail:`${record.output} emitted zero records. Its emit uses ${port.value.trim().slice(0,120)}, and the request requires at least ${minimum}.`,
    observed:{count:0,minimum,emit:port.value.trim().slice(0,120)},
    nextAction:`At ${emitSource.path}:${emitSource.line}, bind ${record.output} to the channel carrying the requested complete rows. Trace the binding to the required producer ports before removing the empty fallback.`});
   continue;
  }
  if(requestedPort?.library.toLowerCase()==='izs'&&requestedPort.projectionOutput===check.output&&componentCheck&&
     (componentCheck.status==='PASS'||'taskOwned' in componentCheck&&componentCheck.taskOwned)&&
     currentCompleteOutput&&shape.kind==='tuple'&&datasetRole(shape.items[0])&&
     shape.items[1]?.kind==='scalar'&&/^processed RISCD$/i.test(shape.items[1].label??'')){
   const wrong=record.values.find((row:unknown)=>Array.isArray(row)&&typeof row[0]==='string'&&row[0]===row[1]&&
    /^\d{6}-\d+-[^-]+-.+$/.test(row[1])&&datasetIdentity(row[0],true)!==row[0]);
   if(wrong&&await outputSourceMatches()&&!await (identityAuthority??=datasetIdentityAuthorityIssue())){
    const key=datasetIdentity(wrong[1],true);
    findings.push({code:'DELIVERY_IDENTITY_MISMATCH',status:'FAIL',output:check.output,observedOutput:record.output,
     workflow:record.workflow,source,requirement:check.contract.authority,
     detail:`${record.output} emitted the same processed execution ID ${JSON.stringify(wrong[1])} in the dataset and execution fields. The verified IZS dataset key is ${key}.`,
     observed:{field:'[0]',actual:wrong[0],expected:key,execution:wrong[1]},
     nextAction:`Derive the dataset field with the public IZS extractKey helper applied to the processed execution ID. Keep the full execution ID in its own field and retain each actual Path.`});
   }
  }
  if(textBlocks&&check.status==='FAIL'&&bindings.length===1&&typeof bindings[0].value==='string'&&
     /^[\w.\s]+\.splitFastq\(\s*by\s*:\s*[1-9]\d*\s*\)\s*$/.test(bindings[0].value)&&record.values.length&&
     record.values.every((row:unknown)=>Array.isArray(row)&&row.length===2&&typeof row[0]==='string'&&
      typeof row[1]==='string'&&/^@[^\r\n]+\r?\n[^\r\n]+\r?\n\+/.test(row[1]))&&await outputSourceMatches()){
   findings.push({code:'DELIVERY_ROW_MISMATCH',status:'FAIL',output:check.output,observedOutput:record.output,
    workflow:record.workflow,source,requirement:check.contract.authority,
    detail:`${record.output} emits pairs of a metadata string and a FASTQ text chunk. The public output requires each chunk as a String.`,
    observed:{recordShape:['String metadata','String FASTQ chunk'],rows:record.values.length},
    nextAction:'After this splitFastq call, project just the chunk with .map { metadata, chunk -> chunk }. Keep the split size, input channel and any sibling outputs unchanged.'});
  }
  if(fastaBlocks?.output===check.output&&outputDirectory&&textBlocks&&
     record.values.every((value:unknown)=>typeof value==='string')&&await outputSourceMatches()){
   const {by,parameter,authority}=fastaBlocks;
   const count=await auditedFastaRecordCount(observation,outputDirectory,parameter);
   const expected=count===undefined?undefined:Math.ceil(count/by);
   if(expected!==undefined&&expected!==record.values.length)findings.push({code:'DELIVERY_ROW_MISMATCH',status:'FAIL',
    output:check.output,observedOutput:record.output,workflow:record.workflow,source,requirement:authority,
    detail:`The audited params.${parameter} FASTA contains ${count} records. ${record.output} emitted ${record.values.length} text items; splitFasta(by: ${by}) requires ${expected} for that file.`,
    observed:{parameter,records:count,blockSize:by,blocks:record.values.length,expected},
    nextAction:`Apply splitFasta(by: ${by}) to the channel carrying the supplied params.${parameter} Path and deliver its text blocks as ${record.output}. Preserve headers and sequence text.`});
  }
  if(indexedDeliveryKeys?.output===check.output&&currentCompleteOutput&&source){
   const mismatch=indexedDeliveryKeyMismatch(shape,record.values);
   if(mismatch&&await outputSourceMatches()&&!await (identityAuthority??=datasetIdentityAuthorityIssue())){
    findings.push({code:'DELIVERY_IDENTITY_MISMATCH',status:'FAIL',output:check.output,observedOutput:record.output,
     workflow:record.workflow,source,requirement:indexedDeliveryKeys.authority,
     detail:`${record.output} uses ${JSON.stringify(mismatch.actual)} as a dataset key for the ${mismatch.label} execution ${JSON.stringify(mismatch.execution)}. IZS extractKey gives ${JSON.stringify(mismatch.expected)} for that execution.`,
     observed:mismatch,nextAction:'Derive the outer key in each labelled projection with the approved extractKey helper applied to the processed execution ID. Keep the full execution field, its files and the duplicate guard.'});
   }
  }
  if(windowSize&&cwd&&requestedPort?.peer===check.output&&requestedPort.port&&componentCheck?.status!=='FAIL'&&
     shape.kind==='list'&&shape.item.kind==='map'&&shape.item.fields.readHeader?.kind==='string'&&
     !check.contract.conflict&&record.output===check.output&&completeRows(record)&&observation.observationCoverage?.complete===true&&
     observation.inputAudit?.status!=='MISMATCH'&&(workflow?.exportedName??record.workflow)===requestedPort.workflow){
   const companion=requestedPort.port;
   const companions=observation.observations.filter((item:any)=>item.workflow===record.workflow&&item.output===companion&&completeRows(item));
   const population=companions.length===1&&await entryMatches()?await fastqPopulation(observation,companions[0].values):undefined;
   const expected=population&&Math.max(0,population.total-windowSize+1);
   if(population&&expected!==record.values.length)findings.push({code:'DELIVERY_ROW_MISMATCH',status:'FAIL',output:check.output,observedOutput:record.output,
    workflow:record.workflow,source,requirement:check.contract.authority,
    detail:`The observed ${companion} output contains ${population.total} complete records in ${population.files} FASTQ files (${population.described} headers with descriptions). ${record.output} emitted ${record.values.length} windows; collate(${windowSize}, 1, false) requires ${expected} for those records.`,
    observed:{...population,windows:record.values.length,expected},
    nextAction:`Parse the actual ${companion} Paths without dropping valid headers or truncating quality. Sort the pooled complete maps by readHeader and re-emit one map per item before collate(${windowSize}, 1, false).`});
  }
  if(!exact.length){
   if(record.values.length<(rule?.min??0))findings.push({code:'CHANNEL_RELATION_UNVERIFIED',status:'INVESTIGATE',output:check.output,
    observedOutput:record.output,workflow:record.workflow,source,requirement:rule?.authority,
    detail:`The source derives ${record.output} from the ${check.output} branch, which produced ${record.values.length} records. Its public role is still unverified.`,
    observed:{requestedKey:rule?.keys?.length===1?rule.keys[0]:undefined,count:record.values.length},
    nextAction:'Follow the selected branch port to its predicate and compare the actual input key with the requested key. Keep the requested output roles observable.'});
   continue;
  }
  const rawIdentifier=rawIdentifierInProcessedField(observation,check.contract,requests,record,source);
  if(rawIdentifier)findings.push(rawIdentifier);
  const abbreviated=await abbreviatedRawDataset(observation,check.contract,record,source);
  if(abbreviated)findings.push(abbreviated);
  const declared=check.contract.shape;
  if(declared.kind==='tuple'&&declared.items[0]?.kind==='string'&&datasetRole(declared.items[0])&&!check.contract.conflict&&
     observation.observationCoverage?.complete===true){
   const wrong=record.values.find((row:unknown)=>Array.isArray(row)&&row.length===declared.items.length&&typeof row[0]==='number');
   if(wrong)findings.push({code:'DELIVERY_IDENTITY_MISMATCH',status:'FAIL',output:check.output,observedOutput:record.output,workflow:record.workflow,
    source,requirement:check.contract.authority,detail:`${record.output} emitted the number ${wrong[0]} in the required string dataset ID field.`,
    observed:{field:'[0]',actual:wrong[0],type:'number'},nextAction:'Carry the dataset identity supplied by the actual source record through the selection. Keep the output fields tied to that same record.'});
  }
  const requestedKey=rule?.keys?.length===1?rule.keys[0]:undefined;
  const acceptedBranch=route&&workflow?branchProjection(workflow,route.accepted):undefined;
  const observedBranch=route&&workflow?branchProjection(workflow,record.output):undefined;
  const routePort=route&&acceptedBranch&&observedBranch&&[route.accepted,route.rejected].includes(record.output)&&
   observation.observations.filter((item:any)=>item.workflow===record.workflow&&item.output===route.accepted).length===1&&
   acceptedBranch.member[1]===observedBranch.member[1]&&
   [acceptedBranch,observedBranch].every(projection=>projection.member[0].trim()===projection.binding.value.trim());
  const selection=boundary?{kind:'before' as const,requirement:boundary}:
   route&&routePort?{kind:'route' as const,predicateOutput:route.accepted,requirement:{key:route.key,authority:route.authority,dataset:true}}:
   rule?.only&&requestedKey?{kind:'only' as const,requirement:{key:requestedKey,authority:rule.authority,dataset:false}}:undefined;
  const predicate=cwd&&workflow&&!check.contract.conflict&&selection?
   await predicateDeliveryFinding(cwd,entry,observation,workflow,record,check.contract,selection):undefined;
  if(!predicate&&boundary&&boundary.dataset&&boundary.parameter&&currentCompleteOutput&&workflow&&
     shape.kind==='tuple'&&controlledObservationInputIdentity(observation)&&
     observation.inputAudit.parameters.original[boundary.parameter]===boundary.key&&
     !await (identityAuthority??=datasetIdentityAuthorityIssue())){
   const boundaryRow=record.values.find((row:unknown)=>Array.isArray(row)&&typeof row[0]==='string'&&
    datasetIdentity(row[0],true)===boundary.key);
   if(boundaryRow&&await outputSourceMatches()){
    findings.unshift({code:'PREDICATE_MISMATCH',status:'FAIL',output:check.output,observedOutput:record.output,
     workflow:record.workflow,source,requirement:boundary.authority,
     detail:`${record.output} emitted ${JSON.stringify(boundaryRow[0])}, which identifies the excluded dataset ${boundary.key}. The audited params.${boundary.parameter} value is ${JSON.stringify(boundary.key)}.`,
     observed:{outputKey:boundaryRow[0],dataset:boundary.key,parameter:boundary.parameter,value:boundary.key},
     nextAction:`At the selection feeding ${record.output}, compare the dataset ID derived from each row against the supplied boundary value. Check that the until closure returns a boolean and receives the boundary as a scalar. Preserve row order, whole records and the emit.`});
   }
  }
  if(predicate&&!findings.some(finding=>finding.code===predicate.code&&finding.workflow===predicate.workflow&&
     finding.requirement?.start===predicate.requirement?.start&&finding.source?.sha256===predicate.source?.sha256&&
     finding.source?.line===predicate.source?.line&&finding.source?.expression===predicate.source?.expression))findings.unshift(predicate);
  for(const literal of literals.filter(item=>item.output===check.output)){
   const outcome=checkPublicLiteral(literal,record.values,scalarInputs);
   if(literal.parameter&&outcome.status==='BLOCKED'){
    findings.push({code:'PARAMETER_DELIVERY_UNVERIFIED',status:'INVESTIGATE',output:literal.output,requirement:literal.authority,source,
     detail:outcome.detail,nextAction:'Check the scoped observation and input receipt before changing the workflow.',observed:{parameter:literal.parameter}});
    continue;
   }
   if(outcome.status!=='FAIL')continue;
   const row=record.values[outcome.row];
   const wrongWidth=literal.wiring!=='field'&&Array.isArray(row)&&row.length!==literal.tupleSize;
   const wrapped=literal.parameter&&Array.isArray(outcome.observed)&&typeof literal.field==='number';
   findings.push({code:'REQUIRED_LITERAL_MISMATCH',status:'FAIL',output:literal.output,requirement:literal.authority,source,
    detail:outcome.detail,observed:{row:outcome.row,field:literal.field,expected:outcome.expected??literal.expected,actual:outcome.observed},
    nextAction:wrapped?`Keep params.${literal.parameter} scalar in tuple slot ${Number(literal.field)+1}. Trace where that field became a list, preserving each complete input row and its file fields.`:
     literal.parameter?(literal.field===literal.tupleSize!-1?
     `Pass params.${literal.parameter} through the caller and append that complete scalar to each intact row. Keep the producer inputs unchanged.`:
     `Bind the complete params.${literal.parameter} value to tuple slot ${Number(literal.field)+1}. Keep the other fields, their order, and the producer inputs unchanged.`):
     wrongWidth?'Correct the emitted tuple projection. Keep the requested fields in order and append the required label. Preserve the component parameters in their existing input bindings.':
     literal.wiring==='combine'?'Follow the label slot to its value-channel binding. Correct the supplying literal if it is wrong, or restore its projection if the binding already matches. Preserve the other fields.':
     'Correct the required literal in this output projection. Preserve the other fields and record ownership.'});
   break;
  }
  if(rule&&record.values.length<rule.min&&record.truncated!==true&&
     (record.count===undefined||record.count===record.values.length)&&observation.observationCoverage?.complete===true){
   const context=cwd&&workflow&&requestedKey?await predicateContext(cwd,entry,observation,workflow,record.output):undefined;
   const supplied=context?.site.operator==='filter'&&context.site.operation==='contains'&&
    Array.isArray(context.parameter.value)&&context.parameter.value.includes(requestedKey)?
    {path:context.parameter.path,site:context.parameter.site}:undefined;
   findings.push({code:'REQUIRED_RECORDS_MISSING',status:'FAIL',output:check.output,observedOutput:record.output,workflow:record.workflow,requirement:rule.authority,source,
    detail:`${record.output} emitted ${record.values.length} records and the request requires at least ${rule.min}${requestedKey?' for '+requestedKey:''}.`,
    observed:{count:record.values.length,minimum:rule.min,requestedKey,...(supplied?{supplied}: {})},nextAction:requestedKey?
     'Follow the output back to the operator that selects or matches records. Compare actual input keys, their types and the predicate or join key.':
     'Follow the named output to its producer and check which required input or delivery did not arrive. Preserve any output already observed.'});
  }
  if(cwd&&workflow&&!check.contract.conflict){
   const lineage=await wrongDeliveryProducer(cwd,workflow,record,observation,check.contract,requests);
   if(lineage)findings.push(lineage);
  }
  const keys=record.values.map((row:unknown)=>Array.isArray(row)?row[0]:undefined);
  const keyField=shape.kind==='tuple'?shape.items[0]:undefined;
  const identityField=keyField??shape,identityKeys=keyField?keys:record.values;
  if(!predicate&&route&&observation.observationCoverage?.complete===true&&!check.contract.conflict&&
     [route.accepted,route.rejected].includes(check.output)&&!await (identityAuthority??=datasetIdentityAuthorityIssue())){
   const accepted=check.output===route.accepted,observedKeys=record.values.map(publicKey);
   const wrong=observedKeys.find((key:unknown)=>typeof key==='string'&&/^DS\d+$/.test(key)&&(key===route.key)!==accepted);
   if(wrong){
    const {binding,member}=workflow&&branchProjection(workflow,record.output)||{};
    const branchBindings=(workflow?.bindings??[]).filter((item:any)=>member&&item.name===member[1]&&item.endByte<=binding.startByte&&
     workflow.calls?.some((call:any)=>!call.hasError&&call.callee?.name==='branch'&&call.startByte>=item.startByte&&call.endByte===item.endByte&&call.ports?.includes(member[2])));
    const branch=branchBindings.length===1?branchBindings[0]:cwd&&workflow&&member&&binding?
     await branchPredicate(cwd,workflow,member,binding.startByte):undefined;
    const rawKey=record.values.find((row:unknown)=>publicKey(row)===wrong)?.[0];
    findings.push({code:'DELIVERY_IDENTITY_MISMATCH',status:'FAIL',output:check.output,observedOutput:record.output,workflow:record.workflow,
     source:branch?location(workflow,branch.startLine,branch.value):source,
     requirement:route.authority,detail:`${wrong} was observed on ${record.output}; the request routes ${route.key} to ${route.accepted} and the other dataset to ${route.rejected}.`,
     observed:{requestedKey:route.key,observedKey:wrong,rawKey},
     nextAction:rawKey!==wrong?
      `Compare the verified dataset key (${wrong}) from the received record in the branch predicate. The original key is ${String(rawKey).slice(0,120)}. Preserve the required original tuple on ${route.rejected}.`:
      `Compare the dataset key in the branch predicate before projecting ${route.accepted}. Pass each ${route.rejected} record through as its original tuple.`});
   }
  }
  if(ordered&&keyField&&datasetRole(keyField)&&currentCompleteOutput&&observation.inputAudit?.status!=='MISMATCH'){
   const finding=await selectionFinding(ordered,observation,trace,record,workflow,check.contract,source);
   if(finding)findings.push(finding);
  }
  if(!check.contract.conflict&&datasetRole(identityField)&&identityKeys.some((key:unknown)=>typeof key==='string'&&key.length>0&&datasetIdentity(key,true)!==key)&&
     !await (identityAuthority??=datasetIdentityAuthorityIssue())){
   const examples:Array<{observed:string;dataset:string}>=[];
   for(const key of identityKeys){
    if(typeof key!=='string'||!key.length||examples.some(example=>example.observed===key))continue;
    const dataset=datasetIdentity(key,true);
    if(dataset!==key)examples.push({observed:key,dataset});
    if(examples.length===2)break;
   }
   check.datasetIdentity={field:keyField?'[0]':'scalar',examples,
    scope:'Pinned public extractKey encoding applies only to the declared dataset role. Retain the original execution ID for execution-ID roles and preserve the linked file ownership and list order.'};
  }
  if(check.contract.siblingFiles&&!check.contract.conflict){
   const siblings=observation.observations.filter((item:any)=>item.workflow===record.workflow&&item.output===check.contract.siblingFiles);
   const complete=(item:any)=>Array.isArray(item.values)&&(item.count===undefined||item.count===item.values.length)&&item.truncated!==true;
   if(siblings.length===1&&complete(record)&&complete(siblings[0])&&record.values.length!==siblings[0].values.length){
    findings.push({code:'DELIVERY_ROW_MISMATCH',status:'FAIL',output:check.output,requirement:check.contract.authority,source,
     detail:`${record.output} emitted ${record.values.length} IDs and ${siblings[0].output} emitted ${siblings[0].values.length} file lists. The request requires both projections for every delivery.`,
     nextAction:'Project both outputs from the same complete delivery records. Keep each file list intact and check the joint pairing.'});
   }
  }
  const rowIssue=check.issues.find(issue=>issue.row!==undefined);
  if(check.status==='FAIL'&&rowIssue&&check.contract.replaces){
   findings.push({code:'DELIVERY_ROW_MISMATCH',status:'FAIL',output:check.output,observedOutput:record.output,
    workflow:record.workflow,requirement:check.contract.authority,source,
    detail:record.output+' row '+rowIssue.row+' at '+rowIssue.path+' is '+rowIssue.observed+'; the current edit requires '+rowIssue.expected+'.',
    observed:{row:rowIssue.row,field:rowIssue.path,actual:rowIssue.observed,expected:rowIssue.expected},
    nextAction:'Edit the indicated output projection to match the latest request. Keep the emitted name, verified source files and their owners. Then verify the changed projection.'});
  }
  if(check.status==='FAIL'&&rowIssue&&!check.contract.replaces&&shape.kind==='tuple'&&(shape.items.length===2||shape.items.length===3)&&
     datasetRole(shape.items[0])&&shape.items.at(-1)?.kind==='path'){
   const [label,,path]=shape.items.map(item=>'label'in item?item.label:undefined);
   const fields=shape.items.length===3?[label,'role',path??'Path']:[label,'Path'];
   const value=record.values[rowIssue.row!],observed=rowIssue.path==='$'&&Array.isArray(value)?(value.length===0?'[]':value.length+' fields'):rowIssue.observed;
   const alias=record.output!==check.output;
   const finalField=shape.items.length-1,files=Array.isArray(value)?value[finalField]:undefined;
   const pathsInOneField=rowIssue.path===`$[${finalField}]`&&Array.isArray(files)&&files.length&&
    files.every(file=>typeof file?.__path==='string');
   const transposeRequired=requests.some(request=>/\buse transpose\b/i.test(request.text));
   const expandFiles=pathsInOneField?(transposeRequired?
    `At the output projection, apply .transpose(by: [${finalField}]) to the channel of intact tuples with a flat list of actual Paths in field ${finalField}. Expand only this column and keep the other fields scalar.`:
    'Expand only the final file list at the delivery projection. Emit one tuple per Path with the same preceding fields. Keep the existing file objects.'):undefined;
   const flattened=[source?.expression,...check.source?.upstreamBindings?.map(item=>item.expression)??[]].find(expression=>expression&&/\.flatten\s*\(/.test(expression));
   findings.push({code:'DELIVERY_ROW_MISMATCH',status:'FAIL',output:check.output,observedOutput:record.output,workflow:record.workflow,requirement:check.contract.authority,source,
    detail:(alias?`Observed ${record.workflow}.out.${record.output}; ${check.output} was not observed. `:'')+
     (rowIssue.path==='$'?`${record.output} emitted ${observed} at row ${rowIssue.row}.`:
      `${record.output} row ${rowIssue.row} ${rowIssue.path} has ${observed}; expected ${rowIssue.expected}.`)+
     ` The requested projection requires [${fields.join(', ')}] per file.`,
    observed:{row:rowIssue.row,actual:observed,expected:fields},
    nextAction:alias?`Use the observed port as input to the requested outer projection. Resolve its entry call and emit ${check.output} from that workflow; preserve the component's existing port.`:
     flattened?'Replace the final flatten with an expansion of the outer list of rows. Return one complete tuple per file and keep its dataset and role together.':
     expandFiles??'Construct one complete tuple for each requested file at the delivery projection. Preserve the file object and its dataset and check the result.'});
  }
  if(check.status==='FAIL'&&!check.contract.conflict&&!check.contract.replaces&&shape.kind==='tuple'&&
     source&&workflow&&record.output===check.output&&observation.observationCoverage?.complete===true&&
     record.truncated!==true&&(record.count===undefined||record.count===record.values.length)&&
     requests.some(request=>requestedWorkflows([request.text]).some(item=>item.emit===check.output&&item.name===(workflow.exportedName??workflow.name)))){
   const scalarIssues=check.issues.flatMap(issue=>{
    const index=/^\$\[(\d+)\]$/.exec(issue.path)?.[1];
    const field=index===undefined?undefined:shape.items[Number(index)];
    return index!==undefined&&field&&['string','number','boolean','scalar'].includes(field.kind)&&
     issue.observed.startsWith('list[')?[{...issue,slot:Number(index)+1}]:[];
   });
   const mismatches=scalarIssues.filter(issue=>issue.row===scalarIssues[0].row).slice(0,3);
   if(mismatches.length&&!findings.some(finding=>finding.code==='DELIVERY_ROW_MISMATCH'&&finding.output===check.output))
    findings.push({code:'DELIVERY_ROW_MISMATCH',status:'FAIL',output:check.output,observedOutput:record.output,workflow:record.workflow,
     requirement:check.contract.authority,source,
     detail:`${record.output} row ${mismatches[0].row!+1} has collections in scalar fields: ${mismatches.map(issue=>`slot ${issue.slot} is ${issue.observed}; expected ${issue.expected}`).join(', ')}.`,
     observed:{row:mismatches[0].row,fields:mismatches.map(({slot,expected,observed})=>({slot,expected,observed}))},
     nextAction:'Follow the named output back to where these fields became collections. Preserve one complete input record per delivery and keep its scalar identifiers and file lists attached.'});
  }
  // Value equality is only authoritative when the contract explicitly names
  // the projected key field. A processed identifier can be a different role.
  if(rule?.keys&&keys.length>=rule.min&&keys.every((key:unknown)=>typeof key==='string')&&keyField?.kind==='scalar'&&/^(?:dataset|sample|group) (?:ID|key|identifier)$/i.test(keyField.label??'')){
   const dataset=datasetRole(keyField);
   if(!dataset||!await (identityAuthority??=datasetIdentityAuthorityIssue())){
    const normalize=(key:unknown)=>dataset&&typeof key==='string'&&key.length?datasetIdentity(key,true):key;
    const missing=rule.keys.find(key=>!keys.some((actual:unknown)=>normalize(actual)===normalize(key)));
    if(missing)findings.push({code:'DELIVERY_IDENTITY_MISMATCH',status:'FAIL',output:check.output,requirement:rule.authority,source,
     detail:`${record.output} requires ${missing} in the declared ${keyField.label} field. Observed keys: ${keys.slice(0,4).join(', ')}.`,
     observed:{requestedKey:missing,keys:keys.slice(0,4)},
     nextAction:'Repair the exported key at this projection and preserve the existing file ownership. Apply a dataset conversion only when the source establishes its exact encoding.'});
   }
  }
  if(rule?.unique){
   const seen=new Set<string>();
   const duplicate=keys.find((key:unknown)=>typeof key==='string'&&(seen.has(key)||!seen.add(key)));
   if(duplicate!==undefined)findings.push({code:'DUPLICATE_REQUIRED_KEY',status:'FAIL',output:check.output,requirement:rule.authority,source,
    detail:`${record.output} emitted the same key more than once.`,observed:{duplicate},nextAction:'Trace the repeated key to its source and preserve exactly one record per requested input.'});
  }
  if(typeof observation.directory==='string'){
   const project=resolve(observation.directory,'project'),examinedGzip=new Set<string>();
   const required=check.contract.requiredName||requests.some(request=>requestedWorkflows([request.text]).some(item=>item.emit===check.output&&item.name===(workflow?.exportedName??record.workflow)));
   for(const item of observedPaths(record.values)){
    if(await missingOwnedArtifact(item.path,project)){
     const misplaced=cwd&&currentCompleteOutput&&await misplacedInputPath(item.path,cwd,project,pins);
     findings.push({code:'EMITTED_PATH_MISSING',status:'FAIL',output:check.output,requirement:check.contract.authority,source,
      detail:`${record.output} emitted a missing Path at [${item.fields.join('][')}].`+(misplaced?
       ` The emitted path is ${misplaced.original}, while the verified staged input is ${misplaced.staged}.`:''),
      observed:{filename:basename(item.path),...(misplaced||{})},nextAction:misplaced?
       'Fix the original input channel so it resolves the staged Paths once. Derive the receipt and invoke the task from those same file-bearing records. Keep positional pairing intact.':
       'Inspect the expression constructing this Path. Preserve actual upstream file objects and check whether each indexed item is a tuple, a list, or an individual Path.'});
     break;
    }
    const actualRequired=!!check.contract.actualArtifactDelivery;
    if((!required&&!actualRequired)||!currentCompleteOutput||observation.inputAudit?.status==='MISMATCH'||
       !item.path.endsWith('.gz')||examinedGzip.size>=16||examinedGzip.has(item.path)||
       (!actualRequired&&!declaredPathField(check.contract.shape,item.fields.slice(1))))continue;
    if(actualRequired&&!await outputSourceMatches())continue;
    examinedGzip.add(item.path);
    const bytes=await invalidObservedGzipHeader(item.path,project);
    if(bytes===undefined)continue;
    const filename=basename(item.path);
    findings.push({code:'EMITTED_GZIP_HEADER_INVALID',status:'FAIL',output:check.output,requirement:check.contract.authority,source,
     detail:`${record.output} delivered ${filename} (${bytes} bytes). ${bytes<18?'It is too short to contain a gzip member.':'Its leading bytes are not a gzip header.'}`,observed:{filename,bytes,field:item.fields},
     nextAction:'At this output, use the actual compressed Path returned by its producing component. Preserve the requested record and producer identity.'});
    break;
   }
  }
  const completeRole=completeDeliveryClause(requests);
  const scopedFileRole=activeRequest&&[...activeRequest.text.matchAll(/\bUse every actual FASTQ file from the complete task list for ([A-Za-z_]\w*)\./g)];
  const clause=(contracts.length===1||shape.kind==='path'&&scopedFileRole?.length===1&&scopedFileRole[0][1]===record.output)&&completeRole;
  if(clause&&currentCompleteOutput&&workflow&&cwd&&shape.kind==='map'&&
     shape.fields.processed_deliveries?.kind==='number'&&shape.fields.delivered_files?.kind==='number'&&
     /\bcounting each delivery once\b/i.test(activeRequest?.text??'')&&record.values.length===1&&await outputSourceMatches()){
   const value=record.values[0],linked=await producerOutput(cwd,workflow,record.output);
   const task=linked?.kind==='process_definition'?linked:linked?.upstream;
   if(linked&&task?.kind==='process_definition'&&(task===linked||task.passthrough)&&
      await sameRunProducer(observation,outputDirectory!,linked)){
    const complete=[task.consumed,...task.otherNamedPorts].filter(item=>compatibleFilePorts(task.consumed,item)&&
     /\bpath\s*\(\s*(['"])\*\.(?:fastq|fq)(?:\.gz)?\1/i.test(item.declaration));
    const origins=complete.length===1&&await observedTaskOrigins(cwd,observation).catch(()=>undefined);
    const scope=(task===linked?[task.component]:[linked.component,task.component]).join(':');
    const files=origins&&await origins.outputPaths(scope,name=>declaresCompanion(complete[0].declaration,name)).catch(()=>undefined);
    if(files&&value.processed_deliveries===files.length&&Number.isSafeInteger(value.delivered_files)){
     const count=files.reduce((total,row)=>total+row.length,0);
     const companion=files.flat().map(path=>basename(path)).find(name=>name.toLowerCase().includes(clause.role));
     if(companion&&value.delivered_files!==count){
      findings.unshift({code:'DELIVERY_TALLY_MISMATCH',status:'FAIL',output:check.output,observedOutput:record.output,
       workflow:record.workflow,source:linked.receiver,requirement:clause.authority,
       detail:`${record.output} counted ${value.delivered_files} files across ${files.length} deliveries. The completed tasks expose ${count} files on ${complete[0].port}, including ${companion}.`,
       observed:{reportedFiles:value.delivered_files,expectedFiles:count,deliveries:files.length},
       nextAction:complete[0].port===task.consumed.port?
        'Count the complete file list in each already-delivered record inside the reduction. Preserve the separate delivery counter.':
        await completeDeliveryAction(cwd,linked,complete[0].port,false,true)});
      continue;
     }
    }
   }
  }
  const methods=shape.kind==='tuple'&&shape.items.length===2?shape.items[1]:undefined;
  const pathsField=(field:Shape)=>field.kind==='list'&&field.item.kind==='path';
  const typedMethods=methods?.kind==='map'&&Object.keys(methods.fields).length===2&&
   Object.values(methods.fields).every(field=>pathsField(field)||field.kind==='map'&&!!field.fields.files&&pathsField(field.fields.files))||
   methods?.kind==='list'&&methods.item.kind==='tuple'&&methods.item.items.length===3&&pathsField(methods.item.items[2]);
  const pairedAuthority=!clause&&contracts.length===1&&typedMethods&&completeMatchedDelivery(activeRequest);
  if(!clause&&!pairedAuthority)continue;
  if(structure?.evidenceUse==='last_observed')continue;
  const sourceQualified=!!(currentCompleteOutput&&workflow&&cwd&&await outputSourceMatches());
  if(check.contract.deliveryTally&&cwd){
   const finding=await tallyDeliveryFinding(trace,observation,check.contract,requests,record,workflow,cwd);
   if(finding)findings.push(finding);
   continue;
  }
  const producer=clause&&sourceQualified&&cwd?await producerOutput(cwd,workflow,record.output):undefined;
  const producers=pairedAuthority&&sourceQualified&&cwd?await pairedDeliveryProducers(cwd,workflow,record.output):producer?[producer]:[];
  if(pairedAuthority&&producers.length!==2)continue;
  const paths=[...observedPaths(record.values)].map(item=>item.path);
  const members=await taskMembers(observation,paths,scopedFileRole?.length===1?undefined:clause?clause.role:undefined,
   producers,!!(clause&&clause.allFiles));
  const missing=members.find(member=>member.qualified&&member.missing.length)??members.find(member=>member.missing.length);
  if(!missing)continue;
  const implicated=missing.producer??producer;
  const consumed=implicated&&implicated.component+'.out.'+implicated.consumed.port;
  const requestText=requests.map(request=>request.text).join('\n');
  const preservesBytes=/\b(?:exact (?:source )?bytes|byte[- ]for[- ]byte|do not (?:modify|edit|change) (?:the )?(?:source|wrapper|component))\b/i.test(requestText);
  const allowAdapter=/\b(?:local|additive) adapter may (?:add|expose)\b/i.test(requestText)||!!pairedAuthority;
  const projectNext=missing.qualified&&implicated&&cwd?(missing.projectionLoss?
   `Keep ${consumed}. Repair the final projection so each required Path survives with its owner and requested order.`:
   await completeDeliveryAction(cwd,implicated,missing.completePort,preservesBytes,allowAdapter)):undefined;
  const companionFinding={code:'REQUIRED_TASK_FILE_OMITTED',status:missing.qualified?'FAIL':'INVESTIGATE',output:check.output,workflow:record.workflow,
   source:missing.qualified&&!missing.projectionLoss?implicated?.receiver??source:source,
   requirement:clause?clause.authority:pairedAuthority||undefined,detail:missing.qualified?
    `${record.output} omits ${missing.missing[0]}. Completed task ${missing.task} exposes it on ${missing.declaredPort}; the candidate consumes ${consumed}.`:
    `${missing.missing[0]} is present alongside ${missing.companion}. Its task and declared delivery are unverified.`,
   observed:{missingFile:missing.missing[0],...(missing.projectionLoss?{missingFiles:missing.missing}:{}),companion:missing.companion,task:missing.task,consumed,mode:observation.execution.mode},
   nextAction:projectNext??'Verify the completed task, owner, and source declaration for this file before changing the delivery.'} satisfies WorkflowRepairFinding;
  const expansion=projectNext&&missing.qualified&&!missing.projectionLoss&&findings.findIndex(finding=>
   finding.code==='DELIVERY_ROW_MISMATCH'&&finding.output===check.output&&finding.nextAction.includes('.transpose(by: '));
  if(typeof expansion==='number'&&expansion>=0){
   const rowMismatch=findings[expansion];
   findings[expansion]={...companionFinding,detail:companionFinding.detail+' '+rowMismatch.detail,
    nextAction:projectNext!.replace('ports and record projection.','ports.')+' '+rowMismatch.nextAction};
  }else findings.push(companionFinding);
 }
 return findings.slice(0,4);
}

function completeTraceRows(item:any){
 return item?.truncated===false&&Array.isArray(item.values)&&item.count===item.values.length;
}

function requestedProduct(finding:WorkflowRepairFinding,request:WorkflowRequest|undefined,left:any,right:any,result:any,trace:any,ordinary:any){
 if(!request||request.id!==finding.requirement?.requestId||request.sha256!==finding.requirement.sha256||left.location.operator!=='cross'||
    !/\ball\s+(?:possible\s+|[\w-]+\/[\w-]+\s+)?combinations\b/i.test(request.text)||
    !/\b(?:regardless of (?:[\w-]+\s+){0,2}(?:identity|key|id)s?|without matching\s+(?:on|by)\s+(?:[\w-]+\s+){0,2}keys?)\b/i.test(request.text)||
    /\b(?:exclude|skip|filter out|only include)\s+(?:some|any|the)\s+combinations\b/i.test(request.text)||
    ![left,right,result].every(completeTraceRows)||!left.count||!right.count||result.count>=left.count*right.count||
    trace.observationCoverage?.complete!==true||ordinary.observationCoverage?.complete!==true||
    !ordinary.inputAudit?.parameters?.originalSha256||trace.inputAudit?.parameters?.originalSha256!==ordinary.inputAudit.parameters.originalSha256||
    [trace,ordinary].some(item=>item.inputAudit?.status==='MISMATCH'||item.execution?.status!=='PASS')||
    !['mode','version','parser'].every(key=>ordinary.execution?.[key]&&ordinary.execution[key]===trace.execution?.[key]))return;
 return {left:left.count,right:right.count,expected:left.count*right.count,actual:result.count};
}

function matchingKeyIndex(location:any){
 if(location?.defaultMatchKey===true)return 0;
 const expression=location?.expression??'';
 if(location?.operator==='cross'){
  const match=/\.cross\s*\(\s*[A-Za-z_]\w*\s*\)\s*\{\s*(?:([A-Za-z_]\w*)\s*->\s*)?([A-Za-z_]\w*)\s*\[\s*(\d{1,2})\s*\]\s*\}\s*$/.exec(expression);
  if(match&&(match[1]??'it')===match[2])return Number(match[3]);
 }
 if(location?.operator==='combine'){
  const match=/\.combine\s*\(\s*[A-Za-z_]\w*\s*,\s*by\s*:\s*\[\s*(\d{1,2})\s*\]\s*\)\s*$/.exec(expression);
  if(match)return Number(match[1]);
 }
}

function observedMatchKeys(input:any,right:any,result:any,trace:any,ordinary:any,normalize?:((key:string)=>string)|false){
 const column=matchingKeyIndex(input.location);
 if(column===undefined||!completeTraceRows(input)||!completeTraceRows(right)||!completeTraceRows(result)||
    trace.observationCoverage?.complete!==true||ordinary.observationCoverage?.complete!==true||
    !ordinary.inputAudit?.parameters?.originalSha256||trace.inputAudit?.parameters?.originalSha256!==ordinary.inputAudit.parameters.originalSha256||
    [trace,ordinary].some(item=>item.inputAudit?.status==='MISMATCH'||item.execution?.status!=='PASS')||
    !['mode','version','parser'].every(key=>ordinary.execution?.[key]&&ordinary.execution[key]===trace.execution?.[key]))return;
 const keys=(item:any)=>item.values.map((row:unknown,i:number)=>{
  const key=Array.isArray(row)?row[column]:column===0?row:undefined;
  const kind=(Array.isArray(row)?item.types?.[i]?.items?.[column]:item.types?.[i])?.className;
  return key!==null&&['string','number','boolean'].includes(typeof key)&&typeof kind==='string'?{key,kind}:undefined;
 });
 const left=keys(input),reports=keys(right);
 if(!left.length||!reports.length||left.some((entry:any)=>!entry)||reports.some((entry:any)=>!entry))return;
 const pairs=left.flatMap((entry:any)=>reports.filter((other:any)=>entry.key===other.key).map((other:any)=>({left:entry,right:other})));
 const sameType=pairs.find((entry:any)=>entry.left.kind===entry.right.kind);
 const comparable=normalize&&left.flatMap((entry:any)=>reports.flatMap((other:any)=>{
  if(typeof entry.key!=='string'||typeof other.key!=='string'||entry.key===other.key)return [];
  const dataset=normalize(entry.key);
  return /^DS\d+$/.test(dataset)&&dataset===normalize(other.key)?[{left:entry,right:other,dataset}]:[];
 }))[0];
 const witness=sameType??pairs[0]??(comparable||{left:left[0],right:reports[0]});
 const interpolated=!!pairs[0]&&(input.location.operator==='cross'?pairs[0].left.kind.endsWith('.GStringImpl')||pairs[0].right.kind.endsWith('.GStringImpl'):
  pairs[0].left.kind!==pairs[0].right.kind&&[pairs[0].left.kind,pairs[0].right.kind].every(kind=>/\.(?:GStringImpl|String)$/.test(kind)));
 return {...witness,column,sameType:!!sameType,interpolated,dataset:!sameType&&!pairs.length&&comparable?comparable.dataset:undefined};
}

/** Match only an exact membership predicate and two captured, typed operands. */
function typedFilterWitness(finding:WorkflowRepairFinding,input:any,result:any,trace:any,ordinary:any){
 if(finding.code!=='REQUIRED_RECORDS_MISSING'||input.location.operator!=='filter'||
    !completeTraceRows(input)||!completeTraceRows(result)||result.count!==0||
    trace.observationCoverage?.complete!==true||ordinary.observationCoverage?.complete!==true||
    !ordinary.inputAudit?.parameters?.originalSha256||
    trace.inputAudit?.parameters?.originalSha256!==ordinary.inputAudit.parameters.originalSha256||
    [trace,ordinary].some(item=>item.inputAudit?.status==='MISMATCH')||
    !['mode','version','parser'].every(key=>ordinary.execution?.[key]&&ordinary.execution[key]===trace.execution?.[key]))return;
 const match=/\.filter\s*\{\s*(?:([A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*)\s*->\s*)?(?:return\s+)?([A-Za-z_]\w*)\.contains\s*\(\s*([A-Za-z_]\w*)(?:\[(\d+)\])?\s*\)\s*\}\s*$/.exec(input.location.expression??'');
 const key=(finding.observed as {requestedKey?:string}|undefined)?.requestedKey;
 if(!match||typeof key!=='string')return;
 const names=(match[1]??'it').split(/\s*,\s*/),index=names.indexOf(match[3]);
 if(index<0||match[4]!==undefined&&names.length!==1)return;
 const [selection,...ambiguous]=(trace.intermediates??[]).filter((item:any)=>['take','binding'].includes(item.location?.kind)&&
  item.location.binding===match[2]&&item.location.workflow===input.location.workflow&&
  item.location.source_file===input.location.source_file&&item.location.source_sha256===input.location.source_sha256);
 if(ambiguous.length||!completeTraceRows(selection)||selection.count!==1||!Array.isArray(selection.values[0]))return;
 const selected=selection.values[0].map((value:unknown,i:number)=>({value,type:selection.types?.[0]?.items?.[i]?.className}))
  .filter((item:{value:unknown})=>item.value===key);
 if(selected.length!==1||selected[0].type!=='java.lang.String')return;
 const field=match[4]!==undefined?Number(match[4]):names.length>1?index:undefined;
 const keys=input.values.map((row:any,i:number)=>({value:field===undefined?row:row?.[field],
  type:(field===undefined?input.types?.[i]:input.types?.[i]?.items?.[field])?.className})).filter((item:{value:unknown})=>item.value===key);
 if(keys.length!==1||keys[0].type!=='org.codehaus.groovy.runtime.GStringImpl')return;
 return {operator:'filter',predicate:match[0].trim(),key,actualType:keys[0].type,selectionType:selected[0].type,before:input.count,after:result.count,selector:match[2]};
}

function splitDatasetGroup(finding:WorkflowRepairFinding,input:any,result:any,pinned:boolean,requests?:readonly WorkflowRequest[]){
 const requirement=finding.requirement;
 const request=requests?.at(-1);
 if(!pinned||input.location.operator!=='groupTuple'||!requirement||request?.id!==requirement.requestId||request.sha256!==requirement.sha256||
    !/\[\s*dataset[- ]ID\b/i.test(requirement.quote)||
    !completeTraceRows(input)||!completeTraceRows(result)||result.count!==0)return;
 const args=/\.groupTuple\s*\(([^()]*)\)\s*$/.exec(input.location.expression??'')?.[1];
 if(!args)return;
 const size=/\bsize\s*:\s*([2-9])\b/.exec(args)?.[1];
 if(!size)return;
 const countWord=['two','three','four','five','six','seven','eight','nine'][Number(size)-2];
 const perDataset=new RegExp('\\b(?:group|collect) exactly (?:the )?(?:'+size+'|'+countWord+')[ \\t]+[^.!?\\n]{1,60} per dataset\\b','i');
 if(!perDataset.test(request.text)&&!/(?:^|[.!?]\s+)(?:then\s+)?group\s+(?:the\s+)?(?:records\s+|rows\s+)?by (?:the )?dataset[- ]ID\b/i.test(request.text))return;
 // Parse the supported argument set explicitly, including the default key.
 const entries=args.split(',').map(arg=>arg.trim());
 if(entries.length>2||entries.filter(arg=>arg.startsWith('size')).length!==1||
    entries.some(arg=>!/^size\s*:\s*[2-9]$|^by\s*:\s*(?:0|\[0\])$/.test(arg)))return;
 const keys=input.values.map((row:unknown)=>Array.isArray(row)&&typeof row[0]==='string'?row[0]:undefined);
 if(keys.some((key:unknown)=>typeof key!=='string'||!/^\d+-\d+-[^-]+-.+$/.test(key))||new Set(keys).size!==keys.length)return;
 const groups=new Map<string,string[]>();
 for(const key of keys as string[]){
  const dataset=datasetIdentity(key);
  groups.set(dataset,[...groups.get(dataset)??[],key]);
 }
 const example=[...groups].find(([,members])=>members.length===Number(size));
 if(example)return {dataset:example[0],keys:example[1],size:Number(size)};
}

/** Grouping preserves payload column order unless a later projection changes it. */
function reversedGroupedFileColumns(owner:any,input:any,output:string,shape:Shape|undefined){
 if(shape?.kind!=='tuple'||shape.items.length!==3||!datasetRole(shape.items[0]))return false;
 const [,labels,files]=shape.items;
 if(labels.kind!=='list'||!['string','scalar'].includes(labels.item.kind)||files.kind!=='list'||files.item.kind!=='list'||
    !['path','file'].includes(files.item.item.kind)||!input.values.every((row:unknown)=>Array.isArray(row)&&row.length===3&&
     Array.isArray(row[1])&&row[1].length&&row[1].every((file:unknown)=>typeof (file as {__path?:unknown}|null)?.__path==='string')&&
     typeof row[2]==='string'))return false;
 const {operatorBinding,expression}=input.location;
 const bindings=(owner.bindings??[]).filter((binding:any)=>binding.name===operatorBinding);
 const value=bindings.length===1&&bindings[0].value?.trim();
 const exported=outputBinding(owner,output);
 if(!operatorBinding||!exported||!value||!value.startsWith(expression.trim())||
    !(exported===bindings[0]&&output===operatorBinding||exported.value?.trim()===operatorBinding))return false;
 const tail=value.slice(expression.trim().length).trim();
 if(!tail)return true;
 const identity=/^\.map\s*\{\s*([A-Za-z_]\w*)\s*,\s*([A-Za-z_]\w*)\s*,\s*([A-Za-z_]\w*)\s*->\s*\[\s*\1\s*,\s*\2\s*,\s*\3\s*\]\s*\}$/.exec(tail);
 return !!identity&&new Set(identity.slice(1)).size===3;
}

export function channelRepairEvidence(findings:WorkflowRepairFinding[],trace:any,ordinary:any,options:{datasetIdentityPinned?:boolean;requests?:readonly WorkflowRequest[]}={}):WorkflowRepairFinding[]{
 if(trace?.status!=='OBSERVED'||trace.candidateSourceSha256!==ordinary?.candidateSourceSha256)return findings;
 const signature=(observation:any)=>JSON.stringify(observation.observations.map((output:any)=>[output.workflow,output.output,
  output.values.length,output.values.map((row:unknown)=>{
   const key=Array.isArray(row)?row[0]:row;
   return ['string','number','boolean'].includes(typeof key)?JSON.stringify(key):'';
  }).sort()]).sort());
 if(signature(trace)!==signature(ordinary))return findings;
 const samples=(trace.intermediates??[]).filter((item:any)=>item.location?.kind==='operator');
 if(!samples.length)return findings;
 const groupingInputs=options.datasetIdentityPinned===true?controlledObservationInputIdentity(trace):undefined;
 const qualifiedGrouping=!!groupingInputs&&groupingInputs===controlledObservationInputIdentity(ordinary)&&
  trace.observationCoverage?.complete===true&&ordinary?.observationCoverage?.complete===true&&
  trace.execution?.status==='PASS'&&ordinary?.execution?.status==='PASS'&&
  ['mode','version','parser'].every(key=>trace.execution[key]!==undefined&&trace.execution[key]===ordinary.execution[key]);
 return findings.map(finding=>{
  if(finding.code==='PREDICATE_MISMATCH')return finding;
  const owners=(ordinary.observations??[]).filter((record:any)=>record.output===(finding.observedOutput??finding.output)&&(!finding.workflow||finding.workflow===record.workflow)).map((record:any)=>record.workflow);
  const [owner]=owners.length===1?(ordinary.interfaces??[]).filter((item:any)=>item.name===owners[0]):[];
  const streams=samples.filter((item:any)=>owner&&item.location.source_file===owner.sourcePath&&item.location.workflow===(owner.exportedName??owner.name));
  const operators=new Map<string,any[]>();
  for(const sample of streams){const id=sample.location.operatorId;const group=operators.get(id)??[];group.push(sample);operators.set(id,group);}
  const candidates=[...operators.values()].flatMap(group=>{
   const input=group.find(item=>item.location.role==='input');
   if(!input)return [];
   return [{input,result:group.find(item=>item.location.role==='result'),group}];
  });
  const activeRequest=options.requests?.at(-1),table=activeRequest&&keyedTableBinding(activeRequest.text);
  const cell=finding.observed as {key?:string;expected?:string;actual?:unknown;field?:number;parameter?:string}|undefined;
  if(table&&finding.code==='REQUIRED_LITERAL_MISMATCH'&&finding.output===table.output&&cell?.field===table.valueIndex&&cell.actual===null&&
     cell.parameter===table.parameter&&typeof cell.key==='string'&&typeof cell.expected==='string'&&
     trace.observationCoverage?.complete===true&&ordinary.observationCoverage?.complete===true&&
     !!ordinary.inputAudit?.parameters?.originalSha256&&trace.inputAudit?.parameters?.originalSha256===ordinary.inputAudit.parameters.originalSha256&&
     [trace,ordinary].every(item=>item.inputAudit?.status!=='MISMATCH'&&item.execution?.status==='PASS')&&
     ['mode','version','parser'].every(key=>ordinary.execution[key]&&ordinary.execution[key]===trace.execution[key])){
   const sites=candidates.flatMap(({input,result,group})=>{
    const site=input.location;
    if(site.operator!=='join'||site.defaultMatchKey!==true||site.source_sha256!==owner.sourceSha256||
       !completeTraceRows(result)||!namePattern.test(site.operatorBinding??''))return [];
    const right=group.find(item=>item.location.role==='right');
    const sameKey=(sample:any)=>sample?.values?.filter((row:unknown)=>Array.isArray(row)&&row[0]===cell.key)??[];
    const [row,...others]=sameKey(result),[csv,...extra]=sameKey(right);
    if(others.length||extra.length||csv?.length!==2||csv[1]!==cell.expected||row?.[table.valueIndex]!==cell.expected||
       !completeTraceRows(right))return [];
    const bindings=(owner.bindings??[]).filter((item:any)=>item.name===site.operatorBinding);
    const assigned=(trace.intermediates??[]).filter((item:any)=>item.location.kind==='binding'&&item.location.binding===site.operatorBinding&&
      item.location.source_file===site.source_file&&item.location.source_sha256===site.source_sha256&&item.location.workflow===site.workflow);
    const [projected,...duplicates]=sameKey(assigned[0]);
    if(bindings.length!==1||assigned.length!==1||!completeTraceRows(assigned[0])||duplicates.length||projected?.[table.valueIndex]!==null)return [];
    const binding=bindings[0],value=binding.value;
    if(typeof value!=='string'||!value.startsWith(site.expression??''))return [];
    const tail=value.slice(site.expression.length).replace(/\/\/[^\n]*/g,'');
    const projection=/^\s*\.map\s*\{\s*([A-Za-z_]\w*)\s*->\s*\[([^\[\]{}]*(?:\[\d+\][^\[\]{}]*)*)\]\s*\}\s*$/.exec(tail);
    if(!projection)return [];
    const access=new RegExp('^'+projection[1]+'\\s*\\[\\s*(\\d+)\\s*\\]$');
    const projectedFields=projection[2].split(',').map(field=>access.exec(field.trim())?.[1]);
    const index=projectedFields[table.valueIndex];
    if(projectedFields[0]!=='0'||index===undefined||projectedFields.some(field=>field===undefined)||Number(index)<row.length)return [];
    const expression=projection[1]+'['+index+']';
    const lines=value.split('\n').flatMap((line,index)=>!line.trim().startsWith('//')&&line.includes(expression)?[binding.startLine+index]:[]);
    return lines.length===1?[{path:site.source_file,sha256:site.source_sha256,line:lines[0],expression,replacement:projection[1]+'['+table.valueIndex+']'}]:[];
   });
   if(sites.length===1){
    const {replacement,...source}=sites[0];
    return {...finding,source,detail:finding.detail+` The observed join already emitted the required label at index ${table.valueIndex}. The immediate projection reads the out-of-range ${source.expression}.`,
     nextAction:`At ${source.path}:${source.line}, replace ${source.expression} with ${replacement}. Preserve the join key and the complete file list.`};
   }
  }
  const member=memberReceiver(finding.source?.expression??'');
  const branchSites=candidates.filter(({input})=>member&&input.location.operator==='branch'&&input.location.operatorBinding===member[1]);
  const emptySites=candidates.filter(({input,result})=>input.count>0&&result?.count===0);
  const output=finding.observedOutput??finding.output;
  const binding=owner&&output?outputBinding(owner,output):undefined;
  const outputSites=binding?emptySites.filter(({input})=>input.location.operatorBinding&&
   (binding.kind==='binding'?binding.name:binding.value?.trim())===input.location.operatorBinding):[];
  const selected=branchSites.length===1?branchSites[0]:outputSites.length===1?outputSites[0]:emptySites.length===1?emptySites[0]:candidates.length===1?candidates[0]:undefined;
  if(!selected)return finding;
  const {input,result,group}=selected;
  const requested=(finding.observed as {requestedKey?:string}|undefined)?.requestedKey;
  const sample=(item:any)=>typeof requested==='string'?item?.values?.find((value:any)=>value===requested||Array.isArray(value)&&value[0]===requested):undefined;
  const fileSample=(item:any)=>typeof requested==='string'?item?.values?.find((value:any)=>Array.isArray(value)&&
   [...observedPaths(value)].some(({path})=>{const filename=basename(path);return filename.startsWith(requested)&&/^[-_.]/.test(filename.slice(requested.length));})):undefined;
  const resolvedPort=member&&member[1]===input.location.operatorBinding?member[2]:undefined;
  const ownPort=resolvedPort?group.find(item=>item.location.role==='port:'+resolvedPort):undefined;
  const otherPort=group.find(item=>item.location.role.startsWith('port:')&&item!==ownPort&&sample(item)!==undefined);
  const misrouted=sample(input)!==undefined&&ownPort?.count===0&&otherPort;
  const filePort=group.find(item=>item.location.role.startsWith('port:')&&item!==ownPort&&fileSample(item)!==undefined);
  const byFilename=!misrouted&&ownPort?.count===0&&filePort?fileSample(input):undefined;
  const site=input.location;
  const matchingReceipt=(ordinary.interfaces??[]).some((owner:any)=>owner.sourcePath===site.source_file&&owner.sourceSha256===site.source_sha256);
  if(!matchingReceipt)return finding;
  const typed=typedFilterWitness(finding,input,result,trace,ordinary);
  const supplied=(finding.observed as {supplied?:{path:string;site:string}}|undefined)?.supplied;
  const parameter=typed&&supplied?.site===typed.selector?supplied.path:undefined;
  if(typed)return {...finding,source:{path:site.source_file,sha256:site.source_sha256,
   line:Number(site.source_location.match(/\d+/)?.[0]),expression:typed.predicate},
   detail:(finding.observedOutput??finding.output)+' received '+typed.key+' as GStringImpl, but the selection contains '+typed.key+' as String. The filter emitted 0 of '+typed.before+' records.'+
    (parameter?' The selection comes from '+parameter+'.':''),
   nextAction:'Convert the projected key to String before contains. Keep the Path values and tuple fields intact, then verify the changed predicate.',
   observed:{...typed,...(parameter?{parameter}: {})}};
  const evidence=group.slice(0,5).map(item=>({role:item.location.role,count:item.count,
   example:item.values?.slice(0,2).map((value:any)=>JSON.stringify(value)?.slice(0,250)),
   types:item.types?.slice(0,2).map((value:any)=>JSON.stringify(value)?.slice(0,180)),truncated:item.truncated}));
  const source={path:site.source_file,sha256:site.source_sha256,line:Number(site.source_location.match(/\d+/)?.[0]),expression:site.expression};
  const grouping=splitDatasetGroup(finding,input,result,qualifiedGrouping,options.requests);
  if(grouping){
   const output=finding.observedOutput??finding.output;
   const contract=outputStructureContracts(options.requests??[]).find(item=>item.output===output&&!item.conflict);
   const reversed=!!output&&reversedGroupedFileColumns(owner,input,output,contract?.shape);
   return {...finding,code:'DELIVERY_IDENTITY_MISMATCH',status:'FAIL',source:{...source,line:site.operatorLine??source.line},
   detail:'The requested dataset '+grouping.dataset+' reached groupTuple as '+grouping.keys.slice(0,2).join(' and ')+
    '. The supplied execution keys differ, so no group reached size '+grouping.size+'.'+
    (reversed?' The current projection puts file lists before the labels and would export them in that order.':''),
   nextAction:reversed?'Project [verified dataset ID, label, intact file list] upstream of groupTuple so both methods share the key and both grouped lists stay aligned.':
    'Project the verified dataset ID into key slot zero upstream of groupTuple. Keep each complete method record and its files together, then verify the resulting groups.',
   observed:{operator:'groupTuple',...grouping,before:input.count,after:0,...(reversed?{inputColumns:['key','file list','label']}: {})}};
  }
  const right=group.find(item=>item.location.role==='right');
  const product=requestedProduct(finding,options.requests?.at(-1),input,right,result,trace,ordinary);
  if(product)return {...finding,code:'DELIVERY_ROW_MISMATCH',status:'FAIL',source:{...source,line:site.operatorLine??source.line},
   detail:`The two scoped inputs emitted ${product.left} and ${product.right} items. The request requires all ${product.expected} combinations; cross emitted ${product.actual} by matching keys.`,
   observed:product,nextAction:'Use an unkeyed combine for this pair of inputs, then project the requested fields from each complete pair. Keep each file with its original owner.'};
  const emptyMatch=diagnosticMatchingOperators.has(site.operator)&&input.count>0&&right?.count>0&&result?.count===0;
  const datasetKey=options.datasetIdentityPinned===true&&activeRequest&&
   /\bdataset\s+ID\s+in\s+slot\s*1\b|\bmatch the second field\b[^.!?\n]*\[dataset ID,/i.test(activeRequest.text)&&matchingKeyIndex(site)===1;
  const keys=emptyMatch?observedMatchKeys(input,right,result,trace,ordinary,datasetKey&&(key=>datasetIdentity(key,true))):undefined;
  const describeKey=(value:{key:unknown;kind:string})=>JSON.stringify(value.key).slice(0,100)+' ('+value.kind.split('.').at(-1)+')';
  const tableReceiver=table&&keys&&site.operator==='join'&&portSpelling(table.output)===portSpelling(finding.output??'')?
   /\.join\s*\(\s*([A-Za-z_]\w*)\s*\)\s*$/.exec(site.expression??'')?.[1]:undefined;
  const flattened=table&&keys&&tableReceiver&&typeof keys.left.key==='string'&&typeof keys.right.key==='string'&&
   keys.right.key.length===1&&keys.left.key.length>1&&keys.left.key.startsWith(keys.right.key)&&
   flattenedTableProjection(table,owner?.bindings??[],tableReceiver);
  const flattenedValues=flattened?(trace.intermediates??[]).filter((item:any)=>item.location.kind==='binding'&&
   item.location.binding===flattened.name&&item.location.source_file===site.source_file&&
   item.location.source_sha256===site.source_sha256&&item.location.workflow===site.workflow):[];
  const observedFlat=flattenedValues?.length===1&&completeTraceRows(flattenedValues[0])&&flattenedValues[0].count===1&&
   flattenedValues[0].values[0];
  if(keys&&flattened&&Array.isArray(observedFlat)&&observedFlat.length>=4&&observedFlat.every(value=>typeof value==='string')&&
     observedFlat.some((value,index)=>index%2===0&&value===keys.left.key))return {...finding,source:{...source,line:flattened.line,expression:flattened.expression},
   detail:`The table side of join emitted key ${describeKey(keys.right)} while the delivery side emitted ${describeKey(keys.left)}. The upstream ${flattened.name} uses collect() on two-column CSV rows.`,
   nextAction:`At ${source.path}:${flattened.line}, change .collect() to .collect(flat: false) so the existing downstream expansion receives complete CSV rows. Keep both columns together when matching keys.`,
   observed:{operator:'join',left:keys.left,right:keys.right,before:[input.count,right.count],after:0}};
  if(keys)return {...finding,source:{...source,line:site.operatorLine??source.line},
   detail:`${site.operator} emitted 0 matches. Field ${keys.column} has left key ${describeKey(keys.left)} and right key ${describeKey(keys.right)}. `+
    (keys.dataset?`Both keys identify ${keys.dataset}, but the full execution IDs differ.`:keys.sameType?'The captured keys have the same displayed value and runtime type.':'The traced inputs have no shared key with the same runtime type.'),
   nextAction:keys.dataset?
    `In both projections feeding ${site.operator}, derive field ${keys.column} with the pinned ${datasetIdentityAuthority.symbol} helper (${datasetIdentityAuthority.source}). Retain each execution ID and file list in the payload.`:
    keys.interpolated?
    `Convert the interpolated key in field ${keys.column} to plain String with .toString() in both upstream projections before ${site.operator} at ${source.path}:${site.operatorLine??source.line}. Keep both complete rows and verify the resulting pairs.`:
    keys.sameType?'The captured key and type already agree. Inspect the matching operation and key uniqueness on these two inputs while preserving both complete rows.':
    `At ${source.path}:${site.operatorLine??source.line}, make the two upstream projections supply the same requested key and type to ${site.operator}. Preserve the complete original and processed records.`,
   observed:{operator:site.operator,keyColumn:keys.column,left:keys.left,right:keys.right,before:[input.count,right.count],after:0}};
  return {...finding,source,detail:misrouted?`${finding.detail} ${requested} entered the branch and was observed on ${otherPort.location.role.slice(5)}.`:
   byFilename?`${finding.detail} A file labelled ${requested} entered under key ${String(byFilename[0]).slice(0,120)} and appeared on ${filePort.location.role.slice(5)}. The filename is an identity hint.`:
   emptyMatch?`${finding.detail} Both ${site.operator} inputs emitted records (left ${input.count}, right ${right.count}); the operator emitted zero matches.`:finding.detail,
   nextAction:misrouted?'Repair the branch predicate at this location, then check both requested outputs.':
    byFilename?'Check the producer key against the selected identifier before the branch. Use a source-backed conversion if the two key domains differ, and verify both branch outputs.':
    emptyMatch?`Compare the actual key fields and runtime types on both ${site.operator} inputs. If they use different domains, normalize the requested key while preserving the original records as payload.`:finding.nextAction,
   observed:{discrepancy:finding.observed,operator:site.operator,before:input.count,after:result?.count,trace:evidence}};
 });
}

const explicitlyPositionalSourceReceipts=(quote:string)=>
 /\bpair corresponding positions to recover\b/i.test(quote)&&
 /\bviews must share the same source and retain its order\b/i.test(quote)||
 /\buse a two-input merge with a two-argument closure\b/i.test(quote)&&
 /\bpair positions only because both views share that ordered source\b/i.test(quote);
