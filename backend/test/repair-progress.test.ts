import test from 'node:test';
import assert from 'node:assert/strict';
import {RepairProgress,recordRepairInvestigation,observedRepairIdentity,repairInvestigationEvidence,scopedRepairIdentity,repairExpressionUnchanged} from '../src/repair-progress.ts';
import {nativeDiagnostic} from '../src/repair-context.ts';
import type {Validation} from '../../shared/types.ts';

test('recurring causal diagnostics redirect after edits and a passing stage clears the signal',()=>{
 const progress=new RepairProgress();
 const result=(call:number,message='Missing process or function get()'):Validation=>({id:String(call),sourceHash:'different-source-'+call,version:'26.10.5',parser:'v2',mode:'functional',status:'FAIL',findings:[{kind:'runtime',status:'FAIL',path:'main.nf',detail:'\nN E X T F L O W\n'+message+'\n -- Check script at line '+call}],stdout:'',stderr:'',elapsedMs:call});
 assert.equal(progress.observe(result(1)),undefined);assert.equal(progress.observe(result(2)),undefined);
 const redirect=progress.observe(result(3));assert.equal(redirect?.missingFunction,'get');assert.equal(redirect?.repeats,3);
 assert.equal(progress.observe(result(4,'Missing process or function sort([closure@45ab])')),undefined);
 progress.observe({...result(5),status:'PASS',findings:[]});assert.equal(progress.observe(result(6)),undefined);
});

test('compiler banners do not collapse different native causes into one stagnation signal',()=>{
 const progress=new RepairProgress();
 const result=(detail:string)=>({version:'26.04.6',parser:'v1',mode:'preview',status:'FAIL',findings:[{kind:'runtime',status:'FAIL',path:'main.nf',detail:'N E X T F L O W ~ version 26.04.6\nERROR ~ Script compilation error\n- cause: '+detail}]} as any);
 assert.equal(progress.observe(result('Unexpected comma')),undefined);
 assert.equal(progress.observe(result('Missing branch label')),undefined);
 assert.equal(progress.observe(result('Unknown workflow output')),undefined);
});
test('alternating native failures cannot evade recovery and preview passes do not erase execution failures',()=>{
 const progress=new RepairProgress();
 let serial=0;
 const result=(message:string,mode:Validation['mode']='stub',status:Validation['status']='FAIL')=>({version:'26.04.6',parser:'v1',mode,status,sourceHash:String(++serial),findings:[{kind:'runtime',status:'FAIL',path:'main.nf',detail:message}]} as Validation);
 const a='Missing process or function toChannel()',b='ERROR ~ Unknown method invocation `getAt` on channel type';
 assert.equal(progress.observe(result(a)),undefined);assert.equal(progress.observe(result(b)),undefined);
 progress.observe(result('', 'preview','PASS'));
 assert.equal(progress.observe(result(a)),undefined);assert.equal(progress.observe(result(b)),undefined);
 assert.equal(progress.observe(result(a))?.repeats,3);assert.equal(progress.observe(result(b))?.repeats,3);
 progress.observe(result('', 'stub','PASS'));assert.equal(progress.observe(result(a)),undefined);
 const other=new RepairProgress();other.observe(result(a));other.observe({...result(a),version:'26.10.5'});assert.equal(other.observe(result(a)),undefined);
});
test('renamed identical compiler entries redirect while changed code and other failures remain distinct',()=>{
 const sample=(entry:string,entrySourceSha256='a'.repeat(64),detail="ERROR ~ Script compilation error\n- cause: Unexpected input: '{' @ line 20, column 10.")=>({version:'26.04.6',parser:'v1',mode:'preview',status:'FAIL',entry,entrySourceSha256,sourceHash:'project-'+entry,findings:[{kind:'runtime',status:'FAIL',path:entry,detail}]} as Validation);
 const p=new RepairProgress();assert.equal(p.observe(sample('tmp/t1.nf')),undefined);assert.equal(p.observe(sample('tmp/t2.nf')),undefined);
 const redirect=p.observe(sample('tmp/t3.nf'));assert.equal(redirect?.renamedEntry,true);assert.equal(redirect?.repeats,3);assert.equal(redirect?.entrySourceSha256,'a'.repeat(64));
 const changed=new RepairProgress();for(let i=0;i<4;i++)assert.equal(changed.observe(sample('tmp/code'+i+'.nf',String(i).repeat(64))),undefined);
 const runtime=new RepairProgress();for(let i=0;i<4;i++)assert.equal(runtime.observe(sample('tmp/runtime'+i+'.nf',undefined,'ERROR ~ Missing required input')),undefined);
 const dependency=new RepairProgress();for(let i=0;i<4;i++){const v=sample('tmp/entry'+i+'.nf');v.findings[0].path='lib/dependency'+i+'.nf';assert.equal(dependency.observe(v),undefined);}
 const cleared=new RepairProgress();cleared.observe(sample('a.nf'));cleared.observe(sample('b.nf'));cleared.observe({...sample('b.nf'),status:'PASS',findings:[]});assert.equal(cleared.observe(sample('c.nf')),undefined);
});

