import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp,mkdir,writeFile,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {completeFileRole,outputStructureContracts,checkOutputStructures,locateStructureFailures} from '../src/output-structure.ts';
import {WorkflowVerifier} from '../src/workflow-verification.ts';
import {WorkflowIntentLedger} from '../src/workflow-intent.ts';
import {inspectNextflow} from '../src/cst.ts';
import {sourceHash} from '../src/files.ts';
import {validate} from '../src/nextflow.ts';
import {config} from '../src/config.ts';
import {stagedReply} from '../src/staged-tools.ts';
import {verificationAnswer,verificationHandoff} from '../src/verification-answer.ts';
import type {WorkflowVerification} from '../src/workflow-verification.ts';

const sha=(value:string)=>createHash('sha256').update(value).digest('hex');
const request=(text:string,id='request-1')=>({id,text,sha256:sha(text)});
const path=(name:string)=>({__path:'/public/'+name});
const observations=(output:string,values:unknown[])=>({status:'OBSERVED',execution:{status:'PASS'},observations:[{workflow:'PUBLIC_FLOW',output,values}]});
const check=(text:string,output:string,values:unknown[])=>checkOutputStructures(outputStructureContracts([request(text)]),observations(output,values));

test('prose tuples retain their container before checking the final field type',()=>{
 const text='Emit records as tuples of the sample ID and the corresponding file Path.';
 const rows=[['sample-A',path('sample-A.txt')],['sample-B',path('sample-B.txt')]];
 assert.equal(check(text,'records',rows).status,'PASS');
 assert.equal(check(text,'records',rows.map(row=>row[1])).checks[0].issues[0].expected,'tuple[2]');
 assert.equal(check(text,'records',[['sample-A','sample-A.txt']]).checks[0].issues[0].path,'$[1]');
 assert.equal(check('Emit records as the corresponding file Path.','records',[path('single')]).status,'PASS');
 for(const ambiguous of ['tuples containing a file Path','tuples of run ID or sample ID and a file Path',
  'tuples of sample ID and run key and file Path']){
  assert.notEqual(check('Emit records as '+ambiguous+'.','records',rows).status,'FAIL',ambiguous);
 }
});

test('a named batch-and-collect edit replaces the parent row shape while preserving rows and sibling contracts',()=>{
 const parent=request('Emit [String, List[Path], String] as records. Emit audit_count as Integer.');
 const text='Keep the same files. Change only records for the downstream reader: use buffer(size: 2, remainder: true), then collect(flat: false). Keep each record nested in its batch. Preserve arrival order.';
 const contracts=outputStructureContracts([parent,request(text,'request-2')]);
 const edited=contracts.find(item=>item.output==='records')!;
 assert.equal(edited.authority.requestId,'request-2');
 assert.equal(edited.replaces?.authority.requestId,'request-1');
 assert.equal(contracts.find(item=>item.output==='audit_count')?.authority.requestId,'request-1');
 const row=['a',[path('mate')],'host'];
 assert.equal(checkOutputStructures([edited],observations('records',[[[row]]])).status,'PASS');
 assert.equal(checkOutputStructures([edited],observations('records',[row])).status,'FAIL');
 const foreign=outputStructureContracts([parent,request(text.replace('only records','only report'),'request-2')]);
 assert.equal(foreign.find(item=>item.output==='records')?.authority.requestId,'request-1');
});

test('typed returned tables and explicitly named workflow ports retain their public scope',()=>{
 const text='Emit delivery_table as List[[String dataset ID, {run: processed RISCD, files: List[Path]}]] from REPORT taking inputs.';
 const rows=[['DS1',{run:'run-1',files:[path('mate')]}]];
 assert.equal(check(text,'delivery_table',[rows]).status,'PASS');
 assert.equal(check(text,'delivery_table',[[1]]).status,'FAIL');
 const only='Use REPORT taking inputs; emit per_sample_receipts.';
 const [contract]=outputStructureContracts([request(only)]);
 assert.equal(contract?.output,'per_sample_receipts');
 assert.equal(contract?.requiredName,true);
 assert.equal(contract?.presenceOnly,true);
 assert.equal(outputStructureContracts([request('Use REPORT taking inputs and emit results.')]).length,0);
 const mix='Mix the stages. Each item must be [stage label, RISCD, Path list], with labels raw and ready. Use REPORT taking inputs; emit combined_rows.';
 assert.equal(check(mix,'combined_rows',[['ready','run-1',[path('mate')]]]).status,'PASS');
 assert.equal(check(mix,'combined_rows',[['ready','run-1',[[path('mate')]]]]).status,'FAIL');
});

