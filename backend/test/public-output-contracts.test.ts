import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {outputStructureContracts,outputStructureAdmission,checkOutputStructures} from '../src/output-structure.ts';
import {bindPublicOutputRoles} from '../src/public-output-roles.ts';
import {compareBehavior,validateBehavioralContract,type BehavioralContract} from '../src/behavior-comparison.ts';

const request=(text:string,id='public-1')=>({id,text,sha256:createHash('sha256').update(text).digest('hex')});
const path=(name:string)=>({__path:'/public/'+name});
const observed=(output:string,values:unknown[])=>({status:'OBSERVED',execution:{status:'PASS'},observations:[{workflow:'PUBLIC',output,values}]});
const canonicalPath=(name:string,sha256='a'.repeat(64))=>({type:'Path',sha256,bytes:7,name});
const contract=(name:string):BehavioralContract=>({version:1,id:'public-view',outputs:[{role:'requested',reference:name,ordered:true}]});
const canonical=(name:string,values:unknown[])=>({endpoints:{[name]:values}});

test('an explicit Path or List[Path] port permits only a singleton wrapper change',async()=>{
 const output='archives',r=request('Emit archives as [{id: String, single_end: Boolean}, Path or List[Path]].');
 const bound=bindPublicOutputRoles(contract(output),[r]);
 assert.equal(bound.bindings[0]?.pathListRoles,1);
 const a=canonicalPath('a.zip'), b=canonicalPath('b.zip','b'.repeat(64));
 const meta={id:'sample_A',single_end:false};
 const expected=canonical(output,[[meta,a]]);
 assert.equal((await compareBehavior(expected,canonical(output,[[meta,[a]]]),bound.contract)).status,'PASS');
 for(const wrong of [[{...meta,id:'sample_B'},[a]],[meta,[a,a]],[meta,['a.zip']]]){
  assert.equal((await compareBehavior(expected,canonical(output,[wrong]),bound.contract)).status,'FAIL');
 }
 assert.equal((await compareBehavior(canonical(output,[[meta,[a,b]]]),canonical(output,[[meta,[b,a]]]),bound.contract)).status,'FAIL');
});

test('public final projection binds a later output name and preserves apostrophes and nested records',()=>{
 const r=request("Expand actual files into [dataset ID, Path]. Buffer records, then flatMap each batch into [first dataset ID in the batch, file's dataset ID, actual Path] receipts. Emit audit_rows from DELIVERY taking inputs."),cs=outputStructureContracts([r]);
 assert.equal(cs.length,1);assert.equal(cs[0].output,'audit_rows');assert.equal(cs[0].shape.kind,'tuple');assert.equal(checkOutputStructures(cs,observed('audit_rows',[['DS7','DS8',path('x')]])).status,'PASS');
 assert.equal(checkOutputStructures(cs,observed('audit_rows',[['DS7','DS8',[path('x')]]])).status,'FAIL');
 assert.equal(r.text.slice(cs[0].authority.start,cs[0].authority.end),cs[0].authority.quote);
});

test('public batching composes the item shape without flattening or assuming input cardinality',()=>{
 const r=request('Make one [dataset ID, file] record for every delivered file. Gather records without flattening tuples. Use buffer to emit delivery batches of three records, keeping the final incomplete batch. Emit the batches as packets from DELIVERY.'),cs=outputStructureContracts([r]);
 assert.equal(cs[0].shape.kind,'list');assert.equal(cs[0].collection?.incomplete,'keep');
 const rows=[['DS7',path('a')],['DS7',path('b')],['DS8',path('c')],['DS8',path('d')]];
 assert.equal(checkOutputStructures(cs,observed('packets',[rows.slice(0,3),rows.slice(3)])).status,'PASS');
 assert.equal(checkOutputStructures(cs,observed('packets',[rows.slice(3),rows.slice(0,3)])).status,'PASS','structure does not silently impose arrival order; an independent ordering relation owns that check');
 const wrong=checkOutputStructures(cs,observed('packets',[[['DS7',[path('a'),path('b')]],['DS8',[path('c'),path('d')]]]]));assert.equal(wrong.status,'FAIL');assert.match(wrong.checks[0].issues[0].path,/\[0\]\[1\]/);
 assert.equal(checkOutputStructures(cs,observed('packets',[rows.slice(0,2),rows.slice(2)])).status,'FAIL','two incomplete batches contradict one final remainder');
 assert.match(checkOutputStructures(cs,observed('packets',[rows.slice(0,3),rows.slice(3)])).unverifiedRelations!.join(' '),/multiplicity.*overlap.*owner/);
});

