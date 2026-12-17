import {readWorkflowTable} from './workflow-table.ts';

export interface EvidenceSelector {pointer?:string;text?:boolean;fields?:string[];match?:{field:string;equals:string|number|boolean|null}}
const own=(value:any,key:string)=>value!==null&&typeof value==='object'&&Object.hasOwn(value,key);
function selected(value:any,pointer:string){
 if(pointer==='')return{found:true,value};
 if(!pointer.startsWith('/')||pointer.length>2048||pointer.split('/').length>33||/~(?![01])/u.test(pointer))throw Error('Use a JSON pointer with at most 32 path segments');
 for(const raw of pointer.slice(1).split('/')){const key=raw.replaceAll('~1','/').replaceAll('~0','~');if(!own(value,key))return{found:false,value:undefined};value=value[key];}
 return{found:true,value};
}
function decode(source:string):{format:string;value:any}|undefined{
 const text=source.trim();if(!text)return{format:'empty',value:[]};
 try{return{format:'json',value:JSON.parse(text)};}catch{}
 const lines=text.split(/\r?\n/).filter(line=>line.trim());
 if(lines.length>1)try{return{format:'jsonl',value:lines.map(line=>JSON.parse(line))};}catch{}
 const header=lines[0]??'',delimiter=header.includes('\t')?'\t':header.includes(',')?',':undefined;
 if(delimiter)try{return{format:delimiter==='\t'?'tsv':'csv',value:readWorkflowTable(source,delimiter)};}catch{}
 return;
}

/** Select observed values only. This reader never turns successful extraction
 * or an empty result into a verification PASS. Pagination counts selected rows. */
