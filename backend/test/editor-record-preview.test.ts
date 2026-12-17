import test from 'node:test';
import assert from 'node:assert/strict';
import {editorRecordPreview} from '../src/workflow-editor-model.ts';
import {recordMatch} from '../../frontend/src/workflow-guide.ts';

test('a long record preserves its short leading label without claiming that the omitted data is searchable',()=>{
 const nested=Array(500).fill('large contents');
 const omitted='Record exceeds the preview limit.';
 const result=editorRecordPreview(['LAB-2',nested]);
 assert.deepEqual(result,['LAB-2',omitted]);
 assert.equal(recordMatch(result,'LAB-2'),'exact');
 assert.equal(recordMatch(result,omitted),undefined);
 assert.equal(editorRecordPreview(['../secret',nested]),omitted);
 assert.equal(editorRecordPreview(nested),omitted);
 assert.deepEqual(editorRecordPreview(['A',1]),['A',1]);
});
