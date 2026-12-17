import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdir,mkdtemp,rm,symlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {nativePipeFailureLine,validate} from '../src/nextflow.ts';
import {verificationHandoff} from '../src/verification-answer.ts';
import type {WorkflowVerification} from '../src/workflow-verification.ts';
import {legacyWorkflowSignatureAction,legacyClosureFanoutAction,flattenedRowAction,processPortSortAction,decoratedChannelSortAction,pathSegmentIterationAction,workflowPublishDirectiveAction,nativePipeOperationAction,valueFanoutAction,configRecordClosureFinding,nativeDiagnostic,collectRowSortAction,createRepairContext,subjectsFor,mapAtCollectedPathAction,fileAtProcessPath,multiChannelMixReceiver,outputBeforeInvocation,waitingTaskInput,processInputReceiverAction} from '../src/repair-context.ts';
import {nativeInvocation} from '../src/repair-location.ts';
import {inspectNextflowText} from '../src/cst.ts';
import type {WorkflowContext,WorkflowContextArgs,WorkflowContextPacket} from '../src/workflow-context.ts';

const validation={id:'native-1',sourceHash:'source',version:'26.04.6',parser:'v1' as const,mode:'stub' as const,status:'FAIL' as const,entry:'main.nf',elapsedMs:10,stdout:'WARN: optional configuration\nERROR ~ Missing process or function joing\n\n-- Check script \'main.nf\' at line: 14\nWARN: secondary warning\n',stderr:'ERROR ~ later secondary error',findings:[{kind:'runtime',status:'FAIL' as const,path:'main.nf',detail:'Full execution failed'}]};

test('scalar error after recursive flatten points to the exact pair expansion',{skip:process.env.RUN_PARSER!=='1'},async()=>{
 const draft='workflow REPORT {\n take:\n records\n main:\n lines = records.map { id, files -> files.collect { file -> [id, file] } }.flatten().map { id, file -> file }\n emit:\n lines\n}\nworkflow { REPORT(channel.empty()) }\n';
 const diagnostic=nativeDiagnostic({...validation,stdout:'ERROR ~ Invalid method invocation `call` with arguments: ticket (org.codehaus.groovy.runtime.GStringImpl) on _closure5 type',stderr:''})!;
 const answer=async(source:string)=>flattenedRowAction(diagnostic,source,await inspectNextflowText(process.cwd(),source,'main.nf'),'main.nf',createHash('sha256').update(source).digest('hex'));
 assert.match(await answer(draft)??'',/main.nf:5.*flatMap.*remove.*flatten/);
 assert.equal(await answer(draft.replace('.flatten()','')),undefined);
 assert.equal(await answer(draft.replace('id, file -> file','file -> file')),undefined);
});

test('a GroupTupleOp collect error can originate in a recursively flattened producer',{skip:process.env.RUN_PARSER!=='1'},async()=>{
 const draft='workflow REPORT {\n take:\n records\n main:\n def items = records.map { id, file -> def label = file.name; return [id, label, file] }.flatten()\n rows = items.groupTuple()\n emit:\n rows\n}\nworkflow { REPORT(channel.empty()) }\n';
 const diagnostic=nativeDiagnostic({...validation,stdout:'ERROR ~ Unknown method invocation `collect` on GroupTupleOp type',stderr:''})!;
 const answer=async(source:string)=>flattenedRowAction(diagnostic,source,await inspectNextflowText(process.cwd(),source,'main.nf'),'main.nf',createHash('sha256').update(source).digest('hex'));
 assert.match(await answer(draft)??'',/main.nf:5.*flatMap.*recursive flatten.*groupTuple/);
 assert.equal(await answer(draft.replace('.flatten()','')),undefined);
});