export function selectEvidence(source:string,selector:EvidenceSelector,offset=0,maxChars=6000,identity:{id?:string;sha256?:string}={}){
 if(!selector||typeof selector!=='object'||Array.isArray(selector))throw Error('Invalid evidence selector');
 if(!Number.isSafeInteger(offset)||offset<0||!Number.isSafeInteger(maxChars)||maxChars<512||maxChars>12000)throw Error('Selected evidence pages require maxChars between 512 and 12000');
 if(selector.pointer!==undefined&&typeof selector.pointer!=='string')throw Error('Invalid JSON pointer');
 if(selector.fields!==undefined&&(!Array.isArray(selector.fields)||!selector.fields.length||selector.fields.length>32||selector.fields.some(field=>typeof field!=='string'||!field.length||field.length>200)||new Set(selector.fields).size!==selector.fields.length))throw Error('Select at most 32 unique named fields');
 if(selector.text!==undefined&&(typeof selector.text!=='boolean'||selector.text&&(typeof selector.pointer!=='string'||selector.fields||selector.match)))throw Error('Text paging requires a JSON pointer without row filters');
 const match=selector.match;
 if(match!==undefined&&(!match||typeof match!=='object'||Array.isArray(match)))throw Error('A selector match requires an object with a field and scalar equals value');
 if(match&&(!match.field||typeof match.field!=='string'||match.field.length>2048||!Object.hasOwn(match,'equals')||match.equals!==null&&!['string','number','boolean'].includes(typeof match.equals)||typeof match.equals==='number'&&!Number.isFinite(match.equals)))throw Error('A selector match requires a field and a finite scalar equals value');
 const base:any={...identity,status:'UNSUPPORTED',format:'unknown',items:[],offset,nextOffset:null,totalMatches:0,omitted:0,scope:'Observed evidence; not verification.'};
 if(Object.keys(selector).some(key=>!['pointer','text','fields','match'].includes(key)))return{...base,detail:'Unsupported selector field; use pointer, fields and exact scalar match, or ordinary raw pagination.'};
 const fit=(result:any)=>{if(JSON.stringify(result).length<=maxChars)return result;
  return{...identity,status:'BLOCKED',format:result.format??'unknown',schema:{valueKind:result.schema?.valueKind??'unknown',omittedFields:result.schema?.fields?.length??0},items:[],offset,nextOffset:null,totalMatches:result.totalMatches??0,omitted:result.totalMatches??0,detail:'Selected values or schema exceed this allowance; narrow fields/pointer or retrieve raw pages.',scope:'No verification inferred.'};};
 const decoded=decode(source);if(!decoded)return{...base,detail:'The retained text is not supported JSON, JSONL, CSV or TSV. Read it with ordinary character pagination.'};
 base.format=decoded.format;let value=decoded.value;
 if(selector.pointer!==undefined){const result=selected(value,selector.pointer);if(!result.found){
  const keys=value&&typeof value==='object'?Object.keys(value).slice(0,8):[];
  return fit({...base,status:'EMPTY',detail:'Pointer absent in this view. Select a listed root or use part=record for the provenance envelope; no value inferred.',availablePointers:keys.map(key=>'/'+key.replaceAll('~','~0').replaceAll('/','~1'))});
 }value=result.value;}
 if(selector.text){
  if(typeof value!=='string')return fit({...base,status:'BLOCKED',detail:'The selected pointer does not contain text.'});
  if(offset>0&&offset<value.length&&/[\uD800-\uDBFF]/.test(value[offset-1])&&/[\uDC00-\uDFFF]/.test(value[offset]))throw Error('Text offset splits a Unicode surrogate pair. Use the returned nextOffset.');
  const page={...base,status:value.length?'OBSERVED':'EMPTY',offsetUnit:'characters',totalCharacters:value.length,offset,nextOffset:null as number|null,text:''};
  if(Buffer.byteLength(JSON.stringify(page))>maxChars)return fit({...base,status:'BLOCKED',detail:'Increase the allowance for this text selector.'});
  let low=0,high=Math.min(maxChars,Math.max(0,value.length-offset));
  const set=(length:number)=>{page.text=value.slice(offset,offset+length);page.nextOffset=offset+length<value.length?offset+length:null;};
  while(low<high){
   const mid=Math.ceil((low+high)/2);set(mid);
   if(Buffer.byteLength(JSON.stringify(page))<=maxChars)low=mid;else high=mid-1;
  }
  if(offset+low<value.length&&low&&/[\uD800-\uDBFF]/.test(value[offset+low-1]))low--;
  if(low===0&&offset<value.length)return fit({...base,status:'BLOCKED',detail:'Increase the allowance for this text page.'});
  set(low);return page;
 }
 if(typeof value==='string'&&(selector.fields||selector.match)){const nested=decode(value);if(nested){base.format=decoded.format+'->'+nested.format;value=nested.value;}}
 let rows:any[]=Array.isArray(value)?value:[value];
 if(match){
  if(rows.some(row=>!row||typeof row!=='object'))return{...base,detail:'A field match requires observed object rows.'};
  rows=rows.filter(row=>{const result=match.field.startsWith('/')?selected(row,match.field):{found:own(row,match.field),value:row[match.field]};return result.found&&Object.is(result.value,match.equals);});
 }
 if(selector.fields){
  if(rows.some(row=>!row||typeof row!=='object'||selector.fields!.some(field=>!own(row,field))))return{...base,detail:'A selected field is unavailable in one or more observed rows; no values were inferred.'};
  rows=rows.map(row=>Object.fromEntries(selector.fields!.map(field=>[field,row[field]])));
 }
 const fields=rows[0]&&typeof rows[0]==='object'&&!Array.isArray(rows[0])?Object.keys(rows[0]):[];
 const schema:any={container:'rows',valueKind:rows.length?rows[0]===null?'null':Array.isArray(rows[0])?'array':typeof rows[0]:'unknown',fields:fields.slice(0,32),omittedFields:Math.max(0,fields.length-32)};
 if(maxChars<=1024){delete schema.fields;delete schema.omittedFields;}
 const result:any={...base,schema,status:rows.length?'OBSERVED':'EMPTY',totalMatches:rows.length,omitted:rows.length,detail:rows.length?'Full evidence remains available by ID.':'No observed rows match the selector.'};
 for(let index=offset;index<rows.length;index++){
  result.items.push(rows[index]);result.nextOffset=index+1<rows.length?index+1:null;result.omitted=rows.length-result.items.length;
  if(JSON.stringify(result).length>maxChars){result.items.pop();result.nextOffset=result.items.length?index:null;result.omitted=rows.length-result.items.length;break;}
 }
 if(rows.length&&offset>=rows.length)result.detail='The selected-row offset is at or beyond the available rows.';
 if(rows.length&&offset<rows.length&&!result.items.length){result.status='BLOCKED';result.detail='A selected row exceeds this page allowance. Narrow pointer/fields or use raw character pagination.';}
 while(JSON.stringify(result).length>maxChars&&result.items.length){result.items.pop();result.nextOffset=result.items.length?offset+result.items.length:null;result.omitted=rows.length-result.items.length;}
 if(rows.length&&offset<rows.length&&!result.items.length){result.status='BLOCKED';result.detail='Selected row exceeds allowance; narrow pointer/fields or read raw character pages.';}
 return fit(result);
}
