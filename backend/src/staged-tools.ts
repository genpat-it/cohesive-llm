import {createHash} from 'node:crypto';
import {readText} from './files.ts';
import type {WorkflowIntent,WorkflowRequirementsInput} from './workflow-intent.ts';
import {boundedJsonText} from './bounded-json.ts';
import {verificationAnswer} from './verification-answer.ts';

/** Full source stays in immutable tool details; the model receives a bounded view. */
export function stagedView(value:any):any{
 if(Array.isArray(value))return value.map(stagedView);
 if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).filter(([key])=>key!=='fullEvidence').map(([key,item])=>[key,stagedView(item)]));
 return value;
}
export function stagedReply(value:any,maxChars=20000){
 return{content:[{type:'text' as const,text:boundedJsonText(stagedView(verificationAnswer(value)),maxChars)}],details:value};
}

/** Unique exact quotations avoid requiring models to calculate string offsets. */
export async function workflowRequirements(input:any,intent:WorkflowIntent,publicSources:string):Promise<WorkflowRequirementsInput>{
 if(!Array.isArray(input?.requirements))throw Error('Provide a requirements array');
 const requirements=[];
 for(const requirement of input.requirements){
  const span=requirement.sourceSpan;if(!span||typeof span.quote!=='string'||!span.quote.trim())throw Error('Each clause needs an exact public source quotation');
  let source:string,authority:any;
  if(span.kind==='request'){
   const request=intent.requests.find(r=>r.id===(span.requestId??intent.requests.at(-1)?.id));if(!request)throw Error('Unknown scientist request ID. Omit requestId to use the latest exact scientist request. This recording step is optional; the original request is already saved and ordinary coding can continue.');
   source=request.text;authority={kind:'request',requestId:request.id};
  }else if(span.kind==='public-source'){
   if(typeof span.path!=='string'||span.path.split('/').some((p:string)=>p.startsWith('.')))throw Error('Use a visible approved public source path');
   source=await readText(publicSources,span.path);const sha256=createHash('sha256').update(source).digest('hex');
   if(span.sha256&&span.sha256!==sha256)throw Error('Public source checksum changed');authority={kind:'public-source',path:span.path,sha256};
  }else throw Error('Use request or public-source authority');
  let start=span.start,end=span.end;
  if(start===undefined&&end===undefined){start=source.indexOf(span.quote);if(start<0||source.indexOf(span.quote,start+1)>=0)throw Error('Quote must occur exactly once, or supply exact start/end offsets. Optional recording was not saved; the original scientist request remains authoritative and coding can continue without this step');end=start+span.quote.length;}
  requirements.push({...requirement,sourceSpan:{...authority,start,end,quote:span.quote}});
 }
 return{requirements,...(input.assumptions?{assumptions:input.assumptions}:{})};
}
