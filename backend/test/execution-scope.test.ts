import test from 'node:test';
import assert from 'node:assert/strict';
import {validationScope} from '../src/execution-scope.ts';

test('optional host-path failures retain their factual FAIL while functional goals cannot bypass them',()=>{
 const result={mode:'functional' as const,status:'FAIL' as const,stdout:'Command error:\n  .command.sh: line 2: /scripts/SampleReadsCheck.py: No such file or directory\n',stderr:'',findings:[]};
 const before=JSON.stringify(result),optional=validationScope(result,'stub'),required=validationScope(result,'functional');
 assert.equal(optional.optionalForThisGoal,true);assert.equal(optional.limitation?.path,'/scripts/SampleReadsCheck.py');assert.ok(optional.nextAction?.includes('inspect the requested outputs'));
 assert.equal(required.optionalForThisGoal,false);assert.equal(required.nextAction,undefined);assert.equal(JSON.stringify(result),before);
 assert.equal(validationScope({...result,stdout:'ERROR ~ No such variable: length'},'stub').limitation,undefined);
});
