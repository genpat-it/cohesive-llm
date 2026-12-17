import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,chmod,access,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {validate} from '../src/nextflow.ts';
import {config} from '../src/config.ts';

test('local validation overrides an imported Docker configuration without invoking a container tool',{skip:process.env.RUN_NATIVE!=='1',timeout:60000},async()=>{
 const root=await mkdtemp(join(tmpdir(),'izs-local-runtime-')),cwd=join(root,'project'),bin=join(root,'bin'),called=join(root,'container-tool-invoked');await mkdir(cwd);await mkdir(bin);
 const before={path:process.env.PATH,local:config.localWorker};
 try{
  // A harmless sentinel intercepts any regression; no real Docker is invoked.
  await writeFile(join(bin,'docker'),'#!/usr/bin/env node\nrequire("node:fs").writeFileSync('+JSON.stringify(called)+',"invoked");process.exit(99);\n');await chmod(join(bin,'docker'),0o755);
  process.env.PATH=bin+':'+before.path;config.localWorker=true;
  await writeFile(join(cwd,'nextflow.config'),"docker.enabled = true\n");
  await writeFile(join(cwd,'main.nf'),`process CONTROL {
   container 'example/must-never-run'
   output:
   path 'done.txt'
   script:
   """
   echo local > done.txt
   """
  }
  workflow { CONTROL() }
  `);
  const result=await validate(cwd,'functional',{version:'26.04.6',parser:'v1',runtimeHome:join(root,'runtime')});
  assert.equal(result.status,'PASS',JSON.stringify(result.findings));await assert.rejects(()=>access(called));
 }finally{process.env.PATH=before.path;config.localWorker=before.local;await rm(root,{recursive:true,force:true});}
});
