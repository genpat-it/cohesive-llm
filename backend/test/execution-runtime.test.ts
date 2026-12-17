import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm,chmod,utimes} from 'node:fs/promises';
import {join,dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {localExecutionEnvironment} from '../src/nextflow.ts';
import {WorkflowVerifier} from '../src/workflow-verification.ts';
import {executionRuntime} from '../src/execution-runtime.ts';
import {pythonIO,pythonBindings} from '../src/execution-analysis.ts';
import {evidenceRevision,evidenceMatches} from '../src/tool-evidence.ts';

async function put(root:string,path:string,source:string){await mkdir(dirname(join(root,path)),{recursive:true});await writeFile(join(root,path),source);}
test('bounded Python reads use captured argv; writes are not inputs and dynamic/external access stays unknown',()=>{
 const source="import sys, csv\nwith open(sys.argv[1]) as handle:\n    rows = list(csv.reader(handle))\nwith open(sys.argv[2], 'w') as out:\n    out.write(str(len(rows)))\n";
 const io=pythonIO(source,['count.py','inputs/samples.tsv','results/count.tsv']);assert.deepEqual(io.reads,['inputs/samples.tsv']);assert.deepEqual(io.writes,['results/count.tsv']);assert.deepEqual(io.unknowns,[]);
 for(const code of ["open(sys.argv[1]).read()", "import requests\nrequests.get('https://example.invalid')", "import pandas as pd\npd.read_csv(sys.argv[1])", "import os\nopen(os.getenv('FILE')).read()", "from pathlib import Path\nPath(sys.argv[1]).read_text()", "path=sys.argv[1]\npath=compute()\nopen(path).read()"]){assert.ok(pythonIO(code).unknowns.length,code);}
 for(const code of ["from io import open as read\nread('/etc/hosts').read()", "r = open\nr('/etc/hosts').read()", "getattr(__builtins__,'open')('/etc/hosts').read()", "fns=[open]\nfns[0]('/etc/hosts').read()", "import os as x\nx.stat('/etc/hosts')", "class Reader:\n def read(self): return open('/etc/hosts').read()\nReader().read()", "def run(len):\n len('/etc/hosts').read()\nrun(open)", "def read(): pass\nread=open\nread('/etc/hosts')"]){assert.ok(pythonIO(code,['helper.py','inputs/data']).unknowns.length,code);}
 for(const code of ["import os\nos.read(3,100)", "import os\nm=os\nm.read(3,100)", "import os\nf=open(sys.argv[1])\nf=os\nf.read(3,100)", "λ=open\nλ('/etc/hosts').read()"]){assert.ok(pythonIO(code,['helper.py','inputs/data']).unknowns.length,code);}
});

test('one unambiguous simple process call supplies path bindings without changing source or forcing a wrapper',()=>{
 const source='workflow { COUNT(file(params.input)) }\nprocess COUNT {\n input:\n path sheet\n output:\n path "summary.tsv"\n script:\n """\n python3 ${projectDir}/scripts/count.py "${sheet}" summary.tsv\n """\n}\n';
 const found=pythonBindings(source,{input:'inputs/s.tsv'});assert.deepEqual(found.unknowns,[]);assert.deepEqual(found.bindings,[{path:'./scripts/count.py',argv:['./scripts/count.py','inputs/s.tsv','summary.tsv']}]);
 assert.ok(pythonBindings(source.replace('COUNT(file(params.input))','COUNT(resolveInput())'),{input:'inputs/s.tsv'}).unknowns.length);
});

test('runtime fingerprints measure actual binaries/config; replacing bytes invalidates a cached fingerprint',async()=>{
 const root=await mkdtemp(join(tmpdir(),'izs-runtime-test-'));try{
  const actual=await executionRuntime({cwd:root,version:'26.04.6',parser:'v1',python:true});assert.equal(actual.measured,true);for(const name of ['java','nextflow','python']){assert.match(actual.binaries[name].sha256,/^[a-f0-9]{64}$/);assert.ok(actual.binaries[name].path.startsWith('/'));assert.ok(actual.binaries[name].version);}
  const fake=join(root,'python');const script=(n:number)=>`#!/bin/sh\nprintf '%s\\n' '{"version":"test-${n}","prefix":"/test","base_prefix":"/test"}'\n`;await writeFile(fake,script(1));await chmod(fake,0o700);
  const a=await executionRuntime({cwd:root,version:'26.04.6',parser:'v1',python:true,toolPaths:{python:fake}});await writeFile(fake,script(2));await utimes(fake,new Date(1000),new Date(1000));const b=await executionRuntime({cwd:root,version:'26.04.6',parser:'v1',python:true,toolPaths:{python:fake}});assert.notEqual(a.binaries.python.sha256,b.binaries.python.sha256);assert.equal(b.binaries.python.version,'test-2');
  assert.ok((await executionRuntime({cwd:root,version:'26.04.6',parser:'v1',disabled:true})).unknowns.length);
 }finally{await rm(root,{recursive:true,force:true});}
});

test('helper/parameter/input bytes are closed while proved output writes do not invalidate an execution',async()=>{
 const root=await mkdtemp(join(tmpdir(),'izs-python-closure-'));try{
  await put(root,'main.nf',`params.input = 'inputs/rows.tsv'\nparams.outdir = 'results'\nworkflow {\n COUNT(file(params.input))\n new File("\${params.outdir}/note.txt").text = 'written'\n}\nprocess COUNT {\n input:\n path sheet\n output:\n path 'summary.tsv'\n script:\n """\n python3 \${projectDir}/scripts/count.py "\${sheet}" summary.tsv\n """\n}\n`);
  await put(root,'scripts/count.py',"import sys\nwith open(sys.argv[1]) as handle:\n    value=handle.read()\nwith open(sys.argv[2], 'w') as out:\n    out.write(value)\n");await put(root,'inputs/rows.tsv','A\n');
  const revision=()=>evidenceRevision(root,'26.04.6','v1',undefined,{mode:'functional'}),a=await revision();assert.equal(a.executionCoverage?.reusable,true,JSON.stringify(a.executionCoverage));assert.ok(a.executionCoverage?.inputs.includes('inputs/rows.tsv'));assert.ok(a.dependencies.includes('scripts/count.py'));
  await put(root,'results/note.txt','old output');assert.ok(evidenceMatches(a,await revision()));await put(root,'inputs/rows.tsv','B\n');const b=await revision();assert.equal(evidenceMatches(a,b),false);await put(root,'scripts/count.py',"import sys\nprint('changed')\n");assert.equal(evidenceMatches(b,await revision()),false);
  for(const source of ["workflow { java.nio.file.Files.readAllBytes(java.nio.file.Paths.get('/etc/hosts')) }", "import custom.Reader\nworkflow { Reader.read() }", "workflow { File.newInstance('/etc/hosts').text }", "workflow { 'https://example.invalid'.toURL().text }", "workflow { this.class.classLoader.getResourceAsStream('private') }"]){await put(root,'main.nf',source);assert.equal((await revision()).executionCoverage?.reusable,false,source);}
 }finally{await rm(root,{recursive:true,force:true});}
});

test('Studio remeasures the worker session without inheriting or accepting its recorded command',async()=>{
 const root=await mkdtemp(join(tmpdir(),'izs-runtime-remeasure-'));
 try{
  const cwd=join(root,'project'),state=join(root,'session'),other=join(root,'other');
  await put(cwd,'main.nf','workflow {}\n');
  await mkdir(join(state,'scratch'),{recursive:true});
  const settings={cwd,state,version:'26.04.6',parser:'v1' as const,goal:'functional' as const};
  const source="import {WorkflowVerifier} from "+JSON.stringify(new URL('../src/workflow-verification.ts',import.meta.url).href)+";\n"+
   "console.log(JSON.stringify(await new WorkflowVerifier("+JSON.stringify(settings)+").captureIdentity('functional')));";
  const previous=process.env.IZS_SCRATCH;
  const {stdout}=await promisify(execFile)(process.execPath,['--import','tsx','--input-type=module','-e',source],{
   env:{...process.env,...localExecutionEnvironment(state,process.env)}
  });
  const worker=JSON.parse(stdout);
  assert.equal(worker.executionCoverage.reusable,true,JSON.stringify(worker.executionCoverage));
  const measure=(localWorkerState?:string)=>new WorkflowVerifier({...settings,localWorkerState}).captureIdentity('functional');
  const [same,another,unadjusted]=await Promise.all([measure(state),measure(other),measure()]);
  assert.deepEqual(same.executionRuntime,worker.executionRuntime);
  assert.equal(evidenceMatches(worker,same),true);
  assert.equal(same.repairEnvironmentHash,worker.repairEnvironmentHash);
  assert.equal(process.env.IZS_SCRATCH,previous);
  if(process.platform==='darwin'){
   assert.equal(evidenceMatches(worker,another),false);
   assert.equal(evidenceMatches(worker,unadjusted),false);
   assert.notEqual(same.repairEnvironmentHash,another.repairEnvironmentHash);
  }
  await put(cwd,'main.nf','workflow { println 1 }\n');
  assert.equal(evidenceMatches(worker,await measure(state)),false);
 }finally{await rm(root,{recursive:true,force:true});}
});
