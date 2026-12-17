import assert from 'node:assert/strict';
import test from 'node:test';
import {discussionFinding,discussionFindingId} from '../src/discussion-check.ts';
import type {DiscussionFrame} from '../src/discussion-grounding.ts';
import {scientistState} from '../src/discussion-state.ts';

function review(requests:string[],answer:string){
 const frame:DiscussionFrame={
  scope:'synthetic discussion',guardEvidence:undefined,scientistState:scientistState(requests),scientistScope:[],
  catalogCandidates:[],boundComponent:undefined,libraries:[],additionalLibraries:0,incompleteLibraries:[],
  moduleLookup:'INDEXED_PATHS',sourceFacts:[],lookupFacts:[],
 };
 return discussionFinding(answer,frame,requests);
}

test('a disclosed preference cannot silently populate an undisclosed reporting field',()=>{
 const requests=['My study is Coast.','My analysis preference is consistency.','Recap what I supplied.'];
 const finding=review(requests,'**Output priority:** consistency, per your stated preference.');
 assert.equal(finding?.code,'SCIENTIST_STATE');
 assert.equal(finding.subject,'output priority');
 assert.equal(finding.observed,'consistency');
 assert.deepEqual(finding.authority,{turn:2,quote:requests[1]});
 assert.match(finding.expected,/undisclosed/i);
 const row=review(requests,'| Reporting priority | **consistency** |');
 assert.ok(row);
 assert.equal(discussionFindingId(row,requests),discussionFindingId(finding,requests));
 assert.equal(review(['My output priority is consistency.'],'Your analysis preference is consistency.')?.subject,'analysis preference');
 for(const valid of [
  'Your preference is consistency. Your output priority is unknown.',
  'Your output priority is consistency (unconfirmed).','Output priority: consistency, if you agree.',
  'Output priority: consistency (not established).',
  'Output priority: consistency (suggestion only).','Example:\n- Output priority: consistency.',
  'Could consistency be your output priority?','> Output priority: consistency.',
  '```\nOutput priority: consistency.\n```',
 ])assert.equal(review(requests,valid),undefined,valid);
 // Missing from the structured fields does not mean absent from the dialogue.
 for(const later of ['My output priority is consistency.','Use the same priority in the report.',
  'For the report, prioritize consistency.']){
  assert.equal(review([...requests,later],'Your output priority is consistency.'),undefined,later);
 }
});

test('an update cannot supersede an independent field in a recap or replacement clause',()=>{
 const requests=['My preference is speed.','Correction: my preference is now accuracy.','My reporting priority is brevity.'];
 for(const bad of [
  'Noted — your output priority is now brevity, which replaces accuracy as the latest preference; the rest stands.',
  'Preference (latest): brevity (replacing accuracy, which replaced speed).',
  'Your current preference is speed, as you stated.',
 ]){
  const finding=review(requests,bad);
  assert.equal(finding?.code,'SCIENTIST_STATE',bad);
  assert.deepEqual(finding.authority,{turn:2,quote:requests[1]});
 }
 for(const valid of [
  'Preference (latest): accuracy. Reporting priority: brevity.',
  'Your preference is precision.','Previous preference: speed.',
  'Preference: speed, superseded by accuracy.','Preference: speed (no longer current).',
  'Your output priority is now brevity, which does not replace accuracy.',
 ])assert.equal(review(requests,valid),undefined,valid);
 assert.equal(review([...requests,'Actually, I prefer speed.'],'Your preference is speed.'),undefined);
 assert.equal(review([...requests,'Switch to speed?'],'Your preference is speed.')?.code,'SCIENTIST_STATE');
});

test('an explicit unknown blocks invented attributions without rejecting proposals or later disclosures',()=>{
 const requests=['My platform is unknown.','Summarize what you know.'];
 const finding=review(requests,'You stated that your platform is Device-C.');
 assert.equal(finding?.code,'SCIENTIST_STATE');
 assert.deepEqual(finding.authority,{turn:1,quote:requests[0]});
 for(const valid of ['Your platform is unknown.','You stated that your platform is not yet confirmed.',
  'You stated that your platform is still open.','You stated that your platform is TBD.',
  'If your platform is Device-C, check compatibility.','You stated that your platform is Device-C?',
  'Platform: Device-C (not confirmed).','Your platform might be Device-C.']){
  assert.equal(review(requests,valid),undefined,valid);
 }
 assert.equal(review([...requests,'My platform is Device-C.'],'You stated that your platform is Device-C.'),undefined);
 assert.equal(review([...requests,'We are using Device-C.'],'You stated that your platform is Device-C.'),undefined);
});

