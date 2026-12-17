import assert from 'node:assert/strict';
import test from 'node:test';
import {discussionFinding,discussionFindingId} from '../src/discussion-check.ts';
import type {DiscussionFrame} from '../src/discussion-grounding.ts';
import {scientistState} from '../src/discussion-state.ts';

const history=['My preference is speed.', 'Correction: my preference is now coverage.', 'My output priority is readability.'];
const path='library/steps/step_a__example.nf';
function frame(requests:string[]):DiscussionFrame {
 return {
  scope:'synthetic test',guardEvidence:undefined,scientistState:scientistState(requests),scientistScope:[],catalogCandidates:[],
  libraries:['library'],additionalLibraries:0,incompleteLibraries:[],moduleLookup:'INDEXED_PATHS',sourceBinding:undefined,sourceSelector:undefined,
  boundComponent:{kind:'step',name:'example',path},
  sourceFacts:[{kind:'declarations',path,sha256:'a'.repeat(64),scope:'example',omitted:0,
   parse:'ANALYSED',omittedNamedWorkflows:0,owners:[
    {symbol:'RUN',kind:'process_definition',startLine:1,sections:[
     {kind:'when_section',startLine:8,text:'when: meta.enabled'},
     {kind:'output_section',startLine:6,ports:['internal']}]},
    {symbol:'WRAP',kind:'workflow_definition',startLine:15,sections:[
     {kind:'emit_section',startLine:24,ports:['results']}]}]}],lookupFacts:[],
 };
}
const review=(answer:string,requests=history)=>discussionFinding(answer,frame(requests),requests);

test('a later priority is independent of a correction, even in a formatted recap',()=>{
 assert.deepEqual(scientistState(history).map(f=>[f.field,f.turn,f.value]),[
  ['analysis preference',2,'coverage'],['output priority',3,'readability']]);
 const plain=review('Your preference is readability.');
 const markdown=review('- **Current preference:** **Readability** (having progressed from speed → coverage → readability; readability is the latest and stands)');
 assert.ok(markdown&&plain);
 assert.equal(markdown.code,'SCIENTIST_STATE');
 assert.deepEqual(markdown.authority,{turn:2,quote:history[1]});
 assert.equal(discussionFindingId(markdown,history),discussionFindingId(plain,history));
 assert.equal(review('| **Output priority** | coverage |')?.code,'SCIENTIST_STATE');
 assert.equal(review('Your preference is speed — the current choice.')?.code,'SCIENTIST_STATE');
 assert.equal(review('- **Current preference:** coverage.\n- **Output priority:** readability.'),undefined);
 assert.equal(review('Original preference: speed. Your current preference is coverage.'),undefined);
 assert.equal(review('Preference: speed (superseded by coverage).'),undefined);
 assert.equal(review('> Current preference: speed.'),undefined);
 assert.equal(review('Historical values:\n| Field | Earlier value |\n| Preference | speed |'),undefined);
 assert.equal(review('Example:\n- Current preference: speed.'),undefined);
 assert.equal(review('If your preference is speed, other options exist.'),undefined);
 assert.equal(review('| Preference | speed | coverage |'),undefined);
 assert.equal(review('Current preference: throughput.'),undefined);
});

test('an explicit unknown retires a stale claim but a question does not change state',()=>{
 const prefix=['My study is A. My species is E. coli. My platform is Platform-A.',
  'My platform is Platform-B?', 'My platform is unspecified.'];
 assert.deepEqual(scientistState(prefix.slice(0,2)).map(f=>f.value),['A','E. coli','Platform-A']);
 assert.equal(review('Your platform is Platform-A.',prefix.slice(0,2)),undefined);
 assert.match(review('Your platform is Platform-A.',prefix)?.expected??'',/unresolved/);
 assert.equal(review('Your platform is unknown.',prefix),undefined);
 assert.equal(review('Your platform is Platform-B.',prefix),undefined,'no positive evidence for the suggested value');
 const update=[...prefix,'Please update my platform to Platform-B.'];
 assert.equal(review('Platform: Platform-A.',update)?.code,'SCIENTIST_STATE');
 assert.equal(review('Platform: Platform-B.',update),undefined);
});

test('reject only unambiguous declarations denying a source guard or renaming an export',()=>{
 const guard=review('Process `RUN` has no `when` guard.');
 assert.equal(guard?.code,'PROCESS_GUARD');
 assert.deepEqual(guard?.authority,{path,sha256:'a'.repeat(64),line:8});
 assert.match(guard?.expected??'',/meta.enabled/);
 assert.equal(review('Process `OTHER` has no `when` guard.'),undefined);
 assert.equal(review('Process `RUN` always runs for the selected inputs.'),undefined);
 assert.equal(review('If enabled, process `RUN` emits `internal`.'),undefined);
 assert.equal(review('Public output channel: `internal`.')?.code,'PUBLIC_PORT');
 assert.equal(review('Public output channel: `results`.'),undefined);
 assert.equal(review('Process output channel: `internal`.'),undefined);
 const incomplete=frame(history);
 const source=incomplete.sourceFacts[0];
 if(source.kind==='declarations')source.parse='PARTIAL';
 assert.equal(discussionFinding('Process `RUN` has no `when` guard.',incomplete,history),undefined);
 assert.equal(discussionFinding('Public output channel: `internal`.',incomplete,history),undefined);
});

test('a promise to inspect is not a delivered explanation',()=>{
 const q=['Explain the declared result.'];
 for(const draft of ['I have the bound component and its declarations. Let me pull the full source of this step so I describe the workflow accurately rather than from a partial excerpt.', 'I will inspect the module.']){
  assert.equal(review(draft,q)?.code,'ANSWER_PENDING');
 }
 for(const answer of ['The result is a file. Let me check its layout.', 'Let me know if you want a file.', 'What kind of file should I check?', 'I can only confirm the input.'])
  assert.equal(review(answer,q),undefined);
 assert.equal(review('I will inspect the module.',['What will you inspect next?']),undefined);
 assert.equal(review('Let me inspect the module.',['Say “Let me inspect the module.”']),undefined);
});
