import {strict as assert} from 'node:assert';
import test from 'node:test';
import {draftContext} from '../studio/draft-context.ts';

test('Project counts are local, previews are distinct, and project paths do not leak',()=>{
 const paths=['main.nf','steps/one.nf','steps/two.nf','notes.txt'];
 const missing=draftContext(paths,[{path:'main.nf'}],'Use existing steps in this project');
 assert.equal(missing.sourceFiles,3);
 assert.equal(missing.localPreviews,1);
 assert.equal('missing' in missing&&missing.missing,'steps');
 assert.doesNotMatch(JSON.stringify(missing),/one.nf|two.nf/);
 for(const text of ['Explain these steps','Do not use steps','Using steps from an external library','Create new steps','Use steps to format text'])
  assert.ok(!('missing' in draftContext(paths,[],text)),text);
 assert.ok(!('missing' in draftContext(paths,[{path:'steps/one.nf'}],'Reuse local steps')));
 assert.ok(!('missing' in draftContext(['main.nf'],[],'Use steps')));
 for(const text of ['Reuse project modules','Use modules from this project','Use existing modules for the report','Do not use steps, use modules.'])
  assert.equal('missing' in draftContext(['modules/report.nf'],[],text),true,text);
});
