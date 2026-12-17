import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {tmpdir} from 'node:os';
import {observeProject,inspectObservedWorkflows,planObservationEntry,unexportedEntryBinding} from '../src/observe.ts';
import {groovyStringLiteral} from '../src/runtime-trace.ts';
import {validate} from '../src/nextflow.ts';
import {WorkflowVerifier} from '../src/workflow-verification.ts';
import type {Validation} from '../../shared/types.ts';
test('an observed-channel boundary can be localized at its exact entry assignment',{skip:process.env.RUN_PARSER!=='1'},async t=>{
 const cwd=await mkdtemp(join(tmpdir(),'ix-bound-output-'));t.after(()=>rm(cwd,{recursive:true,force:true}));
 await writeFile(join(cwd,'main.nf'),'workflow {\n  rows = channel.of("x")\n  results = rows.map { it }\n}\n');
 const local=await inspectObservedWorkflows(cwd,'main.nf');
 assert.equal(unexportedEntryBinding(local,'main.nf','results')?.repairSite.line,3);
 assert.equal(unexportedEntryBinding(local,'main.nf','unknown'),undefined);
 assert.equal(unexportedEntryBinding(local,'main.nf'),undefined);
});

const report=`workflow PUBLIC_REPORT {
 take:
 records
 main:
 println 'PUBLIC_WORKFLOW_INVOKED'
 rows = records.map { value -> value }
 absent = Channel.empty()
 emit:
 values = rows
 empty = absent
}
`;
const source=(entry:string)=>`nextflow.enable.dsl=2
def retain(value) { println 'PUBLIC_RETURN_EVALUATED'; return value }
${report}
workflow {
${entry}
}
`;
const count=(text:string,needle:string)=>text.split(needle).length-1;