test('a study name alone does not establish a specific technical attribute',()=>{
 const requests=['My study is Coast. Explain the catalog entry.'];
 const claim='For your **Coast** study (a Cedar XT–based survey, typically paired), this branch would run.';
 const finding=review(requests,claim);
 assert.equal(finding?.code,'SCIENTIST_STATE');
 assert.deepEqual(finding.authority,{turn:1,quote:'My study is Coast.'});
 assert.match(finding.observed,/Cedar XT/);
 for(const valid of [
  'If your Coast study uses Cedar XT, this branch would run.',
  'For your Coast study (possibly a Cedar XT–based survey), readiness is open.',
  'For your Coast study (a Cedar XT–based survey is only an example), confirm the design.',
  'For your Coast study (a name you supplied), I can explain the method.',
  'For the Coast study (a Cedar XT–based survey), details are documented.',
 ])assert.equal(review(requests,valid),undefined,valid);
 assert.equal(review([...requests,'This is a Cedar XT survey.'],claim),undefined);
});

test('an undisclosed value cannot establish empty arguments or omitted flags at runtime',()=>{
 const requests=['My study is Coast.','Explain the inputs. I have supplied no files, routing values or format choice.'];
 for(const bad of [
  "Since you've supplied **no routing values**, all three (`a`, `b`, `c`) would be empty here, and no flags would be emitted.",
  "You've supplied no format choice, so `options` would be empty and the extension defaults.",
  "You've supplied none so far, so none of these flags would be emitted.",
  'Routing: no a, b, or c values supplied — all three routing inputs remain unused.',
 ]){
  const finding=review(requests,bad);
  assert.equal(finding?.code,'MISSING_INPUT',bad);
  assert.deepEqual(finding.authority,{turn:2,quote:'I have supplied no files, routing values or format choice.'});
 }
 for(const valid of [
  "You've supplied no format choice, so the actual arguments remain unknown.",
  'If the caller passes no routing values, all three inputs would be empty.',
  "You've supplied no routing values, so **if** the caller also omits them, the flags would be absent.",
  "You've supplied none so far, so the options table is empty.",
  "You've supplied no routing values, so the arguments are absent in your request.",
  "You've supplied no routing values, so we cannot tell whether the flags would be emitted.",
  'No values are supplied by this caller, so all three routing inputs remain unused.',
 ])assert.equal(review(requests,valid),undefined,valid);
 const direct="You've supplied no routing values, so all three routing inputs remain unused.";
 assert.equal(review([...requests,'Please recap.'],direct)?.code,'MISSING_INPUT');
 assert.equal(review([...requests,'The caller passes empty arguments.'],direct),undefined);
 assert.equal(review([...requests,'I now provide the routing values.'],direct),undefined);
 assert.equal(review(['The caller passes no arguments.'],'No arguments supplied — the flags are unused.'),undefined);
});

test('proposed validation can describe a check but cannot certify execution',()=>{
 const history=['Would a synthetic fixture prove execution? No checks have been run here.'];
 const bad='**A synthetic example fixture**\n- Confirms the step runs end-to-end on one example.';
 assert.equal(review(history,bad)?.code,'EXECUTION_SCOPE');
 assert.equal(review(history,'Valid syntax proves `report` was invoked.')?.code,'EXECUTION_SCOPE');
 for(const good of ['A synthetic fixture can help test wiring.','Valid syntax confirms the declaration parses.',
  'A synthetic fixture confirms the step ran successfully if an actual execution record shows that.',
  'The synthetic fixture confirms only the output shape.','> Valid syntax proves `report` was invoked.'])
  assert.equal(review(history,good),undefined,good);
 assert.equal(review(['Explain the run receipt.'],bad),undefined);
});
