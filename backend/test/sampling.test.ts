import test from 'node:test';
import assert from 'node:assert/strict';
import {qwenSampling,qwenTemplate} from '../src/sampling.ts';

test('Qwen3.6 coding recovery enables thinking with its coding sampler and no unsupported effort field',()=>{
 for(const model of ['qwen36-35b-a3b-awq','cyankiwi/Qwen3.6-35B-A3B-AWQ-4bit']){
  const recipe=qwenSampling(true,'medium',model);
  assert.equal(recipe.temperature,0.6);assert.equal(recipe.top_p,0.95);assert.equal(recipe.presence_penalty,0);
  assert.equal(recipe.reasoning_effort,undefined);assert.equal(recipe.chat_template_kwargs.enable_thinking,true);
 }
 const earlier=qwenSampling(true,'medium','Qwen/Qwen3.8-27B-FP8');
 assert.equal(earlier.temperature,1);assert.equal(earlier.reasoning_effort,'medium');
});

test('Qwen non-thinking mode uses the template switch and the instruct sampler',()=>{
 const recipe=qwenSampling(false,'medium','qwen36-35b-a3b-awq');
 assert.equal(recipe.temperature,0.7);assert.equal(recipe.top_p,0.8);assert.equal(recipe.presence_penalty,1.5);
 assert.equal(recipe.reasoning_effort,undefined);assert.equal(recipe.chat_template_kwargs.enable_thinking,false);
 assert.equal(recipe.chat_template_kwargs.preserve_thinking,true);
});

test('the request profile supports a generic model or an explicit Qwen4 alias',()=>{
 assert.equal(qwenTemplate('provider/custom-chat','auto'),undefined);
 assert.equal(qwenTemplate('Qwen/Qwen4-35B-A3B','openai'),undefined);
 assert.equal(qwenTemplate('custom-alias','qwen4'),'qwen4');
 const template=qwenTemplate('Qwen/Qwen4-35B-A3B','auto');
 assert.equal(qwenSampling(true,'medium',template).reasoning_effort,'high');
});
