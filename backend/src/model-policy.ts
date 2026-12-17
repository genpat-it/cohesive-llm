export type ResponseProblem='reasoning_overflow'|'output_limit'|'empty_final';
export function responseProblem(message:any):ResponseProblem|undefined{
 const content=message.content??[],text=content.filter((c:any)=>c.type==='text').map((c:any)=>c.text).join('').trim();
 if(content.some((c:any)=>c.type==='toolCall'))return;
 if(message.stopReason==='stop'&&!text)return'empty_final';
 if(message.stopReason!=='length')return;
 const thinking=content.some((c:any)=>c.type==='thinking'&&c.thinking?.trim());
 const usage=message.usage;
 if(thinking&&(!text||(text.length<200&&usage?.reasoning>=0.9*usage?.output)))return'reasoning_overflow';
 return'output_limit';
}
