// Qwen3.6 precise-coding/instruct recipes: https://huggingface.co/Qwen/Qwen3.6-35B-A3B
// Retain the earlier recipe for old model IDs used by reproduction runs.
export function qwenSampling(thinking:boolean,effort:'low'|'medium'|'xhigh'='low',model=''){
 if(/^qwen4(?:[._/-]|$)/i.test(model)){
  const reasoning=thinking?(effort==='medium'?'high':effort):'off';
  return{temperature:thinking?1:0.7,top_p:thinking?0.95:0.8,top_k:20,min_p:0,presence_penalty:thinking?0:1.5,repetition_penalty:1,
   reasoning_effort:thinking?reasoning:'none',chat_template_kwargs:{enable_thinking:thinking,preserve_thinking:true,reasoning_effort:reasoning}};
 }
 const qwen36=/qwen(?:3[._-]?6|36)(?:[._/-]|$)/i.test(model);
 return{temperature:thinking?(qwen36?0.6:1.0):0.7,top_p:thinking?0.95:0.8,top_k:20,min_p:0.0,presence_penalty:thinking?0.0:1.5,repetition_penalty:1.0,...(thinking&&!qwen36?{reasoning_effort:effort}:{}),chat_template_kwargs:{enable_thinking:thinking,preserve_thinking:true}};
}