test('staged diagnosis tracks the affected expression and inputs across incidental edits',()=>{
 const result=(line:number)=>({version:'26.04.6',parser:'v1',mode:'stub',status:'FAIL',sourceHash:String(line),stdout:`WARNING: incidental JVM warning\nMissing workflow output parameter: accepted\n-- Check script 'main.nf' at line: ${line}`,findings:[{kind:'runtime',status:'FAIL',path:'main.nf',detail:'WARNING: incidental JVM warning'}]} as Validation);
 const scope=(line:number,input='trusted-inputs',expression='def result = TRIM(input)')=>{
  const diagnostic=nativeDiagnostic(result(line))!;
  return scopedRepairIdentity({id:'focus',version:'26.04.6',parser:'v1',facts:[],evidenceIds:[],unresolvedQuestion:'Which emit is unbound?',source:{line,path:'main.nf',sha256:String(line),declaration:'workflow {',expression:`${line}:     ${expression}`}},diagnostic.fingerprint,input)!;
 };
 const progress=new RepairProgress();
 assert.equal(progress.observe(result(32),scope(32)),undefined);
 assert.equal(progress.observe(result(51),scope(51)),undefined);
 assert.equal(progress.observe(result(52),scope(52,'changed-inputs')),undefined);
 assert.equal(progress.observe(result(53),scope(53,'trusted-inputs','def result = TRIM(validatedInputs)')),undefined);
 const redirect=progress.observe(result(64),scope(64));
 assert.equal(redirect?.diagnostic,'Missing workflow output parameter: accepted');assert.equal(redirect?.repeats,3);
 assert.ok(repairExpressionUnchanged('// independent edit\nworkflow {\n def result = TRIM(input)\n}',scope(32)));
 assert.ok(!repairExpressionUnchanged('workflow {\n def result = TRIM(validatedInputs)\n}',scope(32)));
 assert.ok(!repairExpressionUnchanged('def result = TRIM(input)\ndef result = TRIM(input)',scope(32)));
});

