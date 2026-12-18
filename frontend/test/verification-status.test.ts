import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import WorkflowVerification from '../src/WorkflowVerification.tsx';
import {verificationStatus,type StudioCheck} from '../src/verification-status.ts';

const executionOnly:StudioCheck={
 status:'PASS',complete:false,coverageStatus:'UNVERIFIED',scope:'On saved inputs',evidenceUse:'fresh',
 executionStatus:'PASS',execution:{id:'exec',version:'test',sourceHash:'abc',mode:'functional',
  status:'PASS',findings:[],stdout:'',stderr:'',elapsedMs:1},
 checks:[],coverage:{verified:[],unverified:[]},receiptIds:['run'],reused:false,limitations:[]
};
const checkRow:StudioCheck['checks'][number]={
 id:'check1',kind:'table',path:'counts.tsv',certified:true,scope:'table',status:'PASS',detail:'Expected rows found'
};
const partial:StudioCheck={...executionOnly,checks:[checkRow],
 coverage:{verified:['r1'],unverified:[{id:'r2',reason:'Missing observation'}]}};
const verified:StudioCheck={...partial,complete:true,coverageStatus:'PASS',
 coverage:{verified:['r1'],unverified:[]}};
const render=(check:StudioCheck)=>renderToStaticMarkup(createElement(WorkflowVerification,{
 check,requirements:null,progress:null,busy:false,goal:'functional',onGoal:()=>{},onVerify:()=>{},available:true
}));

test('execution alone is amber and keeps the separate native result',()=>{
 const html=render(executionOnly);
 assert.match(html,/class="verdict blocked">UNVERIFIED/);
 assert.match(html,/Execution passed · no output checks/);
 assert.match(html,/Output checks · 0 independent, 0 exploratory/);
 assert.match(html,/Nextflow functional · PASS/);
 assert.doesNotMatch(html,/class="verdict pass"/);
 assert.equal(executionOnly.status,'PASS');
});

test('failed exploratory check survives a successful execution',()=>{
 const html=render({...executionOnly,status:'FAIL',checks:[
  {id:'check1',kind:'table',path:'counts.tsv',certified:false,scope:'table',status:'FAIL',detail:'Missing row'}
 ]});
 assert.match(html,/class="verdict fail">FAIL/);
 assert.match(html,/Exploratory check failed/);
 assert.match(html,/Output checks · 0 independent, 1 exploratory/);
 assert.match(html,/Exploratory check · FAIL/);
 assert.match(html,/Nextflow functional · PASS/);
});

test('only current complete requirement coverage is green',()=>{
 assert.match(render(partial),/class="verdict blocked">PARTIAL/);
 assert.match(render(partial),/Unverified r2: Missing observation/);
 assert.match(render(verified),/class="verdict pass">VERIFIED/);
 for(const check of [{...verified,checks:[]},{...verified,checks:[{...checkRow,certified:false}]},{...verified,stale:true},{...verified,evidenceUse:'last_observed' as const},
  {...verified,coverage:executionOnly.coverage},{...verified,coverageStatus:'UNVERIFIED' as const}]){
  assert.equal(verificationStatus(check).tone,'blocked');
 }
 assert.equal(verificationStatus({...partial,status:'BLOCKED'}).label,'BLOCKED');
 assert.equal(verificationStatus({...partial,status:'FAIL',stale:true}).label,'STALE');
});

test('a recorded run with uncertain dependencies remains unverified',()=>{
 const check:StudioCheck={...executionOnly,evidenceUse:'last_observed',status:'BLOCKED',
  freshness:{stable:true,reusable:false,unknowns:['dependency']}};
 assert.match(render(check),/UNVERIFIED<\/span><strong>Recorded run only/);
 assert.equal(verificationStatus(check,true).label,'BLOCKED');
});

test('exploratory checks never mask a failure with a separate cause',()=>{
 const issue={...checkRow,certified:false,status:'FAIL' as const};
 const check:StudioCheck={...executionOnly,status:'FAIL',checks:[issue]};
 assert.equal(verificationStatus({...check,executionStatus:'FAIL'}).title,'Verification failed');
 assert.equal(verificationStatus({...check,checks:[issue,{...issue,id:'check2',certified:true}]}).title,'Verification failed');
 assert.equal(verificationStatus({...check,coverageStatus:'FAIL'}).title,'Verification failed');
});

test('passing exploratory checks or a structure check alone cannot certify delivery',()=>{
 const exploratory={...executionOnly,checks:[{...checkRow,certified:false}]};
 assert.equal(verificationStatus(exploratory).label,'UNVERIFIED');
 assert.doesNotMatch(render(exploratory),/no output checks/);
 const structure:StudioCheck={...executionOnly,outputStructure:{
  status:'PASS',detail:'Column present',scope:'columns',evidenceUse:'fresh',
  checks:[{output:'report',status:'PASS',rows:1,issues:[],unknownFields:[]}]
 }};
 assert.equal(verificationStatus(structure).label,'UNVERIFIED');
 assert.match(render(structure),/0 independent, 0 exploratory · 1 structure/);
 assert.doesNotMatch(render(structure),/no output checks/);
});
