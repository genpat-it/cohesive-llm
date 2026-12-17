import test from 'node:test';
import assert from 'node:assert/strict';
import {shouldCompact} from '@earendil-works/pi-coding-agent';
import {evidenceTokenReserve,recoveryStateKey} from '../src/pi-evidence-context.ts';

test('evidence reserve distinguishes pure estimates, usage credit, growth and invalidation',()=>{
 assert.equal(evidenceTokenReserve(16384,9125),27509);
 assert.equal(evidenceTokenReserve(16384,9125,9125),18384);
 assert.equal(evidenceTokenReserve(16384,10125,9125),19384);
 assert.equal(evidenceTokenReserve(16384,8125,9125),18384,'shrinking projection never subtracts from measured usage');
 assert.equal(evidenceTokenReserve(16384,9125,undefined),27509,'compaction/recovery invalidates the usage credit');
});

test('the actual SDK threshold avoids double counting while retaining genuine compaction',()=>{
 const settings=(reserveTokens:number)=>({enabled:true,reserveTokens,keepRecentTokens:14000});
 const old=evidenceTokenReserve(16384,9125),current=evidenceTokenReserve(16384,9125,9125);
 assert.equal(shouldCompact(40000,65536,settings(old)),true,'reproduces the live premature-compaction arithmetic');
 assert.equal(shouldCompact(40000,65536,settings(current)),false,'frame is already included in measured40k usage');
 assert.equal(shouldCompact(50000,65536,settings(current)),true,'actual context pressure still compacts');
 assert.equal(shouldCompact(40000,65536,settings(evidenceTokenReserve(16384,9125))),true,'pure canonical estimates must include the new frame');
});

test('recovery identity tracks source, inputs/runtime frontier and explicit reasoning instead of trigger names',()=>{
 const state={progressHash:'source-and-inputs',frontier:'native-observation',cause:'repeated_tool_state',reasoning:'off',requirementsHash:'scientist-contract'};
 const a={...state,trigger:'read-A'},b={...state,trigger:'read-B'};
 assert.equal(recoveryStateKey(a),recoveryStateKey(b));
 for(const key of ['progressHash','frontier','cause','reasoning','requirementsHash'] as const)assert.notEqual(recoveryStateKey(state),recoveryStateKey({...state,[key]:'changed-'+key}));
 const seen=new Set([recoveryStateKey(state)]);seen.add(recoveryStateKey({...state,progressHash:'changed-source'}));assert.ok(seen.has(recoveryStateKey(state)),'returning to a prior state remains detectable after an intervening edit');
});
