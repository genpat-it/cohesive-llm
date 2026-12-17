import {descriptions,outputStructureContracts,splitOutputFields,type OutputStructureContract} from './output-structure.ts';
import type {WorkflowRequest} from './workflow-intent.ts';

type Scalar=string|number|boolean;
export type PublicLiteral = {
 output:string;
 field:string|number;
 tupleSize?:number;
 authority:OutputStructureContract['authority'];
}&({expected:Scalar;parameter?:never;wiring:'field'|'combine'}|
 {expected?:never;parameter:string;wiring:'parameter'});

const label=/^[A-Za-z_]\w*$/;
const escape=(text:string)=>text.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
const unquote=(text:string)=>text.replace(/^[\x60'"]|[\x60'"]$/g,'');
const unambiguousPrefix=(text:string,start:number)=>! /\b(?:do not|never|rather than|may|optionally|either)\b[^.!?\n]{0,40}$/i.test(text.slice(Math.max(0,start-42),start));

function literal(token:string,allowBare=false):Scalar|undefined{
 if(token.length>96)return;
 if(/^(['"])[\w .:/-]+\1$/.test(token))return token.slice(1,-1);
 if(/^(?:true|false)$/.test(token))return token==='true';
 if(/^-?\d+(?:\.\d+)?$/.test(token)&&Number.isFinite(Number(token)))return Number(token);
 if(allowBare&&/^[A-Za-z_][\w.-]*$/.test(unquote(token)))return unquote(token);
}

/** Use only literal clauses whose port and field follow from the public text.
 * An output name or an illustrative value alone establishes no requirement. */
export function publicLiterals(requests:readonly WorkflowRequest[]):PublicLiteral[]{
 let previous:PublicLiteral[]=[];
 for(const request of requests){
  const {text}=request,candidates:PublicLiteral[]=[];
  const add=(output:string,field:string|number,expected:Scalar,start:number,end:number,wiring:'field'|'combine',tupleSize?:number)=>{
   if(label.test(output)&&unambiguousPrefix(text,start))candidates.push({output,field,expected,tupleSize,wiring,
    authority:{requestId:request.id,sha256:request.sha256,start,end,quote:text.slice(start,end)}});
  };
  for(const match of text.matchAll(/\boutput\s+[\x60'"]?([A-Za-z_]\w*)[\x60'"]?\s+field\s+[\x60'"]?([A-Za-z_]\w*)[\x60'"]?\s+must\s+be\s+(?:the\s+)?literal\s+(["'][\w .:/-]+["']|[\x60]?[\w-]+(?:\.[\w-]+)*[\x60]?)\s*(?=[.!?]|$)/gi)){
   const expected=literal(match[3],true);
   if(expected!==undefined)add(match[1],match[2],expected,match.index,match.index+match[0].length,'field');
  }
  for(const span of descriptions(text)){
   const before=text.slice(Math.max(0,span.start-150),span.start),after=text.slice(span.end,span.end+240);
   const named=/\b(?:emit|return|export)\s+(?:output\s+)?[\x60]?([A-Za-z_]\w*)[\x60]?\s+as\s*$/i.exec(before);
   const trailing=/^\s+(?:records?\s+)?as\s+[\x60]?([A-Za-z_]\w*)[\x60]?\s*(?=[.!?]|$)/i.exec(after);
   const verb=/\b(?:emit|return|export)\s*$/i.exec(before);
   if((named&&/^\s*(?=[.!?]|$)/.test(after))||(trailing&&verb)){
    const output=named?.[1]??trailing![1],start=span.start-(named??verb)![0].length,end=span.end+(trailing?.[0].length??0);
    const fields=splitOutputFields(span.text.slice(1,-1));
    const keyed=fields.every(value=>/^[A-Za-z_]\w*\s*:/.test(value));
    for(const [index,value] of fields.entries()){
     const key=keyed?/^([A-Za-z_]\w*)\s*:\s*(.+)$/.exec(value):null;
     if(!key&&(span.text.startsWith('{')||keyed))continue;
     const expected=literal(key?.[2]??value);
     if(expected!==undefined)add(output,key?.[1]??index,expected,start,end,'field',key?undefined:fields.length);
    }
   }
   if(!span.text.startsWith('[')||! /\b(?:map|project|convert)\b[^.!?\n]{0,110}\b(?:to|into)\s*$/i.test(before))continue;
   const appended=/^\s+and\s+combine\s+each(?:\s+(?:row|record|tuple))?\s+with\s+(?:the\s+)?(?:reusable\s+)?value-channel\s+label\s+([\x60'"]?[\w.-]+[\x60'"]?),\s+supplied\s+as\s+a\s+literal\s+by\s+the\s+entrypoint\.\s+Emit\s+[\x60]?([A-Za-z_]\w*)[\x60]?(?=\s+from\b|[.!?]|$)/i.exec(after);
   if(!appended)continue;
   const expected=literal(appended[1],true),fields=splitOutputFields(span.text.slice(1,-1));
   if(typeof expected==='string'&&fields.every(Boolean))add(appended[2],fields.length,expected,span.start,span.end+appended[0].length,'combine',fields.length+1);
  }
  for(const match of text.matchAll(/\b(?:Append|Use) the supplied scalar params\.([A-Za-z_]\w*) as (?:the final field|field ([1-9]\d*)) of every ([A-Za-z_]\w*) row\./gi)){
   const [quote,parameter,position,output]=match,start=match.index;
   if(!unambiguousPrefix(text,start))continue;
   const shapes=outputStructureContracts([request]).filter(contract=>contract.output===output&&!contract.conflict);
   if(shapes.length!==1||shapes[0].shape.kind!=='tuple')continue;
   const fields=shapes[0].shape.items;
   const field=position===undefined?fields.length-1:Number(position)-1;
   if(fields.length<2||!Number.isSafeInteger(field)||!['string','number','boolean'].includes(fields[field]?.kind))continue;
   candidates.push({output,field,tupleSize:fields.length,parameter,wiring:'parameter',
    authority:{requestId:request.id,sha256:request.sha256,start,end:start+quote.length,quote}});
  }
  // Carry older clauses only when the edit explicitly keeps that output
  // unchanged. A new explicit declaration takes precedence over preservation.
  candidates.push(...previous.filter(rule=>!candidates.some(item=>item.output===rule.output)&&
   new RegExp(`\\b(?:keep|preserve|retain)\\s+(?:the\\s+)?(?:output\\s+)?[\\x60]?${escape(rule.output)}[\\x60]?\\s+(?:output\\s+)?unchanged\\b`,'i').test(text)));
  const groups=new Map<string,PublicLiteral[]>();
  for(const rule of candidates){const key=JSON.stringify([rule.output,rule.field]);const group=groups.get(key)??[];group.push(rule);groups.set(key,group);}
  previous=[...groups.values()].flatMap(group=>group.every(rule=>rule.expected===group[0].expected&&
   rule.parameter===group[0].parameter&&rule.tupleSize===group[0].tupleSize)?[group[0]]:[]);
 }
 return previous;
}

export function checkPublicLiteral(requirement:PublicLiteral,rows:readonly unknown[]|undefined,parameters?:Record<string,unknown>){
 const {parameter}=requirement;
 const expected=parameter&&parameters&&Object.hasOwn(parameters,parameter)?parameters[parameter]:requirement.expected;
 if(!(typeof expected==='string'||typeof expected==='number'&&Number.isFinite(expected)||typeof expected==='boolean'))
  return {status:'BLOCKED' as const,detail:`The scalar params.${parameter} is unavailable in the qualified inputs for this observation.`};
 const display=(value:Scalar)=>typeof value==='string'&&value.length>160?value.slice(0,159)+'…':value;
 const shown=display(expected),valueLabel=parameter?`params.${parameter} = ${JSON.stringify(shown)}`:JSON.stringify(shown);
 if(!rows?.length)return {status:'BLOCKED' as const,detail:'No nonempty observation for the explicitly requested literal.'};
 let unknown=false;
 for(const [index,row] of rows.entries()){
  const {field,tupleSize}=requirement;
  if(typeof field==='number'&&requirement.wiring!=='field'&&Array.isArray(row)&&row.length!==tupleSize){
   const value=row[field];
   const observed=typeof value==='string'?display(value):typeof value==='number'||typeof value==='boolean'||value===null?value:
    {kind:value===undefined?'missing':Array.isArray(value)?'list':typeof value};
   return {status:'FAIL' as const,row:index,observed,...(parameter?{expected:shown}:{}),
    detail:`${requirement.output} row ${index+1} must contain ${tupleSize} fields with ${parameter?'':'literal '}${valueLabel} in tuple slot ${field+1}; emitted ${row.length} fields with ${JSON.stringify(observed)} in that slot.`};
  }
  if(typeof field==='number'&&(!Array.isArray(row)||row.length!==tupleSize)||
   typeof field==='string'&&(!row||typeof row!=='object'||Array.isArray(row)||!Object.hasOwn(row,field))){unknown=true;continue;}
  const actual=(row as Record<string|number,unknown>)[field];
  if(actual!==expected){
   const singleton=Array.isArray(actual)&&actual.length===1&&actual[0]===expected;
   const observed=typeof actual==='string'?display(actual):typeof actual==='number'||typeof actual==='boolean'||actual===null?actual:
    singleton?[shown]:{kind:Array.isArray(actual)?'list':typeof actual};
   return {status:'FAIL' as const,row:index,observed,...(parameter?{expected:shown}:{}),
    detail:`${requirement.output} row ${index+1} must use ${valueLabel} in ${typeof field==='number'?'tuple slot '+(field+1):'field '+field}, but emitted ${JSON.stringify(observed)}.`};
  }
 }
 return unknown?{status:'BLOCKED' as const,detail:'The requested literal field could not be located in every observed row.'}:
  {status:'PASS' as const,detail:`The observed ${requirement.output} rows carry ${parameter?'the audited value of params.'+parameter:'the explicitly requested literal'}.`};
}
