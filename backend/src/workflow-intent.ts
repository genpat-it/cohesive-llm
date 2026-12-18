import {mkdir,readFile,writeFile,rename} from 'node:fs/promises';
import {resolve,dirname} from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {safePath} from './files.ts';

const sha=(text:string)=>createHash('sha256').update(text).digest('hex');
/** Offsets are JavaScript string offsets, not UTF-8 byte offsets. */
export type WorkflowSourceSpan=
 | {kind:'request';requestId:string;start:number;end:number;quote:string}
 | {kind:'public-source';path:string;sha256:string;start:number;end:number;quote:string};
export interface WorkflowRequest {id:string;text:string;sha256:string}
export interface WorkflowRequirementInput {id:string;description:string;sourceSpan:WorkflowSourceSpan;checkerIds?:string[];required?:boolean}
export interface WorkflowRequirement extends WorkflowRequirementInput {required:boolean;checkerIds:string[];admission:'SPAN_VERIFIED';scope:string}
export interface WorkflowIntent {version:1;id:string;requests:WorkflowRequest[];requirements:WorkflowRequirement[];assumptions:string[];scope:string}
export interface WorkflowRequirementsInput {requirements:WorkflowRequirementInput[];assumptions?:string[]}

function requireRequest(text:string){
 if(typeof text!=='string'||!text.trim()||text.length>200_000)throw new Error('A nonempty scientist request of at most 200,000 characters is required');
}

/** A resumed turn keeps the same request IDs and the exact source spans. */
export function parseWorkflowIntent(text:string):WorkflowIntent{
 const value=JSON.parse(text);
 if(value?.version!==1||typeof value.id!=='string'||!Array.isArray(value.requests)||!Array.isArray(value.requirements)||!Array.isArray(value.assumptions)||typeof value.scope!=='string')throw Error('Invalid workflow intent ledger');
 for(const [index,request] of value.requests.entries()){
  requireRequest(request?.text);
  if(request.id!==`request-${index+1}`||request.sha256!==sha(request.text))throw Error('Invalid ordered scientist request identity');
 }
 const ids=new Set<string>();
 for(const clause of value.requirements){
  if(!clause||typeof clause.id!=='string'||!clause.id||ids.has(clause.id)||typeof clause.description!=='string'||typeof clause.required!=='boolean'||clause.admission!=='SPAN_VERIFIED'||typeof clause.scope!=='string'||!Array.isArray(clause.checkerIds)||clause.checkerIds.some((id:unknown)=>typeof id!=='string'))throw Error('Invalid recorded workflow requirement');
  ids.add(clause.id);
  const span=clause.sourceSpan;
  if(!span||!Number.isSafeInteger(span.start)||!Number.isSafeInteger(span.end)||span.start<0||span.end<=span.start||typeof span.quote!=='string'||!span.quote.trim())throw Error('Invalid recorded requirement source span');
  if(span.kind==='request'){
   const request=value.requests.find((request:WorkflowRequest)=>request.id===span.requestId);
   if(!request||request.text.slice(span.start,span.end)!==span.quote)throw Error('Recorded requirement request span changed');
  }else if(span.kind!=='public-source'||typeof span.path!=='string'||!span.path||span.path.startsWith('/')||span.path.includes('\0')||span.path.split('/').some((part:string)=>part.startsWith('.'))||span.path.includes('\\')||!/^[a-f0-9]{64}$/.test(span.sha256??''))throw Error('Invalid recorded public source identity');
 }
 if(value.assumptions.some((assumption:unknown)=>typeof assumption!=='string'))throw Error('Invalid workflow assumptions');
 return value;
}

/** Immutable request history. A valid quotation proves provenance, not entailment
 * or scientific truth; only independently admitted checks can certify a clause. */
