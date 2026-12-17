import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {safePath} from './files.ts';
import type {WorkflowRequest} from './workflow-intent.ts';
import {detachedWorkflowPorts,exactWorkflowEmits} from './workflow-port-requests.ts';

export type Shape={kind:'union';variants:Shape[]}|{kind:'dictionary';item:Shape}|{kind:'tuple';items:Shape[]}|{kind:'list';item:Shape}|{kind:'map';fields:Record<string,Shape>}|{kind:'path'|'file'|'scalar'|'string'|'number'|'boolean'|'null'|'unknown';label?:string};
const comparableShape=(shape:Shape|undefined)=>JSON.stringify(shape,(key,value)=>{
 if(value&&typeof value==='object'&&['string','scalar'].includes(value.kind)&&
    /^(?:String\s+)?dataset\s+(?:ID|identifier|key)$/i.test(value.label??''))return {kind:'scalar',label:'dataset ID'};
 return key==='label'&&typeof value==='string'&&/^(?:RISCD|execution ID)$/i.test(value)?'execution ID':value;
});
type RequestAuthority={requestId:string;sha256:string;start:number;end:number;quote:string};
export interface OutputStructureContract {output:string;matchLabelOnly?:boolean;shape:Shape;authority:RequestAuthority;nameAuthority?:RequestAuthority;replaces?:{output:string;authority:RequestAuthority};conflict?:string;requiredName?:boolean;presenceOnly?:boolean;minRecords?:number;exactRecords?:number;emptyAllowed?:boolean;actualArtifactDelivery?:boolean;fileSuffix?:string;siblingFiles?:string;deliveryTally?:boolean;collection?:{size:number;stride?:number;incomplete:'keep'|'drop'|'unspecified';scope:string}}
interface BindingExcerpt {name:string;line:number;expression:string}
export interface OutputStructureCheck {output:string;observedOutput?:string;bindingScope?:string;workflow?:string;status:'PASS'|'FAIL'|'BLOCKED';contract:OutputStructureContract;rows:number;issues:Array<{row?:number;path:string;expected:string;observed:string;detail:string;wrappedRows?:number}>;omittedIssues:number;unknownFields:string[];omittedUnknownFields?:number;datasetIdentity?:{field:string;examples:Array<{observed:string;dataset:string}>;scope:string};source?:{path:string;sha256:string;emitLine?:number;bindingLine?:number;expression:string;upstreamBindings?:BindingExcerpt[]}}
export interface OutputStructureAdmission {supportedOutputs:string[];namedOutputs:string[];unboundDescriptions:Array<{requestId:string;start:number;end:number;quote:string;reason:string}>;scope:string}
export const datasetRole=(shape:Shape)=>'label'in shape&&typeof shape.label==='string'&&/\bdataset\s+(?:ID|identifier|key)\b/i.test(shape.label)&&!/\bexecution\b/i.test(shape.label);
/** An explicit scalar-ID batch distinguishes the delivered key from the full
 * source execution receipt, even when both represent the same dataset. */
export function scalarDatasetBatchContract(contracts:readonly OutputStructureContract[],request?:WorkflowRequest){
 if(!request)return;
 const exact=/\bEmit\s+([A-Za-z_]\w*)\s+as\s+List\[dataset (?:ID|key|identifier)\]\.\s+The list contains only the scalar dataset\s+(?:ID|key|identifier)\b/i.exec(request.text);
 if(!exact&&!/\bList\[dataset (?:ID|key|identifier)\]\s+value containing only the scalar dataset\s+(?:ID|key|identifier)\b/i.test(request.text))return;
 const matches=contracts.filter(contract=>!contract.conflict&&contract.authority.sha256===request.sha256&&
  (!exact||contract.output===exact[1])&&contract.shape.kind==='list'&&datasetRole(contract.shape.item));
 return matches.length===1?matches[0]:undefined;
}

export function executionIdInDatasetBatch(rows:unknown[]|undefined){
 if(rows?.length!==1||!Array.isArray(rows[0]))return;
 return rows[0].find((item:unknown):item is string=>typeof item==='string'&&/^\d{6}-\d+-[^-]+-.+$/.test(item));
}
export interface OutputStructureReport {status:'PASS'|'FAIL'|'BLOCKED'|'NOT_APPLICABLE';checks:OutputStructureCheck[];evidenceUse:'fresh'|'reused'|'last_observed';detail:string;scope:string;admission?:OutputStructureAdmission;unverifiedRelations?:string[]}
const hash=(value:string)=>createHash('sha256').update(value).digest('hex');
const escape=(value:string)=>value.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
const startsQuote=(text:string,i:number)=>text[i]==='"'||text[i]==="'"&&!(/\w/.test(text[i-1]??'')&&/\w/.test(text[i+1]??''));

export function bufferOptions(argumentsText:string){
 const assignments=[...argumentsText.matchAll(/(?:^|,)\s*(size|skip|remainder)\s*:\s*(\w+)\s*(?=,|$)/g)];
 if(assignments.length!==3||argumentsText.split(',').length!==3||new Set(assignments.map(item=>item[1])).size!==3)return;
 const options=Object.fromEntries(assignments.map(item=>[item[1],item[2]]));
 if(!/^\d+$/.test(options.size)||!/^\d+$/.test(options.skip)||!/^(?:true|false)$/.test(options.remainder))return;
 const size=Number(options.size),skip=Number(options.skip);
 if(size<1||size>10000||skip>10000)return;
 return {size,skip,remainder:options.remainder==='true'};
}

/** Review authority comes from one positive, explicit operator invocation. */
export function publicBufferOptions(text:string){
 const sites=[...text.matchAll(/\buse buffer\s*\(([^()\n]+)\)/gi)];
 if(sites.length!==1||/\b(?:do not|never|optionally)\s*$/i.test(text.slice(Math.max(0,sites[0].index-25),sites[0].index)))return;
 return bufferOptions(sites[0][1]);
}

export function publicCollateOptions(text:string){
 const sites=[...text.matchAll(/\b(?:use|with) collate\s*\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(true|false)\s*\)/gi)];
 if(sites.length!==1)return;
 const precedingClause=text.slice(0,sites[0].index).split(/[.!?;\n]/).at(-1)??'';
 if(/\b(?:do not|never|optionally|rather than|instead of)\b/i.test(precedingClause))return;
 const [,sizeText,stepText,remainder]=sites[0];
 const size=Number(sizeText),step=Number(stepText);
 if(size<1||size>10000||step<1||step>10000)return;
 return {size,step,remainder:remainder.toLowerCase()==='true'};
}

/** Complete, stride-one FASTQ windows, separate from other collate uses. */
export function publicFastqWindowSize(text:string){
 const natural=/\bthen use collate for overlapping triplets with step 1 and no incomplete trailing windows\b/i.exec(text);
 const parse=/\bparse\b[^.!?\n]{0,100}\bFASTQ (?:read )?(?:maps|records)\b/i.exec(text);
 const sort=/\bsort by (?:full )?readHeader\s*(?:[,.;!]|$)/i.exec(text);
 const explicit=publicCollateOptions(text);
 if(!parse||negativeDirective(text,parse.index)||!sort||negativeDirective(text,sort.index))return;
 if(natural&&/\b(?:do not|never|optionally|rather than|instead of)\b/i.test(text.slice(0,natural.index).split(/[.!?;\n]/).at(-1)??''))return;
 if(explicit&&(explicit.step!==1||explicit.remainder||natural&&explicit.size!==3))return;
 return explicit?.size??(natural?3:undefined);
}

export function explicitDatasetBranch(request:WorkflowRequest|undefined){
 if(!request)return;
 const route=/\buse\s+branch\s+to\s+keep\s+(DS\d+)\s+in\s+([A-Za-z_]\w*)\s+and\s+the\s+other\s+dataset\s+in\s+([A-Za-z_]\w*)\s*\./i.exec(request.text);
 if(!route||route[2]===route[3])return;
 const projected=/\bproject\s+([A-Za-z_]\w*)\s+to\s+(\[dataset\s+(?:ID|key|identifier)\s*,\s*[^\[\]\n]+\])/i.exec(request.text);
 const retained=/\bretain\s+([A-Za-z_]\w*)\s+as\s+the\s+original\s+[^.!?;\n]*\btuple\b/i.exec(request.text);
 if(projected?.[1]!==route[2]||retained?.[1]!==route[3]||!/\bemit\s+both\s+outputs\b/i.test(request.text))return;
 const authority=(match:RegExpExecArray)=>({requestId:request.id,sha256:request.sha256,start:match.index,end:match.index+match[0].length,quote:match[0]});
 return {key:route[1],accepted:route[2],rejected:route[3],projection:shape(projected[2]),
  authority:authority(route),projectionAuthority:authority(projected),retainedAuthority:authority(retained)};
}