test('a stream alias and a retained-name edit bind the right row at each revision',()=>{
 const initial=request('Map each pair to [id, {left: [filename], right: [filename]}]. Emit that stream as packets. Use take and emit for the requested outputs.');
 const change='Change only the final projection to [id, {left: {task: String, files: [filename]}, right: {task: String, files: [filename]}}]. Keep the keys, inputs and packets name unchanged.';
 const before=[['A',{left:['x.txt'],right:['y.txt']}]];
 const after=[['A',{left:{task:'x',files:['x.txt']},right:{task:'y',files:['y.txt']}}]];
 const parent=outputStructureContracts([initial]);
 assert.deepEqual(parent.map(c=>c.output),['packets']);
 assert.equal(parent[0].nameAuthority?.quote,'Emit that stream as packets');
 assert.equal(checkOutputStructures(parent,observations('preview',before)).status,'FAIL');
 const edited=outputStructureContracts([initial,request(change,'request-2')]);
 assert.deepEqual(edited,outputStructureContracts([initial,request(change,'request-2')],true));
 assert.equal(edited[0].authority.requestId,'request-2');
 assert.equal(edited[0].replaces?.authority.requestId,'request-1');
 for(const [contracts,current,obsolete] of [[parent,before,after],[edited,after,before]] as const){
  assert.equal(checkOutputStructures(contracts,observations('packets',current)).status,'PASS');
  assert.equal(checkOutputStructures(contracts,observations('packets',obsolete)).status,'FAIL');
 }
 const foreign=request(change.replace('packets','other'),'request-2');
 assert.equal(outputStructureContracts([initial,foreign])[0].authority.requestId,'request-1');
 const multi=request(initial.text+' Emit audit_count as Integer.');
 const ambiguous=outputStructureContracts([multi,request(change,'request-2')]);
 assert.equal(ambiguous.find(c=>c.output==='packets')?.authority.requestId,'request-1');
});

test('generic emit instructions and unbound stream references do not invent output contracts',()=>{
 for(const suffix of ['Use take and emit for the requested outputs.', 'Collect rows first. Emit this channel as packets.',
  'Do not emit that stream as packets.', 'Emit this stream as x or y.']){
  assert.deepEqual(outputStructureContracts([request('Map rows to [id, filename]. '+suffix)],true),[],suffix);
 }
});

test('a detached record clause binds the single later named output and catches added nesting',()=>{
 const text='Combine the three delivery channels. Each record is [method label, run key, complete Path list]. Preserve stage order. Use bundle_receipts taking sources; emit files_by_stage.';
 const requestLedger=[request(text),request('Record additional audit details.', 'request-2')];
 assert.equal(outputStructureContracts(requestLedger).filter(contract=>!contract.presenceOnly).length,0);
 const contracts=outputStructureContracts(requestLedger,true);
 assert.equal(contracts.length,1);
 assert.equal(contracts[0].output,'files_by_stage');
 assert.equal(text.slice(contracts[0].authority.start,contracts[0].authority.end),contracts[0].authority.quote);
 assert.equal(checkOutputStructures(contracts,observations('files_by_stage',[['M','K',[path('mate1'),path('mate2')]]])).status,'PASS');
 const mismatch=checkOutputStructures(contracts,observations('files_by_stage',[['M','K',[[path('mate1'),path('mate2')]]]]));
 assert.equal(mismatch.status,'FAIL');
 assert.equal(mismatch.checks[0].issues[0].path,'$[2][0]');
});

test('detached output binding abstains on competing ports, intermediate records and intervening projection',()=>{
 for(const text of [
  'Each record is [ID, List<Path>]. Emit first_rows. Emit second_rows.',
  'Each input record is [ID, List<Path>]. Emit final_rows.',
  'Each record is [ID, List<Path>]. Then project the rows to IDs. Emit final_rows.',
  'Each record is [ID, List<Path>]. Do not emit private_rows.',
  'Each record is [ID, number]. Emit summary.',
 ]) assert.equal(outputStructureContracts([request(text)],true).filter(contract=>!contract.presenceOnly).length,0,text);
 assert.equal(outputStructureContracts([request('Each emitted row is [ID, List<Path>]. Return `deliveries`.')],true)[0].output,'deliveries');
});

