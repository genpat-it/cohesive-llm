import {createHash} from 'node:crypto';

const sha256=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');

export function toolWireMetadata(body:string,active:{name:string}[],identity:Record<string,unknown>){
 const request=JSON.parse(body);
 const tools=(request.tools??[]).map((definition:{function?:{name:string};name?:string})=>({
  name:definition.function?.name??definition.name,
  sha256:sha256(definition),
 }));
 const activeNames=active.map(tool=>tool.name).sort();
 const wireNames=tools.map((tool:{name?:string})=>tool.name).filter(Boolean).sort();
 const messages:{role:string;tool_call_id?:string;tool_calls?:{id:string}[];content?:unknown}[]=request.messages??[];
 const paired=messages.filter(message=>message.role==='tool').map(message=>({
  id:message.tool_call_id,characters:typeof message.content==='string'?message.content.length:0,
  sha256:sha256(message.content??null),
 }));
 const assistantIds=new Set(messages.flatMap(message=>message.role==='assistant'?(message.tool_calls??[]).map(tool=>tool.id):[]));
 const texts=messages.flatMap(message=>typeof message.content==='string'?[message.content]:
  Array.isArray(message.content)?message.content.flatMap((block:{type?:string;text?:string})=>
   block.type==='text'&&typeof block.text==='string'?[block.text]:[]):[]);
 const frames=texts.filter(content=>content.includes('"automaticCheck"'));
 return {...identity,model:request.model,effort:request.reasoning_effort??null,activeNames,tools,
  namesMatch:JSON.stringify(activeNames)===JSON.stringify(wireNames),
  toolChoice:request.tool_choice??null,parallelToolCalls:request.parallel_tool_calls??null,
  pairedResults:paired,unmatchedResultIds:paired.filter(result=>!assistantIds.has(result.id!)).map(result=>result.id),
  automaticCheckFrames:frames.map(frame=>({sha256:sha256(frame),characters:frame.length,graphEnriched:frame.includes('"graphDiagnosis"')})),
  graphEnrichedMessageCount:texts.filter(content=>content.includes('"graphDiagnosis"')).length,
 };
}
