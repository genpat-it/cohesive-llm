import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {config} from '../src/config.ts';
import {scoreFrozenAssertions} from '../src/frozen-score.ts';
import {validate} from '../src/nextflow.ts';
import {observeProject} from '../src/observe.ts';
import {checkOutputStructures,outputStructureContracts} from '../src/output-structure.ts';
import {additiveDeliveryPort,deliveryPorts} from '../src/public-delivery-ports.ts';
import {nativeDiagnostic} from '../src/repair-context.ts';
import {unavailableLogSearch} from '../src/shell-tool.ts';
import {observedWorkflowFindings} from '../src/workflow-findings.ts';
import {createWorkflowContext} from '../src/workflow-context.ts';

const digest=(bytes:string|Buffer)=>createHash('sha256').update(bytes).digest('hex');
const requests=(text:string)=>[{id:'request-1',text,sha256:digest(text)}];
const execution={status:'PASS',version:'26.04.6',mode:'stub'};

test('named CST callees control multiline operator ordering',()=>{
 const names=['flatMap','groupTuple','map'];
 const calls=names.map((name,index)=>({inWorkflow:true,endByte:index+1,callee:{name},function:name==='map'?'left.groupTuple()\n':name}));
 const evidence={source:'workflow {}',tree:{status:'ANALYSED',calls},fixtureVerified:true,observationSourceMatches:true};
 const assertion={kind:'cst_operator_sequence',expected:names};
 assert.equal(scoreFrozenAssertions([assertion],evidence)[0].status,'PASS');
 assert.equal(scoreFrozenAssertions([{...assertion,expected:['map','groupTuple']}],evidence)[0].status,'FAIL');
 assert.equal(scoreFrozenAssertions([assertion],{...evidence,tree:{status:'PARTIAL',calls:calls.slice(0,2)}})[0].status,'BLOCKED');
});

test('strict join errors take precedence over task submission output',()=>{
 const log='[2f/e36fc9] Submitted process > Q\nJoin mismatch for the following entries:\n- key=left values=\n- key=right values=\nWARN: Killing running tasks (4)';
 const failure={status:'FAIL',stdout:log,findings:[{kind:'runtime',status:'FAIL',detail:log}]};
 const diagnostic=nativeDiagnostic(failure);
 assert.match(diagnostic?.message??'',/^Join mismatch/);
 assert.equal(diagnostic?.cause,'Native reported keys: left, right');
 assert.match(nativeDiagnostic({...failure,stdout:'Detected join operation duplicate emission on left channel -- offending element: key=A'})?.message??'',/duplicate emission/);
 assert.equal(nativeDiagnostic({...failure,status:'PASS'}),undefined);
});

test('legacy emit alias failure offers a one-line assignment repair',{skip:process.env.RUN_PARSER!=='1'},async()=>{
 const root=await mkdtemp(join(tmpdir(),'izs-emit-alias-')),project=join(root,'project'),state=join(root,'state');
 const source="workflow RETAIN {\n main:\n accepted = channel.of('A')\n emit:\n selected_reads: accepted\n}\nworkflow { RETAIN() }\n";
 const context=createWorkflowContext({cwd:project,state,publicSources:config.publicSources,version:'26.04.6',parser:'v1'});
 try{
  await mkdir(project);
  const entry=join(project,'main.nf');await writeFile(entry,source);
  const stderr=`ERROR ~ Script compilation error\n- file : ${entry}\n- cause: Unknown execution scope 'selected_reads:' @ line 5, column 16.`;
  const result=await context.repair({entry:'main.nf',entrySourceSha256:digest(source),status:'FAIL',mode:'stub',stderr},[]);
  assert.match(result.nextAction,/main\.nf:5.*selected_reads = accepted/);
 }finally{context.close();await rm(root,{recursive:true,force:true});}
});

test('missing log searches qualify only in the same project-local scope',async()=>{
 const root=await mkdtemp(join(tmpdir(),'izs-log-search-'));
 try{
  const command="find state/runs -name 'nextflow.log' 2>/dev/null | head -3";
  assert.deepEqual(await unavailableLogSearch(command,root),{root:'state/runs',filename:'nextflow.log'});
  assert.deepEqual(await unavailableLogSearch(command.replace(' 2>',' -newer main.nf 2>'),root),{root:'state/runs',filename:'nextflow.log'});
  assert.equal(await unavailableLogSearch(command.replace('state/runs','/tmp'),root),undefined);
  assert.equal(await unavailableLogSearch(command+' && echo anything',root),undefined);
  await mkdir(join(root,'state/runs'),{recursive:true});
  assert.equal(await unavailableLogSearch(command,root),undefined);
 }finally{await rm(root,{recursive:true,force:true});}
});