test('named audit records bind a complete detached row without imposing stage order',()=>{
 const names='Use REVIEW taking records and emit inspection_rows.';
 const prompts=[
  'Export every completed delivery before other deliveries. Represent each as [dataset ID,method name,execution ID,complete file list]. '+names,
  'Each record is [dataset ID,stage,execution ID,complete file list], with stage exactly original or processed. '+names,
  'Create a file audit with records [dataset ID,stage,execution ID,file list], where stage is original or processed. Keep both streams. '+names,
 ];
 const good=[['sample-b','processed','exec-2',[path('one')]],['sample-a','original','exec-1',[path('two')]]];
 for(const text of prompts){
  const contracts=outputStructureContracts([request(text)],true);
  assert.deepEqual(contracts.map(contract=>contract.output),['inspection_rows']);
  assert.equal(contracts[0].requiredName,true);
  assert.equal(checkOutputStructures(contracts,observations('inspection_rows',good)).status,'PASS');
  assert.equal(checkOutputStructures(contracts,observations('inspection_rows',[...good].reverse())).status,'PASS');
  const mismatch=checkOutputStructures(contracts,observations('inspection_rows',[JSON.stringify(good[0]),good[1]]));
  assert.equal(mismatch.status,'FAIL');
  assert.equal(mismatch.checks[0].issues[0].path,'$');
 }
 for(const text of [
  'Read each supplied row. Represent each as [dataset ID,stage,execution ID,file list]. '+names,
  'Create a file audit with records [dataset ID,stage,execution ID,file list]. Wrap the entire records in one list. '+names,
  'Create a file audit with records [dataset ID,stage,execution ID,file list]. '+names+' Emit separate_rows.',
 ])assert.deepEqual(outputStructureContracts([request(text)],true),outputStructureContracts([request(text)]),text);
});

test('public output structures preserve exact provenance and reject extra file-list nesting for arbitrary names',()=>{
 for(const output of ['selected','deliveries','measurements']){
  const text=`Convert only ${output} tuples to [dataset ID, trimmed FASTQ files].`,contracts=outputStructureContracts([request(text)]);
  assert.equal(contracts.length,1);const authority=contracts[0].authority;assert.equal(text.slice(authority.start,authority.end),authority.quote);
  assert.equal(checkOutputStructures(contracts,observations(output,[['S9',[path('R1'),path('R2')]]])).status,'PASS');
  const wrong=checkOutputStructures(contracts,observations(output,[['S9',[[path('R1'),path('R2')]]]]));assert.equal(wrong.status,'FAIL');assert.equal(wrong.checks[0].issues[0].path,'$[1][0]');assert.equal(wrong.checks[0].issues[0].observed,'list[2]');
 }
});

test('explicit nested file groups pass while flattening, wrong arity and scalar substitutions fail',()=>{
 const text='Emit [sample ID, List<List<Path>>, reference file] as groups.';
 const good=['S9',[[path('R1'),path('R2')],[path('R3')]],path('ref')];assert.equal(check(text,'groups',[good]).status,'PASS');
 for(const row of [['S9',[path('R1'),path('R2')],path('ref')],['S9',[[path('R1')]]],['S9',[[path('R1')]],[[path('ref')]]],[['S9'],[[path('R1')]],path('ref')]])assert.equal(check(text,'groups',[row]).status,'FAIL');
});

test('explicit natural list suffixes determine container shape before identity words',()=>{
 const text='Emit [dataset ID, method-label list, corresponding file-list list] as results.';
 const labels=['first','second'],groups=[[path('first'),path('other')],[path('second')]];
 assert.equal(check(text,'results',[['sample',labels,groups]]).status,'PASS');
 for(const row of [['sample','first',groups],['sample',labels,groups.flat()],['sample',[['first']],groups]]){
  assert.equal(check(text,'results',[row]).status,'FAIL');
 }
});

test('maps, typed leaves, natural list phrases and extra fields retain their declared structure',()=>{
 const text='Emit reports as {sample: String, count: Number, reads: List[Path]}.';
 assert.equal(check(text,'reports',[{sample:'X',count:3,reads:[path('one')],extra:'permitted'}]).status,'PASS');
 for(const row of [{sample:'X',count:'3',reads:[path('one')]},{sample:'X',count:3,reads:[[path('one')]]},{sample:'X',reads:[path('one')]}])assert.equal(check(text,'reports',[row]).status,'FAIL');
 assert.equal(check('Emit [sample ID, list of FASTQ files] as records.','records',[['S9',[path('one')]]]).status,'PASS');
 assert.equal(check('Emit [sample ID, List<Path>] as records.','records',[['S9',['one.fastq']]]).status,'FAIL');
 assert.equal(check('Emit [sample ID, FASTQ files] as records.','records',[['S9',['one.fastq']]]).status,'PASS','a natural file reference checks structure, not file existence or content');
});