test('a later take failure points to the exact invalid workflow signature',()=>{
 const source='workflow RECEIPT() {\n take:\n rows\n main:\n rows.view()\n}\n';
 const stderr="ERROR ~ Script compilation error\n- cause: Invalid workflow take @ line 3, column 2.\n-- Check script 'main.nf' at line: 3";
 const diagnosed=nativeDiagnostic({...validation,stdout:stderr,stderr:''})!;
 const sha=createHash('sha256').update(source).digest('hex');
 assert.match(legacyWorkflowSignatureAction(diagnosed,source,'main.nf',sha)??'',/main.nf:1.*workflow RECEIPT \{/);
 assert.equal(legacyWorkflowSignatureAction(diagnosed,source+'\n','main.nf',sha),undefined);
 assert.equal(nativeDiagnostic({...validation,stdout:'DBG file probe\nSamplesheet not found: fixtures/sheet.csv\n',stderr:''})?.message,
  'Samplesheet not found: fixtures/sheet.csv');
});

test('legacy into on a take points to the two consumer bindings',{skip:process.env.RUN_PARSER!=='1'},async()=>{
 const cwd=await mkdtemp(join(tmpdir(),'izs-fanout-control-'));
 try{
  const source='workflow RECEIPT {\n take:\n input_rows\n main:\n input_rows.into { first_rows; second_rows }\n first_rows.view()\n second_rows.view()\n}\nworkflow { RECEIPT(channel.of(1)) }\n';
  const parsed=await inspectNextflowText(cwd,source,'main.nf');
  const error=nativeDiagnostic({...validation,stdout:"Missing process or function into([closure])\n-- Check script 'main.nf' at line: 9",stderr:''})!;
  const sha=createHash('sha256').update(source).digest('hex');
  assert.match(legacyClosureFanoutAction(error,source,parsed,'main.nf',sha)??'',/input_rows.*first_rows and second_rows/);
 }finally{await rm(cwd,{recursive:true,force:true});}
});

test('a process receiver diagnostic preserves the entire declared take across two call forms',{skip:process.env.RUN_PARSER!=='1'},async()=>{
 const program=(invocation:string,extra='')=>`process SCAN {
   input:
     tuple val(key), path(source)
     ${extra}
   output:
     path 'result.txt'
   script:
     'touch result.txt'
 }
 workflow inspect_rows {
   take:
     batches
   main:
     output = ${invocation}
   emit:
     output
 }
 workflow { inspect_rows(channel.empty()) }`;
 const check=async(invocation:string,message:string,extra='')=>{
  const source=program(invocation,extra),tree=await inspectNextflowText(process.cwd(),source,'main.nf');
  const digest=createHash('sha256').update(source).digest('hex');
  const search=invocation.includes('|')?'output = ':'workflow { inspect_rows(';
  const line=source.split('\n').findIndex(line=>line.includes(search))+1;
  const stdout=message+"\n-- Check script 'main.nf' at line: "+line;
  const diagnostic=nativeDiagnostic({...validation,stderr:'',stdout});
  assert.ok(diagnostic);
  return processInputReceiverAction(diagnostic,source,tree,'main.nf',digest);
 };
 const absent='Missing process or function SCAN()';
 const pipe='Process `inspect_rows:SCAN` declares 1 input but was called with 0 arguments';
 for(const [form,diagnostic] of [['batches.SCAN()',absent],['batches | SCAN()',pipe]]){
  const action=await check(form,diagnostic);
  assert.equal(action?.source.line,14);
  assert.match(action?.nextAction??'',/SCAN\(batches\).*tuple val\(key\), path\(source\)/);
 }
 assert.equal(await check('SCAN(batches)',absent),undefined);
 assert.equal(await check('batches.SCAN()',absent,'val other'),undefined);
 assert.equal(await check('arbitrary.SCAN()',absent),undefined);
 assert.equal(await check('batches | SCAN()',pipe.replace('inspect_rows','different_scope')),undefined);
});

test('a native flattened row sort exposes both edits before the explicitly requested buffer',{skip:process.env.RUN_PARSER!=='1'},async()=>{
 const source=`workflow sample_review {
 take:
   rows
 main:
   sorted = rows.collect().map { list -> list.sort { a, b -> a[0] <=> b[0] } }
   windows = sorted.buffer(skip: 1, remainder: true, size: 2)
 emit:
   windows
}
workflow { sample_review(channel.of(['one',file('first.txt')])) }
`;
 const request='Use buffer(size:2,skip:1,remainder:true). Use sample_review taking rows and emit windows. Emit windows as List[[RISCD, Path]].';
 const error="ERROR ~ Cannot compare sun.nio.fs.UnixPath with value 'file' and java.lang.String with value 'key'\n -- Check script 'main.nf' at line: 5";
 const diagnostic=nativeDiagnostic({...validation,stdout:error,stderr:''})!;
 const repair=async (body:string,text=request)=>{
  const tree=await inspectNextflowText(process.cwd(),body,'main.nf');
  return collectRowSortAction(diagnostic,body,tree,'main.nf',createHash('sha256').update(body).digest('hex'),text);
 };
 assert.match(await repair(source)??'',/main\.nf:5.*collect\(flat: false\).*line 6.*sorted\.flatMap \{ rows -> rows \} before \.buffer/);
 assert.equal(await repair(source,request.replace('List[[RISCD, Path]]','[RISCD, Path]')),undefined);
 assert.equal(await repair(source.replace('skip: 1','skip: 2')),undefined);
 assert.equal(await repair(source.replace('rows.collect()','rows.collect(flat: false)')),undefined);
 assert.equal(await repair(source.replace('sorted.buffer','other.buffer')),undefined);
});

test('multi-output repair localizes the whole receiver and a separate output read before invocation',{skip:process.env.RUN_PARSER!=='1'},async()=>{
 const component=`workflow PAIR {
 take:
 incoming
 main:
 left = incoming.map { item -> item }
 right = incoming.map { item -> item * 2 }
 emit:
 left
 right
}
`;
 const snippet=(expression:string)=>component+`workflow {\n ${expression}\n}\n`;
 const sha=(source:string)=>createHash('sha256').update(source).digest('hex');
 const ast=(source:string)=>inspectNextflowText(process.cwd(),source,'main.nf');
 const failure=(message:string)=>nativeDiagnostic({...validation,stdout:message+"\n -- Check script 'main.nf' at line: 12",stderr:''})!;
 const mix=failure('Multi-channel output cannot be applied to operator mix for which argument is already provided');
 const mixed=snippet('PAIR(channel.of(10)).mix(channel.of(12)).view()');
 assert.match(multiChannelMixReceiver(mix,mixed,await ast(mixed),'main.nf',sha(mixed))?.nextAction??'',/main\.nf:12.*PAIR returns named channels \(left, right\)/);
 const selected=mixed.replace(')).mix',')).left.mix');
 assert.equal(multiChannelMixReceiver(mix,selected,await ast(selected),'main.nf',sha(selected)),undefined);
 const missing=failure("Access to 'PAIR.out' is undefined since the workflow 'PAIR' has not been invoked before accessing the output attribute");
 const uninvoked=snippet('PAIR.out.right.view()');
 const tree=await ast(uninvoked);
 assert.match(outputBeforeInvocation(missing,uninvoked,tree,'main.nf',sha(uninvoked))?.nextAction??'',/main\.nf:12.*PAIR\.out\.right.*before PAIR is called/);
 assert.equal(outputBeforeInvocation(missing,uninvoked,tree,'main.nf','stale'),undefined);
 const invoked=snippet('PAIR(channel.of(10)); PAIR.out.right.view()');
 assert.equal(outputBeforeInvocation(missing,invoked,await ast(invoked),'main.nf',sha(invoked)),undefined);
});

test('a zero-submission timeout locates a unique binding in implicit workflow main',{skip:process.env.RUN_PARSER!=='1'},async()=>{
 const text=`process PACKAGE {
 input:
 val payload
 script:
 'true'
}
workflow {
 packets = Channel.from(manifest.records).map { record -> record }
 PACKAGE(packets)
}
`;
 const observed={submitted:0,waiting:[{process:'PACKAGE',openInputs:[0]}]};
 const locate=async(source:string)=>{
  const tree=await inspectNextflowText(process.cwd(),source,'main.nf',false,{deliveryFlow:true});
  return waitingTaskInput({...validation,status:'BLOCKED',entrySourceSha256:tree.sourceSha256,
   findings:[{kind:'timeout',status:'BLOCKED',detail:'Timed out',observed}]},source,tree,'main.nf');
 };
 const waiting=await locate(text);
 assert.equal(waiting?.line,8);
 assert.match(waiting?.expression??'',/^Channel.from\(manifest.records\)/);
 assert.equal(await locate(text.replace(' PACKAGE(packets)',' if (params.enabled) { packets = Channel.of(1) }\n PACKAGE(packets)')),undefined);
});

test('a File at a uniquely scoped Path input advises a conversion while preserving its record',{skip:process.env.RUN_PARSER!=='1'},async()=>{
 const text=`process PACKAGE {
 input:
 tuple val(meta), path(payloads)
 val format
 script:
 'true'
}
workflow BUNDLE {
 take:
 records
 main:
 PACKAGE(records, 'txt')
}
workflow {
 BUNDLE(Channel.of([[id:'one'], [new File('one.txt')]]))
}
`;
 const failed={...validation,stdout:"ERROR ~ Error executing process > 'BUNDLE:PACKAGE (one)'\nCaused by:\n  Not a valid path value type: java.io.File (one.txt)",stderr:''};
 const diagnostic=nativeDiagnostic(failed)!;
 const sha=(source:string)=>createHash('sha256').update(source).digest('hex');
 const tree=await inspectNextflowText(process.cwd(),text,'main.nf');
 const action=fileAtProcessPath(diagnostic,text,tree,'main.nf',sha(text));
 assert.deepEqual(action?.source,{path:'main.nf',line:3,sha256:sha(text),expression:'tuple val(meta), path(payloads)',symbol:'PACKAGE'});
 assert.match(action?.nextAction??'',/BUNDLE:PACKAGE requires Path values in path\(payloads\).*observed java\.io\.File.*\.toPath\(\).*same files, record fields and keys/);
 assert.equal(fileAtProcessPath(diagnostic,text,tree,'main.nf','stale'),undefined);
 assert.equal(fileAtProcessPath({...diagnostic,message:diagnostic.message.replace('BUNDLE:','OTHER:')},text,tree,'main.nf',sha(text)),undefined);
 assert.equal(fileAtProcessPath({...diagnostic,cause:'Not a valid path value type: java.io.File (null)'},text,tree,'main.nf',sha(text)),undefined);
 const ambiguous=text.replace('path(payloads)','path(payloads), path(index)');
 assert.equal(fileAtProcessPath(diagnostic,ambiguous,await inspectNextflowText(process.cwd(),ambiguous,'main.nf'),'main.nf',sha(ambiguous)),undefined);
});

test('a collected Map at a Path input names the receiving declaration and collection',{skip:process.env.RUN_PARSER!=='1'},async()=>{
 const text=`process PACKAGE {
 input:
 tuple val(meta), path(payloads)
 script:
 'true'
}
workflow {
 main:
 rows = Channel.of([[id:'one'], file('one.txt')])
 bundle = rows.collect().map { files -> [[id:'all'],files] }
 PACKAGE(bundle)
}
`;
 const diagnostic=nativeDiagnostic({...validation,stdout:"ERROR ~ Error executing process > 'PACKAGE (one)'\nCaused by:\n  Not a valid path value type: java.util.LinkedHashMap ([id:one])",stderr:''})!;
 const inspect=async(source:string,sha=createHash('sha256').update(source).digest('hex'))=>mapAtCollectedPathAction(diagnostic,source,
  await inspectNextflowText(process.cwd(),source,'main.nf'),'main.nf',sha);
 assert.match(await inspect(text)??'',/main\.nf:10.*bundle collection.*path\(payloads\).*Project the actual file fields/);
 assert.equal(await inspect(text,'stale'),undefined);
 assert.equal(await inspect(text.replace('path(payloads)','path(first), path(second)')),undefined);
 assert.equal(await inspect(text.replace('.collect()','')),undefined);
});

function contextStub(){
 const calls:WorkflowContextArgs[]=[];
 const context={inspect:async(args:WorkflowContextArgs)=>{calls.push(args);const packet:WorkflowContextPacket={protocol:'workflow-context-v1',status:'OBSERVED',scope:'Source only',version:'26.04.6',parser:'v1',summary:'Evidence',items:[{kind:'source',path:'main.nf'}],unknowns:[],omitted:0,fullEvidence:[{kind:'source',path:'main.nf',result:{source:'FULL_SOURCE'}}]};return packet;}} as unknown as WorkflowContext;
 return{calls,context};
}

test('repair chooses the first current native fatal before warnings and later errors',()=>{
 const diagnostic=nativeDiagnostic(validation)!;
 assert.equal(diagnostic.message,'ERROR ~ Missing process or function joing');assert.equal(diagnostic.path,'main.nf');assert.equal(diagnostic.line,14);assert.equal(diagnostic.origin,'native_output');
 assert.ok(!diagnostic.excerpt.includes('later secondary error'));assert.equal(diagnostic.fingerprint.length,64);
 assert.equal(nativeDiagnostic({...validation,status:'BLOCKED',findings:[{kind:'timeout',status:'BLOCKED',detail:'timed out'}]}),undefined);
 assert.equal(nativeDiagnostic({...validation,status:'PASS'}),undefined);
});

test('compiler root cause and source locations remain attached to the fatal',()=>{
 const diagnostic=nativeDiagnostic({...validation,stdout:'ERROR ~ Script compilation error\n- file : main.nf\n- cause: Unexpected input: take\n',stderr:'',findings:[{kind:'compiler',status:'FAIL',path:'main.nf',line:7,detail:'Script compilation error'}]})!;
 assert.equal(diagnostic.cause,'- cause: Unexpected input: take');assert.equal(diagnostic.line,7);assert.ok(diagnostic.excerpt.includes('Unexpected input'));
 const caused=nativeDiagnostic({...validation,stdout:'ERROR ~ Error executing process\nCaused by:\n  command not found\n',stderr:''})!;
 assert.equal(caused.cause,'command not found');
});

test('a null Path failure retains only a unique input tuple warning from the same qualified process',async()=>{
 const warning='WARN: Input tuple does not match tuple declaration in process `REPORT:REVIEW_FILES` -- offending value: example-1\n';
 const fatal="ERROR ~ Error executing process > 'REPORT:REVIEW_FILES (1)'\n\nCaused by:\n  Path value cannot be null\n";
 const failure={...validation,stdout:warning+fatal,stderr:''};
 const packet=await createRepairContext({context:contextStub().context,version:'26.04.6',parser:'v1',validation:failure});
 assert.deepEqual(packet.diagnostic?.inputTuple,{process:'REPORT:REVIEW_FILES',offendingValue:'example-1'});
 assert.equal(packet.diagnostic?.cause,'Path value cannot be null');
 assert.match(packet.nextAction,/channel feeding REPORT:REVIEW_FILES/);
 assert.match(packet.nextAction,/one record containing both in the declared order/);
 for(const stdout of [fatal,warning.replace('REPORT:','OTHER:')+fatal,warning.repeat(2)+fatal,
   warning+fatal.replace('Path value cannot be null','Command terminated')]){
  assert.equal(nativeDiagnostic({...failure,stdout})?.inputTuple,undefined);
 }
 assert.equal(nativeDiagnostic({...failure,status:'PASS'}),undefined);
});

test('a missing output retains a unique missing command from the same task stderr',async()=>{
 const output='Missing output file(s) `report.txt` expected by process `REPORT:BUILD (1)`';
 const prefix="ERROR ~ Error executing process > 'REPORT:BUILD (1)'\n\nCaused by:\n  "+output+'\n\n';
 const stderr='  .command.sh: line 4: example-tool: command not found\n';
 const stdout=prefix+'Command exit status:\n  0\n\nCommand error:\n'+stderr+'\nWork dir:\n  /tmp/control\n';
 const failed={...validation,stdout,stderr:''};
 const packet=await createRepairContext({context:contextStub().context,version:'26.04.6',parser:'v1',validation:failed});
 assert.deepEqual(packet.diagnostic?.missingTaskCommand,{process:'REPORT:BUILD',command:'example-tool',missingOutput:output});
 assert.match(packet.diagnostic?.cause??'',/example-tool: command not found/);
 assert.match(packet.nextAction,/Task REPORT:BUILD reported that example-tool could not run/);
 assert.match(packet.nextAction,/before editing the output declaration/);
 for(const unrelated of [prefix+'Command output:\n'+stderr,prefix+'Command error:\n  (empty)\n',
  prefix+'Command error:\n'+stderr+stderr.replace('example-tool','other-tool'),
  prefix+'Command error:\n  (empty)\nERROR ~ Error executing process\nCommand error:\n'+stderr]){
  const diagnostic=nativeDiagnostic({...failed,stdout:unrelated});
  assert.equal(diagnostic?.cause,output);
  assert.equal(diagnostic.missingTaskCommand,undefined);
 }
 assert.equal(nativeDiagnostic({...failed,status:'PASS'}),undefined);
});

test('a task option is recovered only from the same controlled run and a literal redirected log',async t=>{
 const cwd=await mkdtemp(join(tmpdir(),'ix-task-option-'));t.after(()=>rm(cwd,{recursive:true,force:true}));
 const id='9f00ec29-8569-4bf8-9377-9e34080dd03d',work=join(cwd,'.izs/validation',id,'work/aa/1234567');
 const source='workflow { println "toy" }\n';
 await mkdir(work,{recursive:true});await writeFile(join(cwd,'main.nf'),source);
 await writeFile(join(work,'steps.log'),'undefined option: --mode\nother output\n');
 const stdout="ERROR ~ Error executing process > 'ENTRY:BUILD (demo)'\n\nCaused by:\n  Process terminated with an error exit status (1)\n\n"+
  'Command executed:\n  example-tool --mode 2> "steps.log"\n\nCommand exit status:\n  1\n\nCommand output:\n  (empty)\n\nWork dir:\n  '+work+'\n';
 const failed={...validation,id,entrySourceSha256:createHash('sha256').update(source).digest('hex'),stdout,stderr:''};
 const repair=(receipt=failed)=>createRepairContext({context:contextStub().context,version:'26.04.6',parser:'v1',validation:receipt,cwd});
 assert.match((await repair()).nextAction,/ENTRY:BUILD reported undefined option: --mode/);
 for(const receipt of [{...failed,stdout:stdout.replace('--mode 2>', '--other 2>')},
  {...failed,stdout:stdout.replace('2> "steps.log"','2> "steps.log" 2>&1')},
  {...failed,stdout:stdout.replace(work,cwd)}, {...failed,entrySourceSha256:'changed'}])
  assert.doesNotMatch((await repair(receipt)).nextAction,/reported undefined option/);
 await writeFile(join(work,'steps.log'),join(work,'.command.sh')+': line 3: example-tool: command not found\n');
 const missing={...failed,stdout:stdout.replace('(1)','(127)').replace('\n  1\n','\n  127\n')};
 assert.deepEqual((await repair(missing)).diagnostic?.missingTaskCommand,{process:'ENTRY:BUILD',command:'example-tool'});
 assert.equal((await repair(failed)).diagnostic?.missingTaskCommand,undefined);
 await writeFile(join(cwd,'outside.log'),'undefined option: --mode\n');
 await rm(join(work,'steps.log'));await symlink(join(cwd,'outside.log'),join(work,'steps.log'));
 assert.doesNotMatch((await repair()).nextAction,/reported undefined option/);
});

test('a failed output evaluation localizes the unavailable executable without treating output as task stderr',async()=>{
 const stdout="ERROR ~ Error executing process > 'REPORT:BUILD (demo)'\n\nCaused by:\n  Unable to evaluate output\n\n"+
  'Command executed:\n  example-tool --version | grep version\n\nCommand exit status:\n  1\n\n'+
  'Command output:\n  bash: example-tool: command not found\n\nWork dir:\n  /tmp/control\n';
 const failed={...validation,stdout,stderr:''};
 const packet=await createRepairContext({context:contextStub().context,version:'26.04.6',parser:'v1',validation:failed});
 assert.deepEqual(packet.diagnostic?.missingTaskCommand,{process:'REPORT:BUILD',command:'example-tool',outputEvaluation:true});
 assert.equal(packet.diagnostic?.cause,'bash: example-tool: command not found');
 assert.match(packet.nextAction,/stub-mode output expression/);
 for(const unrelated of [stdout.replace('bash: example-tool','bash: other-tool'),stdout.replace('  1\n','  0\n'),
  stdout.replace('Unable to evaluate output','Unexpected implementation failure')]){
  assert.equal(nativeDiagnostic({...failed,stdout:unrelated})?.missingTaskCommand,undefined);
 }
});

test('progress-only fallback cannot eclipse a bare workflow guard or a scoped arity error',()=>{
 const progress="N E X T F L O W  ~  version 26.04.6\n[ab/123abc] Submitted process > REPORT\n[cd/345] Cached process > LABEL\n";
 const guard='Cohort key demo-1 occurred 4 times; expected two records';
 const detail=progress+guard+'\n[ef/456] Submitted process > OTHER\nWARN: Killing running tasks (1)';
 const failed={...validation,stdout:detail,stderr:'',findings:[{kind:'runtime',status:'FAIL' as const,detail}]};
 const diagnostic=nativeDiagnostic(failed);
 assert.equal(diagnostic?.message,guard);
 assert.doesNotMatch(diagnostic?.excerpt??'',/Submitted process/);
 assert.equal(nativeDiagnostic({...failed,stdout:progress,findings:[{kind:'runtime',status:'FAIL',detail:progress}]}),undefined);
 assert.equal(nativeDiagnostic({...failed,status:'PASS'}),undefined);

 const message='Process `PIPE:REVIEW:WORKER` declares 1 input but was called with 0 arguments';
 const arity=nativeDiagnostic({...failed,stdout:progress+message+"\n-- Check script 'main.nf' at line: 9"});
 assert.equal(arity?.origin,'native_output');
 assert.equal(arity?.message,message);
 assert.equal(arity?.line,9);
 assert.deepEqual(nativeInvocation(arity!),{callee:'WORKER',form:'invalid_arguments'});
 const banner='=======\n  WORKFLOW STATUS\n=======\n  configured_input : inputs\n\n';
 const throughBanner=(text:string)=>nativeDiagnostic({...failed,stdout:progress+banner+text,
  findings:[{kind:'runtime',status:'FAIL',detail:progress+banner+text+'\nPicked up JAVA_TOOL_OPTIONS: settings'}]});
 assert.equal(throughBanner(guard)?.message,guard);
 assert.equal(throughBanner(''),undefined);
 const missingOutput="Access to 'REPORT.out' is undefined since the process 'REPORT' has not been invoked before accessing the output attribute";
 assert.equal(throughBanner(missingOutput+"\n -- Check script 'main.nf' at line: 42")?.line,42);
 assert.equal(throughBanner(missingOutput)?.message,missingOutput);
});

test('receiver diagnostics distinguish native receiver types, member names, and argument types',()=>{
 const variants=[
  ['Unknown method invocation `flatten` on ArrayBag type','flatten','ArrayBag','collection_methods'],
  ['No signature of method: java.util.LinkedList.transpose() is applicable for argument types: (java.lang.String)','transpose','java.util.LinkedList','collection_methods'],
  ['Unknown method invocation `getParentFile` on UnixPath type','getParentFile','UnixPath','path'],
  ['No signature of method: example.ArrayList.join() is applicable for argument types: (java.util.ArrayList)','join','example.ArrayList',undefined],
  ['Missing process or function groupTuple([DataflowStream[?], 0, 2])','groupTuple',undefined,'groupTuple'],
  ['Unknown method invocation `renderRow`','renderRow',undefined,undefined],
  ['Not a valid transpose element at index: 2 -- Offending tuple: (sample, [left], 7)','transpose',undefined,'transpose'],
  ['Invalid method invocation `apply` with arguments [java.util.ArrayList]','apply',undefined,'tuple_nesting'],
 ] as const;
 for(const [message,callee,receiverType,subject]of variants){
  const diagnostic=nativeDiagnostic({...validation,stdout:'\x1b[31mERROR ~ '+message+'\x1b[0m\n',stderr:''})!;
  assert.equal(diagnostic.message,'ERROR ~ '+message);
  assert.equal(nativeInvocation(diagnostic)?.callee,callee);
  assert.equal(nativeInvocation(diagnostic)?.receiverType,receiverType,message);
  assert.equal(subjectsFor(diagnostic,'nearby.collect()',false)[0],subject,message);
 }
});

test('native warnings do not displace an unknown launcher profile or named output diagnosis',async()=>{
 const warning='WARNING: A restricted method in java.lang.System has been called';
 const failed={...validation,stdout:'',stderr:warning,findings:[{kind:'runtime',status:'FAIL' as const,path:'main.nf',detail:warning+"\nN E X T F L O W\nUnknown configuration profile: 'local'"}]};
 const profile=await createRepairContext({context:contextStub().context,version:'26.04.6',parser:'v1',validation:failed});
 assert.match(profile.diagnostic!.message,/Unknown configuration profile/);assert.match(profile.nextAction,/preserve workflow source/);
 assert.equal(nativeDiagnostic({...failed,findings:[{...failed.findings[0],detail:warning}]}),undefined);
 const missing=await createRepairContext({context:contextStub().context,version:'26.04.6',parser:'v1',validation:{...failed,stdout:"Missing workflow output parameter: accepted\n-- Check script 'main.nf' at line: 32"}});
 assert.match(missing.nextAction,/emit: clause for accepted and its corresponding main: binding/);
});

test('repair batches relevant pinned guidance and source, retains full evidence, and keeps the failed goal',async()=>{
 const {calls,context}=contextStub();
 const evidence=Array.from({length:10},(_,i)=>({id:`probe-${i}`,tool:'bash',summary:'s'.repeat(2000)}));
 const packet=await createRepairContext({context,version:'26.04.6',parser:'v1',validation,evidence});
 assert.equal(calls.length,1);assert.deepEqual(calls[0].requests?.[0],{kind:'source',path:'main.nf',startLine:11});
 assert.equal(calls[0].requests?.find(request=>request.kind==='docs'),undefined,'an unresolved custom name is not assigned built-in operator semantics');assert.match(packet.unresolvedQuestion!,/Where is joing declared/);
 assert.deepEqual(calls[0].requests?.find(request=>request.kind==='interface'),{kind:'interface',path:'main.nf',symbol:'joing'});
 assert.equal(packet.nextCheck,'stub');assert.equal(packet.status,'OBSERVED');
 assert.equal(packet.priorProbes.length,4);assert.equal(packet.fullEvidence.filter(record=>record.kind==='prior_evidence').length,10);assert.ok(String(packet.priorProbes[0].summary).length<=800);
 assert.ok(!('fullEvidence' in packet.context!));assert.ok(packet.fullEvidence.some(item=>item.kind==='source'&&(item.result as any).source==='FULL_SOURCE'));
 assert.ok(packet.nextAction.includes('preserve exact scientist requests'));assert.ok(packet.unknowns.some(text=>text.includes('Strict lint is not a required')));
});

test('legacy lint failures recommend preview while unavailable checks do not trigger speculative repair',async()=>{
 const {calls,context}=contextStub();
 const lint=await createRepairContext({context,version:'26.04.6',parser:'v1',validation:{...validation,mode:'lint'}});
 assert.equal(lint.nextCheck,'preview');
 const blocked=await createRepairContext({context,version:'26.04.6',parser:'v1',validation:{...validation,status:'BLOCKED'}});
 assert.equal(blocked.status,'BLOCKED');assert.equal(blocked.diagnostic,undefined);assert.equal(calls.length,1);assert.equal(blocked.nextCheck,undefined);
 const abort=new AbortController();abort.abort();await assert.rejects(()=>createRepairContext({context,version:'26.04.6',parser:'v1',validation,signal:abort.signal}),/Cancelled/);
});

test('the inner native pipe frame overrides the outer caller only for the matching entry and operand',{skip:process.env.RUN_PARSER!=='1'},async()=>{
 const source=`workflow SELECT_ROWS {
 take:
   rows
 main:
   rows
     | collect()
     | view
}
workflow { SELECT_ROWS(channel.of(['b', 2], ['a', 1])) }
`;
 const log=`Parsed script files:
  _nf_script_abcd: /work/main.nf
  _nf_script_1234: /work/component.nf
Caused by: groovy.lang.MissingMethodException: No signature of method: groovyx.gpars.dataflow.DataflowBroadcast.or() is applicable for argument types: (ArrayList)
  at _nf_script_abcd$_runScript_closure1.doCall(_nf_script_abcd:6)
  at _nf_script_abcd$_runScript_closure2.doCall(_nf_script_abcd:9)
`;
 assert.equal(nativePipeFailureLine(log,'/work/main.nf'),6);
 assert.equal(nativePipeFailureLine(log,'/work/component.nf'),undefined);
 assert.equal(nativePipeFailureLine(log.replace('ArrayList','LinkedList'),'/work/main.nf'),undefined);
 const diag=nativeDiagnostic({...validation,stderr:'',stdout:"Missing process or function or([[some_closure]])\n -- Check script 'main.nf' at line: 9"})!;
 const sha=createHash('sha256').update(source).digest('hex');
 const tree=await inspectNextflowText(process.cwd(),source,'main.nf');
 const site={kind:'dataflow_pipe_failure',path:'main.nf',line:6};
 const action=nativePipeOperationAction(diag,source,tree,'main.nf',sha,site);
 assert.equal(action?.source.line,6);
 assert.match(action?.nextAction??'',/invoke \.collect on that channel explicitly/);
 assert.equal(nativePipeOperationAction(diag,source,tree,'main.nf',sha),undefined);
 assert.equal(nativePipeOperationAction(diag,source,tree,'main.nf',sha,{...site,line:9}),undefined);
 const sorted=source.replace('collect()','sort { a, b -> a[0] <=> b[0] }');
 const sortDiag=nativeDiagnostic({...validation,stderr:'',stdout:"Missing process or function sort()\n -- Check script 'main.nf' at line: 6"})!;
 const sortTree=await inspectNextflowText(process.cwd(),sorted,'main.nf');
 const sort=nativePipeOperationAction(sortDiag,sorted,sortTree,'main.nf',createHash('sha256').update(sorted).digest('hex'));
 assert.match(sort?.nextAction??'',/existing comparator.*re-emit the rows/);
});

test('a witnessed value-channel fan-out offers the exact local port while an unrelated recursion stays unresolved',{skip:process.env.RUN_PARSER!=='1'},async()=>{
 const initial=`workflow PRODUCE {
 main:
   rows = channel.of('a','b').first().map { it }
 emit:
   rows
}
workflow {
 PRODUCE()
 PRODUCE.out.rows.into { left; right }
 left.view()
 right.view()
}
`;
 const diag=nativeDiagnostic({...validation,stderr:'',stdout:'ERROR ~ Unexpected error [StackOverflowError]'})!;
 const check=async(source:string)=>valueFanoutAction(diag,source,await inspectNextflowText(process.cwd(),source,'main.nf'),'main.nf',createHash('sha256').update(source).digest('hex'));
 assert.match((await check(initial))?.nextAction??'',/main\.nf:9.*PRODUCE\.out\.rows directly in place of left, right/);
 assert.equal(await check(initial.replace('.out.rows.into','.out.unknown.into')),undefined);
 assert.equal(await check(initial.replace(' PRODUCE()',' // No invocation')),undefined);
 assert.equal(await check(initial.replace(' PRODUCE.out.rows.into { left; right }',' left = PRODUCE.out.rows\n right = left')),undefined);
});

test('the exact ConfigMap closure fix survives the model-facing handoff',{skip:process.env.RUN_PARSER!=='1'},async()=>{
 const source=`workflow {
   mapped = Channel.fromList(params.records)
     .map { sample, lane -> [sample, lane] }
   mapped.view()
 }
`;
 const diag=nativeDiagnostic({...validation,stderr:'',stdout:'ERROR ~ Invalid method invocation `call` with arguments: [sample:one, lane:2] (nextflow.config.ConfigMap) on _closure7 type'})!;
 const digest=createHash('sha256').update(source).digest('hex');
 const tree=await inspectNextflowText(process.cwd(),source,'main.nf');
 const action=configRecordClosureFinding(diag,source,tree,'main.nf',digest,{records:[{sample:'one',lane:2}]});
 assert.equal(action?.source.line,3);
 assert.equal(configRecordClosureFinding(diag,source,tree,'main.nf',digest,{records:[{sample:'different',lane:2}]}),undefined);
 const result={
  status:'FAIL',execution:{id:'receipt',status:'FAIL',mode:'stub',findings:[]},executionStatus:'FAIL',
  coverage:{unverified:[]},freshness:{stable:true},checks:[],evidenceUse:'fresh',
  repair:{diagnostic:diag,nextAction:action?.nextAction,repairFocus:{source:action?.source,invocation:{callee:'call'},facts:[]}},
 } as unknown as WorkflowVerification;
 const reply=verificationHandoff(result);
 const location=reply.finding?.source;
 assert.ok(location);
 assert.equal(location.line,3);
 assert.match(reply.nextAction,/one record and read its named fields/);
});

test('native collect exposes its inner pipe location when the working directory uses the macOS temp alias',{skip:process.env.RUN_NATIVE!=='1',timeout:30000},async t=>{
 const cwd=await mkdtemp('/tmp/izs-pipe-operand-');
 t.after(()=>rm(cwd,{recursive:true,force:true}));
 await writeFile(join(cwd,'main.nf'),`workflow SELECT_ROWS {
 take:
  rows
 main:
  rows
    | map { item -> item }
    | collect()
    | map { items -> items.sort { a, b -> a[0] <=> b[0] } }
    | view
}
workflow { SELECT_ROWS(channel.of(['b', 2], ['a', 1])) }
`);
 const result=await validate(cwd,'stub',{version:'26.04.6',parser:'v1',timeout:20000});
 assert.equal(result.status,'FAIL');
 assert.deepEqual(result.findings.find(finding=>finding.kind==='runtime')?.observed,
  {kind:'dataflow_pipe_failure',path:'main.nf',line:7});
});

test('channel sort follows local bindings and distinguishes a gathered value from a row stream',{skip:process.env.RUN_PARSER!=='1'},async()=>{
 const source=`workflow PRODUCE {
 main:
   rows = channel.of(['b', 2], ['a', 1])
 emit:
   rows
}
workflow ORDER {
 main:
   PRODUCE()
   projected = PRODUCE.out.rows.map { it }
   def gathered = projected.groupTuple()
   sorted = gathered.sort { a, b -> a[0] <=> b[0] }
 emit:
   sorted
}
workflow { ORDER() }
`;
 const failure=(line:number)=>nativeDiagnostic({...validation,stderr:'',stdout:`Missing process or function sort([[closure]])\n -- Check script 'main.nf' at line: ${line}`})!;
 const check=async (text:string,location=12)=>processPortSortAction(failure(location),text,
  await inspectNextflowText(process.cwd(),text,'main.nf'),'main.nf',createHash('sha256').update(text).digest('hex'));
 assert.match(await check(source)??'',/main\.nf:12.*collect\(flat: false\).*existing sort/);
 const collected=source.replace('projected.groupTuple()','projected.collect(flat: false)');
 assert.match(await check(collected)??'',/receiver emits one gathered list/);
 assert.equal(await check(collected.replace('gathered.sort','gathered.map { it[0] }.sort')),undefined);
 assert.equal(await check(source.replace('projected.groupTuple()',"[['a', 1]]")),undefined);
 assert.match(await check(source.replace('PRODUCE.out.rows.map { it }',"channel.of(['a',1])"))??'',/collect complete rows/);
 assert.equal(await check(source,16),undefined);
});

test('a failed channel tuple sort resolves through a direct workflow caller',{skip:process.env.RUN_PARSER!=='1'},async()=>{
 const draft=`workflow ORDER {
 channel.of([key:'b'], [key:'a']).set { records }
 records.map { item -> [item.key, item] }.sort([false]).map { key, item -> item }.view()
}
workflow {
 ORDER()
}
`;
 const diagnostic=nativeDiagnostic({...validation,stderr:'',stdout:"Missing process or function sort([[false]])\n -- Check script 'main.nf' at line: 6"})!;
 const inspect=async (source:string)=>decoratedChannelSortAction(diagnostic,source,
  await inspectNextflowText(process.cwd(),source,'main.nf'),'main.nf',createHash('sha256').update(source).digest('hex'));
 const result=await inspect(draft);
 assert.equal(result?.source.line,3);
 assert.match(result?.nextAction??'',/toSortedList.*flatMap/);
 assert.equal(await inspect(draft.replace('key, item -> item','key, item -> key')),undefined);
 assert.equal(await inspect(draft.replace(' ORDER()\n',' ORDER()\n ORDER()\n')),undefined);
});

test('a reader that receives a root path segment points to the enclosing file loop',{skip:process.env.RUN_PARSER!=='1'},async()=>{
 const draft=`workflow {
 channel.of(tuple('sample', file('input.txt')))
  .flatMap { sample, paths ->
    def values = []
    paths.each { item ->
      values.add(item.text)
    }
    values
  }.view()
}
`;
 const tree=await inspectNextflowText(process.cwd(),draft,'main.nf');
 const hash=createHash('sha256').update(draft).digest('hex');
 const inspect=(name:string)=>pathSegmentIterationAction(nativeDiagnostic({...validation,stderr:'',
  stdout:`ERROR ~ No such file or directory: ${name}\n -- Check script 'main.nf' at line: 6`})!,draft,tree,'main.nf',hash,'/project/work');
 assert.equal(inspect('project')?.source.line,5);
 assert.match(inspect('project')?.nextAction??'',/one-element list/);
 assert.equal(inspect('unrelated.txt'),undefined);
});

test('missing publishDir localizes a workflow misuse and preserves actual process publication',{skip:process.env.RUN_PARSER!=='1'},async()=>{
 const valid=`process WRITER {
 publishDir 'output', mode: 'copy'
 output:
   path 'result.txt'
 script:
   'touch result.txt'
}
workflow {
 WRITER()
 WRITER.out.publishDir('output', mode: 'copy')
}
`;
 const named=(line:number)=>nativeDiagnostic({...validation,stderr:'',stdout:`Missing process or function publishDir([])\n -- Check script 'main.nf' at line: ${line}`})!;
 const check=async(text:string,line:number)=>workflowPublishDirectiveAction(named(line),text,
  await inspectNextflowText(process.cwd(),text,'main.nf'),'main.nf',createHash('sha256').update(text).digest('hex'));
 const action=await check(valid,10);
 assert.equal(action?.source.line,10);
 assert.match(action?.nextAction??'',/remove this workflow-level publishDir call.*Keep the existing channel and its emit/);
 assert.equal(await check(valid,2),undefined);
});