export class WorkflowIntentLedger {
 private path:string;
 constructor(private options:{state:string;publicSources?:string;entry?:string}){
  // Keep the conversation shared, but never test a sibling workflow against
  // requirements collected for another entry. Preserve existing root ledgers.
  const entry=options.entry??'main.nf';
  this.path=resolve(options.state,'workflow',entry==='main.nf'?'intent.json':'intent-'+sha(entry)+'.json');
 }
 async read():Promise<WorkflowIntent>{
  try{return parseWorkflowIntent(await readFile(this.path,'utf8'));}
  catch(e:any){if(e.code!=='ENOENT')throw e;return{version:1,id:randomUUID(),requests:[],requirements:[],assumptions:[],scope:'Ordered scientist requests and source-backed proposed clauses; quotations alone do not certify complete intent coverage.'};}
 }
 private async save(value:WorkflowIntent){await mkdir(dirname(this.path),{recursive:true});const temporary=this.path+'.'+randomUUID()+'.tmp';await writeFile(temporary,JSON.stringify(value,null,2)+'\n');await rename(temporary,this.path);return structuredClone(value);}
 async ensureRequestPrefix(requests:readonly string[]):Promise<WorkflowIntent>{
  const intent=await this.read();let updated=false;
  for(const [index,text] of requests.entries()){
   requireRequest(text);
   const prior=intent.requests[index];
   if(prior){if(prior.text!==text)throw Error('Scientist request prefix differs from retained intent');continue;}
   intent.requests.push({id:`request-${index+1}`,text,sha256:sha(text)});updated=true;
  }
  return updated?this.save(intent):intent;
 }
 async appendRequest(text:string,requestId?:string):Promise<WorkflowIntent>{
  requireRequest(text);
  const intent=await this.read();
  const prior=requestId?intent.requests.find(request=>request.id===requestId):undefined;
  if(prior){if(prior.text!==text)throw Error('Scientist request differs from retained turn');return intent;}
  const nextId=`request-${intent.requests.length+1}`;
  if(requestId!==undefined&&requestId!==nextId)throw Error('Missing earlier scientist request before '+requestId);
  intent.requests.push({id:nextId,text,sha256:sha(text)});return this.save(intent);
 }
 async recordRequirements(input:WorkflowRequirementsInput):Promise<WorkflowIntent>{
  if(!input||!Array.isArray(input.requirements)||input.requirements.length>100)throw Error('requirements must contain at most 100 clauses');
  const intent=await this.read();
  for(const proposed of input.requirements){
   if(!proposed||typeof proposed.id!=='string'||!proposed.id.trim()||typeof proposed.description!=='string'||!proposed.description.trim()||proposed.description.length>10_000)throw Error('Every requirement needs a nonempty id and description');
   if(proposed.required!==undefined&&typeof proposed.required!=='boolean')throw Error('required must be boolean');
   const span=proposed.sourceSpan;if(!span||!Number.isSafeInteger(span.start)||!Number.isSafeInteger(span.end)||span.start<0||span.end<=span.start||typeof span.quote!=='string'||!span.quote.trim())throw Error('A nonempty exact sourceSpan is required');
   let source:string;
   if(span.kind==='request'){
    const request=intent.requests.find(r=>r.id===span.requestId);if(!request)throw Error('Unknown scientist request');source=request.text;
   }else if(span.kind==='public-source'){
    if(!this.options.publicSources)throw Error('No public source root is configured');
    if(typeof span.path!=='string'||span.path.split('/').some(part=>part.startsWith('.')))throw Error('Hidden public reference paths are not accessible');
    source=await readFile(await safePath(this.options.publicSources,span.path),'utf8');
    if(Buffer.byteLength(source)>2_000_000||sha(source)!==span.sha256)throw Error('Public source checksum/size does not match the proposed authority');
   }else throw Error('Only scientist requests and configured public sources may supply requirement authority');
   if(source.slice(span.start,span.end)!==span.quote)throw Error('sourceSpan quote does not match the exact authority');
   const checkerIds=proposed.checkerIds??[];if(!Array.isArray(checkerIds)||checkerIds.some(id=>typeof id!=='string'||!id.trim())||new Set(checkerIds).size!==checkerIds.length)throw Error('checkerIds must be unique nonempty strings');
   const clause:WorkflowRequirement={id:proposed.id,description:proposed.description,sourceSpan:structuredClone(span),required:proposed.required!==false,checkerIds:[...checkerIds],admission:'SPAN_VERIFIED',scope:'Source quotation verified; semantic entailment and coverage require independently admitted executable checks.'};
   const previous=intent.requirements.find(r=>r.id===clause.id);
   if(previous){
    const oldCore={...previous,checkerIds:[]},newCore={...clause,checkerIds:[]};
    if(JSON.stringify(oldCore)!==JSON.stringify(newCore)||previous.checkerIds.some(id=>!checkerIds.includes(id)))throw Error('Recorded clauses are immutable; checker bindings may only be added');
    previous.checkerIds=checkerIds;
   }else intent.requirements.push(clause);
  }
  if(input.assumptions!==undefined){if(!Array.isArray(input.assumptions)||input.assumptions.some(a=>typeof a!=='string'||!a.trim()||a.length>10_000))throw Error('assumptions must be nonempty strings');for(const a of input.assumptions)if(!intent.assumptions.includes(a))intent.assumptions.push(a);}
  return this.save(intent);
 }
}