test('disposable observation and trace bind owned paths even when the candidate defines params',{skip:process.env.RUN_PARSER!=='1'},async t=>{
 const root=await mkdtemp(join(tmpdir(),"izs-observer-quote-$-'-"));
 t.after(()=>rm(root,{recursive:true,force:true}));
 const cwd=join(root,'project'),text=source(" def params = [sample: 'A']\n PUBLIC_REPORT(Channel.of(params.sample))");
 await mkdir(cwd);
 await writeFile(join(cwd,'main.nf'),text);
 let launches=0;
 // Mock only native execution. The real parser and instrumentation build the copy.
 const result=await observeProject(cwd,{evidenceRoot:join(root,'owned'),trace:true,execute:async request=>{
  launches++;
  const injected=await readFile(join(request.cwd,'main.nf'),'utf8');
  const parameters=JSON.parse(await readFile(join(request.cwd,'probe-params.json'),'utf8'));
  assert.deepEqual(parameters,{});
  assert.match(injected,/def params = \[sample:/);
  assert.doesNotMatch(injected,/params\.__izs_/);
  const out=join(request.cwd,'.izs/observed');
  assert.ok(injected.includes(groovyStringLiteral(out)));
  assert.ok(injected.includes(groovyStringLiteral(join(request.cwd,'.izs/observed-traces'))));
  assert.ok(groovyStringLiteral(out).includes('\\$'));
  await mkdir(join(out,'.started'),{recursive:true});
  for(const [output,values]of [['values',['A']],['empty',[]]] as const){
   const record={workflow:'PUBLIC_REPORT',output};
   await writeFile(join(out,`PUBLIC_REPORT__${output}.json`),JSON.stringify({...record,values}));
   await writeFile(join(out,'.started',`PUBLIC_REPORT__${output}.json`),JSON.stringify({...record,subscribed:true}));
  }
  return{id:'synthetic-pass',sourceHash:'synthetic',mode:'functional',version:'26.04.6',parser:'v1',status:'PASS',findings:[],stdout:'',stderr:'',elapsedMs:1};
 }});
 assert.equal(result.status,'OBSERVED',result.detail??result.blockingIssue?.detail);
 assert.equal(launches,1);
 assert.equal(await readFile(join(cwd,'main.nf'),'utf8'),text);
});

test('an exact public output admits a unique nested delivery without invoking it twice',{skip:process.env.RUN_PARSER!=='1'},async t=>{
 const root=await mkdtemp(join(tmpdir(),'izs-nested-output-role-'));
 t.after(()=>rm(root,{recursive:true,force:true}));
 const cwd=join(root,'project'),entry=join(cwd,'main.nf');
 await mkdir(cwd);
 const original=`
workflow INNER {
 main:
 results = channel.of('sample')
 emit:
 results
}
workflow OUTER { INNER() }
workflow { OUTER() }
`;
 await writeFile(entry,original);
 let launches=0;
 const options={evidenceRoot:join(root,'observations'),execute:async(request:any):Promise<Validation>=>{
  launches++;
  const injected=await readFile(join(request.cwd,'main.nf'),'utf8');
  assert.equal(count(injected,'INNER()'),1);
  assert.match(injected,/INNER\.out\.results/);
  const out=join(request.cwd,'.izs/observed');
  await mkdir(join(out,'.started'),{recursive:true});
  const record={workflow:'INNER',output:'results'};
  await writeFile(join(out,'INNER__results.json'),JSON.stringify({...record,values:['sample']}));
  await writeFile(join(out,'.started','INNER__results.json'),JSON.stringify({...record,subscribed:true}));
  return{id:'synthetic-nested-output',sourceHash:'synthetic',mode:'functional',version:'26.04.6',parser:'v1',
   status:'PASS',findings:[],stdout:'',stderr:'',elapsedMs:1};
 }};
 const observed=await observeProject(cwd,{...options,publicOutput:'results'});
 assert.equal(observed.status,'OBSERVED',observed.detail);
 assert.equal(observed.observationCoverage.strategy,'explicit-nested-local-owner');
 assert.equal(launches,1);
 assert.equal(await readFile(entry,'utf8'),original);
 for(const selection of [{},{publicOutput:'other'},{publicOutput:'results',publicOwner:'OUTER'}]){
  assert.equal((await observeProject(cwd,{...options,...selection})).status,'BLOCKED');
 }
 await writeFile(entry,original.replace('workflow OUTER { INNER() }',`workflow SECOND {
 main:
 results = channel.of('other')
 emit:
 results
}
workflow OUTER { INNER(); SECOND() }`));
 assert.equal((await observeProject(cwd,{...options,publicOutput:'results'})).status,'BLOCKED');
 await writeFile(entry,original.replace('workflow OUTER { INNER() }','workflow OUTER { if (params.enabled) INNER() }'));
 assert.equal((await observeProject(cwd,{...options,publicOutput:'results'})).status,'BLOCKED');
 assert.equal(launches,1);
});

test('entry observation plans use CST exits and ignore closure-local returns',{skip:process.env.RUN_PARSER!=='1'},async()=>{
 const cwd=await mkdtemp(join(tmpdir(),'izs-observe-entry-plan-'));
 try{
  const cases=[
   {body:" PUBLIC_REPORT(Channel.of('A', 'B'))\n return retain([values: PUBLIC_REPORT.out.values])",strategy:'evaluate-return-once-then-observe'},
   {body:" PUBLIC_REPORT(Channel.of('A', 'B'))\n return",strategy:'before-bare-return'},
   {body:" return PUBLIC_REPORT(Channel.of('A', 'B'))",strategy:'evaluate-return-once-then-observe'},
   {body:" PUBLIC_REPORT(Channel.of('A', 'B').map { value -> return value })",strategy:'reachable-entry-end'},
   {body:" if (false) return\n PUBLIC_REPORT(Channel.of('A'))",strategy:'observe-guard-continuation'},
  ];
  for(const item of cases){const text=source(item.body);await writeFile(join(cwd,'main.nf'),text);const analysis:any=await inspectObservedWorkflows(cwd);const plan=planObservationEntry(text,analysis.entryNode,analysis.targets,'CAPTURE()','fresh_result');assert.equal(plan.status,'SUPPORTED',JSON.stringify(plan));if(plan.status==='SUPPORTED')assert.equal(plan.strategy,item.strategy);}
  for(const body of [" def sink = null\n sink?.accept(PUBLIC_REPORT(Channel.of('A')))\n if (true) return", " if (false) return\n if (true) PUBLIC_REPORT(Channel.of('A'))"," if (true) PUBLIC_REPORT(Channel.of('A'))"," PUBLIC_REPORT(Channel.of('A'))\n return\n return"]){const text=source(body);await writeFile(join(cwd,'main.nf'),text);const analysis:any=await inspectObservedWorkflows(cwd);assert.equal(planObservationEntry(text,analysis.entryNode,analysis.targets,'CAPTURE()','fresh_result').status,'UNSUPPORTED');}
 }finally{await rm(cwd,{recursive:true,force:true});}
});

for(const [name,body,trace]of [
 ['expression return'," PUBLIC_REPORT(Channel.of('A', 'B'))\n return retain([values: PUBLIC_REPORT.out.values])",false],
 ['bare return'," PUBLIC_REPORT(Channel.of('A', 'B'))\n return",false],
 ['returned invocation with tracing'," return PUBLIC_REPORT(Channel.of('A', 'B'))",true],
] as const)test(`native observation preserves ${name} and captures both nonempty and empty outputs`,{skip:process.env.RUN_NATIVE!=='1'||process.env.RUN_PARSER!=='1',timeout:90000},async()=>{
 const root=await mkdtemp(join(tmpdir(),'izs-observe-return-')),cwd=join(root,'project');await mkdir(cwd);
 const text=source(body);
 try{
  await writeFile(join(cwd,'main.nf'),text);
  const original=await validate(cwd,'functional',{version:'26.04.6',parser:'v1',runtimeHome:join(root,'native')});assert.equal(original.status,'PASS',JSON.stringify(original));
  const observed=await observeProject(cwd,{version:'26.04.6',parser:'v1',mode:'functional',trace,evidenceRoot:join(root,'observations'),execute:request=>validate(request.cwd,request.options.mode as Validation['mode'],{...request.options,runtimeHome:join(root,'native')})});
  assert.equal(observed.status,'OBSERVED',JSON.stringify(observed));assert.deepEqual(observed.observations.find((o:any)=>o.output==='values').values,['A','B']);assert.deepEqual(observed.observations.find((o:any)=>o.output==='empty').values,[]);
  assert.equal(observed.observationCoverage.complete,true);assert.equal(observed.observationCoverage.outputs.length,2);assert.ok(observed.observationCoverage.outputs.every((o:any)=>o.subscribed&&o.captured));
  assert.equal(count(original.stdout,'PUBLIC_WORKFLOW_INVOKED'),1);assert.equal(count(observed.execution.stdout,'PUBLIC_WORKFLOW_INVOKED'),1);
  assert.equal(count(observed.execution.stdout,'PUBLIC_RETURN_EVALUATED'),count(original.stdout,'PUBLIC_RETURN_EVALUATED'));
  assert.equal(await readFile(join(cwd,'main.nf'),'utf8'),text);
 }finally{await rm(root,{recursive:true,force:true});}
});

test('partial output capture remains an observer blocker despite native PASS',{skip:process.env.RUN_PARSER!=='1'},async()=>{
 const root=await mkdtemp(join(tmpdir(),'izs-observe-coverage-')),cwd=join(root,'project');await mkdir(cwd);
 try{
  await writeFile(join(cwd,'main.nf'),source(" PUBLIC_REPORT(Channel.of('A'))\n return"));
  const result=await observeProject(cwd,{evidenceRoot:join(root,'observations'),execute:async request=>{
   const out=join(request.cwd,'.izs/observed');await mkdir(join(out,'.started'),{recursive:true});await writeFile(join(out,'PUBLIC_REPORT__values.json'),JSON.stringify({workflow:'PUBLIC_REPORT',output:'values',values:['A']}));await writeFile(join(out,'.started/PUBLIC_REPORT__values.json'),JSON.stringify({workflow:'PUBLIC_REPORT',output:'values',subscribed:true}));
   return{id:'native-pass-partial-capture',sourceHash:'control',version:'26.04.6',parser:'v1',mode:'functional',status:'PASS',findings:[],stdout:'',stderr:'',elapsedMs:1};
  }});
  assert.equal(result.status,'BLOCKED');assert.equal(result.execution.status,'PASS');assert.equal(result.observations.length,1);assert.equal(result.blockingIssue.owner,'observer-adapter');assert.equal(result.blockingIssue.code,'OBSERVATION_RECORDS_UNAVAILABLE');assert.equal(result.observationCoverage.complete,false);
 }finally{await rm(root,{recursive:true,force:true});}
});

test('a failed instrumented run reports observer blockage and retains the actual probe diagnostic',{skip:process.env.RUN_PARSER!=='1'},async t=>{
 const root=await mkdtemp(join(tmpdir(),'izs-observation-probe-failure-'));
 t.after(()=>rm(root,{recursive:true,force:true}));
 const cwd=join(root,'project');
 await mkdir(cwd);
 const candidate=source(" PUBLIC_REPORT(Channel.of('A'))");
 await writeFile(join(cwd,'main.nf'),candidate);
 const result=await observeProject(cwd,{evidenceRoot:join(root,'owned'),execute:async()=>({
  id:'synthetic-failure',sourceHash:'synthetic',mode:'functional',version:'26.04.6',parser:'v1',
  status:'FAIL',findings:[{kind:'runtime',status:'FAIL',detail:'Synthetic probe failure'}],stdout:'',stderr:'Synthetic probe failure',elapsedMs:1,
 })});
 assert.equal(result.status,'BLOCKED');
 assert.equal(result.blockingIssue.code,'OBSERVATION_PROBE_FAILED');
 assert.equal(result.blockingIssue.phase,'observation');
 assert.equal(result.execution.status,'FAIL');
 assert.match(result.execution.stderr,/Synthetic probe failure/);
 assert.equal(await readFile(join(cwd,'main.nf'),'utf8'),candidate);
});

test('large observation copies require exact controller-owned public fixture pins',{skip:process.env.RUN_PARSER!=='1'},async()=>{
 const root=await mkdtemp(join(tmpdir(),'izs-observe-large-fixture-')),cwd=join(root,'project');
 await mkdir(join(cwd,'fixtures'),{recursive:true});
 try{
  const name='public_fixture.dat',bytes=Buffer.alloc(16_874_467,0x43),sha256=createHash('sha256').update(bytes).digest('hex');
  await writeFile(join(cwd,'fixtures',name),bytes);
  await writeFile(join(cwd,'main.nf'),source(" PUBLIC_REPORT(Channel.of('A'))"));
  let calls=0;
  const options={evidenceRoot:join(root,'observations'),execute:async(request:any)=>{
   calls++;
   const copied=await readFile(join(request.cwd,'fixtures',name));
   assert.equal(createHash('sha256').update(copied).digest('hex'),sha256);
   const out=join(request.cwd,'.izs/observed');
   await mkdir(join(out,'.started'),{recursive:true});
   for(const [output,values]of [['values',['A']],['empty',[]]] as const){
    const record={workflow:'PUBLIC_REPORT',output};
    await writeFile(join(out,`PUBLIC_REPORT__${output}.json`),JSON.stringify({...record,values}));
    await writeFile(join(out,'.started',`PUBLIC_REPORT__${output}.json`),JSON.stringify({...record,subscribed:true}));
   }
   return{id:'observer-large-fixture',sourceHash:'control',version:'26.04.6',parser:'v1',mode:'functional',status:'PASS',findings:[],stdout:'',stderr:'',elapsedMs:1} as Validation;
  }};
  const unpinned=await observeProject(cwd,options);
  assert.equal(unpinned.blockingIssue.code,'OBSERVATION_FIXTURE_SIZE_UNSUPPORTED');
  const corrupt=await observeProject(cwd,{...options,pinnedFixtures:[{path:name,sha256:'0'.repeat(64)}]});
  assert.equal(corrupt.blockingIssue.code,'OBSERVATION_INPUT_COPY_MISMATCH');
  assert.equal(calls,0);
  const trusted=await observeProject(cwd,{...options,pinnedFixtures:[{path:name,sha256}]});
  assert.equal(trusted.status,'OBSERVED');
  assert.equal(trusted.observationCoverage.complete,true);
  assert.equal(calls,1);
  const state=join(root,'controller'),base={cwd,state,version:'26.04.6',parser:'v1' as const,goal:'functional' as const,runtime:false as const,
   execute:async(request:any)=>request.cwd.includes('/observations/')?options.execute(request):
    ({id:'untouched',sourceHash:'control',version:'26.04.6',parser:'v1',mode:'functional',status:'PASS',findings:[],stdout:'',stderr:'',elapsedMs:1} satisfies Validation),
  };
  const verifier=new WorkflowVerifier({...base,pinnedFixtures:[{path:name,sha256}]});
  const current=await verifier.verify({channelObservation:true});
  assert.equal(current.executionStatus,'PASS');
  assert.equal(current.observation?.status,'OBSERVED');
  assert.equal(calls,2);
  const changed=new WorkflowVerifier({...base,pinnedFixtures:[{path:name,sha256:'0'.repeat(64)}]});
  const blocked=await changed.verify({channelObservation:true});
  assert.equal(blocked.executionStatus,'PASS');
  assert.equal(blocked.blockingIssue?.code,'OBSERVATION_INPUT_COPY_MISMATCH');
  assert.equal(calls,2);
 }finally{await rm(root,{recursive:true,force:true});}
});

test('conditional entry exit is explicitly unsupported without executing modified source',{skip:process.env.RUN_NATIVE!=='1'||process.env.RUN_PARSER!=='1',timeout:45000},async()=>{
 const root=await mkdtemp(join(tmpdir(),'izs-observe-conditional-')),cwd=join(root,'project');await mkdir(cwd);
 const text=source(" if (false) return\n if (true) PUBLIC_REPORT(Channel.of('A'))");
 try{
  await writeFile(join(cwd,'main.nf'),text);const original=await validate(cwd,'functional',{version:'26.04.6',parser:'v1',runtimeHome:join(root,'native')});assert.equal(original.status,'PASS',JSON.stringify(original));let calls=0;
  const result=await observeProject(cwd,{evidenceRoot:join(root,'observations'),execute:async()=>{calls++;throw Error('Unsupported source must not be instrumented');}});
  assert.equal(result.status,'BLOCKED');assert.equal(result.blockingIssue.category,'unsupported');assert.equal(result.blockingIssue.owner,'observer-adapter');assert.equal(calls,0);assert.equal(await readFile(join(cwd,'main.nf'),'utf8'),text);
 }finally{await rm(root,{recursive:true,force:true});}
});

test('native guarded continuation captures only a workflow invocation that was reached',{skip:process.env.RUN_NATIVE!=='1'||process.env.RUN_PARSER!=='1',timeout:90000},async t=>{
 const root=await mkdtemp(join(tmpdir(),'ix-observe-guard-continuation-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const cwd=join(root,'project');
 await mkdir(cwd);
 const text=source(` data = params.supplied
 if (data == null) {
   log.warn "Input is unavailable."
   return
 }
 PUBLIC_REPORT(Channel.of(data))`);
 await writeFile(join(cwd,'main.nf'),text);
 const native={version:'26.04.6',parser:'v1' as const,runtimeHome:join(root,'native')};
 const observe=(parameters:Record<string,unknown>)=>observeProject(cwd,{...native,mode:'stub',parameters,
  evidenceRoot:join(root,'observations'),execute:request=>validate(request.cwd,'stub',{...request.options,runtimeHome:native.runtimeHome})});
 const missing=await observe({});
 assert.equal(missing.execution?.status,'PASS');
 assert.equal(missing.status,'BLOCKED');
 assert.equal(missing.observationCoverage.strategy,'observe-guard-continuation');
 assert.equal(count(missing.execution.stdout,'PUBLIC_WORKFLOW_INVOKED'),0);
 assert.ok(missing.observationCoverage.outputs.every((row:any)=>!row.subscribed));
 const present=await observe({supplied:'row'});
 assert.equal(present.execution?.status,'PASS');
 assert.equal(present.status,'OBSERVED');
 assert.equal(count(present.execution.stdout,'PUBLIC_WORKFLOW_INVOKED'),1);
 assert.deepEqual(present.observations.find((row:any)=>row.output==='values').values,['row']);
 assert.deepEqual(present.observations.find((row:any)=>row.output==='empty').values,[]);
 assert.equal(await readFile(join(cwd,'main.nf'),'utf8'),text);
});

test('conditionally returning entries capture only publicly emitted ports invoked on all paths',{skip:process.env.RUN_NATIVE!=='1'||process.env.RUN_PARSER!=='1',timeout:120000},async()=>{
 const root=await mkdtemp(join(tmpdir(),'izs-observe-conditional-')),cwd=join(root,'project');
 await mkdir(cwd);
 const native={version:'26.04.6',parser:'v1' as const,runtimeHome:join(root,'native')};
 const execute=(request:any)=>validate(request.cwd,request.options.mode,{...request.options,runtimeHome:native.runtimeHome});
 try{
  for(const stop of [true,false]){
   const text=source(` PUBLIC_REPORT(Channel.of('A', 'B'))\n if (${stop}) return retain('early')\n println 'PUBLIC_FALLTHROUGH'\n return retain('late')`);
   await writeFile(join(cwd,'main.nf'),text);
   const original=await validate(cwd,'stub',native);
   assert.equal(original.status,'PASS',original.stdout+original.stderr);
   const result=await observeProject(cwd,{...native,mode:'stub',evidenceRoot:join(root,'observations'),execute});
   assert.equal(result.status,'OBSERVED',result.detail??result.execution?.stdout);
   assert.equal(result.observationCoverage.strategy,'after-invocations-before-conditional-exit');
   assert.deepEqual(result.observations.find((r:any)=>r.output==='values').values,['A','B']);
   assert.deepEqual(result.observations.find((r:any)=>r.output==='empty').values,[]);
   for(const receipt of [original,result.execution]){
    assert.equal(count(receipt.stdout,'PUBLIC_FALLTHROUGH'),stop?0:1);
    assert.equal(count(receipt.stdout,'PUBLIC_RETURN_EVALUATED'),1);
    assert.equal(count(receipt.stdout,'PUBLIC_WORKFLOW_INVOKED'),1);
   }
   assert.equal(await readFile(join(cwd,'main.nf'),'utf8'),text);
  }
  await writeFile(join(cwd,'main.nf'),"workflow {\n def rows = Channel.of('unpublished')\n return [samples: rows]\n}\n");
  assert.equal((await validate(cwd,'stub',native)).status,'PASS');
  const result=await observeProject(cwd,{...native,mode:'stub',evidenceRoot:join(root,'observations'),execute});
  assert.equal(result.status,'BLOCKED');
  assert.equal(result.observations,undefined);
 }finally{await rm(root,{recursive:true,force:true});}
});