export function splitOutputFields(value:string){
 const parts:string[]=[];let start=0,depth=0,quote='';
 for(let i=0;i<value.length;i++){const c=value[i];if(quote){if(c==='\\'){i++;continue;}if(c===quote)quote='';continue;}if(startsQuote(value,i)){quote=c;continue;}if('[{<('.includes(c))depth++;if(']}>)'.includes(c))depth--;if(c===','&&depth===0){parts.push(value.slice(start,i).trim());start=i+1;}}
 parts.push(value.slice(start).trim());return parts;
}
function shape(value:string,depth=0,trackingIds:ReadonlySet<string>=new Set()):Shape{
 value=value.trim().replace(/^`|`$/g,'');if(depth>8||!value)return{kind:'unknown',label:value};
 const nested=(part:string)=>shape(part,depth+1,trackingIds);
 // A prose tuple describes the outer record even when its last field looks
 // like a complete scalar type. Keep ambiguous prose outside the hard check.
 const naturalTuple=/^(?:(?:an?|each|one)\s+)?tuples?(?=\s+(?:of|with|containing|per)\b|$)(.*)$/i.exec(value);
 if(naturalTuple){
  const fields=/^\s+of\s+([^,:()[\]{}]+?)\s+and\s+([^,:()[\]{}]+)$/i.exec(naturalTuple[1]);
  if(fields){
   const parts=fields.slice(1);
   if(parts.every(part=>!/\b(?:and|or|plus|with|containing|when|unless|except)\b/i.test(part))){
    const items=parts.map(nested);
    if(items.every(knownShape))return{kind:'tuple',items};
   }
  }
  return{kind:'unknown',label:value};
 }
 const choices:string[]=[];let choiceStart=0,choiceDepth=0;
 for(let i=0;i<value.length;i++){if('[{<('.includes(value[i]))choiceDepth++;if(']}>)'.includes(value[i]))choiceDepth--;if(!choiceDepth&&value.slice(i).startsWith(' or ')){choices.push(value.slice(choiceStart,i));choiceStart=i+4;i+=3;}}
 if(choices.length){choices.push(value.slice(choiceStart));return{kind:'union',variants:choices.map(part=>nested(part))};}
 const dictionary=/^Map\s*(?:<(.+)>|\[(.+)\])$/i.exec(value);
 if(dictionary){const fields=splitOutputFields(dictionary[1]??dictionary[2]);return fields.length===2&&/^String$/i.test(fields[0])?{kind:'dictionary',item:nested(fields[1])}:{kind:'unknown',label:value};}
 if(trackingIds.has(value))return{kind:'string',label:value};
 if(depth>0&&/^(?:'[^'\\]*'|"[^"\\]*")$/.test(value))return{kind:'string'};
 if(/^Scalar$/i.test(value))return{kind:'scalar'};
 if(value.startsWith('[')&&value.endsWith(']')){
  const fields=value.slice(1,-1).trim()?splitOutputFields(value.slice(1,-1)):[];
  if(fields.length===2&&/^(?:\.\.\.|…)$/.test(fields[1])){
   const item=nested(fields[0]);
   return depth===0||item.kind==='unknown'?{kind:'unknown',label:value}:{kind:'list',item};
  }
  if(fields.some(field=>/^(?:\.\.\.|…)$/.test(field)))return{kind:'unknown',label:value};
  if(fields.length&&fields.every(field=>/^['"]?[A-Za-z_]\w*['"]?\s*:/.test(field)))return nested('{'+fields.join(',')+'}');
  return{kind:'tuple',items:fields.map(nested)};
 }
 if(value.startsWith('{')&&value.endsWith('}')){const fields:Record<string,Shape>={};for(const field of splitOutputFields(value.slice(1,-1))){const pair=/^['"]?([A-Za-z_]\w*)['"]?(?:\s*:\s*(.+))?$/.exec(field);if(!pair||Object.hasOwn(fields,pair[1]))return{kind:'unknown',label:value};Object.defineProperty(fields,pair[1],{value:pair[2]?nested(pair[2]):{kind:'unknown',label:pair[1]},enumerable:true});}return{kind:'map',fields};}
 const naturalList=/^(?:a\s+)?list\s+of\s+(.+)$/i.exec(value);if(naturalList)return{kind:'list',item:nested(naturalList[1].replace(/\s+(?:entries|records|items)$/i,'').replace(/\bfiles$/i,'file').replace(/\bpaths$/i,'path').replace(/\bfilenames$/i,'filename').replace(/\bRISCDs$/i,'RISCD'))};
 const list=/^(?:List|Array|Collection)\s*(?:<(.+)>|\[(.+)\])$/i.exec(value);
 if(list)return{kind:'list',item:nested(list[1]??list[2])};
 // Recognize the explicit container before the item role. A "method-label
 // list" contains labels, and a "file-list list" contains file lists.
 const suffixList=/^(.+?)[\s-]+list$/i.exec(value);
 if(suffixList)return{kind:'list',item:nested(suffixList[1])};
 if(/^Paths?$/i.test(value))return value==='Path'||value.toLowerCase()==='path'?{kind:'path'}:{kind:'list',item:{kind:'path'}};
 if(/\bPath$/i.test(value))return{kind:'path',label:value};
 if(/^String\s+dataset\s+(?:ID|identifier|key)$/i.test(value))return{kind:'string',label:value};
 if(/^(?:String|text|sequence|sequence string|id string|destination string|filename string)$/i.test(value))return{kind:'string'};
 if(/^(?:Int|Integer|Long|Float|Double|Number|numeric|count|length|(?:delivery|file) count)$/i.test(value))return{kind:'number'};
 if(/^(?:Boolean|Bool)$/i.test(value))return{kind:'boolean'};
 if(/^null$/i.test(value))return{kind:'null'};
 if(/\b(?:nested|grouped)\b/i.test(value))return{kind:'unknown',label:value};
 if(/\b(?:files|file paths|filenames)(?:\s+sorted\s+by\s+filename)?\s*$/i.test(value)||/\b(?:Path|file|file-name)\s+list\s*$/i.test(value))return{kind:'list',item:{kind:/\bPath\s+list/i.test(value)?'path':'file'}};
 if(/\b(?:file|file path|filename)\s*$/i.test(value))return{kind:'file',label:value};
 if(/\b(?:ID|identifier|key|RISCD|label)\b/i.test(value)||/^(?:sample|dataset|group|batch|cohort|subject|DS|stage|method name)$/i.test(value))return{kind:'scalar',label:value};
 return{kind:'unknown',label:value};
}

/** Outer descriptions, not inner brackets independently reinterpreted as outputs. */
export function descriptions(text:string){
 const found:Array<{start:number;end:number;text:string}>=[];
 for(let start=0;start<text.length;start++){
  if(!'[{'.includes(text[start]))continue;const stack:string[]=[];let quote='',end=-1;
  for(let i=start;i<Math.min(text.length,start+2400);i++){const c=text[i];if(quote){if(c==='\\'){i++;continue;}if(c===quote)quote='';continue;}if(startsQuote(text,i)){quote=c;continue;}if('[{'.includes(c))stack.push(c);else if(']}'.includes(c)){if(stack.pop()!==(c===']'?'[':'{'))break;if(!stack.length){end=i+1;break;}}}
  if(end<0)continue;found.push({start,end,text:text.slice(start,end)});start=end-1;
 }
 return found;
}
const outputStop=/^(?:both|all|each|the|a|an|for|one|exactly|overlapping|non|every|complete|only|these|those|actual|this|that|them|it|individually|separately)$/i;
function namedOutputs(text:string){
 const found:Array<{output:string;start:number;end:number;phrase:string;streamAlias:boolean}>=[];
 for(const m of text.matchAll(/\bemit\s+(?:(this|that)\s+(?:stream|channel)\s+as\s+|(?:the\s+)?)([A-Za-z_]\w*)/gi)){
  const tail=text.slice(m.index!+m[0].length),streamAlias=!!m[1];
  if(outputStop.test(m[2]))continue;
  if(streamAlias&&!/^\s*(?:[.!?;]|$)/.test(tail))continue;
  const alias=/^\s+as\s+([A-Za-z_]\w*)\s+(?=from\b)/i.exec(tail);
  const output=alias?.[1]??m[2];
  if(/^\s+(?:batches?|windows?)\s+of\b/i.test(tail))continue;
  // Natural descriptions ("emit windows of ...") are not interface names.
  if(!streamAlias&&/^(?:windows?|batches?|records?|tuples?|maps?|lists?)$/i.test(output)&&!/^\s+from\b/i.test(tail))continue;
  const phrase=m[0]+(alias?.[0]??'');
  found.push({output,start:m.index!,end:m.index!+phrase.length,phrase,streamAlias});
 }
 return found;
}
function explicitNamedOutputs(text:string){
 const qualified=text.matchAll(/\b(?:emit|export|return)\s+(?:(?:the\s+)?(?:named\s+output|output\s+named|channel\s+named)\s+)?[`'"]?([A-Za-z_]\w*)[`'"]?\s+(?:from\b|with\s+(?:at\s+least\s+\d+|exactly\s+(?:one|\d+))\s+records?\b)/gi);
 const standalone=text.matchAll(/\b(?:emit|export|return)\s+(?:the\s+)?(?:named\s+output|output\s+named|channel\s+named)\s+[`'"]?([A-Za-z_]\w*)[`'"]?(?=\s*[.!?;\n]|$)/gi);
 return [...qualified,...standalone].sort((a,b)=>a.index!-b.index!)
  .filter(match=>!outputStop.test(match[1])&&!/^(?:not|no|rows?|records?|files?|windows?|batches?)$/i.test(match[1])&&!/\b(?:do not|never|no longer|rather than)\s*$/i.test(text.slice(Math.max(0,match.index!-22),match.index)));
}
function explicitOutputLists(text:string){
 return [...text.matchAll(/\bemit\s+(both\s+)?([A-Za-z_]\w*(?:(?:\s*,\s*|\s+and\s+)[A-Za-z_]\w*)+)\s+(from|as)\b/gi)]
  .flatMap(match=>{
   const outputs=match[2].split(/\s*,\s*|\s+and\s+/i);
   if(negativeDirective(text,match.index)||match[3].toLowerCase()==='as'&&(!match[1]||outputs.length!==2||outputs.some(output=>!output.includes('_'))))return [];
   return [{start:match.index,end:match.index+match[0].length,outputs}];
  })
  .filter(list=>list.outputs.every(output=>!outputStop.test(output)));
}
const sizeNumber=(word:string)=>/^\d+$/.test(word)?Number(word):({one:1,two:2,three:3,four:4,five:5,six:6,seven:7,eight:8,nine:9,ten:10} as Record<string,number>)[word.toLowerCase()];
/** Bind an explicitly delivered pair of projections only when both branches
 * share the same structure. Per-branch labels still belong to the full rows. */
function sharedProjectionContracts(request:WorkflowRequest):OutputStructureContract[]{
 const text=request.text,spans=descriptions(text),contracts:OutputStructureContract[]=[];
 const inline=[...text.matchAll(/\b(?:emit|export|return)\s+(?:both|the two)\s+(?:streams|channels)(?:\s+(?:in any order|without (?:imposing|requiring) (?:an )?order))?\s+as\s+[`'"]?([A-Za-z_]\w*)[`'"]?(?=\s+from\b|\s*[.!?]|\s*$)/gi)];
 const deliveries=[...inline.map(match=>({match,inline:true})),...explicitNamedOutputs(text).map(match=>({match,inline:false}))];
 for(const delivery of deliveries){
  const {match}=delivery,output=match[1],end=match.index!+match[0].length;
  if(deliveries.filter(candidate=>candidate.match[1]===output).length!==1)continue;
  const [left,right]=spans.filter(span=>span.end<=match.index!).slice(-2);
  if(!left||!right)continue;
  const projectionStart=text.slice(0,left.start).search(/\b(?:map|project|convert|reshape|represent)\b[^.!?;\n\[\]{}]{0,180}\b(?:to|into|as)\s*$/i);
  const link=text.slice(left.end,right.start),following=text.slice(right.end,match.index);
  const transport=delivery.inline
   ?/^\s*[.;]\s*(?:(?:then\s+)?use\s+(?:mix|concat|merge)\s+to\s+|then\s+)?$/i
   :/^\s*[,.;]\s*(?:then\s+)?(?:mix|concat|merge)\s+(?:both|the two|these two|those two)\s+(?:streams|channels)(?:\s+(?:in any order|without (?:imposing|requiring) (?:an )?order))?\.\s*$/i;
  if(projectionStart<0||/\b(?:do not|never|rather than)\s*$/i.test(text.slice(Math.max(0,projectionStart-24),projectionStart))||
     !/^\s+and\s+[^.!?;\n\[\]{}]{1,140}\b(?:to|into|as)\s*$/i.test(link)||
     !transport.test(following))continue;
  const projected=[left,right].map(span=>{
   const row=shape(span.text);
   if(row.kind!=='tuple')return row;
   return {...row,items:row.items.map(field=>field.kind==='unknown'&&/^(?:'[^'\\]*'|"[^"\\]*")$/.test(field.label??'')?
    {kind:'string' as const}:field)};
  });
  const [a,b]=projected;
  const same=(a.kind==='tuple'||a.kind==='map')&&JSON.stringify(a)===JSON.stringify(b);
  contracts.push({output,...(same?{shape:a}:{shape:{kind:'unknown' as const},presenceOnly:true}),
   authority:{requestId:request.id,sha256:request.sha256,start:projectionStart,end,quote:text.slice(projectionStart,end)}});
 }
 return contracts;
}
/** A mix retains the projected row boundary. Bind a sole explicitly
 * described per-file row to a subsequent named mix, with only file selection
 * allowed between the two clauses. */
export function projectedFileMix(request:WorkflowRequest):OutputStructureContract|undefined{
 const text=request.text,deliveries=[...text.matchAll(/\bmix\s+(?:the|both|these|those|the two)\s+(?:streams|channels)\s+into\s+([A-Za-z_]\w*)\b/gi)];
 if(deliveries.length!==1)return;
 const [delivery]=deliveries;
 const prior=descriptions(text).filter(span=>span.end<=delivery.index!);
 if(prior.length!==1)return;
 const [span]=prior,before=text.slice(Math.max(0,span.start-170),span.start);
 const projection=/\b(?:with|as|to|into)\s*$/i.exec(before);
 if(!projection||!/^\s+(?:records?|rows?)\s*\.\s*(?:select\s+files?\b(?:\.(?=\w)|[^.!?;\n]){0,200}\.\s*)?$/i.test(text.slice(span.end,delivery.index)))return;
 const row=shape(span.text);
 if(row.kind!=='tuple'||![2,3].includes(row.items.length)||!['file','path'].includes(row.items.at(-1)!.kind)||
     row.items[0].kind!=='scalar'||!/\b(?:dataset|sample)\s+(?:id|key|identifier)\b/i.test(row.items[0].label??''))return;
 const start=span.start-projection[0].length,end=delivery.index!+delivery[0].length;
 return {output:delivery[1],shape:row,authority:{requestId:request.id,sha256:request.sha256,start,end,quote:text.slice(start,end)}};
}

function siblingProjections(request:WorkflowRequest):OutputStructureContract[]{
 const text=request.text;
 const pair=/\b([A-Za-z_]\w*)\s+(?:contains|emits)\s+(?:the\s+)?scalar\s+(dataset|sample)\s+(?:ID|identifier)\s*,?\s+and\s+([A-Za-z_]\w*)\s+(?:contains|emits)\s+(?:the\s+)?(?:complete\s+)?(?:[A-Za-z-]+\s+)?file\s+list\b/i.exec(text);
 if(!pair||pair[1]===pair[3]||!/\b(?:two projections of every|one projection per)\b/i.test(text))return [];
 const delivery=explicitOutputLists(text).filter(list=>list.start>pair.index&&list.outputs.length===2&&list.outputs.includes(pair[1])&&list.outputs.includes(pair[3]));
 if(delivery.length!==1)return [];
 const start=pair.index,end=delivery[0].end,authority={requestId:request.id,sha256:request.sha256,start,end,quote:text.slice(start,end)};
 return [
  {output:pair[1],shape:{kind:'scalar',label:pair[2]+' ID'},authority,requiredName:true,siblingFiles:pair[3]},
  {output:pair[3],shape:{kind:'list',item:{kind:'file'}},authority,requiredName:true},
 ];
}

export function completeFileRole(text:string,allowNamedCompanion=false){
 if(/\buse only the files returned by the public component\b/i.test(text))return;
 if(/\b(?:exclude|excluding|omit|skip|ignore|without|do not (?:include|keep|retain|count))\b[^.!?;\n]{0,65}\bunpaired\b|\bkeep\s+unpaired(?:\s+(?:reads|files|outputs))?\s+out\s+of\b/i.test(text))return;
 const clauses=[...text.matchAll(/\b(?:includ(?:e|ing)|retain|keep|count)\s+(?:(?:any|every|all|an|the|actual|returned)\s+)?(unpaired)\s+(?:FASTQ\s+)?(?:files?|outputs?|reads?)\b(?:[^.!?;\n]{0,72}(?=[.!?;\n]|$))?/gi)]
  .filter(clause=>!/\b(?:do not|never|may|can|optionally|could)\s*$/i.test(text.slice(Math.max(0,clause.index-25),clause.index)));
 if(!clauses.length&&allowNamedCompanion){
  const narrow=[...text.matchAll(/\b(?:include|retain|keep)\s+(?:any|every|all)\s+([A-Za-z][A-Za-z0-9-]{1,23})\s+files?\b/gi)]
   .filter(clause=>!/^(?:actual|trimmed|original|processed|paired|raw|delivered|requested)$/i.test(clause[1])&&
    !new RegExp('\\b(?:exclud(?:e|ing)|omit|skip|ignore|without|do not (?:include|keep|retain|count))\\b[^.!?;\\n]{0,40}\\b'+escape(clause[1])+'\\b','i').test(text)&&
    !/\b(?:do not|never|may|can|optionally|could)\s*$/i.test(text.slice(Math.max(0,clause.index-25),clause.index)));
  if(narrow.length===1)return {role:narrow[0][1].toLowerCase(),start:narrow[0].index,end:narrow[0].index+narrow[0][0].length,quote:narrow[0][0]};
 }
 if(!clauses.length)return;
 if(clauses.length>1&&!clauses.every(clause=>
  /^(?:(?:includ(?:e|ing)|retain|keep|count)\s+returned\s+unpaired\s+(?:FASTQ\s+)?(?:files?|outputs?|reads?)|(?:includ(?:e|ing)|retain|keep|count)\s+(?:(?:any|every|all|the|actual)\s+)?unpaired\s+(?:FASTQ\s+)?(?:files?|outputs?|reads?)\s+(?:if the component returns them|(?:the task|the component|it) emits|only (?:if|when) they are (?:actually )?emitted))$/i.test(clause[0].trim())))return;
 const clause=clauses.at(-1)!;
 return {role:clause[1].toLowerCase(),start:clause.index,end:clause.index+clause[0].length,quote:clause[0]};
}

function inferredContracts(request:WorkflowRequest,existing:OutputStructureContract[]){
 const text=request.text,names=namedOutputs(text),spans=descriptions(text),result:OutputStructureContract[]=[],lists=explicitOutputLists(text);
 for(const name of names){
  if(lists.some(list=>list.start===name.start)||/^\s+as\b/i.test(text.slice(name.end)))continue;
  if(existing.some(c=>c.output===name.output&&c.authority.requestId===request.id)||result.some(c=>c.output===name.output)||names.filter(n=>n.output===name.output).length!==1)continue;
  // Follow only an explicit final projection. No input shape, component port,
  // or earlier tuple is silently promoted through an unanalysed operator.
  const prior=spans.filter(s=>s.end<=name.start),last=prior.at(-1);if(!last)continue;
  const before=text.slice(Math.max(0,last.start-220),last.start),between=text.slice(last.end,name.start);
  const explicitItem=/(?:^|[.!?;]\s+)each item must be\s*$/i.test(before)&&names.length===1&&
   /^\s*,\s+with labels\b[^.!?;]{1,140}\./i.test(between)&&!/\b(?:project|convert|reshape|intermediate)\b/i.test(between);
  if(!explicitItem&&!/\b(?:into|to|containing(?:\s+one)?|separate|one|receipts?|records?|emit|produce|return)\s*$/i.test(before)&&!/^\s*(?:records?|receipts?)\b/i.test(text.slice(last.end,last.end+25)))continue;
  let inferred=shape(last.text);let collection:OutputStructureContract['collection'];
  const finalProjection=/\b(?:map|project|convert|reshape|flatMap)\b[^.!?;\n]*\b(?:to|into)\s*$/i.exec(before);
  // “Emit that stream as X” refers only to the immediately preceding projection.
  if(name.streamAlias&&(!finalProjection||!/(?:^|[.!?;])\s*$/.test(before.slice(0,finalProjection.index))||!/^\s*[.!;]\s*$/.test(between)))continue;
  const listMaps=/\bemit\s+(?:exactly\s+)?one\s+list\s+of\s+(?:these|the)\s+maps\b/i.test(between);
  const window=/\b(?:windows?|batches?)\s+of\s+(\d+|one|two|three|four|five|six|seven|eight|nine|ten)\s+records?\b/i.exec(between);
  const buffer=/\bbuffer\b/i.test(between),collate=/\bcollate\s*\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(true|false)\s*\)/i.exec(between);
  const trailingMap=/\b(?:map|flatMap|groupTuple|transpose|flatten|join|cross|combine)\b/i.test(between);
  if(listMaps&&inferred.kind==='map')inferred={kind:'list',item:inferred};
  else if(window&&!trailingMap){const size=sizeNumber(window[1]);if(!size||size>10000)continue;inferred={kind:'list',item:inferred};collection={size,...(collate?{stride:Number(collate[2])}:{}),incomplete:collate?collate[3]==='true'?'keep':'drop':/\b(?:keep|keeping|retain)\b[^.!?;]*\b(?:incomplete|remainder|final)|\bremainder\s*:\s*true/i.test(between)?'keep':/\bincomplete\b[^.!?;]*\b(?:disabled|not exported|excluded)|\bremainder\s*:\s*false/i.test(between)?'drop':'unspecified',scope:'Public collection size only. Total input coverage, ownership and overlap are not certified without an independently observed input relation.'};}
  else if(trailingMap||buffer||collate)continue;
  else if(!finalProjection&&/\b(?:groupTuple|collect|gather|collate|buffer|transpose)\b/i.test(between))continue;
  if(names.filter(n=>n.start>=last.end&&n.start<=name.start).length!==1)continue;
  const authority=authorityAt(request,last.start-before.length,name.end);
  const binding=name.streamAlias?{requiredName:true,nameAuthority:authorityAt(request,name.start,name.end)}:{};
  result.push({output:name.output,shape:inferred,authority,...binding,...(collection?{collection}:{})});
 }
 return result;
}

/** An explicit edit can replace the record or a uniquely named map inside it
 * while retaining the output name. Ambiguous or unbound edit prose is ignored. */
function preserveNamedProjection(request:WorkflowRequest,contracts:Map<string,OutputStructureContract>){
 const text=request.text;
 if(!/\bchange\s+only\b[^.!?;]*(?:projection|shape|closure result)\b/i.test(text))return;
 const targets=[...contracts.values()].filter(contract=>{
  if(contract.authority.requestId===request.id)return false;
  const name='\\b'+escape(contract.output)+'\\s+';
  if(new RegExp(name+'(?:interface|output|emission)\\b','i').test(text))return true;
  // A retained name alone cannot identify which of several ports changed.
  if(contracts.size!==1||!/(?:^|[.!?;])\s*change\s+only\s+(?:the\s+)?(?:final\s+)?projection\s+to\s*[\[{]/i.test(text))return false;
  const keep=new RegExp('\\b(?:keep|retain|preserve)\\s+[^.!?;\\n]{0,140}?'+name+'name\\s+unchanged\\b','i').exec(text);
  return !!keep&&!negativeDirective(text,keep.index);
 });
 const spans=descriptions(text);
 if(targets.length!==1||spans.length!==1)return;
 const [prior]=targets,[span]=spans;
 if(!/\b(?:deliver(?:ing)?|emit|to|into|field|files)\s*:?\s*$/i.test(text.slice(Math.max(0,span.start-55),span.start)))return;
 const next=shape(span.text);
 let replacement:Shape|undefined;
 if(next.kind===prior.shape.kind&&['tuple','map','list'].includes(next.kind))replacement=next;
 else if(next.kind==='map'&&prior.shape.kind==='tuple'){
  const keys=Object.keys(next.fields).sort().join('\0');
  const matches=prior.shape.items.map((item,index)=>item.kind==='map'&&Object.keys(item.fields).sort().join('\0')===keys?index:-1).filter(index=>index!==-1);
  if(matches.length===1)replacement={kind:'tuple',items:prior.shape.items.map((item,index)=>index===matches[0]?next:item)};
 }
 if(replacement)contracts.set(prior.output,{...prior,shape:replacement,presenceOnly:false,conflict:undefined,authority:{requestId:request.id,sha256:request.sha256,start:0,end:text.length,quote:text}});
}

const authorityAt=(request:WorkflowRequest,start:number,end:number):RequestAuthority=>
 ({requestId:request.id,sha256:request.sha256,start,end,quote:request.text.slice(start,end)});
export function renamedPublicOutputs(text:string){
 return [...text.matchAll(/\brename\s+(?:only\s+)?(?:the\s+)?(?:(?:exported|workflow)\s+)?(?:(?:output|port|channel)\s+)?[\x60'"]?([A-Za-z_]\w*)[\x60'"]?(?:\s+(?:output|port|channel))?\s+to\s+[\x60'"]?([A-Za-z_]\w*)[\x60'"]?/gi)]
  .filter(match=>!negativeDirective(text,match.index));
}
function negativeDirective(text:string,start:number){
 return /\b(?:do not|never|would|could|should (?:we|I)|instead of|rather than)\s*$/i.test(text.slice(Math.max(0,start-28),start));
}
function knownShape(value:Shape):boolean {
 if(value.kind==='tuple')return value.items.every(knownShape);
 if(value.kind==='map')return Object.values(value.fields).every(knownShape);
 if(value.kind==='list'||value.kind==='dictionary')return knownShape(value.item);
 if(value.kind==='union')return value.variants.every(knownShape);
 return value.kind!=='unknown';
}

/** A record clause can describe the final output across sentence boundaries. */
function detachedOutputContract(request:WorkflowRequest):OutputStructureContract|undefined {
 const {text}=request;
 const outputs=[...text.matchAll(/\b(?:emit|export|return)\s+([`'"]?)([A-Za-z_]\w*)\1(?=\s+from\b|\s*[.!?;]|\s*$)/gi)]
  .filter(match=>(match[1]||match[2].includes('_'))&&!outputStop.test(match[2])&&!negativeDirective(text,match.index));
 if(outputs.length!==1||explicitOutputLists(text).length)return;
 const [delivery]=outputs,output=delivery[2];
 if(namedOutputs(text).some(named=>named.output!==output))return;
 const candidates=descriptions(text).flatMap(span=>{
  if(span.end>=delivery.index)return [];
  const prefix=text.slice(Math.max(0,span.start-320),span.start);
  const clause=/(?:^|[.!?;\n])\s*(?:each\s+(?:emitted\s+|output\s+)?(?:record|row|tuple)\s+(?:is|must be|should be)|(?:emitted|output)\s+(?:records|rows|tuples)\s+(?:are|must be|should be)|(?:create|produce|build)\s+(?:a|the)\s+(?:[\w-]+\s+)?(?:audit|inventory|manifest|report)\s+with\s+(?:records|rows|tuples))\s*$/i.exec(prefix);
  // "Each" refers to the deliveries only when the immediately preceding
  // sentence actually requests every delivery rather than describing its input.
  const referred=/(?:^|[.!?;\n])\s*(?:emit|export|return)\s+(?:every|each)\b[^.!?;\n]{1,210}\.\s*represent\s+each\s+as\s*$/i.exec(prefix);
  const authority=clause??referred;
  const bridge=text.slice(span.end,delivery.index);
  if(!authority||bridge.length>360||!/^\s*(?:,\s*(?:with\s+labels\s+|(?:with|where)\s+[A-Za-z_]\w*\s+(?:is|exactly)\s+)[^.!?;\n]{1,140})?\s*[.!?;]/.test(bridge)||
     /\b(?:map|project|convert|join|flatten|reshape|intermediate|instead of|rather than)\b|\b(?:wrap|group|collect|nest)\s+(?:the\s+)?(?:(?:complete|entire)\s+)?(?:rows|records|tuples)\b/i.test(bridge))return [];
  const parsed=shape(span.text);
  return parsed.kind==='tuple'&&knownShape(parsed)?[{parsed,start:span.start-prefix.length+authority.index,end:span.end}]:[];
 });
 if(candidates.length!==1)return;
 const [candidate]=candidates;
 return {output,shape:candidate.parsed,requiredName:true,
  authority:authorityAt(request,candidate.start,candidate.end),
  nameAuthority:authorityAt(request,delivery.index,delivery.index+delivery[0].length)};
}

function reviseKnownOutputs(request:WorkflowRequest,prior:Map<string,OutputStructureContract>,contracts:Map<string,OutputStructureContract>){
 const {text}=request,spans=descriptions(text);
 const identifiers=new Set([...text.matchAll(/\b(?:tracking|group|sample|specimen)\s+identifier\s+([A-Z][A-Z0-9_]+)\b/g)].map(match=>match[1]));
 for(const [output,previous] of prior){
  const current=contracts.get(output);
  if(!current)continue;
  const name='(?<!\\w)[\\x60\'"]?'+escape(output)+'[\\x60\'"]?(?!\\w)';
  const keep=new RegExp('\\b(?:keep|retain|preserve)\\s+(?:[^!?;\\n]{0,140}?\\s+)?(?:the\\s+)?(?:(?:output|channel|port)\\s+'+name+'|'+name+'\\s+(?:output|channel|port))\\s+unchanged\\b','i').exec(text);
  const direct=new RegExp('(?:\\b(?:output|channel|port)\\s+)?'+name+'\\s+(?:(?:output|channel|port|records?|tuples?)\\s+)?(?:should|must)\\s+(?:now\\s+)?(?:be|have\\s+(?:shape|structure))\\s*:?\\s*[\\x60]?','gi');
  const change=new RegExp('\\b(?:replace|change|reshape|regroup|restructure)\\s+(?:the\\s+)?(?:shape\\s+of\\s+)?(?:(?:output|channel|port)\\s+)?'+name+'\\s+(?:(?:output|channel|port|records?)\\s+)?(?:to|with|as|into|by)\\s*:?\\s*[\\x60]?','gi');
  const clauses=[...text.matchAll(direct),...text.matchAll(change)].filter(match=>!negativeDirective(text,match.index));
  const edits=clauses.flatMap(match=>{
   const end=match.index+match[0].length;
   const span=spans.find(span=>span.start===end);
   const type=/^(?:(?:List|Map|Collection)<[^.!?;\n]+>|(?:String|Number|Path|Scalar|Boolean)\b)/i.exec(text.slice(end));
   const replacement=span?.text??type?.[0];
   if(!replacement&&!/\b(?:shape|structure|regroup|restructure|reshape)\b/i.test(match[0]+text.slice(end,end+50)))return [];
   const limit=span?.end??(replacement?end+replacement.length:Math.min(text.length,end+100));
   const parsed=replacement?shape(replacement,0,identifiers):undefined;
   const alternatives=span&&/^\s*or\s+\x60?(?:\[|\{)/.test(text.slice(span.end));
   return [{parsed:alternatives?undefined:parsed,authority:authorityAt(request,match.index,limit)}];
  });
  const grouped=new RegExp('\\bchange\\s+only\\s+(?:(?:the\\s+)?(?:output|channel|port)\\s+)?'+name+
   '(?:\\s+for\\s+[^.!?;:\\n]{1,100})?\\s*:\\s*use\\s+`?buffer\\s*\\(([^()\\n]+)\\)`?\\s*,?\\s*then\\s+`?collect\\s*\\(\\s*flat\\s*:\\s*false\\s*\\)`?(?=\\s*[.!?;]|$)','gi');
  for(const clause of text.matchAll(grouped)){
   if(negativeDirective(text,clause.index))continue;
   const args=clause[1],options=bufferOptions(/\bskip\s*:/.test(args)?args:args+',skip:0');
   // Buffer wraps each prior row into a batch. Non-flattening collect wraps
   // the sequence of complete batches into the one newly requested delivery.
   const parsed:Shape|undefined=options&&knownShape(previous.shape)&&!previous.conflict?
    {kind:'list',item:{kind:'list',item:previous.shape}}:undefined;
   edits.push({parsed,authority:authorityAt(request,clause.index,clause.index+clause[0].length)});
  }
  const retainedName=keep&&!negativeDirective(text,keep.index)?authorityAt(request,keep.index,keep.index+keep[0].length):undefined;
  if(!edits.length){
   if(current.authority!==previous.authority&&current.authority.requestId===request.id&&!current.presenceOnly)
    current.replaces={output,authority:previous.authority};
   if(retainedName){current.requiredName=true;current.nameAuthority=retainedName;}
   continue;
  }
  const [{parsed,authority}]=edits;
  const conflict=!parsed||!knownShape(parsed)||edits.some(edit=>JSON.stringify(edit.parsed)!==JSON.stringify(parsed))||
   (current.authority.requestId===request.id&&!current.presenceOnly&&
    (current.authority.end<=authority.start||current.authority.start>=authority.end)&&JSON.stringify(current.shape)!==JSON.stringify(parsed));
  const {collection:_collection,deliveryTally:_tally,...retained}={...previous,...current};
  contracts.set(output,{...retained,shape:!conflict&&parsed?parsed:{kind:'unknown'},presenceOnly:false,requiredName:true,authority,
   nameAuthority:retainedName??authority,replaces:{output,authority:previous.authority},
   conflict:conflict?'The current request changes this output, but its replacement structure is ambiguous or unsupported. The previous shape is superseded.':undefined});
 }
}

function outputRemoval(request:WorkflowRequest,output:string){
 const name='[\\x60"\']?'+escape(output)+'[\\x60"\']?(?!\\w)';
 const removal=new RegExp('\\b(?:(?:stop emitting|no longer emit)\\s+(?:the\\s+)?(?:output\\s+)?'+name+
  '|(?:remove|drop)\\s+(?:the\\s+)?(?:(?:output|port|channel)\\s+'+name+'|'+name+'\\s+(?:output|port|channel)))(?=\\s*(?:[.!?;]|$))','i').exec(request.text);
 if(removal&&!negativeDirective(request.text,removal.index))return authorityAt(request,removal.index,removal.index+removal[0].length);
}

/** Project the ordered public request ledger into active output contracts. */
export function outputStructureContracts(requests:readonly WorkflowRequest[],bindDetachedOutputShapes=false):OutputStructureContract[]{
 const contracts=new Map<string,OutputStructureContract>();
 for(const request of requests){
  for(const output of contracts.keys())if(outputRemoval(request,output))contracts.delete(output);
  for(const match of renamedPublicOutputs(request.text)){
   const [,before,after]=match,previous=contracts.get(before);
   if(!previous||before===after||contracts.has(after))continue;
   contracts.delete(before);
   contracts.set(after,{...previous,output:after,requiredName:true,nameAuthority:authorityAt(request,match.index,match.index+match[0].length)});
   for(const [name,contract] of contracts)if(contract.siblingFiles===before)contracts.set(name,{...contract,siblingFiles:after});
  }
  const prior=new Map([...contracts].map(([name,value])=>[name,{...value}]));
  const requiredNames=new Set([...contracts.values()].filter(contract=>contract.requiredName).map(contract=>contract.output));
  const seen=new Set<string>();
  for(let start=0;start<request.text.length;start++){
   if(!'[{'.includes(request.text[start]))continue;const open=request.text[start],close=open==='['?']':'}';let depth=0,quote='',end=-1;
   for(let i=start;i<Math.min(request.text.length,start+2400);i++){const c=request.text[i];if(quote){if(c==='\\'){i++;continue;}if(c===quote)quote='';continue;}if(startsQuote(request.text,i)){quote=c;continue;}if(c===open)depth++;if(c===close&&--depth===0){end=i;break;}}
   if(end<0)continue;
   const before=request.text.slice(Math.max(0,start-240),start),after=request.text.slice(end+1,end+180);
   const suffix=/^\s+(?:records?\s+)?as\s+[`"']?([A-Za-z_]\w*)/i.exec(after);
   const emit=/\b(?:emit|export|return|output)\s+[`"']?([A-Za-z_]\w*)[`"']?\s+(?:records?\s+|tuples?\s+)?(?:only for\s+[`"']?[A-Za-z0-9][\w.-]*[`"']?\s*,?\s+)?(?:as|with(?:\s+(?:shape|structure))?)\s*:?\s*$/i.exec(before);
   const convert=/\b(?:convert|keep|retain|preserve|reshape|change)\s+(?:only\s+)?[`"']?([A-Za-z_]\w*)[`"']?\s+(?:records?|tuples?|items?)\s+(?:to|as|in)\s+[^.!?;\n\[\]{}]{0,120}$/i.exec(before);
   const retained=/\b(?:keep|retain|preserve)\s+[`"']?([A-Za-z_]\w*)[`"']?\s+as\s+the\s+unchanged(?:\s+(?:paired|original))?\s+(?:port|channel)\s*[,(:]\s*$/i.exec(before);
   const retainedPort=retained&&!negativeDirective(request.text,start-retained[0].length)?retained:undefined;
   const named=/\b(?:output\s+)?[`"']?([A-Za-z_]\w*)[`"']?\s+(?:records?|tuples?)\s+(?:must|should)\s+(?:be|have(?:\s+(?:shape|structure))?)\s*:?\s*$/i.exec(before);
   // "Emit one X row [...] per ..." describes the row, not an exact
   // row count. X might be a noun, so only check a port actually named X.
   const row=/^\s*(?:per|for each)\b/i.test(after)
     ? /\bemit\s+one\s+([A-Za-z_]\w*)\s+(?:row|record)\s*:?\s*$/i.exec(before):undefined;
   const projected=row&&!outputStop.test(row[1])&&/(?:^|[.!?;\n])\s*$/.test(before.slice(0,row.index))&&
     !negativeDirective(request.text,start-row[0].length)?row:undefined;
   const output=suffix?.[1]??emit?.[1]??projected?.[1]??convert?.[1]??retainedPort?.[1]??named?.[1];if(!output||/^(?:both|all|each|the|a|an|input|inputs)$/i.test(output)){start=end;continue;}
   if(suffix&&!/\b(?:emit|return|output)\b/i.test(before.split(/[.!?;\n]/).at(-1)??'')){start=end;continue;}
   const match=emit??projected??convert??retainedPort??named,namingWord=[...before.matchAll(/\b(?:emit|return|output)\b/gi)].at(-1),quoteStart=suffix?start-before.length+(namingWord?.index??0):start-(match?.[0].length??0),quoteEnd=suffix?end+1+suffix[0].length:end+1;
   const contract:OutputStructureContract={output,shape:shape(request.text.slice(start,end+1)),authority:{requestId:request.id,sha256:request.sha256,start:quoteStart,end:quoteEnd,quote:request.text.slice(quoteStart,quoteEnd)}};
   if(projected){
    if(contracts.get(output)?.requiredName)contract.requiredName=true;
    else contract.matchLabelOnly=true;
   }
   if(match===retainedPort&&retainedPort){
    if(!knownShape(contract.shape)){start=end;continue;}
    contract.requiredName=true;contract.nameAuthority=contract.authority;
    const old=prior.get(output);
    if(old?.conflict||old&&!old.presenceOnly&&comparableShape(old.shape)!==comparableShape(contract.shape))
     contract.conflict='The retained port shape conflicts with the earlier request; clarify the intended contract.';
   }
   if(seen.has(output)&&comparableShape(contracts.get(output)?.shape)!==comparableShape(contract.shape))contract.conflict='This request supplies conflicting structures for the same output; clarify the intended contract.';
   contracts.set(output,contract);seen.add(output);start=end;
  }
  for(const contract of sharedProjectionContracts(request)){
   if(!seen.has(contract.output))contracts.set(contract.output,contract);
  }
  const fileMix=projectedFileMix(request);
  if(fileMix&&!seen.has(fileMix.output))contracts.set(fileMix.output,fileMix);
  for(const contract of siblingProjections(request))if(!seen.has(contract.output))contracts.set(contract.output,contract);
  for(const contract of inferredContracts(request,[...contracts.values()]))contracts.set(contract.output,contract);
  // Explicit public type clauses also support primitive outputs and complete
  // List/Map wrappers. Interpret only a complete supported type expression.
  const typedSeen=new Map<string,Shape>();
  for(const match of request.text.matchAll(/\b(?:emit|export|return)\s+[`"']?([A-Za-z_]\w*)[`"']?\s+(?:records?\s+)?as\s+([^.!?;\n]+)(?=[.!?;\n]|$)/gi)){
   if(negativeDirective(request.text,match.index))continue;
   const type=match[2].split(/\s+and\s+[A-Za-z_]\w*\s+as\b/i,1)[0].trim()
    .replace(/\s+from\s+`?[A-Za-z_]\w*`?\s+taking\s+`?[A-Za-z_]\w*`?(?:\s*(?:,\s*(?:(?:and|then)\s+)?|\s+(?:and|then)\s+)`?[A-Za-z_]\w*`?)*$/i,'');
   if(/\s+from\b/i.test(type)||/[\[\]{}]/.test(type)&&!/^\[.*\]$|^\{.*\}$|^(?:Map|List|Array|Collection)\[.*\]$/i.test(type))continue;
   const parsed=/^individual\s+Paths?$/i.test(type)?{kind:'path' as const}:shape(type);if(parsed.kind==='unknown')continue;
   const prior=typedSeen.get(match[1]);typedSeen.set(match[1],parsed);
   const start=match.index!,end=start+match[0].length,existing=contracts.get(match[1]);
   contracts.set(match[1],{output:match[1],shape:parsed,authority:{requestId:request.id,sha256:request.sha256,start,end,quote:request.text.slice(start,end)},...(existing?.collection?{collection:existing.collection}:{}),...((prior&&comparableShape(prior)!==comparableShape(parsed))||existing?.conflict?{conflict:'This request supplies conflicting structures for the same output; clarify the intended contract.'}:{})});
  }

  for(const match of explicitNamedOutputs(request.text)){
   const output=match[1],existing=contracts.get(output),start=match.index!,end=start+match[0].length;
   const minimum=/\bat least\s+(\d+)\s+records?\b/i.exec(match[0]);
   const minRecords=minimum&&Number.isSafeInteger(Number(minimum[1]))?Number(minimum[1]):undefined;
   const exactCount=/\bexactly\s+(one|\d+)\s+records?\b/i.exec(match[0]);
   const count=exactCount?.[1].toLowerCase()==='one'?1:Number(exactCount?.[1]);
   const presence={output,shape:{kind:'unknown' as const},presenceOnly:true,authority:{requestId:request.id,sha256:request.sha256,start,end,quote:match[0]}};
   // Generic prose such as "emit results from a reusable workflow" names a
   // role. Reserve exact-name failures for a marked or code-style identifier.
   const exact=/\bnamed\b|[`'"]/.test(match[0])||output.includes('_');
   contracts.set(output,{...(existing??presence),...(exact?{requiredName:true}:{}),...(minRecords!==undefined?{minRecords}:{}),
    ...(Number.isSafeInteger(count)&&count>0?{exactRecords:count}:{})});
  }
  for(const sentence of request.text.matchAll(/[^.!?;\n]+/g)){
   const emitted=/^\s*emit\s+/i.exec(sentence[0]);
   if(!emitted||/\b(?:do not|never|may|optionally|if|unless|or)\b/i.test(sentence[0]))continue;
   for(const part of sentence[0].slice(emitted[0].length).matchAll(/(?:^|\band\s+)[`'"]?([A-Za-z_]\w*)[`'"]?\s+with\s+(?:the\s+)?actual\s+(?:trimmed|processed)\s+(?:records|files|deliveries)\s*$/gi)){
    const output=part[1],existing=contracts.get(output);
    if(outputStop.test(output))continue;
    const start=sentence.index+emitted[0].length+part.index,end=start+part[0].length;
    const authority=authorityAt(request,start,end);
    contracts.set(output,{...(existing??{output,shape:{kind:'unknown'},presenceOnly:true,authority}),actualArtifactDelivery:true});
   }
  }
  for(const list of explicitOutputLists(request.text))for(const output of list.outputs){
   const existing=contracts.get(output),presence={output,shape:{kind:'unknown' as const},presenceOnly:true,authority:{requestId:request.id,sha256:request.sha256,start:list.start,end:list.end,quote:request.text.slice(list.start,list.end)}};
   contracts.set(output,{...(existing??presence),requiredName:true});
  }
  for(const {emit:output,start,end,requestQuote} of [...detachedWorkflowPorts(request.text),...exactWorkflowEmits(request.text)]){
   const existing=contracts.get(output);
   const authority={requestId:request.id,sha256:request.sha256,start,end,quote:requestQuote};
   contracts.set(output,{...(existing??{output,shape:{kind:'unknown'},presenceOnly:true,authority}),requiredName:true,nameAuthority:authority});
  }
  const routes=explicitDatasetBranch(request);
  if(routes){
   if(!contracts.has(routes.accepted))contracts.set(routes.accepted,{output:routes.accepted,shape:routes.projection,authority:routes.projectionAuthority});
   if(!contracts.has(routes.rejected))contracts.set(routes.rejected,{output:routes.rejected,shape:{kind:'unknown'},presenceOnly:true,authority:routes.retainedAuthority});
  }
  preserveNamedProjection(request,contracts);
  for(const contract of contracts.values())if(contract.authority.requestId===request.id&&
   /\[\s*delivery count\s*,\s*file count\s*\]/i.test(contract.authority.quote))contract.deliveryTally=true;
  for(const match of request.text.matchAll(/\b([A-Za-z_]\w*)[`'"]?\s+must\s+(?:contain|emit|have)\s+at\s+least\s+(\d+)\s+records?\b/gi)){
   const contract=contracts.get(match[1]),minRecords=Number(match[2]);
   if(contract&&Number.isSafeInteger(minRecords))contract.minRecords=minRecords;
  }
  for(const match of request.text.matchAll(/\b([A-Za-z_]\w*)[`'"]?\s+(?:output\s+)?(?:may|can|is allowed to)\s+be empty\s*(?=[.!?]|$)/gi)){
   const contract=contracts.get(match[1]);
   if(contract&&!contract.minRecords)contract.emptyAllowed=true;
  }
  const suffix=[...request.text.matchAll(/\b(?:select|keep|retain)\s+(?:only\s+)?(?:actual\s+)?(?:trimmed\s+)?files\s+ending(?:\s+(?:in|with))?\s+[`'"]?([_.-][\w.-]{0,80})[`'"]?(?=[\s,;!?]|$)/gi)];
  const named=explicitNamedOutputs(request.text);
  if(suffix.length===1&&named.length===1){const contract=contracts.get(named[0][1]);if(contract)contract.fileSuffix=suffix[0][1].replace(/\.$/,'');}
  for(const output of requiredNames){const contract=contracts.get(output);if(contract)contract.requiredName=true;}
  if(bindDetachedOutputShapes&&request===requests[0]){
   const detached=detachedOutputContract(request);
   const existing=detached&&contracts.get(detached.output);
   if(detached&&(!existing||existing.presenceOnly))contracts.set(detached.output,{...existing,...detached,presenceOnly:false});
   else if(detached&&existing&&!existing.conflict&&JSON.stringify(detached.shape)===JSON.stringify(existing.shape)){
    existing.requiredName=true;existing.nameAuthority=detached.nameAuthority;
   }
  }
  reviseKnownOutputs(request,prior,contracts);
 }
 return[...contracts.values()];
}

/** An explicit removal of a prior named delivery remains independently
 * checkable even after the positive output contract is retired. */
export function removedPublicOutputs(requests:readonly WorkflowRequest[]){
 const request=requests.at(-1);
 if(!request||requests.length<2||!/(?:remove|drop|stop emitting|no longer emit)/i.test(request.text)||hash(request.text)!==request.sha256)return [];
 const before=outputStructureContracts(requests.slice(0,-1)),active=new Set(outputStructureContracts(requests).map(contract=>contract.output));
 return before.flatMap(({output,requiredName,conflict})=>{
  const authority=requiredName&&!conflict&&!active.has(output)?outputRemoval(request,output):undefined;
  return authority?[{output,authority}]:[];
 });
}

export function resolveOutputContracts(requests:readonly WorkflowRequest[],bindDetachedOutputShapes=false){
 const version=bindDetachedOutputShapes?3:2,contracts=outputStructureContracts(requests,bindDetachedOutputShapes);
 return {version,digest:hash(JSON.stringify([version,requests.map(request=>[request.id,request.sha256]),contracts])),contracts,
  admission:outputStructureAdmission(requests,contracts)};
}

/** Explicitly expose extraction omissions. Unbound descriptions are not an
 * executable contract or a claim that every bracket denotes a final output. */
export function outputStructureAdmission(requests:readonly WorkflowRequest[],contracts=outputStructureContracts(requests)):OutputStructureAdmission{
 const unboundDescriptions:OutputStructureAdmission['unboundDescriptions']=[];
 for(const request of requests)for(const span of descriptions(request.text)){
  if(contracts.some(c=>[c.authority,c.replaces?.authority].some(authority=>authority?.requestId===request.id&&authority.start<=span.start&&authority.end>=span.end)))continue;
  unboundDescriptions.push({requestId:request.id,start:span.start,end:span.end,quote:span.text,reason:'No unambiguous final-output binding and supported transformation was established; this may describe an input or intermediate record. It is not checked.'});
 }
 return{supportedOutputs:contracts.filter(c=>!c.presenceOnly).map(c=>c.output),namedOutputs:contracts.filter(c=>c.requiredName).map(c=>c.output),unboundDescriptions,scope:'Conservative public-request grammar, not complete scientific requirement extraction. Unbound structures, total record counts, ownership and source/output preservation need independent checks.'};
}

function valueKind(value:any):string{return Array.isArray(value)?'list['+value.length+']':value&&typeof value==='object'?typeof value.__path==='string'?'Path':'map':value===null?'null':typeof value;}
const riscdString=(shape:Shape)=>shape.kind==='scalar'&&/^(?:(?:original|raw|processed) )?RISCD$/i.test(shape.label??'');
function description(expected:Shape):string{return expected.kind==='union'?expected.variants.map(description).join(' or '):expected.kind==='dictionary'?'Map<String,'+description(expected.item)+'>':expected.kind==='tuple'?'tuple['+expected.items.length+']':expected.kind==='list'?'List<'+description(expected.item)+'>':expected.kind==='map'?'map with '+Object.keys(expected.fields).join(', '):expected.kind;}
function compare(value:any,expected:Shape,path:string,issues:OutputStructureCheck['issues'],unknowns:Set<string>,row:number){
 const fail=(detail:string)=>issues.push({row,path,expected:description(expected),observed:valueKind(value),detail});
 if(expected.kind==='unknown'){unknowns.add(path+': unspecified field '+(expected.label??''));return;}
 if(expected.kind==='union'){
  const trials=expected.variants.map(variant=>{const failures:OutputStructureCheck['issues']=[],missing=new Set<string>();compare(value,variant,path,failures,missing,row);return{variant,failures,missing};});
  const match=trials.filter(t=>!t.failures.length).sort((a,b)=>a.missing.size-b.missing.size)[0];
  if(match){for(const unknown of match.missing)unknowns.add(unknown);return;}
  fail('The value matches none of the explicitly allowed structural representations');return;
 }
 if(expected.kind==='dictionary'){
  if(!value||typeof value!=='object'||Array.isArray(value)||typeof value.__path==='string'){fail('This field must be a dictionary with the requested value structure');return;}
  const entries=Object.entries(value);if(!entries.length)unknowns.add(path+': no dictionary entries were observed');
  for(const [key,item]of entries)compare(item,expected.item,path+'['+JSON.stringify(key)+']',issues,unknowns,row);return;
 }
 if(expected.kind==='tuple'){if(!Array.isArray(value)||value.length!==expected.items.length){fail('The emitted record has the wrong tuple boundary or field count');return;}expected.items.forEach((field,i)=>compare(value[i],field,path+'['+i+']',issues,unknowns,row));return;}
 if(expected.kind==='list'){if(!Array.isArray(value)){fail('This field must be a collection with the requested nesting');return;}if(!value.length)unknowns.add(path+': no collection members were observed');value.forEach((item,i)=>compare(item,expected.item,path+'['+i+']',issues,unknowns,row));return;}
 if(expected.kind==='map'){if(!value||typeof value!=='object'||Array.isArray(value)||typeof value.__path==='string'){fail('This field must be a record/map');return;}for(const [name,field]of Object.entries(expected.fields)){if(!Object.hasOwn(value,name))issues.push({row,path:path+'.'+name,expected:description(field),observed:'missing',detail:'A requested map field is absent'});else compare(value[name],field,path+'.'+name,issues,unknowns,row);}return;}
 if(riscdString(expected)){
  if(typeof value!=='string'||!value.trim())issues.push({row,path,expected:'RISCD string',observed:valueKind(value),detail:'A RISCD field must carry its execution identifier as a nonempty string'});
  return;
 }
 const isPath=value&&typeof value==='object'&&!Array.isArray(value)&&typeof value.__path==='string';
 const valid=expected.kind==='path'?isPath:expected.kind==='file'?isPath||typeof value==='string'&&value.length>0:expected.kind==='scalar'?['string','number','boolean'].includes(typeof value):expected.kind==='number'?typeof value==='number'&&Number.isFinite(value):expected.kind==='null'?value===null:typeof value===expected.kind;
 if(!valid)fail('A field has a different type or an extra/missing collection layer');
}

/** Prove a dropped file at a directly traced filter, independently of any
 * later record parsing. An empty emission alone cannot establish this. */
function lostFileAtFilter(contract:OutputStructureContract,workflowName:string,observation:any){
 if(!contract.fileSuffix||!Array.isArray(observation.intermediates))return;
 const workflows=observation.interfaces?.filter((item:any)=>item.name===workflowName&&!item.hasError);
 if(workflows?.length!==1)return;
 const [workflow]=workflows;
 const emit=workflow.sections?.find((section:any)=>section.type==='emit_section')?.entries?.find((item:any)=>item.name===contract.output);
 const binding=(name:string)=>{const matches=workflow.bindings?.filter((b:any)=>b.name===name);return matches?.length===1?matches[0]:undefined;};
 const trace=(item:any)=>{
  const matches=observation.intermediates.filter((record:any)=>record.location?.binding===item.name&&record.location?.source_file===workflow.sourcePath&&record.location?.source_sha256===workflow.sourceSha256&&record.location?.source_location===`L${item.startLine}-L${item.endLine}`&&record.location?.workflow===(workflow.exportedName??workflow.name)&&record.scope==='channel'&&record.truncated===false&&record.count===record.values?.length);
  return matches.length===1?matches[0].values:undefined;
 };
 const visited=new Set<string>();
 for(let item=binding(emit?.value??emit?.name);item&&!visited.has(item.name);){
  visited.add(item.name);
  const upstream=binding(/^\s*([A-Za-z_]\w*)\s*(?=\.|$)/.exec(item.value??'')?.[1]??'');
  if(!upstream||upstream.endLine>=item.startLine)break;
  const filter=/^\s*([A-Za-z_]\w*)\s*\.\s*filter\s*\{\s*(?:([A-Za-z_]\w*)\s*->\s*)?([A-Za-z_]\w*)\s*\.\s*toString\s*\(\s*\)\s*\.\s*endsWith\s*\(\s*(['"])([\w.-]+)\4\s*\)\s*\}\s*;?\s*$/.exec(item.value??'');
  if(filter&&(filter[2]??'it')===filter[3]&&filter[5]===contract.fileSuffix&&trace(item)?.length===0){
   const before=trace(upstream);
   const lost=before?.find((row:any)=>Array.isArray(row)&&row.length>1&&row.every(file=>typeof file?.__path==='string')&&row.some(file=>file.__path.endsWith(contract.fileSuffix!)));
   if(lost){
    const name=lost.find((file:any)=>file.__path.endsWith(contract.fileSuffix!)).__path.split('/').at(-1);
    return{path:'$',expected:'Select individual files ending '+contract.fileSuffix,observed:'0 files selected',detail:`${workflow.sourcePath}:${item.startLine} filtered whole file lists. ${upstream.name} contained a matching file (${name}) and ${item.name} emitted none. Select the matching file within each list before applying downstream checks.`};
   }
  }
  item=upstream;
 }
}

export function checkOutputStructures(contracts:OutputStructureContract[],observation:any,evidenceUse:OutputStructureReport['evidenceUse']='fresh',admission?:OutputStructureAdmission):OutputStructureReport{
 const names=new Set(contracts.map(c=>c.output)),all=observation?.observations??[],missing=contracts.filter(c=>!all.some((o:any)=>o.output===c.output)),unreserved=all.filter((o:any)=>!names.has(o.output));
 const checks:OutputStructureCheck[]=contracts.map(contract=>{
  const check:OutputStructureCheck={output:contract.output,status:'BLOCKED',contract,rows:0,issues:[],omittedIssues:0,unknownFields:[]};
  if(contract.conflict&&!contract.requiredName){check.unknownFields.push(contract.conflict);return check;}
  if(observation?.status!=='OBSERVED'||observation?.execution?.status!=='PASS'){check.unknownFields.push(observation?.detail??'No successful named-output observation is available');return check;}
  let outputs=(observation.observations??[]).filter((o:any)=>o.output===contract.output);
  if(contract.matchLabelOnly&&!contract.requiredName&&!outputs.length){
   check.unknownFields.push('No output matches this row label. The structure cannot be attributed to a different delivery.');return check;
  }
  if(!contract.requiredName&&!outputs.length&&missing.length===1&&unreserved.length===1){outputs=unreserved;check.observedOutput=outputs[0].output;check.bindingScope='Sole unreserved observed output bound to the sole missing structural role; requested interface name differs. This is a shape-only alias, not scientific equivalence or strict interface conformance.';}
  else if(!contract.requiredName&&!outputs.length&&unreserved.length){check.unknownFields.push('Missing named output has several possible alias/role bindings; no structural owner is inferred');return check;}
  if(!outputs.length){check.status='FAIL';check.issues.push({path:'$',expected:'named output '+contract.output,observed:all.length?'observed names: '+[...new Set<string>(all.map((o:any)=>o.output))].slice(0,8).join(', '):'missing',detail:'The requested output is not emitted by an observed workflow'});return check;}
  if(outputs.length!==1){check.unknownFields.push('Several workflows emit this name; its owner is ambiguous');return check;}
  const output=outputs[0];check.workflow=output.workflow;check.rows=output.values?.length??0;
  if(contract.conflict){check.unknownFields.push(contract.conflict);return check;}
  const lost=lostFileAtFilter(contract,output.workflow,observation);
  if(lost){check.status='FAIL';check.issues.push(lost);return check;}
  if(Array.isArray(output.values)&&contract.exactRecords!==undefined&&check.rows!==contract.exactRecords){
   if(output.truncated===true||observation.observationCoverage?.complete!==true||(output.count!==undefined&&output.count!==check.rows)){
    check.unknownFields.push('The capture is incomplete, so the exact record count is unverified');return check;
   }
   check.status='FAIL';check.issues.push({path:'$',expected:'exactly '+contract.exactRecords+' records',observed:check.rows+' records',detail:'The completed output does not have the explicitly requested record count'});return check;
  }
  if(Array.isArray(output.values)&&contract.minRecords!==undefined&&check.rows<contract.minRecords){
   if(output.truncated===true||observation.observationCoverage?.complete===false||output.count!==undefined&&output.count!==check.rows){
    check.unknownFields.push('The capture is incomplete, so the requested record minimum is unverified');return check;
   }
   check.status='FAIL';check.issues.push({path:'$',expected:'at least '+contract.minRecords+' records',observed:check.rows+' records',detail:'The output is below an explicitly requested record minimum'});return check;
  }
  if(contract.emptyAllowed&&Array.isArray(output.values)&&check.rows===0){check.status='PASS';check.bindingScope='The named output was observed and the public request permits it to be empty. No row structure was checked.';return check;}
  if(contract.presenceOnly&&Array.isArray(output.values)){check.status=check.rows?'PASS':'BLOCKED';check.bindingScope??='The output was observed. Record contents and expected multiplicity still require a separate check.';if(!check.rows)check.unknownFields.push('No records were observed; expected multiplicity is unverified');return check;}
  if(contract.shape.kind==='unknown'){check.unknownFields.push('This output structure cannot be parsed safely');return check;}
  if(!Array.isArray(output.values)||!output.values.length){check.unknownFields.push('No records were observed; output structure is unverified');return check;}
  const issues:OutputStructureCheck['issues']=[],unknowns=new Set<string>();output.values.forEach((value:any,row:number)=>{
   const issueStart=issues.length;
   compare(value,contract.shape,'$',issues,unknowns,row);
   const issue=issues[issueStart];
   if(issue&&contract.shape.kind==='tuple'&&Array.isArray(value)&&value.length>=2&&value.length<=12&&
      value.every(item=>{
       if(!Array.isArray(item))return false;
       const failures:OutputStructureCheck['issues']=[];
       compare(item,contract.shape,'$',failures,new Set(),row);
       return !failures.length;
      })){
    issue.wrappedRows=value.length;
    issue.detail=`One emitted value contains ${value.length} inner tuples that match the supported row shape.`;
   }
   const collection=contract.collection;if(collection&&Array.isArray(value)){const exact=collection.incomplete==='drop';if(value.length>collection.size||exact&&value.length!==collection.size)issues.push({row,path:'$',expected:exact?'collection['+collection.size+']':'nonempty collection with at most '+collection.size+' records',observed:valueKind(value),detail:'The public batch/window size or incomplete-batch policy is violated'});}
  });if(contract.collection?.incomplete==='keep'){const incomplete=output.values.filter((v:any)=>Array.isArray(v)&&v.length>0&&v.length<contract.collection!.size);if(incomplete.length>1)issues.push({path:'$',expected:'at most one incomplete remainder batch',observed:String(incomplete.length)+' incomplete collections',detail:'Several incomplete batches contradict a single retained final remainder; arrival order is checked separately'});}
  check.issues=issues.slice(0,8);check.omittedIssues=Math.max(0,issues.length-8);const unobserved=[...unknowns].sort((a,b)=>Number(/no (?:collection members|dictionary entries)/.test(b))-Number(/no (?:collection members|dictionary entries)/.test(a)));check.unknownFields=unobserved.slice(0,16);check.omittedUnknownFields=Math.max(0,unobserved.length-16);check.status=issues.length?'FAIL':unobserved.some(field=>/no (?:collection members|dictionary entries)/.test(field))?'BLOCKED':'PASS';return check;
 });
 const status=!checks.length?'NOT_APPLICABLE':checks.some(check=>check.status==='FAIL')?'FAIL':checks.some(check=>check.status==='BLOCKED')?'BLOCKED':'PASS';
 return{status,checks,evidenceUse,detail:status==='FAIL'?'Observed output structure contradicts an explicit public request':status==='BLOCKED'?'Requested output structure could not be verified':status==='PASS'?'Supported output structures match the observed records':'No supported explicit output structure was identified',scope:'Only public-request record/container structure and explicit bounded collection sizes are checked. Unspecified field types, file identity/contents, completeness of scientific intent and biological correctness are not certified. Natural file references may be Paths or path strings; explicitly typed Path fields require observed Paths. No flattening or value equivalence is applied.',...(admission?{admission}:{}),unverifiedRelations:[...(contracts.some(c=>c.collection)?['Total input/output multiplicity, collection overlap and owner preservation require independently observed inputs and relations; collection shape/size alone cannot certify them.']:[]),...(admission?.unboundDescriptions.length?['Some public structure descriptions have no supported final-output binding; consult admission omissions.']:[])]};
}

export async function locateStructureFailures(cwd:string,entry:string,observation:any,report:OutputStructureReport){
 for(const check of report.checks.filter(check=>check.status==='FAIL')){
  const workflows=observation?.interfaces?.filter((item:any)=>item.name===check.workflow);
  if(workflows?.length!==1)continue;
  const [workflow]=workflows;
  const path=workflow.sourcePath??entry;
  try{const source=await readFile(await safePath(cwd,path),'utf8'),sha256=hash(source);if(workflow.sourceSha256&&sha256!==workflow.sourceSha256)continue;
   const emit=workflow.sections?.find((section:any)=>section.type==='emit_section')?.entries?.find((item:any)=>item.name===(check.observedOutput??check.output));
   const bindingFor=(name:string)=>{
    const matches=workflow.bindings?.filter((item:any)=>item.name===name);
    return matches?.length===1&&matches[0].kind!=='take'?matches[0]:undefined;
   };
   const binding=bindingFor(emit?.value??emit?.name);
   const first=binding?.startLine??emit?.startLine,last=binding?.endLine??emit?.endLine;if(!first)continue;
   const lines=source.split('\n');
   const excerpt=(line:number,end:number)=>lines.slice(line-1,Math.min(end,line+6)).join('\n').slice(0,1000);
   const upstreamBindings:BindingExcerpt[]=[];
   let downstream=binding??emit;
   // Follow only leading receivers in preceding, unique bindings from the observed source.
   for(let depth=0;depth<2&&workflow.sourceSha256===sha256&&!workflow.hasError;depth++){
    const name=typeof downstream?.value==='string'?/^\s*([A-Za-z_]\w*)\s*(?=\.|\[|$)/.exec(downstream.value)?.[1]:undefined;
    if(!name)break;
    const upstream=bindingFor(name);
    if(!upstream?.startLine||upstream.startLine>=downstream.startLine)break;
    upstreamBindings.push({name,line:upstream.startLine,expression:excerpt(upstream.startLine,upstream.endLine??upstream.startLine)});
    downstream=upstream;
   }
   check.source={path,sha256,emitLine:emit?.startLine,bindingLine:binding?.startLine,expression:excerpt(first,last??first),...(upstreamBindings.length?{upstreamBindings}:{})};
  }catch{/* A missing source link never suppresses a concrete observed shape failure. */}
 }
}
