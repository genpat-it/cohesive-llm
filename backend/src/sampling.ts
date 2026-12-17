// Qwen3.6 precise-coding/instruct recipes: https://huggingface.co/Qwen/Qwen3.6-35B-A3B
// Select the prompt template independently of the model alias sent to the server.
export function qwenTemplate(model:string, profile:'auto'|'openai'|'qwen4'){
 if(profile==='qwen4')return 'qwen4';
 return profile==='auto'&&/(?:^|[\/_-])qwen(?:[0-9._/-]|$)/i.test(model)?model:undefined;
}

export function qwenSampling(thinking:boolean,effort:'low'|'medium'|'xhigh'='low',model=''){
 if(/(?:^|[\/_-])qwen4(?:[._/-]|$)/i.test(model)){
  const reasoning=thinking?(effort==='medium'?'high':effort):'off';
  return{temperature:thinking?1:0.7,top_p:thinking?0.95:0.8,top_k:20,min_p:0,presence_penalty:thinking?0:1.5,repetition_penalty:1,
   reasoning_effort:thinking?reasoning:'none',chat_template_kwargs:{enable_thinking:thinking,preserve_thinking:true,reasoning_effort:reasoning}};
 }
 const qwen36=/qwen(?:3[._-]?6|36)(?:[._/-]|$)/i.test(model);
 return{temperature:thinking?(qwen36?0.6:1.0):0.7,top_p:thinking?0.95:0.8,top_k:20,min_p:0.0,presence_penalty:thinking?0.0:1.5,repetition_penalty:1.0,...(thinking&&!qwen36?{reasoning_effort:effort}:{}),chat_template_kwargs:{enable_thinking:thinking,preserve_thinking:true}};
}
