import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm,copyFile} from 'node:fs/promises';
import {join,dirname,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {pathToFileURL} from 'node:url';
import {auditControlledInputs,controlledObservationInputIdentity,relocatePublicParameters,observeProject} from '../src/observe.ts';
import {WorkflowVerifier} from '../src/workflow-verification.ts';
import {sourceHash} from '../src/files.ts';
import {ROOT,config} from '../src/config.ts';
import {localSandbox} from '../src/local-sandbox.ts';
import {command} from '../src/process.ts';
import type {Validation} from '../../shared/types.ts';

async function put(root:string,path:string,value:string){await mkdir(dirname(join(root,path)),{recursive:true});await writeFile(join(root,path),value);}
async function native(cwd:string,status:Validation['status']='PASS'):Promise<Validation>{return{id:'untouched-native',sourceHash:await sourceHash(cwd),version:'26.04.6',parser:'v1',mode:'functional',status,findings:status==='FAIL'?[{kind:'runtime',status:'FAIL',detail:'Actual workflow failure: EPERM opening its requested output'}]:[],stdout:'',stderr:'',elapsedMs:1};}
const named=`workflow REPORT {\n take:\n records\n main:\n captured = records.map { it }\n emit:\n rows = captured\n}\nworkflow { REPORT(Channel.of('A', 'B')) }\n`;

test('controlled input audit records public references, relocation and exact copied bytes without inventing consumption obligations',async()=>{
 const home=await mkdtemp(join(tmpdir(),'izs-input-transport-')),source=join(home,'source'),copy=join(home,'copy');try{
  await put(source,'inputs/samples.tsv','sample\tfasta\nA\tinputs/A.fa\nunmatched\tinputs/intentionally-absent.fa\n');await put(source,'inputs/A.fa','>A\nACGT\n');await mkdir(join(copy,'inputs'),{recursive:true});for(const path of ['inputs/samples.tsv','inputs/A.fa'])await copyFile(join(source,path),join(copy,path));
  const original={input:join(source,'inputs/samples.tsv'),outdir:join(source,'results')},relocated=relocatePublicParameters(original,source,copy),audit=await auditControlledInputs(source,copy,original,relocated);
  assert.equal(audit.status,'PARTIAL');assert.equal(audit.parameters.original.input,original.input);assert.equal(audit.parameters.relocated.input,join(copy,'inputs/samples.tsv'));assert.notEqual(audit.parameters.originalSha256,audit.parameters.relocatedSha256);assert.equal(audit.inputs.find(i=>i.path==='inputs/A.fa')?.status,'MATCH');assert.deepEqual(audit.inputs.find(i=>i.path==='inputs/A.fa')?.roles,['referenced']);assert.equal(audit.inputs.find(i=>i.path==='inputs/intentionally-absent.fa')?.status,'MISSING_SOURCE');assert.ok(!audit.inputs.some(i=>i.path==='results'));
  await put(copy,'inputs/A.fa','changed');const mismatch=await auditControlledInputs(source,copy,original,relocated);assert.equal(mismatch.status,'MISMATCH');assert.equal(mismatch.inputs.find(i=>i.path==='inputs/A.fa')?.status,'DIFFERENT');assert.equal(await readFile(join(source,'inputs/A.fa'),'utf8'),'>A\nACGT\n');
 }finally{await rm(home,{recursive:true,force:true});}
});

test('controlled observations match declared directory contents across distinct copy roots',async t=>{
 const root=await mkdtemp(join(tmpdir(),'ix-copied-directory-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const [source,left,right]=['original','copy-left','copy-right'].map(name=>join(root,name));
 for(const project of [source,left,right]){
  await put(project,'fixtures/reads/sub/first.txt','alpha');
  await put(project,'fixtures/reads/second.txt','beta');
 }
 const original={inputdir:join(source,'fixtures/reads'),minRows:2};
 const measure=async(cwd:string,parameters=original)=>{
  const relocated=relocatePublicParameters(parameters,source,cwd);
  const inputAudit=await auditControlledInputs(source,cwd,parameters,relocated);
  return {inputAudit,probeParametersSha256:inputAudit.parameters.relocatedSha256};
 };
 const a=await measure(left),b=await measure(right);
 assert.equal(a.inputAudit.status,'MATCH');
 assert.equal(a.inputAudit.inputs[0]?.kind,'directory');
 assert.notEqual(a.probeParametersSha256,b.probeParametersSha256);
 const identity=controlledObservationInputIdentity(a);
 assert.ok(identity);
 assert.equal(controlledObservationInputIdentity(b),identity);
 assert.notEqual(controlledObservationInputIdentity(await measure(right,{...original,minRows:3})),identity);
 assert.equal(controlledObservationInputIdentity({...b,probeParametersSha256:a.probeParametersSha256}),undefined);
 await put(right,'fixtures/reads/extra.txt','unexpected');
 const changed=await measure(right);
 assert.equal(changed.inputAudit.status,'MISMATCH');
 assert.equal(controlledObservationInputIdentity(changed),undefined);
 await rm(join(left,'fixtures/reads/sub/first.txt'));
 assert.equal((await measure(left)).inputAudit.status,'MISMATCH');
});

test('verification observation uses its owned root and the same execute/signal route; setup errors retain untouched native receipts',async()=>{
 const home=await mkdtemp(join(tmpdir(),'izs-observer-route-')),cwd=join(home,'project'),state=join(home,'state');try{
  await put(cwd,'main.nf','workflow {}\n');const abort=new AbortController(),routes:string[]=[];
  const verifier=new WorkflowVerifier({cwd,state,version:'26.04.6',parser:'v1',goal:'functional',signal:abort.signal,execute:async(request,signal)=>{assert.equal(signal,abort.signal);routes.push(request.sessionId);return native(request.cwd);},observe:async(project,options)=>{assert.equal(project,cwd);assert.equal(options.evidenceRoot,join(state,'workflow/observations'));assert.equal(options.signal,abort.signal);const execution=await options.execute({kind:'validate',cwd,state,sessionId:'observe-control',options:{mode:'functional'}});return{status:'OBSERVED',execution,observations:[{output:'rows',values:['A','B']}]};}});
  const result=await verifier.verify({channelObservation:true});assert.equal(result.executionStatus,'PASS');assert.equal(result.observation.status,'OBSERVED');assert.deepEqual(routes,['workflow-verification','observe-control']);assert.equal(result.blockingIssue,undefined);assert.equal(result.inputAudit?.status,'MATCH');
  const blocked=new WorkflowVerifier({cwd,state:join(home,'blocked-state'),version:'26.04.6',parser:'v1',goal:'functional',execute:r=>native(r.cwd),observe:async()=>{throw Object.assign(Error('EPERM creating observer workspace'),{code:'EPERM'});}});const unavailable=await blocked.verify({channelObservation:true});assert.equal(unavailable.status,'BLOCKED');assert.equal(unavailable.executionStatus,'PASS');assert.equal(unavailable.execution.id,'untouched-native');assert.equal(unavailable.blockingIssue?.category,'infrastructure');assert.equal(unavailable.blockingIssue?.phase,'observation');assert.ok(unavailable.receiptIds.length);
 }finally{await rm(home,{recursive:true,force:true});}
});

test('verifier executes relocated effective public overrides and preserves their input transport audit',async()=>{
 const home=await mkdtemp(join(tmpdir(),'izs-verify-input-audit-')),cwd=join(home,'project');try{
  await put(cwd,'main.nf','workflow {}\n');await put(cwd,'inputs/value.json','{"value":2}');const parameters={input:join(cwd,'inputs/value.json'),outdir:'results'};await put(cwd,'params.json',JSON.stringify(parameters));
  const verifier=new WorkflowVerifier({cwd,state:join(home,'state'),version:'26.04.6',parser:'v1',goal:'functional',paramsFile:'params.json',trustedChecks:[{id:'value',kind:'json',path:'results/value.json',expected:{value:2}}],execute:async request=>{assert.notEqual(request.options.parameters.input,parameters.input);assert.ok(request.options.parameters.input.startsWith(request.cwd+'/'));await put(request.cwd,'results/value.json',await readFile(request.options.parameters.input,'utf8'));return native(request.cwd);}});
  const result=await verifier.verify();assert.equal(result.status,'PASS');assert.equal(result.inputAudit?.status,'MATCH');assert.equal(result.inputAudit?.parameters.original.input,parameters.input);assert.notEqual(result.inputAudit?.parameters.originalSha256,result.inputAudit?.parameters.relocatedSha256);assert.ok(result.inputAudit?.inputs.every(input=>input.status==='MATCH'));assert.equal(await readFile(parameters.input,'utf8'),'{"value":2}');
 }finally{await rm(home,{recursive:true,force:true});}
});

test('native/artifact failures remain failures and cancellation of observation never becomes a source failure',async()=>{
 const home=await mkdtemp(join(tmpdir(),'izs-observer-errors-')),cwd=join(home,'project');try{
  await put(cwd,'main.nf','workflow {}\n');let observed=0;const failed=new WorkflowVerifier({cwd,state:join(home,'native-fail'),version:'26.04.6',parser:'v1',goal:'functional',execute:r=>native(r.cwd,'FAIL'),observe:async()=>{observed++;throw Error('Must not run');}});const nativeFailure=await failed.verify({channelObservation:true});assert.equal(nativeFailure.status,'FAIL');assert.equal(nativeFailure.execution.status,'FAIL');assert.equal(nativeFailure.blockingIssue,undefined);assert.equal(observed,0);
  const artifact=new WorkflowVerifier({cwd,state:join(home,'artifact-fail'),version:'26.04.6',parser:'v1',goal:'functional',trustedChecks:[{id:'value',kind:'json',path:'value.json',expected:{value:2}}],execute:async r=>{await put(r.cwd,'value.json','{"value":3}');return native(r.cwd);},observe:async()=>{throw Error('Observer setup failed');}});const wrong=await artifact.verify({channelObservation:true});assert.equal(wrong.status,'FAIL');assert.equal(wrong.checks[0].status,'FAIL');assert.equal(wrong.blockingIssue,undefined);assert.equal(wrong.observation.blockingIssue.phase,'observation');
  const abort=new AbortController(),cancelled=new WorkflowVerifier({cwd,state:join(home,'cancelled'),version:'26.04.6',parser:'v1',goal:'functional',signal:abort.signal,execute:r=>native(r.cwd),observe:async(_cwd,options)=>{assert.equal(options.signal,abort.signal);abort.abort();throw Error('Cancelled');}});const result=await cancelled.verify({channelObservation:true});assert.equal(result.status,'BLOCKED');assert.equal(result.executionStatus,'PASS');assert.equal(result.blockingIssue?.category,'cancelled');assert.equal(result.blockingIssue?.phase,'observation');assert.equal(result.complete,false);
 }finally{await rm(home,{recursive:true,force:true});}
});

test('native sandbox reproduces global observer EPERM and verifies channels under case state with shared execution routing',{
 skip:process.env.RUN_NATIVE!=='1'||process.env.RUN_PARSER!=='1'||process.env.RUN_LOCAL_SANDBOX!=='1'||process.platform!=='darwin',timeout:90000,
},async()=>{
 const home=await mkdtemp(join(tmpdir(),'izs-observer-seatbelt-')),cwd=join(home,'project'),state=join(home,'state');try{
  await put(cwd,'main.nf',named);const profile=await localSandbox(cwd,state,config.publicSources),module=(name:string)=>pathToFileURL(resolve(ROOT,'backend/src',name)).href;
  const probe=`const {observeProject}=await import(${JSON.stringify(module('observe.ts'))});const {WorkflowVerifier}=await import(${JSON.stringify(module('workflow-verification.ts'))});const {validate}=await import(${JSON.stringify(module('nextflow.ts'))});
const cwd=${JSON.stringify(cwd)},state=${JSON.stringify(state)},abort=new AbortController(),routes=[];
const execute=async(request,signal)=>{if(signal!==abort.signal)throw Error('Cancellation route changed');routes.push(request.sessionId);return validate(request.cwd,request.options.mode,{...request.options,signal,runtimeHome:state+'/nextflow'});};
const old=await observeProject(cwd,{version:'26.04.6',parser:'v1',mode:'functional',signal:abort.signal,evidenceRoot:${JSON.stringify(resolve(ROOT,'.runtime/observations'))},execute});
if(old.blockingIssue?.category!=='infrastructure'||old.blockingIssue?.phase!=='preparation'||!/EPERM|EACCES/.test(old.blockingIssue.detail))throw Error('Old global observer write did not reproduce denial: '+JSON.stringify(old));
const verifier=new WorkflowVerifier({cwd,state,version:'26.04.6',parser:'v1',goal:'functional',signal:abort.signal,execute});const result=await verifier.verify({channelObservation:true});
if(result.status!=='PASS'||result.executionStatus!=='PASS'||result.observation?.status!=='OBSERVED')throw Error('Owned observation failed: '+JSON.stringify(result));
if(JSON.stringify(result.observation.observations[0].values)!==JSON.stringify(['A','B']))throw Error('Wrong actual channel values');
if(routes.length!==2||!result.observation.directory.startsWith(state+'/workflow/observations/'))throw Error('Execution route/workspace changed');
const cancelledAbort=new AbortController();const cancelledVerifier=new WorkflowVerifier({cwd,state:state+'/cancel-control',version:'26.04.6',parser:'v1',goal:'functional',signal:cancelledAbort.signal,execute:async(request,signal)=>{if(signal!==cancelledAbort.signal)throw Error('Cancellation signal was not forwarded');const timer=request.sessionId==='observe'?setTimeout(()=>cancelledAbort.abort(),100):undefined;try{return await validate(request.cwd,request.options.mode,{...request.options,signal,runtimeHome:state+'/cancel-nextflow'});}finally{clearTimeout(timer);}}});const cancelled=await cancelledVerifier.verify({channelObservation:true});if(cancelled.executionStatus!=='PASS'||cancelled.status!=='BLOCKED'||cancelled.blockingIssue?.category!=='cancelled')throw Error('Native observation cancellation lost prior receipt: '+JSON.stringify(cancelled));
console.log(JSON.stringify({old:old.blockingIssue,execution:result.executionStatus,observed:result.observation.status,routes,inputAudit:result.inputAudit.status,cancelled:cancelled.blockingIssue.category}));`;
  const result=await command('/usr/bin/sandbox-exec',['-f',profile.path,process.execPath,'--import','tsx','--input-type=module','-e',probe],{cwd:ROOT,env:{...process.env,IZS_LOCAL_WORKER:'1',NXF_HOME:join(state,'nextflow'),TMPDIR:profile.scratch,IZS_SCRATCH:profile.scratch},timeout:80000});assert.equal(result.code,0,JSON.stringify(result));const receipt=JSON.parse(result.stdout.trim().split('\n').at(-1)!);assert.equal(receipt.old.code,'OBSERVATION_WORKSPACE_UNWRITABLE');assert.equal(receipt.execution,'PASS');assert.equal(receipt.observed,'OBSERVED');assert.equal(await readFile(join(cwd,'main.nf'),'utf8'),named);
 }finally{await rm(home,{recursive:true,force:true});}
});
