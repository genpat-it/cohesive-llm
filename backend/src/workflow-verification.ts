import {mkdir,readFile,appendFile,copyFile,writeFile,rename,unlink,lstat} from 'node:fs/promises';
import {resolve,dirname,relative,isAbsolute} from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {gunzipSync} from 'node:zlib';
import {safePath,files,readText,isWorkspaceChange,openProjectFile,retryWorkspaceRead,ProjectSymlink} from './files.ts';
import {evidenceRevision,evidenceMatches,unavailableWorkspaceRevision,type EvidenceRevision} from './tool-evidence.ts';
import {launchWorker} from './runner.ts';
import {observeProject,inspectObservedWorkflows,auditControlledInputs,relocatePublicParameters,preflightOwnedWorkspace,ownedBlockingIssue,nativeBlockingIssue,type BlockingIssue,type ControlledInputAudit,type ObserverFixturePin} from './observe.ts';
export type {BlockingIssue,ControlledInputAudit} from './observe.ts';
import type {WorkerRequest} from './worker.ts';
import type {SyntaxParser,Validation} from '../../shared/types.ts';
import type {WorkflowIntent} from './workflow-intent.ts';
import {readWorkflowTable,type WorkflowTableRows} from './workflow-table.ts';
import {resolveOutputContracts,checkOutputStructures,locateStructureFailures,type OutputStructureReport} from './output-structure.ts';
import {deferredOperatorFinding,missingRequiredEmits,requiredWorkflowNameMismatch,unboundWorkflowEmit,observedWorkflowFindings,requestedComponentPort,componentPortTrace,channelRepairEvidence,diagnosticOperators,missingFactoryArgument,taskFileArgumentIsMetadata,groundedInputParameter,unavailableParameterWarning,observedParameterWarning,listPassedToSingleInput,singleInputParameterError,missingJsonInputField,nullClosureInputError,sortedPrefixFactoryError,sortedPrefixFactoryFinding,processedInputToRawWorkflow,ignoredRawWorkflowInput,type WorkflowRepairFinding} from './workflow-findings.ts';
import {activeComponentRequirement,inspectComponentConnections,locationlessFilePattern,missingComponentCompanion,missingFilePattern,missingRequestedComponent,observedEntryInputGuard,pairedFixtureMaskFinding,pinnedInputRootMismatch,processTupleWarning,requestedComponentConnections,requestedComponentUse,requestedNonemptyChannel,selfContainedComponentSubstitution} from './workflow-findings.ts';
import {inspectNextflowDelivery} from './cst.ts';
import {publicLiterals} from './public-literals.ts';
import {nativeDiagnostic,waitingTaskInput} from './repair-context.ts';
import {datasetIdentityAuthorityIssue} from './dataset-identity.ts';
import {hasOwnedPortObservation,inspectNamedInterface,requestedOutputOwner,resolvedObservationOwner,uniquePublicWorkflowOwner} from './requested-workflow-interface.ts';
import type {RequestedWorkflowInterface} from './frozen-score.ts';
export {readWorkflowTable,type WorkflowTableRows} from './workflow-table.ts';

export type WorkflowCheckStatus='PASS'|'FAIL'|'BLOCKED';
type Cell=string|number|boolean|null;
interface CheckBase {id:string;path:string;description?:string}
export type WorkflowCheckSpec=
 | (CheckBase&{kind:'table';format?:'tsv'|'csv';key?:string[];columns?:string[];expectedRows?:Record<string,Cell>[];expectedCount?:number;allowExtraRows?:boolean})
 | (CheckBase&{kind:'json';expected?:unknown})
 | (CheckBase&{kind:'fasta-summary'|'group-summary';samplesheet:string;sampleColumn?:string;groupColumn?:string;fastaColumn?:string})
 | (CheckBase&{kind:'pairing';deliveries:string;receipts:string;reference:string});