test('output contracts survive unrelated edits and change only with public rename, removal or replacement',()=>{
 const history=[request('Emit [ID, List<Path>] as records.'),request('Add a supplementary report without changing records.','request-2')];assert.equal(outputStructureContracts(history).length,1);
 const renamed=outputStructureContracts([...history,request('Rename output records to deliveries.','request-3')]);assert.equal(renamed[0].output,'deliveries');
 assert.deepEqual(outputStructureContracts([...history,request('Drop output records.','request-3')]),[]);
 const changed=outputStructureContracts([...history,request('Emit records as [ID, List<List<Path>>].','request-3')]);assert.equal(checkOutputStructures(changed,observations('records',[['A',[[path('one')]]]])).status,'PASS');assert.equal(checkOutputStructures(changed,observations('records',[['A',[path('one')]]])).status,'FAIL');
});

test('empty, unsupported, conflicting and ambiguous observations do not manufacture a structure pass',()=>{
 assert.equal(check('Emit [ID, List<Path>] as records.','records',[]).status,'BLOCKED');
 assert.equal(check('Emit [ID, List<Path>] as records.','records',[['A',[]]]).status,'BLOCKED');
 assert.equal(check('Emit [ID, ...] as records.','records',[['A',path('x')]]).status,'BLOCKED');
 assert.equal(check('Emit [ID] as records. Emit [ID, Path] as records.','records',[['A']]).status,'BLOCKED');
 const contracts=outputStructureContracts([request('Emit [ID, Path] as records.')]),obs=observations('records',[['A',path('x')]]);obs.observations.push({...obs.observations[0],workflow:'OTHER'});assert.equal(checkOutputStructures(contracts,obs).status,'BLOCKED');
 assert.equal(checkOutputStructures(contracts,{status:'BLOCKED'}).status,'BLOCKED');
 assert.deepEqual(outputStructureContracts([request('Input rows are [sample, file]. Use raw reads as [id, files].')]),[]);
});

test('structure checks inspect all rows, permit reordering and supplemental outputs without certifying values',()=>{
 const contracts=outputStructureContracts([request('Emit [ID, List<Path>] as records.')]),obs=observations('records',[['B',[path('b')]],['A',[path('a')]]]);obs.observations.push({workflow:'PUBLIC_FLOW',output:'extra',values:[{report:'useful'}]});assert.equal(checkOutputStructures(contracts,obs).status,'PASS');
 obs.observations[0].values.push(['C',[[path('c')]]]);const failed=checkOutputStructures(contracts,obs);assert.equal(failed.status,'FAIL');assert.equal(failed.checks[0].issues[0].row,2);
 assert.equal(checkOutputStructures(contracts,observations('records',[['different-ID',[path('different-content')]]])).status,'PASS','shape is deliberately separate from scientific value and identity checks');
});

test('explicit named output and record minimum survive alias alternatives and empty channels',()=>{
 const contracts=outputStructureContracts([request('Produce the summary. Emit the named output results from a reusable workflow. results must contain at least 1 record.')]);
 assert.equal(contracts[0].requiredName,true);
 assert.equal(checkOutputStructures(contracts,observations('preview',[3])).status,'FAIL');
 assert.equal(checkOutputStructures(contracts,observations('results',[])).status,'FAIL');
 assert.equal(checkOutputStructures(contracts,observations('results',[3])).status,'PASS');
 const onlyPresence=outputStructureContracts([request('Emit results from a reusable workflow.')]);
 assert.equal(checkOutputStructures(onlyPresence,observations('results',[])).status,'BLOCKED');
});