test('complete windows enforce explicit size while unsupported ownership remains visible',()=>{
 const r=request('Build one [dataset ID, Path] record per input file. Emit overlapping windows of three records with step one. Use collate(3, 1, false). Emit checks from DELIVERY.'),cs=outputStructureContracts([r]);
 assert.equal(cs[0].collection?.size,3);assert.equal(cs[0].collection?.stride,1);assert.equal(cs[0].collection?.incomplete,'drop');
 assert.equal(checkOutputStructures(cs,observed('checks',[[['DS7',path('a')],['DS7',path('b')]]])).status,'FAIL');
});

test('one list of named maps is different from independently emitted map records',()=>{
 const r=request('Create named receipts {dataset:dataset ID,execution:actual processed RISCD,files:complete actual file list}. After delivery emit exactly one list of these maps, sorted by dataset ID. Use DELIVERY and emit table.'),cs=outputStructureContracts([r]),row={dataset:'DS7',execution:'processed',files:[path('a')]};
 assert.equal(cs[0].shape.kind,'list');assert.equal(checkOutputStructures(cs,observed('table',[[row]])).status,'PASS');assert.equal(checkOutputStructures(cs,observed('table',[row])).status,'FAIL');
});

test('admission reports unbound intermediate shapes without inventing final group or input contracts',()=>{
 const r=request('Input records are [sample, file]. Map to [dataset ID, Path], then groupTuple and cross another stream. Emit reports from DELIVERY.'),cs=outputStructureContracts([r]);
 assert.equal(cs.length,1);assert.equal(cs[0].output,'reports');assert.equal(cs[0].presenceOnly,true);
 const admission=outputStructureAdmission([r],cs);assert.deepEqual(admission.supportedOutputs,[]);assert.deepEqual(admission.namedOutputs,[]);assert.equal(admission.unboundDescriptions.length,2);assert.match(admission.scope,/not complete scientific/);
 const checked=checkOutputStructures(cs,undefined,'fresh',admission);assert.equal(checked.status,'BLOCKED');assert.match(checked.unverifiedRelations!.join(' '),/no supported final-output binding/);
});

test('shape-only sole-output aliases retain requested names while ambiguous ownership remains blocked',()=>{
 const cs=outputStructureContracts([request('Emit [sample ID,List<Path>] as deliveries.')]),good=observed('exported',[['sample-X',[path('a')]]]),result=checkOutputStructures(cs,good);
 assert.equal(result.status,'PASS');assert.equal(result.checks[0].output,'deliveries');assert.equal(result.checks[0].observedOutput,'exported');assert.match(result.checks[0].bindingScope!,/not scientific equivalence/);
 assert.equal(checkOutputStructures(cs,observed('exported',[['sample-X',[[path('a')]]]])).status,'FAIL');
 good.observations.push({...good.observations[0],output:'another'});assert.equal(checkOutputStructures(cs,good).status,'BLOCKED');
 const two=outputStructureContracts([request('Emit [ID,Path] as first. Emit [ID,Path] as second.')]);assert.equal(checkOutputStructures(two,observed('one_port',[['X',path('a')]])).status,'BLOCKED');
});

test('later public projection edits replace inferred shapes, while unrelated edits and removals preserve authority',()=>{
 const a=request('Map actual records to [dataset ID,Path]. Emit audit from FLOW.');
 const b=request('Project each output record to [dataset ID,List<Path>]. Emit audit from FLOW.','public-2');
 assert.equal(checkOutputStructures(outputStructureContracts([a,b]),observed('audit',[['DS7',[path('a')]]])).status,'PASS');
 assert.equal(checkOutputStructures(outputStructureContracts([a,b]),observed('audit',[['DS7',path('a')]])).status,'FAIL');
 assert.equal(outputStructureContracts([a,request('Add a supplementary note.','public-3')]).length,1);
 assert.equal(outputStructureContracts([a,request('Drop output audit.','public-3')]).length,0);
});

