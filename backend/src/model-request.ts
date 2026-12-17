import {createHash} from 'node:crypto';

// Retain transport evidence without publishing prompts, tool arguments or thinking.
export function modelRequestMetadata(payload:any){
 const keys=['model','max_tokens','max_completion_tokens','temperature','top_p','top_k','min_p','presence_penalty','frequency_penalty','repetition_penalty','seed','stop','stop_token_ids','ignore_eos','thinking_token_budget','reasoning_effort','chat_template_kwargs'];
 const declared=new Set<string>(),unmatchedResults:string[]=[];
 const messages=(payload.messages??[]).map((message:any)=>{
  const calls=(message.tool_calls??[]).map((call:any)=>{declared.add(call.id);return{id:call.id,name:call.function?.name??call.custom?.name};});
  if(message.role==='tool'&&!declared.has(message.tool_call_id))unmatchedResults.push(message.tool_call_id);
  const reasoningFields=['reasoning','reasoning_content','reasoning_text'].filter(key=>typeof message[key]==='string');
  return{role:message.role,contentCharacters:typeof message.content==='string'?message.content.length:JSON.stringify(message.content??'').length,reasoning:reasoningFields.map(field=>({field,characters:message[field].length})),...(calls.length?{toolCalls:calls}:{}),...(message.tool_call_id?{toolCallId:message.tool_call_id}:{})};
 });
 return{parameters:Object.fromEntries(keys.filter(k=>payload[k]!==undefined).map(k=>[k,payload[k]])),messageCount:messages.length,toolCount:payload.tools?.length,messages,unmatchedToolResults:unmatchedResults,requestSha256:createHash('sha256').update(JSON.stringify(payload)).digest('hex')};
}
