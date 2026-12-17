import test from 'node:test';
import assert from 'node:assert/strict';
import {modelRequestMetadata} from '../src/model-request.ts';

test('wire metadata preserves reasoning/tool linkage and sampling evidence without content',()=>{
 const payload={seed:23,frequency_penalty:0.3,stop:['STOP'],chat_template_kwargs:{enable_thinking:true},messages:[{role:'developer',content:'private system text'},{role:'assistant',reasoning:'private reasoning text',content:null,tool_calls:[{id:'a',function:{name:'read',arguments:'private tool arguments'}}]},{role:'tool',tool_call_id:'a',content:'private result text'}]};
 const metadata=modelRequestMetadata(payload),encoded=JSON.stringify(metadata);
 assert.equal(metadata.parameters.seed,23);assert.deepEqual(metadata.parameters.stop,['STOP']);assert.deepEqual(metadata.unmatchedToolResults,[]);
 assert.deepEqual(metadata.messages[1].reasoning,[{field:'reasoning',characters:22}]);assert.equal(metadata.messages[2].toolCallId,'a');
 assert.ok(!encoded.includes('private'));assert.equal(metadata.requestSha256,modelRequestMetadata(payload).requestSha256);
 assert.notEqual(metadata.requestSha256,modelRequestMetadata({...payload,seed:24}).requestSha256);
 assert.deepEqual(modelRequestMetadata({messages:[{role:'tool',tool_call_id:'missing',content:'x'}]}).unmatchedToolResults,['missing']);
});