test('trace checks show lost matching files without treating every empty result as a defect',()=>{
 const contracts=outputStructureContracts([request('Select files ending _R1.txt. Map to [ID, String]. Emit selected from a reusable workflow.')]);
 const publicObservation=observations('selected',[]);
 const sourcePath='main.nf',sourceSha256='source-hash';
 const trace=(binding:string,line:number,values:unknown[])=>({location:{binding,source_file:sourcePath,source_sha256:sourceSha256,source_location:`L${line}-L${line}`,workflow:'PUBLIC_FLOW'},values,count:values.length,truncated:false,scope:'channel'});
 const observed={...publicObservation,interfaces:[{name:'PUBLIC_FLOW',sourcePath,sourceSha256,sections:[{type:'emit_section',entries:[{name:'selected'}]}],bindings:[
  {name:'delivered',value:'read_deliveries()',startLine:3,endLine:3},
  {name:'kept',value:"delivered.filter { paths -> paths.toString().endsWith('_R1.txt') }",startLine:4,endLine:4},
  {name:'selected',value:'kept.map { item -> [1, item] }',startLine:5,endLine:5},
 ]}],intermediates:[trace('delivered',3,[[path('s1_R1.txt'),path('s1_R2.txt')]]),trace('kept',4,[])]};
 assert.equal(contracts[0].fileSuffix,'_R1.txt');
 assert.equal(checkOutputStructures(contracts,publicObservation).status,'BLOCKED');
 const failure=checkOutputStructures(contracts,observed);
 assert.equal(failure.status,'FAIL');assert.match(failure.checks[0].issues[0].detail,/s1_R1\.txt/);
 const stale={...observed,intermediates:[{...observed.intermediates[0],truncated:true},observed.intermediates[1]]};
 assert.equal(checkOutputStructures(contracts,stale).status,'BLOCKED');
});

async function fixture(){const root=await mkdtemp(join(tmpdir(),'izs-output-structure-')),cwd=join(root,'project'),state=join(root,'state');await mkdir(cwd);await writeFile(join(cwd,'main.nf'),'workflow {}\n');const ledger=new WorkflowIntentLedger({state});const intent=await ledger.appendRequest('Emit [sample ID, List<Path>] as bundles.');return{root,cwd,state,intent};}
async function native(cwd:string){return{id:'native',sourceHash:await sourceHash(cwd),entry:'main.nf',version:'26.04.6',parser:'v1' as const,mode:'functional' as const,status:'PASS' as const,findings:[],stdout:'',stderr:'',elapsedMs:0};}

test('coordinator automatically observes requested structures and completion rechecks retained data without another launch',async()=>{
 const f=await fixture();let runs=0,captures=0;try{
  const verifier=new WorkflowVerifier({cwd:f.cwd,state:f.state,version:'26.04.6',parser:'v1',goal:'functional',runtime:false,execute:async request=>{runs++;return native(request.cwd);},observe:async()=>{captures++;return{...observations('bundles',[['A',[[path('one')]]]]),execution:await native(f.cwd),candidateSourceSha256:sha(await readFile(join(f.cwd,'main.nf'),'utf8'))};}});
  const result=await verifier.verify({intent:f.intent});assert.equal(result.execution.status,'PASS');assert.equal(result.status,'FAIL');assert.equal(result.outputStructure?.status,'FAIL');assert.deepEqual([runs,captures],[1,1]);
  const completed=await verifier.verify({intent:f.intent,purpose:'completion'});assert.equal(completed.outputStructure?.status,'FAIL');assert.deepEqual([runs,captures],[1,1]);
  const answer=JSON.parse(stagedReply({...completed,identity:{manifest:'large '.repeat(30000)}},12000).content[0].text);assert.equal(answer.outputStructure.status,'FAIL');assert.match(answer.nextAction,/Repair the emitted binding/);
 }finally{await rm(f.root,{recursive:true,force:true});}
});

test('unknown dependencies retain scoped observations without extra execution or false fresh certification',async()=>{
 const f=await fixture();let runs=0,captures=0;try{
  await writeFile(join(f.cwd,'main.nf'),'workflow { evaluate(params.dynamic) }\n');
  const verifier=new WorkflowVerifier({cwd:f.cwd,state:f.state,version:'26.04.6',parser:'v1',goal:'functional',runtime:false,execute:async request=>{runs++;return native(request.cwd);},observe:async()=>{captures++;return{...observations('bundles',[['A',[path('one')]]]),execution:await native(f.cwd),candidateSourceSha256:sha(await readFile(join(f.cwd,'main.nf'),'utf8'))};}});
  await verifier.verify({intent:f.intent});const complete=await verifier.verify({intent:f.intent,purpose:'completion'});assert.deepEqual([runs,captures],[1,1]);assert.equal(complete.outputStructure?.status,'PASS');assert.equal(complete.outputStructure?.evidenceUse,'last_observed');assert.equal(complete.complete,false);assert.equal(complete.evidenceUse,'last_observed');assert.equal(complete.status,'BLOCKED');
 }finally{await rm(f.root,{recursive:true,force:true});}
});