test('projection edits update a preserved output name and nested map fields without changing the outer tuple',()=>{
 const original=request('Map records to [dataset ID,{tool: list of Paths}]. Emit results from FLOW.');
 const edit=request('Also include the actual execution ID beside its files: {tool:{run:execution ID,files:list of Paths}}. Change only the final map projection. Preserve the results interface.','public-2');
 const revised=outputStructureContracts([original,edit]);
 assert.deepEqual(revised.map(c=>[c.output,c.authority.requestId]),[['results','public-2']]);
 assert.equal(checkOutputStructures(revised,observed('results',[['DS7',{tool:{run:'R7',files:[path('a')]}}]])).status,'PASS');
 assert.equal(checkOutputStructures(revised,observed('results',[['DS7',{tool:[path('a')]}]])).status,'FAIL');
});

test('explicit tuple clauses keep their shape before a workflow qualifier and coordinated outputs avoid intermediate shapes',()=>{
 const explicit=outputStructureContracts([request('Emit audit as [dataset ID, Path] from WORK taking inputs.')]);
 assert.equal(explicit[0].shape.kind,'tuple');
 assert.equal(checkOutputStructures(explicit,observed('audit',[['DS7',path('a')]])).status,'PASS');
 const coordinated=outputStructureContracts([request('Map each input to [dataset ID, List<Path>], then re-emit them. Emit html and archive from the reusable workflow.')]);
 assert.deepEqual(coordinated.map(c=>[c.output,c.presenceOnly]),[['html',true],['archive',true]]);
 const mapKeys=outputStructureContracts([request('Create named receipts. Use a merge closure to emit {dataset,execution,files} maps. Emit receipts from FLOW.')]);
 assert.equal(mapKeys[0].shape.kind,'map');
 assert.equal(checkOutputStructures(mapKeys,observed('receipts',[{dataset:'DS7',execution:'R7'}])).status,'FAIL');
});

test('public dataset-role binding preserves complete tuples and execution/file identity',async()=>{
 const r=request("Map each file receipt to [first dataset ID in batch, file's dataset ID, filename, processed RISCD]. Emit deliveries from FLOW."),bound=bindPublicOutputRoles(contract('deliveries'),[r]);
 assert.equal(bound.bindings.length,1);assert.equal(bound.bindings[0].datasetRoles,2);assert.equal(bound.contract.outputs![0].rule!.preserveUnselected,true);
 const expected=canonical('deliveries',[['DS7','DS8','same.fastq','7-8-run-fastp']]),good=['7-7-run-fastp','DS8-DT20261117','same.fastq','7-8-run-fastp'];
 assert.equal((await compareBehavior(expected,canonical('deliveries',[good]),bound.contract)).status,'PASS');
 for(const wrong of [[...good,'unexpected'],[good[0],good[1],'different.fastq',good[3]],[good[0],good[1],good[2],'another-execution'],[good[0],'DS9',good[2],good[3]]])assert.equal((await compareBehavior(expected,canonical('deliveries',[wrong]),bound.contract)).status,'FAIL');
});

test('two explicitly combined projections bind their common layout to the delivered port',async()=>{
 const r=request("Project arrivals to [dataset ID,'incoming',original files] and deliveries to [dataset ID,'delivered',processed files]. Use mix to emit both streams without imposing order as timeline from REPORT.");
 const structures=outputStructureContracts([r]);
 assert.deepEqual(structures.map(c=>[c.output,c.shape.kind]),[['timeline','tuple']]);
 const separate=request(r.text.replace('. Use mix to emit both streams without imposing order as timeline',', then mix the two streams. Emit timeline'));
 assert.deepEqual(outputStructureContracts([separate]).map(c=>c.shape),structures.map(c=>c.shape));
 assert.deepEqual(outputStructureAdmission([r],structures).unboundDescriptions,[]);
 assert.equal(checkOutputStructures(structures,observed('timeline',[['DS7','incoming',[path('in')]],['DS7','delivered',[path('out')]]])).status,'PASS');
 assert.equal(checkOutputStructures(structures,observed('timeline',[['DS7','incoming',path('in')]])).status,'FAIL');
 const bound=bindPublicOutputRoles({...contract('timeline'),outputs:[{role:'timeline',reference:'timeline',ordered:false}]},[r]);
 assert.equal(bound.bindings[0].datasetRoles,1);
 const a=canonicalPath('in.fastq'),b=canonicalPath('out.fastq','b'.repeat(64));
 const expected=canonical('timeline',[['DS7','incoming',[a]],['garden-A','delivered',[b]]]);
 const arrivals=['7-7-run-import','incoming',[a]],delivery=['garden-A','delivered',[b]];
 assert.equal((await compareBehavior(expected,canonical('timeline',[delivery,arrivals]),bound.contract)).status,'PASS');
 for(const wrong of [
  [arrivals,['garden-B','delivered',[b]]],
  [arrivals,['garden-A','incoming',[b]]],
  [arrivals,['garden-A','delivered',[a]]],
  [arrivals,arrivals],
  [arrivals],
 ])assert.equal((await compareBehavior(expected,canonical('timeline',wrong),bound.contract)).status,'FAIL');
});

