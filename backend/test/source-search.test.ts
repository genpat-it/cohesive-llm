import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm,chmod} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {ripgrepBinary} from '../src/source-search.ts';
import {localSandbox} from '../src/local-sandbox.ts';
import {command} from '../src/process.ts';
import {ROOT} from '../src/config.ts';

test('explicit ripgrep configuration is an absolute executable file and never silently falls back',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'izs-rg-config-')),file=join(dir,'rg');
 try{
  await writeFile(file,'#!/bin/sh\nexit 0\n');await chmod(file,0o755);
  assert.equal(await ripgrepBinary({RG_BINARY:file,PATH:''}),file);
  await assert.rejects(()=>ripgrepBinary({RG_BINARY:'rg',PATH:process.env.PATH}),/absolute/);
  await assert.rejects(()=>ripgrepBinary({RG_BINARY:dir,PATH:process.env.PATH}),/executable file/);
  await chmod(file,0o644);await assert.rejects(()=>ripgrepBinary({RG_BINARY:file,PATH:process.env.PATH}),/executable file/);
 }finally{await rm(dir,{recursive:true,force:true});}
});

test('native source search works with a stripped worker PATH and preserves isolation',{
 skip:process.env.RUN_LOCAL_SANDBOX!=='1'||process.platform!=='darwin',timeout:30000,
},async()=>{
 const root=await mkdtemp(resolve(ROOT,'.runtime/source-search-native-')),cwd=join(root,'project'),state=join(root,'state'),references=join(cwd,'references');
 await mkdir(cwd);await mkdir(state);await mkdir(join(references,'library'),{recursive:true});await mkdir(join(references,'.archived'));
 const content='process PUBLIC_SOURCE_MARKER {\n}\n';await writeFile(join(references,'library','main.nf'),content);await writeFile(join(references,'.archived','main.nf'),content);
 const profile=await localSandbox(cwd,state,references),probe=join(cwd,'probe.mts');
 await writeFile(probe,`import {inspectSources} from ${JSON.stringify(resolve(ROOT,'backend/src/sources.ts'))};
import {ripgrepBinary} from ${JSON.stringify(resolve(ROOT,'backend/src/source-search.ts'))};
import {readFile} from 'node:fs/promises';
const cwd=${JSON.stringify(cwd)},references=${JSON.stringify(references)};
const hits=await inspectSources(cwd,{reference:true,query:'PUBLIC_SOURCE_MARKER'},references);
const read=await inspectSources(cwd,{reference:true,path:hits.matches[0].path},references);
const absent=await inspectSources(cwd,{reference:true,query:'MISSING_SOURCE_MARKER'},references);
let privateDenied=false;try{await readFile(${JSON.stringify(resolve(process.env.IZS_READONLY_ORIGIN??ROOT,'data/private/frozen400.jsonl'))});}catch(e){privateDenied=e.code==='EPERM'||e.code==='EACCES';}
let escapeDenied=false;try{await inspectSources(cwd,{reference:true,path:'../outside'},references);}catch{escapeDenied=true;}
console.log(JSON.stringify({binary:await ripgrepBinary(),hits,read,absent,privateDenied,escapeDenied}));`);
 try{
  const result=await command('/usr/bin/sandbox-exec',['-f',profile.path,process.execPath,'--import','tsx',probe],{cwd:ROOT,env:{...process.env,PATH:'/usr/bin:/bin',RG_BINARY:undefined,HOME:state,TMPDIR:profile.scratch},timeout:20000});
  assert.equal(result.code,0,result.stderr);const actual=JSON.parse(result.stdout);
  assert.equal(actual.binary,resolve(ROOT,'.tools/bin/rg'));
  assert.equal(actual.hits.matches.length,1);assert.equal(actual.hits.matches[0].path,'library/main.nf');
  assert.equal(actual.read.source,content);assert.deepEqual(actual.absent.matches,[]);assert.equal(actual.privateDenied,true);assert.equal(actual.escapeDenied,true);
  assert.equal(await readFile(join(references,'library','main.nf'),'utf8'),content);
 }finally{await rm(root,{recursive:true,force:true});}
});
