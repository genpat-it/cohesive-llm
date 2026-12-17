// Opt-in development settings. Absence preserves the historical SDK policy.
export interface PiInferenceProfile {
 id:string;
 reasoningCapability?:boolean;
 thinkingBudgets?:{low?:number;medium?:number};
 summaryOutputTokens?:number;
 summaryStyle?:'concise';
}

export function inferenceProfile(value:unknown):PiInferenceProfile|undefined{
 if(value===undefined)return;
 if(!value||typeof value!=='object'||Array.isArray(value))throw new Error('Pi inference profile must be an object');
 const input=value as Record<string,unknown>,allowed=new Set(['id','reasoningCapability','thinkingBudgets','summaryOutputTokens','summaryStyle']);
 if(Object.keys(input).some(key=>!allowed.has(key)))throw new Error('Unknown Pi inference profile field');
 if(typeof input.id!=='string'||!/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(input.id))throw new Error('Pi inference profile requires a short stable id');
 const result:PiInferenceProfile={id:input.id};
 if(input.reasoningCapability!==undefined){if(typeof input.reasoningCapability!=='boolean')throw new Error('reasoningCapability must be boolean');result.reasoningCapability=input.reasoningCapability;}
 const positive=(number:unknown,label:string)=>{if(typeof number!=='number'||!Number.isSafeInteger(number)||number<1)throw new Error(label+' must be a positive integer');return number;};
 if(input.thinkingBudgets!==undefined){
  if(!input.thinkingBudgets||typeof input.thinkingBudgets!=='object'||Array.isArray(input.thinkingBudgets))throw new Error('thinkingBudgets must contain low and/or medium');
  const budgets=input.thinkingBudgets as Record<string,unknown>;if(Object.keys(budgets).some(key=>key!=='low'&&key!=='medium'))throw new Error('Only low and medium thinking budgets are supported');
  result.thinkingBudgets={};for(const level of ['low','medium'] as const)if(budgets[level]!==undefined)result.thinkingBudgets[level]=positive(budgets[level],level+' thinking budget');
 }
 if(input.summaryOutputTokens!==undefined)result.summaryOutputTokens=positive(input.summaryOutputTokens,'Summary output allowance');
 if(input.summaryStyle!==undefined){if(input.summaryStyle!=='concise')throw new Error('Unknown summary style');result.summaryStyle='concise';}
 return result;
}

export function conciseSummaryInstruction(){
 return 'Write a concise continuation checkpoint, targeting 250-350 words. Preserve the original scientist requirements and requested edits, exact required output names and parameter interfaces, sample/pair/group relationships, relevant source paths, completed checks with their execution modes, unresolved native errors and failed hypotheses, and the next concrete action. Distinguish observations from assumptions. Keep identifiers and scientific constraints exact. Do not reproduce full source files, raw logs, old tool transcripts, or a narrative of every step. Refer to retained project files for detail. Finish naturally within the available output space.';
}

// Apply after provider conversion: recovery can change effort without changing
// the initially registered model. Off and summarisation cannot inherit a budget.
export function applyThinkingBudget(payload:any,profile:PiInferenceProfile,effort:'off'|'low'|'medium'|'xhigh'){
 delete payload.thinking_token_budget;
 const requested=effort==='low'||effort==='medium'?profile.thinkingBudgets?.[effort]:undefined;
 if(requested===undefined)return;
 const output=payload.max_tokens??payload.max_completion_tokens;
 if(!Number.isSafeInteger(output)||output<=1024)throw new Error('A thinking budget requires more than 1024 response tokens for answer/tool output; serialized allowance was '+String(output));
 payload.thinking_token_budget=Math.min(requested,output-1024);
}

export function reportedCacheRead(usage:any):number|undefined{
 for(const value of [usage?.prompt_tokens_details?.cached_tokens,usage?.prompt_cache_hit_tokens,usage?.cached_tokens]){
  if(typeof value==='number'&&Number.isFinite(value)&&value>=0)return value;
 }
 return;
}