test('a malformed field is reported at its position on the actually observed port',async()=>{
 const intent=requests('Emit rows as [dataset ID, Path].');
 const contracts=outputStructureContracts(intent);
 const observed={status:'OBSERVED',execution,observations:[{workflow:'LIBRARY',output:'files',values:[['DS7',[{__path:'/tmp/file'}]]]}]};
 const findings=await observedWorkflowFindings(observed,checkOutputStructures(contracts,observed),contracts,intent);
 assert.match(findings[0].detail,/LIBRARY\.out\.files; rows was not observed/);
 assert.match(findings[0].detail,/\$\[1\] has list\[1\]/);
 assert.match(findings[0].nextAction,/preserve the component/);
});

test('ordinary branch evidence catches a selected dataset on the wrong named port',async()=>{
 const intent=requests('Use branch to keep DS42 in kept and the other dataset in remainder. Project kept to [dataset ID, files]; retain remainder as the original input tuple. Emit both outputs.');
 const contracts=outputStructureContracts(intent);
 const observation={status:'OBSERVED',execution,observationCoverage:{complete:true},observations:[
  {workflow:'PORTS',output:'kept',values:[] as unknown[]},{workflow:'PORTS',output:'remainder',values:[['DS42',['path']],['DS45',['other']]]},
 ]};
 const findings=await observedWorkflowFindings(observation,checkOutputStructures(contracts,observation),contracts,intent);
 assert.ok(findings.some(finding=>finding.status==='FAIL'&&finding.detail.includes('DS42 was observed on remainder')));
 observation.observations[0].values=[['DS42',['path']]];
 observation.observations[1].values.shift();
 assert.deepEqual(await observedWorkflowFindings(observation,checkOutputStructures(contracts,observation),contracts,intent),[]);
});

test('additive public delivery leaves the paired binding and producer byte-identical',async t=>{
 const port=deliveryPorts[0],source=await readFile(resolve(config.publicSources,'izs',port.path),'utf8').catch(()=>undefined);
 if(!source||digest(source)!==port.sha256)return t.skip('Needs the source revision pinned for this historical delivery.');
 const adapted=additiveDeliveryPort(source,port.producer,'complete_files');
 assert.ok(adapted);
 assert.equal(adapted.replace(/^\s*complete_files = fastp\.out\.qc_reads\n/m,''),source);
 assert.equal(additiveDeliveryPort(adapted,port.producer,'complete_files'),undefined);
});

test('native ordered selection traces only the requested output and witnesses the earlier row',{skip:process.env.RUN_NATIVE!=='1'||process.env.RUN_PARSER!=='1',timeout:90000},async()=>{
 const home=await mkdtemp(join(tmpdir(),'izs-verified-selection-')),root=join(home,'project');
 try{
  await mkdir(root);
  const intent=requests('Use datasets DS42 and DS45. Export only the earliest dataset by ascending dataset ID. Emit pick as [dataset ID, String].');
  const contracts=outputStructureContracts(intent);
  assert.equal(contracts.length,1);
  const run=async(sort:string)=>{
   await writeFile(join(root,'main.nf'),`nextflow.enable.dsl=2
workflow CHOOSE {
 main:
    rows = channel.of(tuple('DS42', 'one'), tuple('DS45', 'two'))
    ordered = rows.toSortedList { a, b -> ${sort} }
    pick = ordered.map { it[0] }
 emit:
    pick
}
workflow { CHOOSE() }
`);
   const result=await observeProject(root,{mode:'stub',version:'26.04.6',parser:'v1',trace:true,traceOutputs:['pick'],evidenceRoot:join(home,'observations'),
    execute:req=>validate(req.cwd,'stub',{...req.options,runtimeHome:join(home,'runtime')})});
   assert.equal(result.status,'OBSERVED',JSON.stringify(result.execution?.findings??result.blockingIssue));
   return result;
  };
  const wrong=await run('b[0] <=> a[0]');
  assert.ok(wrong.intermediates.some((row:any)=>row.location.operator==='toSortedList'&&row.location.role==='input'&&row.count===2),JSON.stringify(wrong.intermediates));
  const check=(observation:any,trace?:any)=>observedWorkflowFindings(observation,checkOutputStructures(contracts,observation),contracts,intent,root,trace);
  assert.equal((await check(wrong)).find(finding=>finding.code==='ORDERED_SELECTION')?.status,'INVESTIGATE');
  assert.match((await check(wrong,wrong)).find(finding=>finding.status==='FAIL')?.detail??'',/selected DS45.*DS42/);
  const right=await run('a[0] <=> b[0]');
  assert.deepEqual(await check(right,right),[]);
 }finally{await rm(home,{recursive:true,force:true});}
});