test('stale observations never certify current output structure',async()=>{
 const f=await fixture();try{
  const verifier=new WorkflowVerifier({cwd:f.cwd,state:f.state,version:'26.04.6',parser:'v1',goal:'functional',runtime:false,execute:async request=>native(request.cwd),observe:async()=>({...observations('bundles',[['A',[path('one')]]]),execution:await native(f.cwd),candidateSourceSha256:'stale-source'})});
  const result=await verifier.verify({intent:f.intent});assert.equal(result.execution.status,'PASS');assert.equal(result.outputStructure?.status,'BLOCKED');assert.equal(result.complete,false);
 }finally{await rm(f.root,{recursive:true,force:true});}
});

test('native trace exposes a suffix filter applied to whole file lists',{skip:process.env.RUN_NATIVE!=='1'||process.env.RUN_PARSER!=='1',timeout:60000},async()=>{
 const f=await fixture();
 try{
  await mkdir(join(f.cwd,'inputs'));await writeFile(join(f.cwd,'inputs/example_R1.txt'),'one');await writeFile(join(f.cwd,'inputs/example_R2.txt'),'two');
  const source=`workflow CHOOSE {
    main:
      delivered = channel.of([file('inputs/example_R1.txt'), file('inputs/example_R2.txt')])
      selected = delivered.filter { paths -> paths.toString().endsWith('_R1.txt') }
    emit:
      selected
  }
  workflow { CHOOSE() }
  `;
  await writeFile(join(f.cwd,'main.nf'),source);
  const intent={...f.intent,requests:[request('Select files ending _R1.txt. Emit selected from a reusable workflow.')]};
  const verifier=new WorkflowVerifier({cwd:f.cwd,state:f.state,version:'26.04.6',parser:'v1',goal:'functional',runtime:false,execute:async worker=>validate(worker.cwd,worker.options?.mode,{...worker.options,runtimeHome:join(f.root,'runtime')})});
  const result=await verifier.verify({intent});
  assert.equal(result.executionStatus,'PASS');assert.equal(result.outputStructure?.status,'FAIL');
  assert.match(result.outputStructure!.checks[0].issues[0].detail,/example_R1\.txt/);
  await writeFile(join(f.cwd,'main.nf'),source.replace('delivered.filter','delivered.flatten().filter'));
  const repaired=await verifier.verify({intent});assert.equal(repaired.executionStatus,'PASS');assert.equal(repaired.outputStructure?.status,'PASS');
 }finally{await rm(f.root,{recursive:true,force:true});}
});

