import test from 'node:test';
import assert from 'node:assert/strict';
import {referenceComparisonIssue,referenceNonvacuityIssue,referenceObservationIssue} from '../src/reference-readiness.ts';
import {ReferenceComparisonError} from '../src/reference-comparison.ts';

const request='Emit primary_deliveries, reserve_deliveries and unexpected_deliveries even when a path is empty; the supplied IDs are distinct.';
const assertions=[{kind:'observation_nonvacuous',expected:{labels:['primary_deliveries','reserve_deliveries','unexpected_deliveries'],allow_empty:false}}];
function observed(values:unknown[][]=[['A'],['B'],[]]){
 const outputs=assertions[0].expected.labels.map((output,index)=>({workflow:'REPORT',output,values:values[index]}));
 return {status:'OBSERVED',execution:{status:'PASS'},observations:outputs,observationCoverage:{complete:true,outputs:outputs.map(({workflow,output})=>({workflow,output,subscribed:true,captured:true}))}};
}

test('a documented empty route requires an unambiguous completed capture',()=>{
 const observation=observed();
 assert.equal(referenceNonvacuityIssue({request,assertions,observation}),undefined);
 assert.equal(referenceNonvacuityIssue({request:'Emit every output.',assertions,observation})?.code,'REFERENCE_REQUIRED_OUTPUT_EMPTY');
 assert.equal(referenceNonvacuityIssue({request:'Never '+request.toLowerCase(),assertions,observation})?.code,'REFERENCE_REQUIRED_OUTPUT_EMPTY');
 assert.equal(referenceNonvacuityIssue({request:'Emit primary_deliveries even when a path is empty.',assertions,observation})?.code,'REFERENCE_REQUIRED_OUTPUT_EMPTY');
 assert.equal(referenceNonvacuityIssue({request,assertions,observation:observed([[],[],[]])})?.code,'REFERENCE_REQUIRED_OUTPUT_EMPTY');
 observation.observationCoverage.outputs[2].captured=false;
 assert.equal(referenceNonvacuityIssue({request,assertions,observation})?.code,'REFERENCE_REQUIRED_OUTPUT_EMPTY');
 observation.observations.pop();
 assert.equal(referenceNonvacuityIssue({request,assertions,observation})?.code,'REFERENCE_REQUIRED_OUTPUT_UNOBSERVED');
});

test('reference failures preserve the native, observer and artifact phases',()=>{
 const native=referenceObservationIssue({status:'BLOCKED',execution:{status:'FAIL',findings:[{detail:'ERROR ~ missing required params (cmp,riscd)\nPath omitted'}]}});
 assert.equal(native?.phase,'native');
 assert.equal(native?.code,'REFERENCE_PARAMETERS_MISSING');
 const adapter={category:'unsupported',phase:'observation',code:'OBSERVATION_ADAPTER_UNSUPPORTED',owner:'observer-adapter',detail:'Unreachable emission'};
 assert.equal(referenceObservationIssue({status:'BLOCKED',blockingIssue:adapter}),adapter);
 const artifacts=referenceComparisonIssue(new ReferenceComparisonError('REFERENCE_DIRECTORY_UNSUPPORTED','unsupported','Unsupported symbolic link'));
 assert.equal(artifacts.phase,'artifacts');
 assert.equal(artifacts.code,'REFERENCE_DIRECTORY_UNSUPPORTED');
 assert.equal(artifacts.category,'unsupported');
});
