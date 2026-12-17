import test from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../src/store.ts';
import {editorObservation} from '../src/workflow-editor-model.ts';

test('a completion which reuses the same run keeps its observed records in the editor only',()=>{
  const store=new Store(':memory:');
  try {
    const uid=store.addUser('reviewer','local-fixture-credential');
    const project=store.addProject(uid,'Review');
    const sessionId=store.addSession(project.id).id;
    const latest:any={sessionId,evidenceUse:'reused',status:'BLOCKED',complete:false,
      receiptIds:['validation'],execution:{id:'execution',entry:'main.nf'},
      identity:{projectHash:'saved',version:'26',parser:'v1',inputHash:'abc'},
      identityRequest:{entry:'main.nf',parameters:{sample:'T1'}},freshness:{reusable:true},outputContract:{digest:'request'}};
    const observed={...latest,evidenceUse:'fresh',status:'PASS',complete:true,receiptIds:['validation','records'],
      observation:{status:'OBSERVED',observations:[{workflow:'REPORT',output:'rows',values:[['T1']]}]}};
    store.event(sessionId,'workflow_verification',observed);
    store.event(sessionId,'workflow_verification',latest);
    const lookup=(session:string,id:string)=>store.observedCheck(project.id,session,id);
    const shown=editorObservation(latest,lookup)!;
    assert.deepEqual(shown.observation,observed.observation);
    assert.deepEqual(shown.receiptIds,observed.receiptIds);
    assert.equal(shown.status,'BLOCKED');
    assert.equal(shown.complete,false);
    assert.equal(latest.observation,undefined);
    assert.equal(store.observedCheck('other',sessionId,'execution'),undefined);
    assert.equal(lookup('other','execution'),undefined);
    assert.equal(lookup(sessionId,'different'),undefined);
    for(const override of [{sessionId:'other'},{execution:{id:'other'}},{stale:true},{freshness:{reusable:false}},
       {identity:{...observed.identity,inputHash:'changed'}},{outputContract:{digest:'different'}},
       {identityRequest:{entry:'main.nf',parameters:{sample:'T2'}}},{receiptIds:['other']},{observation:{status:'INCOMPLETE'}}]){
      assert.equal(editorObservation(latest,()=>({...observed,...override})),latest);
    }
    for(const override of [{evidenceUse:'fresh'},{stale:true},{observation:{status:'FAILED'}},{freshness:{reusable:false}}]){
      const current={...latest,...override};
      assert.equal(editorObservation(current,lookup),current);
    }
  }finally{store.close();}
});