test('locationless progress follows the hypothesis, public obligation and concrete evidence without inventing a native line',()=>{
 const message="ERROR ~ java.lang.StackOverflowError";
 const result={version:'26.04.6',parser:'v1',mode:'stub',status:'FAIL',stdout:message,findings:[{kind:'runtime',status:'FAIL',detail:message}]} as Validation;
 const focus={id:'open',version:'26.04.6',parser:'v1',facts:[],evidenceIds:['native-A'],unresolvedQuestion:'Does the factory take a list?',diagnostic:{message,receiptId:'native-A'},source:{path:'main.nf',sha256:'entry',expression:'No unique failing expression is established.'},hypothesis:{status:'HYPOTHESIS' as const,path:'main.nf',expression:"Channel.fromList(rows.toList())",symbol:'fromList',receiptId:'native-A'}};
 const key=(input='same input',requirements='same obligation',findings='same observed evidence')=>scopedRepairIdentity(focus,nativeDiagnostic(result)!.fingerprint,input,{requirements,findings})!;
 const state=key();assert.equal(state.basis,'HYPOTHESIS');assert.ok(!Object.hasOwn(focus.source,'line'));
 assert.ok(repairExpressionUnchanged("// unrelated edit\n"+focus.hypothesis.expression+' // comment',state));
 assert.ok(!repairExpressionUnchanged('Channel.fromList(changed.toList())',state));
 assert.equal(scopedRepairIdentity({...focus,hypothesis:undefined},'diagnostic','input'),undefined);
 const p=new RepairProgress();
 for(const _ of [1,2])assert.equal(p.observe(result,state),undefined);
 assert.ok(p.observe(result,state)?.detail.includes('HYPOTHESIS'));
 for(const _ of [1,2,3,4])assert.equal(p.observe(result,state),undefined);
 for(const changed of [key('changed input'),key('same input','new instruction'),key('same input','same obligation','new observation')])assert.equal(p.observe(result,changed),undefined);
 const action=(command:string,details:any,question=focus.unresolvedQuestion)=>({message:{content:[{type:'toolCall',id:'call',name:'bash',arguments:{command,investigationQuestion:question,evidenceIds:['native-A']}}]},toolResults:[{toolCallId:'call',details}]});
 assert.deepEqual(repairInvestigationEvidence(action('rg import main.nf',{}),focus),[]);
 const capture={completed:true,version:'26.04.6',parser:'v1',mode:'stub',entrySourcePreview:'Channel.fromList([1])',evidenceHash:'compared-output',probeIdentity:'actual-receipt'};
 const observation=repairInvestigationEvidence(action('nextflow run probe.nf',{nativeCaptures:[capture]}),focus);
 assert.equal(observation.length,1);
 assert.deepEqual(repairInvestigationEvidence(action('nextflow run renamed.nf',{nativeCaptures:[{...capture,id:'new UUID'}]}),focus),observation);
 assert.deepEqual(repairInvestigationEvidence(action('nextflow run probe.nf',{nativeCaptures:[capture]},'Unrelated question'),focus),[]);
 assert.notDeepEqual(repairInvestigationEvidence(action('nextflow run probe.nf',{nativeCaptures:[{...capture,evidenceHash:'different observation'}]}),focus),observation);
 const investigation={key:'state',identity:state,observations:0,observed:new Set<string>()};
 const source=focus.hypothesis.expression;
 const investigate=(command:string,details:any={},code=source)=>recordRepairInvestigation(investigation,focus,action(command,details),code);
 assert.equal(investigate('cat main.nf'),undefined);
 assert.equal(investigate('rg fromList main.nf',{},source+' // reformatted'),undefined);
 assert.equal(investigate('rg fromList main.nf',{},'Channel.of(123)'),undefined);
 assert.equal(investigate('sed -n 1,4p main.nf'),'advisory');
 assert.equal(investigate('wc -l main.nf'),undefined);
 const beforeObservation=observedRepairIdentity(investigation);
 assert.equal(investigate('nextflow run probe.nf',{nativeCaptures:[capture]}),'new-evidence');
 assert.notEqual(observedRepairIdentity(investigation)?.findings,beforeObservation?.findings);
 assert.equal(p.observe(result,observedRepairIdentity(investigation)),undefined);
 assert.equal(investigate('nextflow run renamed.nf',{nativeCaptures:[{...capture,id:'other'}]}),undefined);
 assert.equal(investigate('cat main.nf'),undefined);
 assert.equal(investigate('head main.nf'),'advisory');
 const page=(text:string,offset=0,nextOffset:number|null=null)=>({message:{content:[{type:'toolCall',id:'read',name:'read_tool_evidence',arguments:{part:'native',nativeId:'native-A'}}]},toolResults:[{toolCallId:'read',details:{text,offset,nextOffset,sha256:'receipt-bytes'}}]});
 assert.deepEqual(repairInvestigationEvidence(page('Launching script'),focus),[]);
 const cause='Caused by: java.lang.IllegalStateException';
 assert.equal(repairInvestigationEvidence(page('Banner\n'+cause),focus).length,1);
 assert.deepEqual(repairInvestigationEvidence(page('Banner\n'+cause),focus),repairInvestigationEvidence(page(cause),focus));
 assert.deepEqual(repairInvestigationEvidence(page(cause,5),focus),[]);
});