export interface WorkflowCheckResult {id:string;kind:string;path:string;status:WorkflowCheckStatus;certified:boolean;authority?:'controller'|'exploratory';issueCode?:'ARTIFACT_PATH_MISSING';detail:string;issues:string[];scope:string;nextAction?:string;expected?:unknown;observed?:unknown}
type ObservationMode='named-emissions-v1'|'named-emissions-trace-v1';
export interface WorkflowVerificationReceipt {id:string;kind:'validation'|'observation';instrumentation:'untouched'|ObservationMode;identity:EvidenceRevision;after:EvidenceRevision;parameters:Record<string,unknown>;validation:Validation;artifactRoot?:string;freshArtifacts?:boolean;publicationAuditRequested?:true;cleanedOutputs?:string[];artifactHashes:Record<string,string>;observation?:any;publicOwner?:string;publicOutput?:string;reusable:boolean;stable?:boolean;blockingIssue?:BlockingIssue;inputAudit?:ControlledInputAudit}
export interface WorkflowVerifyOptions {intent?:WorkflowIntent;compileOnly?:boolean;channelObservation?:boolean;parameters?:Record<string,unknown>;checks?:WorkflowCheckSpec[];purpose?:'explicit'|'completion';forceRun?:boolean}
export interface WorkflowVerification {deliveryScope?:'publication-only';outputContract?:{version:number;digest:string};repairFindings?:WorkflowRepairFinding[];diagnosticTrace?:any;regression?:{priorReceiptId:string;priorSourceHash:string;checks:string[];priorEntryExcerpt?:string};status:WorkflowCheckStatus;complete:boolean;evidenceUse:'fresh'|'reused'|'last_observed';executionStatus:WorkflowCheckStatus;coverageStatus:WorkflowCheckStatus|'UNVERIFIED';scope:string;checks:WorkflowCheckResult[];coverage:{verified:string[];unverified:Array<{id:string;reason:string}>};execution:Validation;observation?:any;outputStructure?:OutputStructureReport;receiptIds:string[];reused:boolean;limitations:string[];blockingIssue?:BlockingIssue;inputAudit?:ControlledInputAudit;identity:EvidenceRevision;identityRequest:{goal:'stub'|'functional';mode:Validation['mode'];paramsFile?:string;entry:string;parameters:Record<string,unknown>;checks:WorkflowCheckSpec[];instrumentation:'untouched';runtime?:Record<string,unknown>|false};freshness:{reusable:boolean;stable:boolean;unknowns:string[]}}
interface VerificationCheckpoint {scope:string;revision:string;receiptId:string;sourceHash:string;entryHash?:string;outputs:string[];artifacts:string[]}
export interface WorkflowVerifierOptions {
 localWorkerState?:string;
 cwd:string;state:string;version:string;parser:SyntaxParser;goal:'stub'|'functional';paramsFile?:string;entry?:string;signal?:AbortSignal;
 bindDetachedOutputShapes?:boolean;
 pinnedFixtures?:readonly ObserverFixturePin[];
 emit?:(kind:string,data:any)=>void;trustedChecks?:WorkflowCheckSpec[];runtime?:Record<string,unknown>|false;
 execute?:(request:WorkerRequest,signal?:AbortSignal)=>Promise<Validation>;observe?:(cwd:string,options:any)=>Promise<any>;
}
const sha=(value:string|Buffer)=>createHash('sha256').update(value).digest('hex');
const same=(a:unknown,b:unknown):boolean=>{
 if(Object.is(a,b))return true;if(Array.isArray(a)&&Array.isArray(b))return a.length===b.length&&a.every((x,i)=>same(x,b[i]));
 if(a&&b&&typeof a==='object'&&typeof b==='object'){const x=Object.keys(a),y=Object.keys(b);return x.length===y.length&&x.every(k=>Object.hasOwn(b,k)&&same((a as any)[k],(b as any)[k]));}return false;
};
class Unavailable extends Error {}
class IncompatibleTableCheck extends Unavailable {}
export class InvalidWorkflowCheck extends Error {
 constructor(readonly checkId:string,detail:string){super(`Invalid exploratory check ${JSON.stringify(checkId)}: ${detail}. Correct the check or omit it.`);}
}
function checkerProblem(spec:WorkflowCheckSpec){
 const missing=(value:unknown)=>typeof value!=='string'||!value.trim();
 if(spec.kind==='fasta-summary'||spec.kind==='group-summary')return missing(spec.samplesheet)?`${spec.kind} requires a samplesheet path with sample and FASTA file columns${spec.kind==='group-summary'?' and a group column':''}. For ordinary TSV metadata, use a keyed table check`:undefined;
 if(spec.kind==='pairing'){
  const paths=(['deliveries','receipts','reference'] as const).filter(key=>missing(spec[key]));
  return paths.length?`pairing requires public paths for ${paths.join(', ')}`:undefined;
 }
 if(spec.kind!=='table')return;
 if(spec.expectedCount!==undefined&&(!Number.isSafeInteger(spec.expectedCount)||spec.expectedCount<0))return 'expectedCount must be a nonnegative integer';
 if(spec.expectedRows===undefined)return;
 const key=spec.key;
 if(!Array.isArray(key)||!key.length||key.some(column=>typeof column!=='string'||!column.trim())||new Set(key).size!==key.length)
  return 'expectedRows requires key with unique row identity columns, for example ["sample"]';
 if(!Array.isArray(spec.expectedRows)||spec.expectedRows.some(row=>!row||typeof row!=='object'||Array.isArray(row)||key.some(column=>!Object.hasOwn(row,column))))
  return 'Each expected row must be an object containing every key column';
 const identities=spec.expectedRows.map(row=>JSON.stringify(key.map(column=>row[column])));
 if(new Set(identities).size!==identities.length)return 'Expected rows contain ambiguous duplicate identities';
}
async function text(cwd:string,path:string){try{return await readText(cwd,path,5_000_000);}catch(error:any){if(error.code==='EFBIG')throw new Unavailable('Artifact/input exceeds the controlled-check limit');throw error;}}
async function publicInput(cwd:string,path:string){try{return await text(cwd,path);}catch(e:any){throw new Unavailable('Public verification input is unavailable: '+path+' ('+e.message+')');}}
async function inputTable(cwd:string,path:string){try{return readWorkflowTable(await publicInput(cwd,path));}catch(e:any){throw new Unavailable('Public verification table is unavailable or malformed: '+path+' ('+e.message+')');}}
async function artifactTable(cwd:string,path:string,delimiter:string,certified:boolean){
 const limit=5_000_000,{handle,info}=await openProjectFile(cwd,path);
 let bytes:Buffer;
 try{
  if(info.size>limit)throw new Unavailable('Artifact exceeds the controlled-check limit');
  const buffer=Buffer.alloc(info.size+1),{bytesRead}=await handle.read({buffer,position:0});
  if(bytesRead!==info.size)throw new Unavailable('Artifact changed while reading the table');
  bytes=buffer.subarray(0,bytesRead);
 }finally{await handle.close();}
 const compressed=bytes[0]===0x1f&&bytes[1]===0x8b;
 if(compressed)try{bytes=gunzipSync(bytes,{maxOutputLength:limit});}
 catch{throw new Unavailable('The gzip artifact could not be decoded within the controlled-check limit');}
 let source:string;
 try{source=new TextDecoder('utf-8',{fatal:true}).decode(bytes);}
 catch{throw new Unavailable('The artifact cannot be read as a UTF-8 table');}
 if(/\.(?:fa|fasta|fna|faa)(?:\.gz)?$/i.test(path)){
  if(/^>[^\r\n\t]+\r?\n[A-Za-z.*-]+(?:\r?\n|$)/.test(source)){
   const detail=`${path} contains ${compressed?'gzip-compressed ':''}FASTA records. This check expects a tabular artifact.`;
   if(certified)throw new Error(detail);
   throw new IncompatibleTableCheck(detail);
  }
  if(!certified&&!source.trim())throw new IncompatibleTableCheck(`${path} has no record payload in this run. This exploratory table check cannot compare rows in the sequence artifact.`);
 }
 return readWorkflowTable(source,delimiter);
}
function compareRows(actual:Record<string,string>[],expected:Record<string,Cell>[],key:string[],columns:string[],allowExtra=false){
 const issues:string[]=[];const rowKey=(r:Record<string,unknown>)=>JSON.stringify(key.map(k=>r[k]));
 if(!key.length||new Set(key).size!==key.length)throw Error('At least one unique row identity column is required');
 for(const name of new Set([...key,...columns,...expected.flatMap(r=>Object.keys(r))]))if(!(actual as WorkflowTableRows).columns?.includes(name)&&(!actual.length||actual.some(r=>!Object.hasOwn(r,name))))issues.push('Missing required column '+name);
 const actualKeys=actual.map(rowKey),expectedKeys=expected.map(rowKey);
 if(new Set(actualKeys).size!==actualKeys.length)issues.push('Duplicate required row identity');
 if(new Set(expectedKeys).size!==expectedKeys.length)throw new Unavailable('Expected rows contain ambiguous duplicate identities');
 if(allowExtra?actual.length<expected.length:actual.length!==expected.length)issues.push('Incorrect required-row count');
 for(const wanted of expected){const got=actual.find(r=>rowKey(r)===rowKey(wanted));if(!got){issues.push('Missing required row '+rowKey(wanted));continue;}
  for(const [field,value]of Object.entries(wanted)){const received=got[field];const equal=typeof value==='number'?received!==undefined&&received.trim()!==''&&Number.isFinite(Number(received))&&Number(received)===value:received===String(value??'');if(!equal)issues.push('Incorrect '+field+' for row '+rowKey(wanted));}
 }return issues;
}
async function expectedFasta(cwd:string,spec:Extract<WorkflowCheckSpec,{kind:'fasta-summary'|'group-summary'}>){
 const sheet=await inputTable(cwd,spec.samplesheet);const sample=spec.sampleColumn??'sample',group=spec.groupColumn??'group',fasta=spec.fastaColumn??'fasta';
 const ids=new Set<string>();const summary:Record<string,Cell>[]=[],groups=new Map<string,Record<string,Cell>>();
 for(const row of sheet){if(!row[sample]||!row[fasta]||ids.has(row[sample]))throw new Unavailable('Public samplesheet needs unique sample IDs and explicit FASTA paths');ids.add(row[sample]);
  const sequence=await publicInput(cwd,row[fasta]);let sequences=0,total_bases=0;for(const line of sequence.split(/\r?\n/)){if(line.startsWith('>'))sequences++;else total_bases+=line.replace(/\s/g,'').length;}
  summary.push({sample:row[sample],sequences,total_bases});if(spec.kind==='group-summary'){if(!row[group])throw new Unavailable('Group metadata is missing from the public samplesheet');const g=groups.get(row[group])??{group:row[group],samples:0,sequences:0,total_bases:0};g.samples=Number(g.samples)+1;g.sequences=Number(g.sequences)+sequences;g.total_bases=Number(g.total_bases)+total_bases;groups.set(row[group],g);}
 }return spec.kind==='group-summary'?[...groups.values()]:summary;
}
async function pairingExpected(cwd:string,spec:Extract<WorkflowCheckSpec,{kind:'pairing'}>){
 const deliveries=await inputTable(cwd,spec.deliveries),receipts=await inputTable(cwd,spec.receipts);
 for(const rows of [deliveries,receipts])if(rows.some(r=>!r.sample||!r.file))throw new Unavailable('Public pairing sheets need sample/file columns');
 const duplicate=[deliveries,receipts].some(rows=>new Set(rows.map(r=>r.sample)).size!==rows.length);
 if(duplicate)return{duplicate,rows:[]};
 const reference=(await publicInput(cwd,spec.reference)).trim(),rows:Record<string,Cell>[]=[];
 for(const d of deliveries){const r=receipts.find(r=>r.sample===d.sample);if(r)rows.push({sample:d.sample,delivery_text:(await publicInput(cwd,d.file)).trim(),receipt_text:(await publicInput(cwd,r.file)).trim(),reference_text:reference});}
 return{duplicate,rows};
}
export async function checkWorkflowArtifact(cwd:string,spec:WorkflowCheckSpec,validation:Pick<Validation,'status'>,certified=false):Promise<WorkflowCheckResult>{
 const result:WorkflowCheckResult={id:spec.id,kind:spec.kind,path:spec.path,status:'BLOCKED',certified,detail:'',issues:[],scope:'Executed public fixture artifact check; neither unchecked intent nor biological efficacy is certified.'};
 try{
  if(!spec.id?.trim())throw new Unavailable('An explicit checker id is required');
  const problem=checkerProblem(spec);if(problem)throw new Unavailable(problem);
  if(spec.kind==='pairing'){
   const expected=await pairingExpected(cwd,spec);
   if(expected.duplicate){let published=false;try{await text(cwd,spec.path);published=true;}catch(e:any){if(e.code!=='ENOENT')throw e;}result.issues=validation.status==='FAIL'&&!published?[]:['Duplicate IDs require a nonzero execution and no published table'];result.expected={rejected:true,published:false};result.observed={nativeStatus:validation.status,published};}
   else{const actual=await artifactTable(cwd,spec.path,'\t',certified);result.expected=expected.rows;result.observed=actual;result.issues=compareRows(actual,expected.rows,['sample'],[]);}
  }else if(spec.kind==='fasta-summary'||spec.kind==='group-summary'){
   const expected=await expectedFasta(cwd,spec),actual=await artifactTable(cwd,spec.path,'\t',certified);result.expected=expected;result.observed=actual;result.issues=compareRows(actual,expected,[spec.kind==='group-summary'?'group':'sample'],spec.kind==='group-summary'?['group','samples','sequences','total_bases']:['sample','sequences','total_bases']);
  }else if(spec.kind==='table'){
   const actual=await artifactTable(cwd,spec.path,spec.format==='csv'?',':'\t',certified);result.observed=actual;
   if(!spec.expectedRows&&spec.expectedCount===undefined)throw new Unavailable('Table presence/shape alone does not check requested values; provide an independent expectation');
   if(spec.expectedRows&&spec.key){result.expected=spec.expectedRows;result.issues=compareRows(actual,spec.expectedRows,spec.key,spec.columns??[],spec.allowExtraRows);}
   if(spec.expectedCount!==undefined&&actual.length!==spec.expectedCount)result.issues.push('Incorrect required-row count');
  }else if(spec.kind==='json'){
   const actual=JSON.parse(await text(cwd,spec.path));result.observed=actual;if(!Object.hasOwn(spec,'expected'))throw new Unavailable('JSON presence alone does not check requested values');result.expected=spec.expected;if(!same(actual,spec.expected))result.issues.push('JSON values differ from the explicit expectation');
  }else throw new Unavailable('Unsupported artifact checker');
  result.status=result.issues.length?'FAIL':'PASS';result.detail=result.issues.join('; ')||'The checked public artifact values satisfy this checker';
 }catch(e:any){result.status=e instanceof Unavailable||e instanceof ProjectSymlink?'BLOCKED':'FAIL';result.detail=e.code==='ENOENT'?'Required artifact or public input is missing':e.code==='EISDIR'?'A directory was produced where the requested artifact requires a regular file':e.message;result.issues=[result.detail];
  if(e.code==='ENOENT'&&(spec.kind==='table'||spec.kind==='json'))result.issueCode='ARTIFACT_PATH_MISSING';
  if(e instanceof IncompatibleTableCheck){
   result.scope='Exploratory checker format mismatch; no output content comparison was performed.';
   result.nextAction='Omit the exploratory table check for this FASTA. Verify the requested file or records with evidence suited to their format. Reuse the native result at its recorded scope.';
  }
  if(e instanceof ProjectSymlink){
   result.certified=false;
   result.scope='The verifier did not traverse this link. Native execution and earlier receipts retain their own scopes.';
   result.nextAction='Use regular files in the controlled project for this artifact check or verify the applicable channel delivery.';
  }
 }
 return result;
}

/** Coordinates existing native tools. Proposed checks are useful diagnostics;
 * only controller-owned trustedChecks may certify bound intent obligations. */