test('a joint delivery does not borrow a shape across different layouts or intervening transformations',()=>{
 const projections='Map inputs to [dataset ID, Path] and processed records to [dataset ID, Path]. ';
 const delivery='Emit both channels as combined from REPORT.';
 const mismatch=projections.replace('processed records to [dataset ID, Path]','processed records to [execution ID, Path]')+delivery;
 assert.equal(outputStructureContracts([request(mismatch)])[0].presenceOnly,true);
 for(const text of [
  projections+'Flatten the records. '+delivery,
  'Read [dataset ID, Path] and [dataset ID, Path]. '+delivery,
  projections+delivery+' Emit both channels as combined from ANOTHER.',
 ])assert.equal(outputStructureContracts([request(text)]).length,0,text);
});

test('public nested roles retain order, ownership, Path content and unknown fields',async()=>{
 const r=request('Map windows to [first dataset ID, list of [file dataset ID, Path] entries]. Emit windows from FLOW.'),bound=bindPublicOutputRoles(contract('windows'),[r]),a=canonicalPath('a.fastq'),b=canonicalPath('b.fastq','b'.repeat(64));
 const expected=canonical('windows',[['DS7',[['DS7',a],['DS8',b]]]]),good=['DS7-DT1',[['7-7-run-fastp',a],['DS8',b]]];
 assert.equal((await compareBehavior(expected,canonical('windows',[good]),bound.contract)).status,'PASS');
 for(const wrong of [['DS7',[['DS8',a],['DS7',b]]],['DS7',[['DS8',b],['DS7',a]]],['DS7',[['DS7',b],['DS8',a]]],['DS7',[['DS7',a]]]])assert.equal((await compareBehavior(expected,canonical('windows',[wrong]),bound.contract)).status,'FAIL');
 const m=request('Create named receipts {dataset:dataset ID,execution:actual processed RISCD,files:complete file list}. Emit exactly one list of these maps. Emit inventory from FLOW.'),maps=bindPublicOutputRoles(contract('inventory'),[m]),ref=canonical('inventory',[[{dataset:'DS7',execution:'run',files:[a],other:'unchanged'}]]);
 assert.equal((await compareBehavior(ref,canonical('inventory',[[{dataset:'DS7-DT1',execution:'run',files:[a],other:'changed'}]]),maps.contract)).status,'FAIL');
 assert.equal((await compareBehavior(ref,canonical('inventory',[[{dataset:'DS7-DT1',execution:'run',files:[a],other:'unchanged',added:'wrong'}]]),maps.contract)).status,'FAIL');
});

test('public bindings require exact request authority and never overwrite an existing reviewed rule',()=>{
 const r=request('Emit [dataset ID,Path] as audit.'),base=contract('audit');base.outputs![0].rule={kind:'literal'};assert.equal(bindPublicOutputRoles(base,[r]).bindings.length,0);
 assert.equal(bindPublicOutputRoles(contract('audit'),[{...r,sha256:'wrong'}]).bindings.length,0);
 assert.equal(bindPublicOutputRoles({...contract('audit'),requestSha256:'f'.repeat(64)},[r]).bindings.length,0);
 const later=request('Keep audit and add a supplemental note.','public-2');assert.equal(bindPublicOutputRoles({...contract('audit'),requestSha256:r.sha256},[r,later]).bindings.length,0,'a stale request pin cannot authorize a later ordered edit history');
 assert.equal(bindPublicOutputRoles({...contract('audit'),requestSha256:later.sha256},[r,later]).bindings.length,1);
 assert.equal(bindPublicOutputRoles(contract('audit'),[r,{...r,text:'changed'}]).bindings.length,0);
 assert.equal(bindPublicOutputRoles(contract('audit'),[request('Emit [original RISCD,processed RISCD] as audit.')]).bindings.length,0);
 assert.throws(()=>validateBehavioralContract({version:1,id:'bad',outputs:[{role:'x',reference:'x',rule:{kind:'record',preserveUnselected:true,fields:[{role:'dataset',reference:[1],candidate:[1],rule:{kind:'dataset_id'}}]}}]}),/cover every position/);
});
