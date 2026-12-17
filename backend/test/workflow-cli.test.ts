import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {tmpdir} from 'node:os';
import {verifyWorkflowPacket} from '../src/cli.ts';
import {WorkflowVerifier} from '../src/workflow-verification.ts';
import {execute,type WorkerRequest} from '../src/worker.ts';
import {sourceHash} from '../src/files.ts';
import {command} from '../src/process.ts';

const checkout=fileURLToPath(new URL('../../',import.meta.url));

test('JSON CLI keeps exploratory checks untrusted and requires explicit local admission of independent checks',async()=>{
 const requests:WorkerRequest[]=[];
 const run=(async(request:WorkerRequest)=>{requests.push(request);return{status:'BLOCKED',complete:false};}) as unknown as typeof execute;
 const check={id:'public-table',kind:'json',path:'results/output.json',expected:{value:2}};
 const result=await verifyWorkflowPacket({project:'/tmp/public-project',checks:[check],forceRun:true},run);assert.ok('complete' in result);assert.equal(result.complete,false);assert.equal(requests[0].kind,'verify');assert.equal(requests[0].options.forceRun,true);assert.equal(requests[0].options.independentChecks,undefined);assert.deepEqual(requests[0].options.checks,[check]);
 await assert.rejects(()=>verifyWorkflowPacket({project:'/tmp/public-project',independentChecks:[check]},run),/explicit trustIndependentChecks/);
 await assert.rejects(()=>verifyWorkflowPacket({project:'/tmp/public-project',independentChecks:[check],trustIndependentChecks:false},run),/explicit trustIndependentChecks/);
 await verifyWorkflowPacket({project:'/tmp/public-project',independentChecks:[check],trustIndependentChecks:true},run);assert.deepEqual(requests[1].options.independentChecks,[check]);
 await assert.rejects(()=>verifyWorkflowPacket({project:'/tmp/public-project',trustedChecks:[check]},run),/Use independentChecks/);
 await assert.rejects(()=>verifyWorkflowPacket({project:'/tmp/public-project',parser:'guess'},run),/parser/);
});

test('worker and actual JSON CLI reuse a fresh compilation receipt without model or native reruns',async()=>{
 const root=await mkdtemp(join(tmpdir(),'izs-workflow-cli-')),cwd=join(root,'project'),state=join(root,'state');await mkdir(cwd);await writeFile(join(cwd,'main.nf'),'workflow {}\n');
 try{
  await mkdir(join(cwd,'inputs'));await writeFile(join(cwd,'inputs','A.fa'),'>A\nAC\n');await writeFile(join(cwd,'inputs','B.fa'),'>B\nGT\n');await writeFile(join(cwd,'params.json'),JSON.stringify({input:'inputs/A.fa'}));await writeFile(join(cwd,'alternate.json'),JSON.stringify({input:'inputs/B.fa'}));
  let native=0;const events:string[]=[];
  const run=async(request:WorkerRequest)=>{native++;return{id:'control',sourceHash:await sourceHash(request.cwd),version:'26.04.6',parser:'v1' as const,mode:'preview' as const,status:'PASS' as const,findings:[],stdout:'',stderr:'',elapsedMs:1};};
  const verifier=new WorkflowVerifier({cwd,state,version:'26.04.6',parser:'v1',goal:'functional',paramsFile:'params.json',execute:run});
  await verifier.verify({compileOnly:true});assert.equal(native,1);
  const result=await execute({kind:'verify',cwd,state,sessionId:'control',options:{version:'26.04.6',parser:'v1',compileOnly:true}},kind=>events.push(kind));
  assert.ok('reused' in result);assert.equal(result.reused,true);assert.equal(result.complete,false);assert.ok(events.includes('workflow_verification'));assert.ok(events.includes('workflow_requirements'));assert.ok(!events.includes('model_call'));
  assert.equal(result.identityRequest.paramsFile,'params.json');assert.equal(result.identityRequest.parameters.input,'inputs/A.fa');
  await new WorkflowVerifier({cwd,state,version:'26.04.6',parser:'v1',goal:'functional',paramsFile:'alternate.json',execute:run}).verify({compileOnly:true});assert.equal(native,2);
  const explicit=await execute({kind:'verify',cwd,state,sessionId:'control',options:{version:'26.04.6',parser:'v1',compileOnly:true,paramsFile:'alternate.json'}},()=>{});
  assert.ok('reused' in explicit);assert.equal(explicit.reused,true);assert.equal(explicit.identityRequest.paramsFile,'alternate.json');assert.equal(explicit.identityRequest.parameters.input,'inputs/B.fa');
  // This control tests receipt reuse, not a ten-second CLI startup promise.
  // Allow runtime identity probes and imports under the parallel native suite.
  const child=await command(process.execPath,['--import','tsx',resolve(checkout,'backend/src/cli.ts'),'verify-workflow'],{cwd:checkout,stdin:JSON.stringify({project:cwd,state,version:'26.04.6',parser:'v1',compileOnly:true}),timeout:30000});
  assert.equal(child.timedOut,false,JSON.stringify(child));assert.equal(child.code,0,child.stderr);const json=JSON.parse(child.stdout);assert.equal(json.reused,true);assert.equal(json.complete,false);assert.equal(json.execution.mode,'preview');assert.equal(json.identityRequest.paramsFile,'params.json');assert.equal(json.identityRequest.parameters.input,'inputs/A.fa');
  const help=await command(process.execPath,['--import','tsx',resolve(checkout,'backend/src/cli.ts'),'verify-workflow','--help'],{cwd:checkout,timeout:30000});assert.equal(help.code,0);assert.ok(JSON.parse(help.stdout).independentChecks.includes('local caller/harness'));
 }finally{await rm(root,{recursive:true,force:true});}
});