export class WorkflowVerifier {
 private traces=new Map<string,any>();
 private explicitScopes=new Set<string>();
 private retainedRepair?:{key:string;result:WorkflowVerification};
 private checkpoint?:VerificationCheckpoint;
 private receipts:WorkflowVerificationReceipt[]=[];private loaded=false;private trusted:WorkflowCheckSpec[];private exploratory:WorkflowCheckSpec[]=[];private pending:Promise<unknown>=Promise.resolve();
 constructor(private options:WorkflowVerifierOptions){this.trusted=structuredClone(options.trustedChecks??[]);const ids=this.trusted.map(c=>c.id);if(new Set(ids).size!==ids.length)throw Error('Trusted checker ids must be unique');}
 private async initialize(){
  if(this.loaded)return;
  try{const rows=(await readFile(resolve(this.options.state,'workflow','verification.jsonl'),'utf8')).split('\n').filter(Boolean);this.receipts=rows.map(r=>JSON.parse(r));}catch(e:any){if(e.code!=='ENOENT')throw e;}
  try{
   const saved=JSON.parse(await readFile(resolve(this.options.state,'workflow','exploratory-checks.json'),'utf8'));
   if(saved.version!==1||!Array.isArray(saved.checks)||saved.checks.some((check:any)=>!check||typeof check.id!=='string'||!check.id.trim()||typeof check.path!=='string'||!['table','json','fasta-summary','group-summary','pairing'].includes(check.kind))||new Set(saved.checks.map((check:any)=>check.id)).size!==saved.checks.length)throw Error('Invalid retained exploratory checks');
   for(const check of saved.checks as WorkflowCheckSpec[]){
    const problem=checkerProblem(check);
    if(problem)this.options.emit?.('workflow_checker_ignored',{id:check.id,path:check.path,detail:problem});
    else this.exploratory.push(check);
   }
  }catch(e:any){if(e.code!=='ENOENT')throw e;}
  try{for(const line of (await readFile(resolve(this.options.state,'workflow','diagnostic-traces.jsonl'),'utf8')).split('\n').filter(Boolean)){const record=JSON.parse(line);this.traces.set(record.key,record.observation??null);}}catch(e:any){if(e.code!=='ENOENT')throw e;}
  try{this.retainedRepair=JSON.parse(await readFile(resolve(this.options.state,'workflow','repair-result.json'),'utf8'));}catch(e:any){if(e.code!=='ENOENT')throw e;}
  try{this.checkpoint=JSON.parse(await readFile(resolve(this.options.state,'workflow','checked-revision.json'),'utf8'));}catch(e:any){if(e.code!=='ENOENT')throw e;}
  for(const check of this.exploratory){const trusted=this.trusted.find(candidate=>candidate.id===check.id);if(trusted&&!same(trusted,check))throw Error('A retained exploratory check cannot replace a controller-owned checker');}
  this.loaded=true;
 }
 private async observedChannelPaths(parameters:Record<string,unknown>,proposed:WorkflowCheckSpec[]){
  const names=new Set(proposed.map(check=>check?.path).filter(path=>typeof path==='string'&&/^[A-Za-z_]\w*$/.test(path)));
  const conflicts=new Set<string>();
  if(!names.size)return conflicts;
  const observed=this.receipts.findLast(receipt=>receipt.kind==='observation'&&receipt.observation?.status==='OBSERVED'&&
   receipt.observation.observationCoverage?.complete===true);
  if(!observed)return conflicts;
  const matching=(receipt:WorkflowVerificationReceipt,current:EvidenceRevision)=>!current.workspaceIssue&&!!current.repairEnvironmentHash&&
   receipt.stable===true&&!receipt.blockingIssue&&receipt.validation.status==='PASS'&&
   receipt.identity.progressHash===current.progressHash&&receipt.identity.inputHash===current.inputHash&&
   receipt.identity.repairEnvironmentHash===current.repairEnvironmentHash;
  const observationScope=await this.revision(this.options.goal,parameters,observed.instrumentation);
  if(!matching(observed,observationScope))return conflicts;
  const nativeScope=await this.revision(this.options.goal,parameters);
  const native=this.receipts.findLast(receipt=>receipt.kind==='validation'&&matching(receipt,nativeScope)&&receipt.freshArtifacts&&receipt.artifactRoot);
  if(!native?.artifactRoot)return conflicts;
  for(const name of names){
   if(observed.observation.observations?.filter((port:any)=>port.output===name).length!==1)continue;
   try{await lstat(await safePath(native.artifactRoot,name));}catch(error:any){if(error.code==='ENOENT')conflicts.add(name);}
  }
  return conflicts;
 }
 private async retainChecks(proposed:WorkflowCheckSpec[]=[],observedChannels=new Set<string>()){
  const next=[...this.exploratory],selected=new Map(this.trusted.map(check=>[check.id,check]));let changed=false;
  for(const check of proposed){
   if(!check||typeof check.id!=='string'||!check.id.trim()||typeof check.path!=='string'||!['table','json','fasta-summary','group-summary','pairing'].includes(check.kind))throw Error('Every exploratory check needs a supported kind, id and artifact path');
   try{await safePath(this.options.cwd,check.path);}catch{throw Error('Invalid proposed output-check path '+JSON.stringify(check.path)+'. Choose an actual requested published project artifact outside reserved work/.izs directories, or omit this exploratory check. channelObservation observes named emissions without inventing a JSON artifact.');}
   const trusted=this.trusted.find(candidate=>candidate.id===check.id);
   if(trusted){if(!same(check,trusted))throw Error('A proposed check cannot replace a controller-owned checker');continue;}
   const problem=checkerProblem(check);if(problem)throw new InvalidWorkflowCheck(check.id,problem);
   const previous=next.find(candidate=>candidate.id===check.id);
   if(previous&&!same(previous,check))throw Error('Retained exploratory checks are immutable; use a new checker id for a new public obligation');
   if(selected.has(check.id))continue;
   try{
    const output=await lstat(await safePath(this.options.cwd,check.path)).catch(error=>{if(error.code!=='ENOENT')throw error;});
    if(output?.isDirectory())throw Error('Choose a file inside the output directory instead of the directory itself');
    if(!output&&observedChannels.has(check.path))throw Error(JSON.stringify(check.path)+' is an observed channel label and the matching controlled run has no file at that path. Use channelObservation for its rows. If you mean a published artifact, give its actual path or submit a file-only check');
    if(check.kind==='fasta-summary'||check.kind==='group-summary')await inputTable(this.options.cwd,check.samplesheet);
    if(check.kind==='pairing'){await inputTable(this.options.cwd,check.deliveries);await inputTable(this.options.cwd,check.receipts);}
   }catch(error){throw new InvalidWorkflowCheck(check.id,(error as Error).message);}
   selected.set(check.id,previous??structuredClone(check));
   if(!previous){next.push(selected.get(check.id)!);changed=true;}
  }
  if(changed){
   const path=resolve(this.options.state,'workflow','exploratory-checks.json'),temporary=path+'.'+randomUUID()+'.tmp';await mkdir(dirname(path),{recursive:true});await writeFile(temporary,JSON.stringify({version:1,checks:next},null,2)+'\n',{flag:'wx'});await rename(temporary,path);this.exploratory=next;
  }
  return [...selected.values()];
 }
 private async revision(mode:string,parameters:Record<string,unknown>,instrumentation='untouched',checks=this.trusted){
  const paths=new Set<string>();for(const check of [...this.trusted,...checks]){
   if(checkerProblem(check))continue;
   if(check.kind==='fasta-summary'||check.kind==='group-summary'){paths.add(check.samplesheet);try{for(const row of readWorkflowTable(await text(this.options.cwd,check.samplesheet)))if(row[check.fastaColumn??'fasta'])paths.add(row[check.fastaColumn??'fasta']);}catch{}}
   if(check.kind==='pairing'){for(const path of [check.deliveries,check.receipts,check.reference])paths.add(path);for(const sheet of [check.deliveries,check.receipts])try{for(const row of readWorkflowTable(await text(this.options.cwd,sheet)))if(row.file)paths.add(row.file);}catch{}}
  }
  const pins=this.options.pinnedFixtures?.map(pin=>[pin.path,pin.sha256]).sort(([a],[b])=>a.localeCompare(b));
  for(const [path] of pins??[])paths.add('fixtures/'+path);
  const scope=pins?.length&&instrumentation!=='untouched'?instrumentation+':'+sha(JSON.stringify(pins)):instrumentation;
  return evidenceRevision(this.options.cwd,this.options.version,this.options.parser,this.options.paramsFile,{entry:this.options.entry??'main.nf',parameters,mode,instrumentation:scope,runtime:this.options.runtime,localWorkerState:this.options.localWorkerState,inputPaths:[...paths].sort()});
 }
 private async parameters(inline?:Record<string,unknown>){return{...(this.options.paramsFile?JSON.parse(await readFile(await safePath(this.options.cwd,this.options.paramsFile),'utf8')):{}),...inline};}
 /** Capture immediately before invoking an existing native tool. This uses the
  * same effective parameters and check-derived inputs as later receipt reuse. */
 async captureIdentity(mode:Validation['mode'],parameters?:Record<string,unknown>,instrumentation:'untouched'|'named-emissions-v1'='untouched',checks?:WorkflowCheckSpec[]){
  await this.initialize();
  try{return await this.revision(mode,await retryWorkspaceRead(()=>this.parameters(parameters)),instrumentation,checks??this.trusted);}
  catch(error){
   if(error instanceof ProjectSymlink)return unavailableWorkspaceRevision(this.options.version,this.options.parser,this.options.entry,error.message);
   if(!isWorkspaceChange(error))throw error;
   return unavailableWorkspaceRevision(this.options.version,this.options.parser,this.options.entry);
  }
 }
 private async artifactHashes(root=this.options.cwd,checks=this.trusted){
  const result:Record<string,string>={};
  for(const check of checks){try{const {handle}=await openProjectFile(root,check.path);try{result[check.path]=sha(await handle.readFile());}finally{await handle.close();}}catch(e:any){
   if(e instanceof ProjectSymlink)continue;
   if(!['ENOENT','EISDIR','ENOTDIR'].includes(e.code))throw e;
   result[check.path]=e.code==='EISDIR'?'DIRECTORY':'MISSING';
  }}
  return result;
 }
 private async save(receipt:WorkflowVerificationReceipt,controlledCandidate=false){await this.initialize();this.receipts.push(receipt);const path=resolve(this.options.state,'workflow','verification.jsonl');try{await mkdir(dirname(path),{recursive:true});await appendFile(path,JSON.stringify(receipt)+'\n');}catch(error:any){receipt.blockingIssue??=ownedBlockingIssue(error,'artifacts','verifier-receipt','VERIFICATION_RECEIPT_UNWRITABLE',this.options.signal);receipt.reusable=false;}this.options.emit?.('workflow_verification_receipt',{id:receipt.id,kind:receipt.kind,instrumentation:receipt.instrumentation,status:receipt.validation.status,controlledCandidate:controlledCandidate&&receipt.stable===true,validationId:receipt.validation.id,elapsedMs:receipt.validation.elapsedMs,mode:receipt.validation.mode,entry:receipt.validation.entry,entrySourceSha256:receipt.validation.entrySourceSha256,reusable:receipt.reusable,blockingIssue:receipt.blockingIssue});return receipt;}
 private async execute(request:WorkerRequest):Promise<Validation>{if(this.options.signal?.aborted)throw Error('Cancelled');return this.options.execute?this.options.execute(request,this.options.signal):launchWorker(request,this.options.emit??(()=>{}),this.options.signal);}
 private async traceFailure(params:Record<string,unknown>,outputs:string[]){
  const identity=await this.revision(this.options.goal,params,'named-emissions-trace-v1');
  if(identity.workspaceIssue||this.options.signal?.aborted)return;
  const key=sha(JSON.stringify([identity.progressHash,identity.inputHash,identity.repairEnvironmentHash,outputs]));
  if(this.traces.has(key))return this.traces.get(key)??undefined;
  const journal=resolve(this.options.state,'workflow','diagnostic-traces.jsonl');
  this.traces.set(key,null);
  await appendFile(journal,JSON.stringify({key,outputs})+'\n');
  const observation=await (this.options.observe??observeProject)(this.options.cwd,{entry:this.options.entry??'main.nf',parameters:params,version:this.options.version,parser:this.options.parser,mode:this.options.goal,signal:this.options.signal,trace:true,traceOutputs:outputs,pinnedFixtures:this.options.pinnedFixtures,evidenceRoot:resolve(this.options.state,'workflow','observations'),execute:(request:WorkerRequest)=>this.execute(request)});
  const after=await this.revision(this.options.goal,params,'named-emissions-trace-v1');
  if(identity.progressHash!==after.progressHash||identity.inputHash!==after.inputHash||identity.repairEnvironmentHash!==after.repairEnvironmentHash)return;
  this.traces.set(key,observation);
  await appendFile(journal,JSON.stringify({key,outputs,observation})+'\n');
  this.options.emit?.('workflow_diagnostic_trace',{key,outputs,status:observation.status,executionId:observation.execution?.id});
  return observation;
 }
 async recordValidation(validation:Validation,identityBefore?:EvidenceRevision,parameters?:Record<string,unknown>){
  const params=await this.parameters(parameters),after=await this.revision(validation.mode,params),before=identityBefore??after;
  const matchesVersion=validation.version===this.options.version&&(validation.parser??this.options.parser)===this.options.parser;
  return this.save({id:randomUUID(),kind:'validation',instrumentation:'untouched',identity:before,after,parameters:params,validation,artifactRoot:this.options.cwd,freshArtifacts:false,artifactHashes:await this.artifactHashes(),stable:before.progressHash===after.progressHash,reusable:['PASS','FAIL'].includes(validation.status)&&matchesVersion&&validation.sourceHash===before.sourceHash&&evidenceMatches(before,after)});
 }
 async recordObservation(observation:any,identityBefore?:EvidenceRevision,parameters?:Record<string,unknown>,instrumentation:ObservationMode='named-emissions-v1',publicOwner?:string,publicOutput?:string){
  const params=await this.parameters(parameters),validation=observation?.execution as Validation;if(!validation)throw Error('Observation has no native execution receipt');
  const after=await this.revision(validation.mode,params,instrumentation),before=identityBefore??after;
  let sourceMatches=false;try{sourceMatches=observation.candidateSourceSha256===sha(await readFile(await safePath(this.options.cwd,this.options.entry??'main.nf')));}catch{}
  return this.save({id:randomUUID(),kind:'observation',instrumentation,identity:before,after,parameters:params,validation,artifactHashes:{},observation,publicOwner,publicOutput,inputAudit:observation.inputAudit,blockingIssue:observation.blockingIssue,stable:sourceMatches&&before.progressHash===after.progressHash,reusable:!observation.blockingIssue&&['PASS','FAIL'].includes(validation.status)&&sourceMatches&&validation.version===this.options.version&&(validation.parser??this.options.parser)===this.options.parser&&evidenceMatches(before,after)});
 }
 private async run(mode:Validation['mode'],parameters:Record<string,unknown>,checks:WorkflowCheckSpec[]){
  const before=await this.revision(mode,parameters,'untouched',checks),root=resolve(this.options.state,'workflow','runs',randomUUID(),'project');
  const outputPaths=checks.map(c=>c.path);let validation:Validation|undefined,inputAudit:ControlledInputAudit|undefined,blockingIssue:BlockingIssue|undefined;const started=Date.now();let phase:BlockingIssue['phase']='preparation',owner='verifier-workspace',code='VERIFICATION_WORKSPACE_UNWRITABLE';
  try{
  if(this.options.signal?.aborted)throw new Unavailable('Verification was cancelled');
  if(before.workspaceIssue){owner='verifier-workspace';code='WORKSPACE_REVISION_UNAVAILABLE';throw Error(before.workspaceIssue);}
  for(const path of outputPaths){await safePath(this.options.cwd,path);if([...before.dependencies,...before.executionCoverage?.inputs??[]].some(p=>p===path||p.startsWith(path+'/')||path.startsWith(p+'/'))){owner='verifier-inputs';code='VERIFICATION_OUTPUT_INPUT_OVERLAP';throw new Unavailable('Cannot clear a checked output that overlaps an execution input or dependency: '+path);}}
  // A disposable copy retains the original source and public inputs, while old
  // checked artifacts cannot masquerade as outputs of this execution.
  const visible=await files(this.options.cwd);await preflightOwnedWorkspace(root,this.options.signal);await preflightOwnedWorkspace(resolve(dirname(root),'state'),this.options.signal);owner='verifier-copy';code='VERIFICATION_COPY_UNAVAILABLE';
  const statePath=relative(this.options.cwd,this.options.state);
  for(const file of visible){
   if(this.options.signal?.aborted)throw new Unavailable('Verification was cancelled');
   if(outputPaths.some(p=>file.path===p||file.path.startsWith(p+'/'))||statePath&&!statePath.startsWith('..')&&(file.path===statePath||file.path.startsWith(statePath+'/')))continue;
   if(file.size>20_000_000){
    code='VERIFICATION_COPY_FILE_TOO_LARGE';
    const pinned=this.options.pinnedFixtures?.some(pin=>'fixtures/'+pin.path===file.path);
    throw new Unavailable(`Controlled verification cannot copy ${JSON.stringify(file.path.slice(0,240))} (${file.size} bytes, limit 20000000). `+
     (pinned?'This is a pinned public input. Keep it intact and report the copy limit.':'Check whether the workflow uses this project file. Move it out of the project only if it is unneeded; prefer a staged dependency when supported.'));
   }
   const target=await safePath(root,file.path);await mkdir(dirname(target),{recursive:true});await copyFile(await safePath(this.options.cwd,file.path),target);
  }
  const relocated=relocatePublicParameters(parameters,this.options.cwd,root);inputAudit=await auditControlledInputs(this.options.cwd,root,parameters,relocated,{declaredPaths:before.executionCoverage?.inputs,paramsFile:this.options.paramsFile});if(inputAudit.status==='MISMATCH'){code='VERIFICATION_INPUT_COPY_MISMATCH';throw new Unavailable('A declared/referenced public input differs from the controlled copy');}
  const request:WorkerRequest={kind:'validate',cwd:root,state:resolve(dirname(root),'state'),sessionId:'workflow-verification',options:{entry:this.options.entry??'main.nf',mode,version:this.options.version,parser:this.options.parser,parameters:relocated,auditPublication:true}};
  phase='native';owner='nextflow-executor';code='VERIFICATION_NATIVE_UNAVAILABLE';validation=await this.execute(request);blockingIssue=nativeBlockingIssue(validation);if(this.options.signal?.aborted)throw new Unavailable('Verification was cancelled');
  }catch(e:any){blockingIssue=ownedBlockingIssue(e,phase,owner,code,this.options.signal);if(blockingIssue.code==='VERIFICATION_OUTPUT_INPUT_OVERLAP')blockingIssue.category='unsupported';validation??={id:randomUUID(),sourceHash:before.sourceHash,version:this.options.version,parser:this.options.parser,mode,status:'BLOCKED',findings:[{kind:this.options.signal?.aborted?'cancelled':'verification_environment',status:'BLOCKED',detail:e.message}],stdout:'',stderr:'',elapsedMs:Date.now()-started};}
  const after=await this.revision(mode,parameters,'untouched',checks);
  if(after.workspaceIssue)blockingIssue??=ownedBlockingIssue(Error(after.workspaceIssue),'artifacts','verifier-workspace','WORKSPACE_REVISION_UNAVAILABLE',this.options.signal);
  let artifactHashes:Record<string,string>={};try{artifactHashes=await this.artifactHashes(root,checks);}catch(error:any){blockingIssue??=ownedBlockingIssue(error,'artifacts','verifier-artifacts','VERIFICATION_ARTIFACT_READ_UNAVAILABLE',this.options.signal);}
  const completed=validation!;return this.save({id:randomUUID(),kind:'validation',instrumentation:'untouched',identity:before,after,parameters,validation:completed,artifactRoot:root,freshArtifacts:true,publicationAuditRequested:true,cleanedOutputs:outputPaths,artifactHashes,stable:before.progressHash===after.progressHash,inputAudit,blockingIssue,reusable:!blockingIssue&&['PASS','FAIL'].includes(completed.status)&&completed.version===this.options.version&&(completed.parser??this.options.parser)===this.options.parser&&evidenceMatches(before,after)},true);
 }
 verify(input:WorkflowVerifyOptions={}):Promise<WorkflowVerification>{const next=this.pending.then(()=>this.verifyNow(input));this.pending=next.then(()=>undefined,()=>undefined);return next;}
 private async rememberCheckedRevision(result:WorkflowVerification,receipt:WorkflowVerificationReceipt,input:WorkflowVerifyOptions){
  if(input.compileOnly||result.evidenceUse==='last_observed'||!result.freshness.stable||result.blockingIssue||this.options.signal?.aborted)return;
  const {identity}=result;
  if(!identity.repairEnvironmentHash||identity.workspaceIssue)return;
  const scope=sha(JSON.stringify([identity.inputHash,identity.repairEnvironmentHash,result.outputContract?.digest,input.intent?.requirements]));
  const prior=this.checkpoint?.scope===scope?this.checkpoint:undefined;
  const structures=result.outputStructure?.checks??[];
  const outputs=structures.filter(check=>check.status==='PASS').map(check=>check.output);
  const artifacts=result.checks.filter(check=>check.certified&&check.status==='PASS').map(check=>check.id);
  if(prior&&prior.revision!==identity.progressHash){
   const failures=[
    ...(result.executionStatus==='FAIL'?['native execution']:[]),
    ...structures.filter(check=>check.status==='FAIL'&&prior.outputs.includes(check.output)).map(check=>'output structure '+check.output),
    ...result.checks.filter(check=>check.certified&&check.status==='FAIL'&&prior.artifacts.includes(check.id)).map(check=>'artifact '+check.id)
   ];
   if(failures.length){
    const saved=this.receipts.find(item=>item.id===prior.receiptId);
    const entry=saved?.artifactRoot&&prior.entryHash?await readText(saved.artifactRoot,result.identityRequest.entry).catch(()=>undefined):undefined;
    result.regression={priorReceiptId:prior.receiptId,priorSourceHash:prior.sourceHash,checks:failures.slice(0,6),
     ...(entry&&sha(entry)===prior.entryHash&&entry.length<=2400?{priorEntryExcerpt:entry}:{})};
    this.options.emit?.('workflow_check_regression',result.regression);
    return;
   }
  }
  if(result.executionStatus!=='PASS'||result.status==='FAIL'||prior?.receiptId===receipt.id||
     prior?.outputs.some(name=>!outputs.includes(name))||prior?.artifacts.some(id=>!artifacts.includes(id)))return;
  const next={scope,revision:identity.progressHash,receiptId:receipt.id,sourceHash:identity.sourceHash,
   entryHash:receipt.validation.entrySourceSha256,outputs,artifacts};
  const target=resolve(this.options.state,'workflow','checked-revision.json'),temporary=target+'.'+randomUUID()+'.tmp';
  try{await writeFile(temporary,JSON.stringify(next)+'\n',{flag:'wx'});await rename(temporary,target);this.checkpoint=next;}
  catch(error:any){this.options.emit?.('workflow_repair_retention_issue',{detail:error.message});}
 }
 private async verifyNow(input:WorkflowVerifyOptions):Promise<WorkflowVerification>{
  await this.initialize();
  const repeatedExploration=!!input.checks?.length&&input.checks.every(check=>this.exploratory.some(previous=>same(check,previous)));
  const params=await this.parameters(input.parameters),proposed=input.compileOnly||input.purpose==='completion'?[]:input.checks??[];
  if(input.purpose!==undefined&&!['explicit','completion'].includes(input.purpose)||input.forceRun!==undefined&&typeof input.forceRun!=='boolean')throw Error('Invalid verification purpose or forceRun');
  let receipt:WorkflowVerificationReceipt|undefined,reused=false,evidenceUse:WorkflowVerification['evidenceUse']='fresh';const mode=input.compileOnly?(this.options.parser==='v1'?'preview':'lint'):this.options.goal;
  const requests=input.intent?.requests??[],resolved=resolveOutputContracts(requests,this.options.bindDetachedOutputShapes);
  const componentPort=!input.compileOnly?requestedComponentPort(requests):undefined;
  const directComponent=!input.compileOnly?activeComponentRequirement(requests):undefined;
  const requiredConnections=input.compileOnly?[]:requestedComponentConnections(requests.at(-1));
  const requiredComponents=input.compileOnly?[]:requestedComponentUse(requests.at(-1));
  const requiredChannel=input.compileOnly?undefined:requestedNonemptyChannel(requests.at(-1));
  const activeRequest=requests.at(-1);
  const publicationOnly=!input.compileOnly&&activeRequest&&sha(activeRequest.text)===activeRequest.sha256&&
   /\bPublication is the only requested delivery; no workflow channel is required\./i.test(activeRequest.text)&&
   !resolved.contracts.length&&!componentPort&&!directComponent&&!requiredChannel;
  const requestedObservation=!!input.channelObservation&&!publicationOnly;
  const channelPaths=requestedObservation&&proposed.length?await this.observedChannelPaths(params,proposed):undefined;
  const checks=input.compileOnly?[]:await this.retainChecks(proposed,channelPaths);
  const outputContract={version:resolved.version,digest:resolved.digest};
  const repairKey=(revision:EvidenceRevision)=>sha(JSON.stringify([revision.progressHash,revision.inputHash,revision.repairEnvironmentHash,
   mode,requestedObservation,publicationOnly,outputContract.digest,componentPort?.authority.sha256,input.intent?.requirements,checks,
   ...(this.options.pinnedFixtures?.length?[this.options.pinnedFixtures]:[]),...(directComponent?[directComponent.authority.sha256]:[]),
   ...(requiredComponents.length?[requiredComponents[0].authority.sha256]:[]),...(requiredChannel?[requiredChannel.sha256]:[])]));
  const explicitRevision=input.purpose==='explicit'?await this.revision(mode,params,'untouched',checks):undefined;
  const explicitScope=explicitRevision?.repairEnvironmentHash&&!explicitRevision.workspaceIssue?repairKey(explicitRevision):undefined;
  const repeatedScope=!!explicitScope&&this.explicitScopes.has(explicitScope);
  const allowsHistorical=input.purpose==='completion'||repeatedExploration||repeatedScope;
  if(this.retainedRepair&&!input.compileOnly&&!input.forceRun&&!this.options.signal?.aborted){
   const current=await this.revision(mode,params,'untouched',checks);
   if(!current.workspaceIssue&&current.repairEnvironmentHash&&
      this.retainedRepair.result.outputContract?.digest===outputContract.digest&&repairKey(current)===this.retainedRepair.key){
    const saved=this.retainedRepair.result;
    const result:WorkflowVerification={...saved,identity:current,evidenceUse:'last_observed',coverageStatus:'UNVERIFIED',
     checks:saved.checks.map(check=>({...check,certified:false})),coverage:{verified:[],unverified:saved.coverage.unverified},
     complete:false,reused:false,scope:'Last observed repair finding for the same identified source, inputs and runtime.',
     freshness:{...saved.freshness,reusable:false}};
    this.options.emit?.('workflow_verification',{...result,diagnosticTrace:undefined,repeatedScope:true});return result;
   }
  }
  for(const previous of input.forceRun?[]:[...this.receipts].reverse()){
   const compilePass=input.compileOnly&&previous.validation.status==='PASS'&&['preview','stub','functional',...(this.options.parser==='v2'?['lint']:[])].includes(previous.validation.mode);
   if(previous.kind!=='validation'||previous.stable===false||(!compilePass&&previous.validation.mode!==mode))continue;
   if(!input.compileOnly&&previous.validation.status==='PASS'&&!previous.publicationAuditRequested&&!previous.validation.publication)continue;
   const current=await this.revision(previous.validation.mode,params,'untouched',checks),hashes=previous.artifactRoot?await this.artifactHashes(previous.artifactRoot,checks):{};
   const freshArtifacts=checks.length===0||previous.freshArtifacts&&checks.every(c=>previous.cleanedOutputs?.includes(c.path)&&Object.hasOwn(previous.artifactHashes,c.path)&&hashes[c.path]===previous.artifactHashes[c.path]);
   if(!(input.compileOnly||freshArtifacts))continue;
   if(previous.reusable&&evidenceMatches(previous.identity,current)){receipt=previous;reused=true;evidenceUse='reused';break;}
   if(allowsHistorical&&!current.workspaceIssue&&current.repairEnvironmentHash&&previous.identity.repairEnvironmentHash===current.repairEnvironmentHash&&
      previous.identity.progressHash===current.progressHash&&previous.identity.inputHash===current.inputHash&&!previous.blockingIssue&&!current.executionCoverage?.reusable){
    receipt=previous;evidenceUse='last_observed';break;
   }
  }
  if(!receipt)receipt=await this.run(mode,params,input.compileOnly?[]:checks);
  const results=await Promise.all(checks.map(async (check):Promise<WorkflowCheckResult>=>{
   const authority=this.trusted.some(trusted=>trusted.id===check.id)?'controller':'exploratory';
   const certified=evidenceUse!=='last_observed'&&authority==='controller';
   if(this.options.signal?.aborted||!['PASS','FAIL'].includes(receipt!.validation.status))return{
    id:check.id,kind:check.kind,path:check.path,status:'BLOCKED',authority,certified,
    detail:'No completed native execution is available for this artifact check',issues:['Native execution is unavailable or checking was cancelled'],
    scope:'Artifact check was not executed; no scientific failure is inferred'};
   return {...await checkWorkflowArtifact(receipt!.artifactRoot??this.options.cwd,check,receipt!.validation,certified),authority};
  }));
  if(evidenceUse==='last_observed')for(const check of results)check.scope='Historical artifact from the last observed execution only; unresolved dependencies prevent current certification. '+check.scope;
  const structures=input.compileOnly?[]:resolved.contracts;
  if(!input.compileOnly)for(const literal of publicLiterals(requests)){
   if(!structures.some(contract=>contract.output===literal.output))structures.push({output:literal.output,shape:{kind:'unknown'},presenceOnly:true,authority:literal.authority});
  }
  const wantsObservation=requestedObservation||structures.length>0||!!componentPort||!!directComponent||!!requiredChannel;
  const namedPublicOwner=uniquePublicWorkflowOwner(requests.map(request=>request.text));
  const ownedOutputs=new Map(structures.flatMap(contract=>{
   const selector=requestedOutputOwner(requests,contract);
   return selector?[[contract.output,selector] as const]:[];
  }));
  const interfaceEvidence=new Map<string,RequestedWorkflowInterface>();
  let repairFindings:WorkflowRepairFinding[]=[];
  let tupleWarning:WorkflowRepairFinding|undefined;
  const nativeLog=receipt.validation.stdout+'\n'+receipt.validation.stderr;
  const tupleWarningLog=!input.compileOnly&&receipt.validation.status==='PASS'&&evidenceUse!=='last_observed'&&
   nativeLog.includes('Input tuple does not match tuple declaration')?nativeLog:undefined;
  const native=receipt.validation.status==='FAIL'?nativeDiagnostic(receipt.validation):undefined;
  const missingBindingMessage=[native?.message,native?.cause].filter(Boolean).join('\n');
  const missingFactory=missingFactoryArgument(missingBindingMessage),entry=this.options.entry??'main.nf';
  const missingPattern=!!native&&!native.line&&missingFilePattern.test(missingBindingMessage);
  const missingScalarInput=singleInputParameterError.test(missingBindingMessage);
  const nullClosureInput=nullClosureInputError.test(missingBindingMessage);
  const taskFileFailure=!!native?.cause&&/\bFailed to open file:/.test(native.cause);
  const sortedPrefixFailure=structures.length>0&&sortedPrefixFactoryError.test(missingBindingMessage);
  const nativeSource=receipt.validation.entrySourceSha256;
  const nativeEntry=native?.path===entry||native?.path===resolve(receipt.artifactRoot??this.options.cwd,entry);
  if((missingScalarInput||taskFileFailure||sortedPrefixFailure||nullClosureInput||missingPattern||missingFactory&&native?.line)&&nativeSource&&receipt.stable!==false&&!receipt.blockingIssue&&evidenceUse!=='last_observed'&&
     (nativeEntry||(missingScalarInput||nullClosureInput)&&!native?.path)&&!this.options.signal?.aborted){
   const tree=await inspectNextflowDelivery(this.options.cwd,entry).catch(()=>undefined);
   const source=await readText(this.options.cwd,entry).catch(()=>undefined);
   if(tree&&source!==undefined&&nativeSource===sha(source)){
    const finding=sortedPrefixFailure&&native?sortedPrefixFactoryFinding(native,entry,source,tree,nativeSource,structures,requests):
     missingScalarInput?await listPassedToSingleInput(this.options.cwd,entry,nativeSource,tree,receipt.parameters):
     missingFactory&&native?.line?await groundedInputParameter(this.options.cwd,entry,native.line,nativeSource,tree,receipt.parameters,missingFactory,requests,this.options.pinnedFixtures,
      unavailableParameterWarning(receipt.validation.stdout,receipt.validation.stderr,receipt.parameters)):
     missingPattern?locationlessFilePattern(entry,nativeSource,tree,receipt.parameters,receipt.validation.stdout+'\n'+receipt.validation.stderr):
     taskFileFailure&&native?taskFileArgumentIsMetadata({...native,path:entry},source,entry,nativeSource,tree,receipt.parameters):
     nullClosureInput?await missingJsonInputField(this.options.cwd,entry,nativeSource,tree,receipt.parameters):undefined;
    if(finding)repairFindings.push(finding);
   }
  }
  if(((structures.length||componentPort||directComponent||requiredConnections.length||requiredComponents.length||requiredChannel&&this.options.pinnedFixtures?.length===2||tupleWarningLog)&&receipt.validation.status==='PASS'||/Missing workflow output parameter:/i.test(missingBindingMessage))&&
     receipt.stable!==false&&!receipt.blockingIssue&&!this.options.signal?.aborted){
   const analysis=await inspectObservedWorkflows(this.options.cwd,this.options.entry).catch(()=>undefined);
   const current=await readText(this.options.cwd,this.options.entry??'main.nf').then(sha,()=>undefined);
   if(current&&current===analysis?.tree?.sourceSha256){
    if(receipt.validation.status==='PASS'){
     repairFindings=missingRequiredEmits(analysis,structures.filter(contract=>!ownedOutputs.has(contract.output)));
     const entry=this.options.entry??'main.nf';
     const currentExecution=current===receipt.validation.entrySourceSha256&&evidenceUse!=='last_observed';
     if(currentExecution&&tupleWarningLog)tupleWarning=processTupleWarning(entry,analysis,tupleWarningLog);
     const guard=currentExecution&&await observedEntryInputGuard(this.options.cwd,entry,current,analysis,receipt.parameters,
      receipt.validation.stdout,receipt.validation.stderr,structures,requests.at(-1)?.text).catch(()=>undefined);
     if(guard)repairFindings.unshift(guard);
     const rootMismatch=!guard&&currentExecution&&requiredChannel&&this.options.pinnedFixtures?.length===2&&
      await pinnedInputRootMismatch(this.options.cwd,entry,current,analysis,receipt.inputAudit,this.options.pinnedFixtures,requiredChannel).catch(()=>undefined);
     if(rootMismatch)repairFindings.unshift(rootMismatch);
     const substitution=!guard&&directComponent&&currentExecution&&
      await selfContainedComponentSubstitution(this.options.cwd,entry,current,directComponent,analysis).catch(()=>undefined);
     if(substitution)repairFindings.unshift(substitution);
     let missingComponent:WorkflowRepairFinding|undefined;
     if(!guard&&!substitution&&currentExecution)for(const component of requiredComponents){
      missingComponent=await missingRequestedComponent(this.options.cwd,entry,current,component,analysis).catch(()=>undefined);
      if(missingComponent){repairFindings.unshift(missingComponent);break;}
     }
     if(!guard&&requiredConnections.length&&currentExecution){
      const wiring=await inspectComponentConnections(this.options.cwd,entry,current,requiredConnections,analysis).catch(()=>[]);
      const first=wiring.find(item=>item.finding)?.finding;
      if(first&&!substitution&&!missingComponent)repairFindings.unshift(first);
     }
     const active=requests.at(-1);
     const rawInput=!guard&&active&&currentExecution&&(
      componentPort&&await processedInputToRawWorkflow(this.options.cwd,entry,current,requests,componentPort,analysis).catch(()=>undefined)||
      await ignoredRawWorkflowInput(this.options.cwd,entry,current,active,analysis).catch(()=>undefined));
     if(rawInput)repairFindings.unshift(rawInput);
     const lookups=new Map<string,RequestedWorkflowInterface|undefined>();
     for(const contract of structures){
      const owner=ownedOutputs.get(contract.output);
      if(!owner||owner==='ambiguous')continue;
      const key=JSON.stringify(owner);
      if(!lookups.has(key))lookups.set(key,await inspectNamedInterface(this.options.cwd,entry,owner,this.options.signal).catch(()=>undefined));
      const found=lookups.get(key);
      if(found?.status!=='RESOLVED'){
       const namesake='name' in owner&&current===receipt.validation.entrySourceSha256&&evidenceUse!=='last_observed'&&
        requiredWorkflowNameMismatch(analysis,entry,owner.name,contract,requests);
       if(namesake)repairFindings.push(namesake);
       continue;
      }
      const ownerHash=await retryWorkspaceRead(()=>readText(this.options.cwd,found.sourcePath)).then(sha,()=>undefined);
      const entryHash=await retryWorkspaceRead(()=>readText(this.options.cwd,entry)).then(sha,()=>undefined);
      if(ownerHash!==found.sourceSha256||entryHash!==current)continue;
      interfaceEvidence.set(contract.output,found);
      if(contract.requiredName&&!contract.conflict&&!found.outputs.includes(contract.output)&&found.sourceLine)repairFindings.push({
       code:'MISSING_REQUIRED_EMIT',status:'FAIL',output:contract.output,workflow:found.name,requirement:contract.nameAuthority??contract.authority,
       source:{path:found.sourcePath,sha256:found.sourceSha256,line:found.sourceLine},
       detail:found.name+' is the resolved public interface and has no emit for '+contract.output+'.',
       nextAction:'Bind the intended channel to '+contract.output+' in '+found.name+' and preserve its other ports and caller.'});
     }
     if(!repairFindings.length&&currentExecution&&componentPort?.port&&!componentPort.projectionOutput&&!componentPort.parseOnly){
      const owner={name:componentPort.workflow};
      const key=JSON.stringify(owner);
      const found=lookups.has(key)?lookups.get(key):await inspectNamedInterface(this.options.cwd,entry,owner,this.options.signal).catch(()=>undefined);
      const finding=missingComponentCompanion(componentPort,found);
      if(finding?.source&&await retryWorkspaceRead(()=>readText(this.options.cwd,finding.source!.path)).then(sha,()=>undefined)===finding.source.sha256&&
         await retryWorkspaceRead(()=>readText(this.options.cwd,entry)).then(sha,()=>undefined)===current)repairFindings.push(finding);
     }
    }
    else if(!receipt.validation.entrySourceSha256||current===receipt.validation.entrySourceSha256){
     const unbound=unboundWorkflowEmit(analysis,missingBindingMessage,this.options.parser);
     if(unbound)repairFindings=[unbound];
    }
   }
  }
  const publicOwner=namedPublicOwner??resolvedObservationOwner([...ownedOutputs.keys()].map(output=>interfaceEvidence.get(output)));
  const publicOutput=publicOwner?undefined:directComponent?.output;
  const requiredNames=structures.filter(contract=>contract.requiredName&&!contract.conflict).map(contract=>contract.output);
  const requiredOutput=requiredNames.length===1?requiredNames[0]:undefined;
  const componentTrace=!input.compileOnly?componentPortTrace(requests):undefined;
  const trace=!!componentTrace||structures.some(contract=>!!contract.fileSuffix),instrumentation:ObservationMode=trace?'named-emissions-trace-v1':'named-emissions-v1';
  const scopeMatches=(r:WorkflowVerificationReceipt)=>r.publicOwner===publicOwner&&r.publicOutput===publicOutput&&(!componentTrace||
   r.observation?.traceSelection?.operator===componentTrace.traceOperator&&r.observation.traceSelection.outputs?.length===1&&
   r.observation.traceSelection.outputs[0]===componentTrace.traceOutputs[0]);
  let observation:any,observedReceipt:WorkflowVerificationReceipt|undefined,blockingIssue=receipt.blockingIssue,observationUse:OutputStructureReport['evidenceUse']='fresh';
  if(wantsObservation&&!repairFindings.length&&!input.compileOnly&&(evidenceUse!=='last_observed'||structures.length>0||componentPort||directComponent||repeatedScope)&&receipt.validation.status==='PASS'&&!this.options.signal?.aborted){
   const revision=await this.revision(this.options.goal,params,instrumentation);
   if(revision.workspaceIssue)blockingIssue??=ownedBlockingIssue(Error(revision.workspaceIssue),'observation','observer-route','WORKSPACE_REVISION_UNAVAILABLE',this.options.signal);
   else {
    observedReceipt=input.forceRun?undefined:[...this.receipts].reverse().find(r=>r.kind==='observation'&&scopeMatches(r)&&r.reusable&&evidenceMatches(r.identity,revision));
    if(observedReceipt)observationUse='reused';
    if(!observedReceipt&&!input.forceRun&&allowsHistorical&&revision.repairEnvironmentHash){
     observedReceipt=[...this.receipts].reverse().find(r=>r.kind==='observation'&&scopeMatches(r)&&r.instrumentation===instrumentation&&r.stable!==false&&!r.blockingIssue&&r.validation.status==='PASS'&&r.identity.progressHash===revision.progressHash&&r.identity.inputHash===revision.inputHash&&r.identity.repairEnvironmentHash===revision.repairEnvironmentHash&&r.validation.version===this.options.version&&(r.validation.parser??this.options.parser)===this.options.parser);
     if(observedReceipt)observationUse='last_observed';
    }
    if(observedReceipt)observation=observedReceipt.observation;
    else if(!repeatedScope||evidenceUse!=='last_observed')try{
     const untouched=receipt;
     const nativeEntryReceipt=async()=>{
      if(evidenceUse==='last_observed'||untouched.stable!==true||untouched.blockingIssue)return;
      const current=await this.revision(mode,params,'untouched',checks);
      if(!current.workspaceIssue&&current.progressHash===untouched.identity.progressHash)return untouched.validation;
     };
     observation=await(this.options.observe??observeProject)(this.options.cwd,{entry:this.options.entry??'main.nf',parameters:params,version:this.options.version,parser:this.options.parser,mode:this.options.goal,signal:this.options.signal,trace,...componentTrace,publicOwner,publicOutput,requiredOutput,nativeEntryReceipt,pinnedFixtures:this.options.pinnedFixtures,evidenceRoot:resolve(this.options.state,'workflow','observations'),execute:(request:WorkerRequest)=>this.execute(request)});
     if(observation?.execution)observedReceipt=await this.recordObservation(observation,revision,params,instrumentation,publicOwner,publicOutput);
    }catch(error:any){
     const issue=ownedBlockingIssue(error,'observation','observer-route','OBSERVATION_SETUP_UNAVAILABLE',this.options.signal);
     observation={...observation,status:'BLOCKED',detail:issue.detail,blockingIssue:issue};
    }
    blockingIssue??=observation?.blockingIssue;
   }
  }
  let structureObservation=observation;
  if(observation?.status==='OBSERVED'){
   const current=await retryWorkspaceRead(()=>readText(this.options.cwd,this.options.entry??'main.nf')).then(sha,error=>{if(!isWorkspaceChange(error))throw error;return undefined;});
   if(observation.candidateSourceSha256!==current||!current)structureObservation={...observation,status:'BLOCKED',detail:'Observed source identity is unavailable or differs from the current entry; output structure is unverified'};
  }
  const uncoveredOwners=new Set([...ownedOutputs.keys()].filter(output=>!hasOwnedPortObservation(interfaceEvidence.get(output),structureObservation,output)));
  const observableStructures=structures.filter(contract=>!uncoveredOwners.has(contract.output));
  const outputStructure=!input.compileOnly&&input.intent?.requests.length?checkOutputStructures(observableStructures,structureObservation,observationUse,resolved.admission):undefined;
  if(outputStructure&&uncoveredOwners.size){
   (outputStructure.unverifiedRelations??=[]).push('The current capture did not establish these reusable-interface outputs: '+[...uncoveredOwners].join(', ')+'.');
   if(outputStructure.status!=='FAIL')outputStructure.status='BLOCKED';
   if(outputStructure.status==='BLOCKED')outputStructure.detail='Requested output structure could not be verified at the reusable interface';
  }
  if(outputStructure)await locateStructureFailures(this.options.cwd,this.options.entry??'main.nf',observation,outputStructure);
  if(!repairFindings.length&&observedReceipt?.stable===true){
   const deferred=await deferredOperatorFinding(this.options.cwd,entry,observation,structures);
   if(deferred)repairFindings.push(deferred);
  }
  let diagnosticTrace:any;
  if(!repairFindings.length&&receipt.stable!==false&&structureObservation?.status==='OBSERVED'){
   repairFindings=await observedWorkflowFindings(structureObservation,outputStructure,observableStructures,input.intent?.requests??[],this.options.cwd,undefined,this.options.entry,this.options.pinnedFixtures);
   const pairedMask=evidenceUse!=='last_observed'&&observationUse!=='last_observed'&&observedReceipt?.stable===true&&
    outputStructure?.checks.some(check=>check.rows===0&&check.contract.minRecords)&&
    await pairedFixtureMaskFinding(this.options.cwd,entry,structureObservation,observableStructures,this.options.pinnedFixtures??[]).catch(()=>undefined);
   if(pairedMask)repairFindings.unshift(pairedMask);
   const missingKey=!repairFindings.some(finding=>finding.status==='FAIL')&&nativeSource&&evidenceUse!=='last_observed'&&
    observationUse!=='last_observed'&&structureObservation.observationCoverage?.complete===true&&
    outputStructure?.checks.some(check=>check.rows===0&&!check.contract.emptyAllowed)&&
    unavailableParameterWarning(receipt.validation.stdout,receipt.validation.stderr,receipt.parameters);
   const parameterTree=missingKey&&await inspectNextflowDelivery(this.options.cwd,entry).catch(()=>undefined);
   const inputWarning=parameterTree&&missingKey&&nativeSource?
    observedParameterWarning(missingKey,entry,nativeSource,parameterTree,receipt.parameters):undefined;
   if(inputWarning?.observed?.factory)repairFindings.unshift(inputWarning);
   const outputsWithFocusedFinding=new Set(repairFindings.filter(finding=>
    ['DELIVERY_ROW_MISMATCH','POSITIONAL_RECEIPT_MISMATCH','CARTESIAN_OUTPUT_USES_CROSS','WRONG_DELIVERY_PRODUCER','PREDICATE_MISMATCH','EMPTY_PRODUCER_INPUT','EMITTED_GZIP_HEADER_INVALID','INVALID_FASTQ_PAYLOAD'].includes(finding.code)||
    finding.code==='ORDERED_SELECTION'&&finding.status==='FAIL').map(finding=>finding.output));
   const suspicious=outputStructure?.checks.filter(check=>check.workflow&&!check.contract.conflict&&!outputsWithFocusedFinding.has(check.output)&&((check.rows===0&&!check.contract.emptyAllowed)||check.status==='FAIL'||
    repairFindings.some(finding=>finding.output===check.output&&['REQUIRED_RECORDS_MISSING','DUPLICATE_REQUIRED_KEY','EMITTED_PATH_MISSING'].includes(finding.code))))??[];
   const canTrace=(workflow?:string)=>observation.interfaces?.some((owner:any)=>owner.name===workflow&&owner.calls?.some((call:any)=>diagnosticOperators.has(call.callee?.name)&&call.receiver));
   const affected=suspicious.filter(check=>canTrace(check.workflow));
   const aliased=repairFindings.filter(finding=>finding.status==='INVESTIGATE'&&finding.observedOutput&&
    (canTrace(finding.workflow)||structures.some(contract=>contract.output===finding.output&&contract.deliveryTally)));
   if((affected.length||aliased.length)&&!inputWarning?.observed?.factory&&!trace&&observation.sourceParserStatus!=='PARTIAL'&&observation.observationCoverage?.strategy!=='explicit-nested-local-owner'){
    const outputs=[...new Set([...affected,...aliased].map(check=>check.observedOutput??check.output!))].sort();
    if(evidenceUse!=='last_observed'||observationUse==='last_observed'){
     diagnosticTrace=await this.traceFailure(params,outputs).catch(error=>({status:'BLOCKED',detail:String(error.message).slice(0,320)}));
    }
    for(const check of affected)if(!repairFindings.some(finding=>finding.output===check.output))repairFindings.push({
     code:'CHANNEL_RELATION_UNVERIFIED',status:'INVESTIGATE',output:check.output,requirement:check.contract.authority,
     observedOutput:check.observedOutput,workflow:check.workflow,
     detail:check.output+' provided '+check.rows+' rows. Inspect the selected operator evidence before inferring which records should be present.',
     nextAction:'Compare the observed keys and types with the public inputs. Change the expression only if it contradicts a requirement.'});
    const groupsByDataset=diagnosticTrace?.intermediates?.some((item:any)=>item.location?.operator==='groupTuple')&&
     repairFindings.some(finding=>/\bdataset[- ]ID\b/i.test(finding.requirement?.quote??''));
    const matchesByDataset=diagnosticTrace?.intermediates?.some((item:any)=>['cross','combine'].includes(item.location?.operator))&&
     requests.some(request=>/\bdataset\s+ID\s+in\s+slot\s*1\b|\bmatch the second field\b[^.!?\n]*\[dataset ID,/i.test(request.text));
    repairFindings=channelRepairEvidence(repairFindings,diagnosticTrace,observation,{
     datasetIdentityPinned:groupsByDataset||matchesByDataset?!await datasetIdentityAuthorityIssue():undefined,
     requests:input.intent?.requests,
    });
    if(diagnosticTrace?.status==='OBSERVED'&&(structures.some(contract=>contract.deliveryTally)||repairFindings.some(finding=>finding.code==='ORDERED_SELECTION'))){
     const checked=await observedWorkflowFindings(structureObservation,outputStructure,observableStructures,input.intent?.requests??[],this.options.cwd,diagnosticTrace,this.options.entry,this.options.pinnedFixtures);
     repairFindings=[...checked,...repairFindings.filter(finding=>finding.code!=='ORDERED_SELECTION'&&!structures.some(contract=>contract.deliveryTally&&contract.output===finding.output)&&
      !checked.some(current=>current.code===finding.code&&current.output===finding.output))];
    }
   }
  }
  if(!repairFindings.length&&!input.compileOnly&&nativeSource&&receipt.stable!==false&&evidenceUse!=='last_observed'&&
     !this.options.signal?.aborted&&(receipt.validation.findings.some(finding=>finding.kind==='timeout')||
      outputStructure?.checks.some(check=>check.rows===0&&!check.contract.emptyAllowed))){
   const key=unavailableParameterWarning(receipt.validation.stdout,receipt.validation.stderr,receipt.parameters);
   const timeoutProgress=receipt.validation.findings.find(finding=>finding.kind==='timeout')?.observed;
   if(key||timeoutProgress){
    const tree=await inspectNextflowDelivery(this.options.cwd,entry).catch(()=>undefined);
    const source=await readText(this.options.cwd,entry).catch(()=>undefined);
    if(tree&&source!==undefined&&nativeSource===sha(source)){
     const finding=key&&observedParameterWarning(key,entry,nativeSource,tree,receipt.parameters);
     if(finding)repairFindings.push(finding);
     else{
      const input=waitingTaskInput(receipt.validation,source,tree,entry);
      if(input?.keyClosure)repairFindings.push({code:'UNIQUE_KEY_CLOSURE',status:'INVESTIGATE',
       source:{path:entry,line:input.keyClosure.line,sha256:input.sha256,expression:input.keyClosure.expression},
       detail:`${input.process} received no tasks and was still waiting for ${input.binding}. Its upstream unique closure compares two fields as if they were separate records.`,
       nextAction:`At ${entry}:${input.keyClosure.line}, replace the comparator with a one-record key projection for unique. Pass the original complete record through to the task. Recheck the timed-out run after that edit.`,
       observed:{submitted:0,openInput:0,process:input.process,binding:input.binding}});
      else if(input)repairFindings.push({code:'WAITING_FOR_PROCESS_INPUT',status:'INVESTIGATE',
       source:{path:entry,line:input.line,sha256:input.sha256,expression:input.expression},
       detail:`${input.process} was still waiting for its first input queue when the run timed out with zero submitted tasks. The source binds this queue to ${input.binding}.`,
       nextAction:`At ${entry}:${input.line}, check how ${input.binding} builds the complete input record and whether it can emit. Preserve the timeout outcome until fresh execution provides evidence.`,
       observed:{submitted:0,openInput:0,process:input.process,binding:input.binding}});
     }
    }
   }
  }
  if(repairFindings.some(finding=>finding.code==='PREDICATE_MISMATCH')){
   const current=await this.revision(receipt.validation.mode,params,'untouched',checks);
   const recorded=receipt.identity;
   if(current.workspaceIssue||current.progressHash!==recorded.progressHash||current.inputHash!==recorded.inputHash||
      current.repairEnvironmentHash!==recorded.repairEnvironmentHash){
    repairFindings=repairFindings.filter(finding=>finding.code!=='PREDICATE_MISMATCH');
   }
  }
  if(tupleWarning)repairFindings.push(tupleWarning);
  const verified:string[]=[],unverified:Array<{id:string;reason:string}>=[];
  for(const requirement of input.intent?.requirements??[]){if(!requirement.required)continue;const bindings=requirement.checkerIds.map(id=>results.find(c=>c.id===id&&c.certified));if(!bindings.length||bindings.some(c=>!c||c.status!=='PASS'))unverified.push({id:requirement.id,reason:!bindings.length?'No independent controller-owned checker is bound':'A bound independent checker is missing or has not passed'});else verified.push(requirement.id);}
  const rejected=results.some(c=>c.certified&&c.kind==='pairing'&&c.status==='PASS'&&(c.expected as any)?.rejected===true);
  const nativeFailure=receipt.validation.status==='FAIL'&&!rejected,publicationFailure=!input.compileOnly&&receipt.validation.publication?.status==='COLLISION';
  const channelConfirmed=requestedObservation&&outputStructure?.status==='PASS'&&observation?.status==='OBSERVED'&&observation.observationCoverage?.complete===true;
  const channelOnly=!!directComponent&&/\bVerify the named channel delivery; no separately published artifact is required\./i.test(requests.at(-1)?.text??'');
  const workflowChecks=results.filter(check=>{
   if(!(channelConfirmed||channelOnly)||check.authority!=='exploratory'||check.issueCode!=='ARTIFACT_PATH_MISSING'||
      requests.some(request=>request.text.includes(check.path.split('/').at(-1)!))||
      input.intent?.requirements.some(requirement=>requirement.required&&requirement.checkerIds.includes(check.id)))return true;
   check.scope='This exploratory file check is separate from the requested public channel delivery.';
   return false;
  });
  let status:WorkflowCheckStatus=nativeFailure||publicationFailure||workflowChecks.some(c=>c.status==='FAIL')?'FAIL':receipt.validation.status!=='PASS'&&!rejected||workflowChecks.some(c=>c.status==='BLOCKED')||unverified.length?'BLOCKED':'PASS';
  if(wantsObservation&&observation?.status!=='OBSERVED'&&status==='PASS')status='BLOCKED';
  const repairFailure=repairFindings.some(finding=>finding.status==='FAIL');
  const selectionUnverified=repairFindings.some(finding=>finding.code==='ORDERED_SELECTION'&&finding.status==='INVESTIGATE');
  const parameterUnverified=repairFindings.find(finding=>finding.code==='PARAMETER_DELIVERY_UNVERIFIED');
  const emptyChannelUnverified=requiredChannel&&repairFindings.find(finding=>finding.code==='REQUIRED_RECORDS_MISSING'&&finding.status==='INVESTIGATE');
  if(outputStructure?.status==='FAIL'||repairFailure)status='FAIL';else if((outputStructure?.status==='BLOCKED'||parameterUnverified||tupleWarning||emptyChannelUnverified||requiredChannel&&observationUse==='last_observed')&&status==='PASS')status='BLOCKED';
  if(receipt.stable===false&&status==='PASS')status='BLOCKED';
  if(blockingIssue&&status!=='FAIL')status='BLOCKED';
  if(evidenceUse==='last_observed'&&outputStructure?.status!=='FAIL'&&!publicationFailure&&!repairFailure)status='BLOCKED';
  const limitations:string[]=[];if(!receipt.reusable)limitations.push('Execution dependency coverage is incomplete or changed; this receipt cannot be reused');if(!input.intent?.requirements.some(r=>r.required))limitations.push('No independently bound requirement set establishes complete scientist intent coverage');if(results.some(c=>!c.certified))limitations.push('Proposed checks are exploratory and do not certify complete requirements');if(wantsObservation)limitations.push('Channel observations execute an instrumented copy and do not prove scheduling equivalence to untouched source');if(outputStructure)limitations.push(outputStructure.scope);
  if(selectionUnverified)limitations.push('The selected dataset is observed, but its rank could not be verified against a complete input population.');
  if(input.channelObservation&&publicationOnly)limitations.push('The active request specifies published delivery only. Check the actual published files; channel observation was not needed for this check.');
  if(parameterUnverified)limitations.push(parameterUnverified.detail);
  if(emptyChannelUnverified)limitations.push(emptyChannelUnverified.detail);
  if(tupleWarning)limitations.push('The task launched with a tuple warning. Required input ownership is unverified.');
  if(evidenceUse==='last_observed')limitations.push('Unchanged completion uses the last observation without rerunning; unresolved dependencies mean this is historical evidence, not a fresh pass');
  const coverageStatus:WorkflowVerification['coverageStatus']=evidenceUse==='last_observed'?'UNVERIFIED':results.some(c=>c.certified&&c.status==='FAIL')?'FAIL':blockingIssue||parameterUnverified||emptyChannelUnverified||unverified.length||results.some(c=>c.certified&&c.status==='BLOCKED')?'BLOCKED':verified.length&&!selectionUnverified?'PASS':'UNVERIFIED';
  const result:WorkflowVerification={status,outputContract,complete:evidenceUse!=='last_observed'&&!input.compileOnly&&status==='PASS'&&coverageStatus==='PASS',evidenceUse,executionStatus:receipt.validation.status==='NOT_RUN'?'BLOCKED':receipt.validation.status,coverageStatus,scope:evidenceUse==='last_observed'?'Last observed execution only; unresolved dependencies prevent a current execution/coverage claim':input.compileOnly?'Native compilation evidence only':'Executed native/artifact checks on the recorded public inputs; full request coverage and biological validity are not inferred',checks:results,coverage:{verified,unverified},execution:receipt.validation,...(observation?{observation}:{}),...(outputStructure?{outputStructure}:{}),blockingIssue:status==='FAIL'?undefined:blockingIssue,inputAudit:receipt.inputAudit,receiptIds:[receipt.id,...(observedReceipt?[observedReceipt.id]:[])],reused,limitations,identity:receipt.identity,identityRequest:{goal:this.options.goal,mode:receipt.validation.mode,paramsFile:this.options.paramsFile,entry:this.options.entry??'main.nf',parameters:params,checks,instrumentation:'untouched',runtime:this.options.runtime},freshness:{reusable:evidenceUse!=='last_observed'&&receipt.reusable,stable:receipt.stable!==false,unknowns:receipt.identity.executionCoverage?.unknowns??[]}};
  if(publicationOnly)result.deliveryScope='publication-only';
  if(repairFindings.length)result.repairFindings=repairFindings.slice(0,4);
  if(diagnosticTrace)result.diagnosticTrace=diagnosticTrace;
  await this.rememberCheckedRevision(result,receipt,input);
  if((repairFailure||diagnosticTrace?.status==='OBSERVED')&&receipt.stable!==false&&!blockingIssue&&!this.options.signal?.aborted){
   const target=resolve(this.options.state,'workflow','repair-result.json'),temporary=target+'.'+randomUUID()+'.tmp';
   this.retainedRepair={key:repairKey(receipt.identity),result};
   try{await writeFile(temporary,JSON.stringify(this.retainedRepair)+'\n',{flag:'wx'});await rename(temporary,target);}
   catch(error:any){this.options.emit?.('workflow_repair_retention_issue',{detail:error.message});}
  }else if(this.retainedRepair?.key===repairKey(receipt.identity)&&input.forceRun){
   this.retainedRepair=undefined;
   await unlink(resolve(this.options.state,'workflow','repair-result.json')).catch(()=>{});
  }
  if(explicitScope&&!blockingIssue&&receipt.stable!==false&&receipt.validation.status==='PASS'&&
     explicitScope===repairKey(receipt.identity)&&(!wantsObservation||observation?.status==='OBSERVED'))this.explicitScopes.add(explicitScope);
  this.options.emit?.('workflow_verification',{...result,diagnosticTrace:undefined,repeatedScope,forceRun:!!input.forceRun});return result;
 }
}

/** JSON-friendly examples for tool help; none contains hidden benchmark gold. */
export const workflowCheckExamples=[{id:'sample-counts',kind:'fasta-summary',path:'results/summary.tsv',samplesheet:'inputs/samples.tsv'},{id:'group-counts',kind:'group-summary',path:'results/groups.tsv',samplesheet:'inputs/samples.tsv'},{id:'pair-values',kind:'pairing',path:'results/pairs.tsv',deliveries:'inputs/deliveries.tsv',receipts:'inputs/receipts.tsv',reference:'inputs/reference.txt'}] satisfies WorkflowCheckSpec[];