test('native PASS with extra nesting fails structure, locates its binding, and passes after a concrete source repair',{skip:process.env.RUN_NATIVE!=='1'||process.env.RUN_PARSER!=='1',timeout:60000},async()=>{
 const f=await fixture(),prior=config.localWorker;config.localWorker=true;
 try{
  await mkdir(join(f.cwd,'inputs'));await writeFile(join(f.cwd,'inputs/one.txt'),'one');await writeFile(join(f.cwd,'inputs/two.txt'),'two');
  const source="workflow DELIVER {\n main:\n bundles = channel.of(['S9', [[file('inputs/one.txt'),file('inputs/two.txt')]]])\n emit:\n bundles\n}\nworkflow { DELIVER() }\n";await writeFile(join(f.cwd,'main.nf'),source);
  const verifier=new WorkflowVerifier({cwd:f.cwd,state:f.state,version:'26.04.6',parser:'v1',goal:'functional',runtime:false,execute:async request=>validate(request.cwd,request.options?.mode,{...request.options,runtimeHome:join(f.root,'runtime')})});
  const failed=await verifier.verify({intent:f.intent});assert.equal(failed.execution.status,'PASS');assert.equal(failed.status,'FAIL');assert.equal(failed.outputStructure?.checks[0].source?.bindingLine,3);assert.match(failed.outputStructure!.checks[0].source!.expression,/\[\[file/);
  await writeFile(join(f.cwd,'main.nf'),source.replace("[[file('inputs/one.txt'),file('inputs/two.txt')]]","[file('inputs/one.txt'),file('inputs/two.txt')]"));const fixed=await verifier.verify({intent:f.intent});assert.equal(fixed.execution.status,'PASS');assert.equal(fixed.outputStructure?.status,'PASS');assert.equal(fixed.complete,false,'structural correctness does not certify scientific completeness');
 }finally{config.localWorker=prior;await rm(f.root,{recursive:true,force:true});}
});

test('shape failure links two preceding RHS bindings in the observed entry and suppresses stale or ambiguous links',{skip:process.env.RUN_PARSER!=='1'},async()=>{
 const f=await fixture(),entry=join(f.cwd,'main.nf');
 const source=[
  'workflow PUBLIC_FLOW {','  main:',"  records = channel.of('a')",
  '  ordered = records.map { it }','  selected = ordered.map { it }',
  '  emit:','  bundles = selected','}','workflow { PUBLIC_FLOW() }','',
 ].join('\n');
 const contracts=outputStructureContracts([request('Emit [sample ID, List<Path>] as bundles.')]);
 const match=async(bytes:string)=>{
  await writeFile(entry,bytes);
  const cst=await inspectNextflow(f.cwd,'main.nf');
  assert.equal(cst.status,'ANALYSED');
  const definition=cst.definitions.find((item:any)=>item.name==='PUBLIC_FLOW');
  return {...definition,sourcePath:'main.nf',sourceSha256:cst.sourceSha256};
 };
 const inspect=async(definition:any,values:unknown[])=>{
  const observation={...observations('bundles',values),interfaces:[definition]};
  const shape=checkOutputStructures(contracts,observation);
  await locateStructureFailures(f.cwd,'main.nf',observation,shape);
  return shape;
 };
 const wrong=[['S1',[[path('one')]]]],correct=[['S1',[path('one')]]];
 try {
  const definition=await match(source),shape=await inspect(definition,wrong);
  const result={status:'FAIL',execution:{status:'PASS'},executionStatus:'PASS',observation:observations('bundles',wrong),outputStructure:shape,coverage:{},checks:[],identity:{}};
  const wire=JSON.parse(stagedReply(result,12000).content[0].text);
  const owned=wire.outputStructure.checks[0].source;
  assert.equal(wire.outputStructure.status,'FAIL');assert.equal(owned.sha256,sha(source));
  assert.deepEqual(owned.upstreamBindings,[
   {name:'ordered',line:4,expression:'  ordered = records.map { it }'},
   {name:'records',line:3,expression:"  records = channel.of('a')"},
  ]);
  assert.equal(owned.bindingLine,5);assert.equal(owned.emitLine,7);
  for(const [values,status] of [[correct,'PASS'],[[],'BLOCKED']] as const){
   const other=await inspect(definition,[...values]);assert.equal(other.status,status);assert.equal(other.checks[0].source,undefined);
  }
  await writeFile(entry,source+'// later edit\n');
  const stale=await inspect(definition,wrong);assert.equal(stale.status,'FAIL');assert.equal(stale.checks[0].source,undefined);

  const repeated=await match(source.replace('  selected =',"  ordered = records.map { [it] }\n  selected ="));
  const duplicate=await inspect(repeated,wrong);assert.equal(duplicate.status,'FAIL');
  assert.equal(duplicate.checks[0].source?.bindingLine,6);assert.equal(duplicate.checks[0].source?.upstreamBindings,undefined);
  const later=await match(source.replace('  ordered = records.map { it }\n  selected = ordered.map { it }','  selected = ordered.map { it }\n  ordered = records.map { it }'));
  const forward=await inspect(later,wrong);assert.equal(forward.status,'FAIL');
  assert.equal(forward.checks[0].source?.bindingLine,4);assert.equal(forward.checks[0].source?.upstreamBindings,undefined);
 }finally{await rm(f.root,{recursive:true,force:true});}
});

test('native failure supplies the next action when output shape remains unobserved',()=>{
 const shape=check('Emit [ID, Path] as bundles.','bundles',[]);
 assert.equal(shape.status,'BLOCKED');
 const failure={status:'FAIL',executionStatus:'FAIL',execution:{status:'FAIL'},checks:[],coverage:{},identity:{},outputStructure:shape};
 const answer=(value:unknown)=>JSON.parse(stagedReply(value,12000).content[0].text);
 assert.match(answer(failure).nextAction,/native failure first/);
 const diagnostic='Repair the rejected expression at main.nf:8 and verify it.';
 const withRepair=answer({...failure,repair:{nextAction:diagnostic}});
 assert.equal(withRepair.native.status,'FAIL');assert.equal(withRepair.outputStructure.status,'BLOCKED');assert.equal(withRepair.nextAction,diagnostic);
});

test('a proven wrapped-row mismatch takes priority over a tentative lineage finding',()=>{
 const text='Emit deliveries as [dataset ID, List<Path>].';
 const rows=[['S1',[path('one')]],['S2',[path('two')]]];
 const wrong=check(text,'deliveries',[rows]);
 assert.equal(wrong.status,'FAIL');
 assert.equal(wrong.checks[0].issues[0].wrappedRows,2);
 assert.equal(check(text,'deliveries',rows).status,'PASS');
 assert.equal(check(text,'deliveries',[[rows[0],['S3','not a file list']]]).checks[0].issues[0].wrappedRows,undefined);
 const value={
  status:'FAIL',execution:{id:'receipt',status:'PASS',mode:'stub',stdout:'',findings:[]},executionStatus:'PASS',
  coverage:{unverified:[]},freshness:{stable:true},outputStructure:wrong,checks:[],identity:{},evidenceUse:'fresh',
  repairFindings:[{code:'ORDERED_SELECTION',status:'INVESTIGATE',source:{path:'main.nf',line:9},detail:'Could not trace upstream arrival.',nextAction:'Investigate arrival first.'}],
 } as unknown as WorkflowVerification;
 const handoff=verificationHandoff(value);
 assert.equal(handoff.finding?.code,'OUTPUT_STRUCTURE_MISMATCH');
 assert.match(handoff.detail,/contains 2 inner tuples/);
 assert.match(handoff.nextAction,/each inner tuple as a row/);
 assert.match(verificationAnswer(value).nextAction,/each inner tuple as a row/);
});

test('compatible public companion clauses retain one authority while exclusions abstain',()=>{
 const text='Include unpaired files if the component returns them. Count each group once. Include any unpaired files the task emits.';
 const rule=completeFileRole(text,true);
 assert.equal(rule?.role,'unpaired');
 assert.equal(text.slice(rule.start,rule.end),'Include any unpaired files the task emits');
 assert.equal(completeFileRole(text+' Do not include unpaired files.',true),undefined);
 assert.equal(completeFileRole(text+' Include unpaired outputs for a different group.',true),undefined);
 const repeated='Include unpaired files only when they are actually emitted. Use the actual reads, including any unpaired files it emits.';
 assert.equal(completeFileRole(repeated,true)?.quote,'including any unpaired files it emits');
 assert.equal(completeFileRole(repeated+' Ignore unpaired files.',true),undefined);
});


test('an explicit actual-artifact delivery has an observable role without forcing a tuple layout',()=>{
 const actual='Emit submitted with the original input records and results with the actual processed records.';
 const contract=outputStructureContracts([request(actual)]).find(item=>item.output==='results');
 assert.equal(contract?.actualArtifactDelivery,true);
 assert.equal(contract?.presenceOnly,true);
 assert.equal(outputStructureContracts([request('Do not emit results with actual processed records.')]).length,0);
 assert.equal(outputStructureContracts([request(actual.replace('with the actual processed records','with a diagnostic summary'))]).length,0);
});
test('equivalent descriptions of nested execution lists agree without merging distinct identity roles',()=>{
 const draft='Emit receipts as [dataset ID, list of processed RISCDs, list of Paths].';
 const equivalent=draft+' Emit receipts as [String dataset ID, List[processed RISCD], List[Path]].';
 const contracts=outputStructureContracts([request(equivalent)]);
 assert.equal(contracts[0].conflict,undefined);
 assert.equal(check(equivalent,'receipts',[['DS1',['execution'],[path('r')]]]).status,'PASS');
 for(const change of ['List[original RISCD]','processed RISCD']){
  assert.ok(outputStructureContracts([request(equivalent.replace('List[processed RISCD]',change))])[0].conflict);
 }
});

test('a per-item row keeps the two file lists apart and never assigns a different port',()=>{
 const text='Read [id, file]. Emit one matches row [id, [A filename], [B filename]] per matching document.';
 const contracts=outputStructureContracts([request(text)]);
 assert.deepEqual(contracts.map(c=>c.output),['matches']);
 const right=[['01',['a'],['b']],['02',['c'],['d']]];
 assert.equal(checkOutputStructures(contracts,observations('matches',right)).status,'PASS');
 assert.equal(checkOutputStructures(contracts,observations('matches',[['01',['a','b']]])).status,'FAIL');
 assert.equal(checkOutputStructures(contracts,observations('notes',right)).status,'BLOCKED');
 for(const s of ['Do not emit one matches row [id, file] per document.','Emit one summary row per document.','Emit one label row [id] if present.'])
  assert.deepEqual(outputStructureContracts([request(s)]),[]);
});
