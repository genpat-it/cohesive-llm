export const firstEntryTool='write_main_workflow';

const object=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value);
const namedKey=(key:string)=>/^[A-Za-z_]\w{0,47}$/.test(key);
const recordFields=(value:Record<string,unknown>)=>{
 const keys=Object.keys(value),shown=keys.filter(namedKey).slice(0,4);
 return '{'+shown.join(', ')+(keys.length>shown.length?(shown.length?', …':'…'):'')+'}';
};
const shape=(value:unknown)=>object(value)?'record '+recordFields(value):value===null?'null':Array.isArray(value)?'list':typeof value;

export function firstEntryParameterPreview(parameters:unknown,request=''){
 if(!object(parameters))return undefined;
 const requested=new Set(Array.from(request.matchAll(/\bparams\.([A-Za-z_]\w{0,47})\b/g),match=>match[1]));
 const entries=Object.entries(parameters).sort(([left],[right])=>Number(requested.has(right))-Number(requested.has(left))),lines:string[]=[];
 let characters=0;
 for(const [key,value] of entries.filter(([key])=>namedKey(key))){
  if(lines.length===8)break;
  const description=Array.isArray(value)?`list[${value.length}]${value.length?'; first item '+shape(value[0]):''}`:shape(value);
  const line=`params.${key}: ${description}`;
  if(characters+line.length+1>440)break;
  lines.push(line);characters+=line.length+1;
 }
 if(!lines.length)return undefined;
 return lines.join('\n')+(entries.length>lines.length?`\n${entries.length-lines.length} other supplied keys omitted.`:'');
}
