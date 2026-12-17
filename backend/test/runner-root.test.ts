import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm,chmod} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {tmpdir} from 'node:os';
import {ROOT,config} from '../src/config.ts';
import {launchWorker} from '../src/runner.ts';

/** The actual worker/sandbox executes; only its external JVM boundary is a fixture. */
test('default and explicitly resolved checkout roots both allow worker project and state writes',{
 skip:process.env.RUN_LOCAL_SANDBOX!=='1'||process.platform!=='darwin',timeout:30000,
},async()=>{
 await mkdir(resolve(ROOT,'.runtime'),{recursive:true});
 const root=await mkdtemp(resolve(ROOT,'.runtime/runner-root-')),tools=await mkdtemp(join(tmpdir(),'izs-runner-java-'));
 const before={localWorker:config.localWorker},previous={JAVA_BIN:process.env.JAVA_BIN,NEXTFLOW_JAR:process.env.NEXTFLOW_JAR,IZS_LOCAL_WORKER:process.env.IZS_LOCAL_WORKER};
 try{
  const executable=join(tools,'java-fixture.sh'),jar=join(tools,'nextflow-fixture.jar');await writeFile(jar,'MOCK_NEXTFLOW_JVM');
  await writeFile(executable,'#!/bin/sh\nset -eu\nmkdir -p "$NXF_HOME"\nprintf worker-state-write > "$NXF_HOME/write-control.txt"\nprintf MOCK_JVM_COMPLETED\n');await chmod(executable,0o755);
  config.localWorker=true;process.env.IZS_LOCAL_WORKER='1';process.env.JAVA_BIN=executable;process.env.NEXTFLOW_JAR=jar;
  for(const [name,workerRoot]of [['default',undefined],['explicit',resolve(ROOT)]] as const){
   const cwd=join(root,name,'project'),state=join(root,name,'state');await mkdir(cwd,{recursive:true});await writeFile(join(cwd,'main.nf'),'workflow { }\n');
   const result:any=await launchWorker({kind:'validate',cwd,state,sessionId:'root-'+name,options:{mode:'preview',version:'26.04.6',parser:'v1'}},()=>{},AbortSignal.timeout(12000),workerRoot);
   assert.equal(result.status,'PASS',JSON.stringify(result));assert.match(result.stdout,/MOCK_JVM_COMPLETED/);assert.equal(await readFile(join(state,'nextflow/write-control.txt'),'utf8'),'worker-state-write');
   assert.ok((await readFile(join(state,'worker.sb'),'utf8')).includes('deny file-write*'));
  }
 }finally{Object.assign(config,before);for(const [name,value]of Object.entries(previous))if(value===undefined)delete process.env[name];else process.env[name]=value;await rm(root,{recursive:true,force:true});await rm(tools,{recursive:true,force:true});}
});
