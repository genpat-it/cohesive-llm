import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm,chmod} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {shellTool} from '../src/shell-tool.ts';
import {config} from '../src/config.ts';
import type {NativeCapture} from '../src/native-capture.ts';

const quote=(value:string)=>"'"+value.replaceAll("'","'\\''")+"'";
async function fixture(body?:string){
 const root=await mkdtemp(join(tmpdir(),'izs-native-bash-')),cwd=join(root,'project'),state=join(root,'state'),exe=join(root,'bin/java');await mkdir(cwd);await mkdir(join(root,'bin'));
 await writeFile(join(cwd,'main.nf'),'workflow { channel.of(1).collect(flat: false).view() }\n');
 await writeFile(exe,'#!/bin/sh\nset -eu\n'+`case " $* " in *" -version "*) case " $* " in *" -jar "*) printf 'nextflow version 26.04.6\\n';; *) printf 'openjdk version \"24.0.2\"\\njava.home = %s\\n' ${quote(root)};; esac; exit 0;; esac\n`+(body??"printf 'WARN optional message\\nERROR ~ Missing process or function collect\\n-- Check script '\\''main.nf'\\'' at line: 1\\nKEEP\\n'\nprintf 'UNFILTERED_STDERR\\n' >&2\nexit 23\n"));await chmod(exe,0o755);
 const previous=process.env.JAVA_BIN,before=config.localWorker;process.env.JAVA_BIN=exe;config.localWorker=true;
 const captures:NativeCapture[]=[],context={cwd,sessionManager:{getSessionId:()=> 'native-test',getSessionFile:()=>undefined}} as any;
 const tool=shellTool(cwd,undefined,{state,version:'26.04.6',parser:'v1',onNative:capture=>{captures.push(capture);}});
 return{root,cwd,state,captures,tool,run:(command:string,signal?:AbortSignal)=>tool.execute('capture-'+captures.length,{command},signal,undefined,context),close:async()=>{config.localWorker=before;if(previous===undefined)delete process.env.JAVA_BIN;else process.env.JAVA_BIN=previous;await rm(root,{recursive:true,force:true});}};
}

test('filtered and redirected shell output retain actual native failure and immediate pinned repair evidence',{timeout:30000},async()=>{
 const f=await fixture();try{
  const filtered:any=await f.run('nextflow run main.nf | grep KEEP');assert.equal(filtered.structuredContent.exit_code,0,'the original shell pipeline status is preserved');assert.equal(f.captures[0].exitCode,23);assert.equal(f.captures[0].validation.status,'FAIL');assert.equal(f.captures[0].completed,true);
  assert.match(await readFile(f.captures[0].artifacts.stdout,'utf8'),/ERROR ~ Missing process or function collect/);assert.match(await readFile(f.captures[0].artifacts.stderr,'utf8'),/UNFILTERED_STDERR/);
  const feedback=JSON.parse(filtered.content.at(-1).text);assert.equal(feedback.repairs[0].diagnostic.message,'ERROR ~ Missing process or function collect');const docs=feedback.repairs[0].context.items.find((item:any)=>item.kind==='docs');assert.equal(docs.match,'exact_heading');assert.ok(docs.examples.some((example:any)=>example.path.endsWith('collect.nf')));assert.match(docs.sha256,/^[a-f0-9]{64}$/);assert.ok(!JSON.stringify(feedback.repairs).includes('fullEvidence'));
  const redirected:any=await f.run('nextflow run main.nf > requested.log 2>&1');assert.equal(redirected.structuredContent.exit_code,23);assert.equal(f.captures[1].validation.status,'FAIL');assert.match(await readFile(join(f.cwd,'requested.log'),'utf8'),/KEEP/);assert.equal(f.captures[1].repeated,true);assert.equal(redirected.details.repairs[0].unresolved,true);
  const unmasked:any=await f.run('nextflow run main.nf');assert.equal(unmasked.isError,true);assert.equal(unmasked.structuredContent.exit_code,23);assert.ok(unmasked.details.repairs.length);assert.match(unmasked.content.at(-1).text,/Missing process or function collect/);assert.ok(f.captures[0].validation.elapsedMs>=0);
  assert.ok(f.captures[0].argv.includes('-c'));assert.ok(f.captures[0].requestedArgv?.[0]==='run');assert.match(await readFile(f.captures[0].localOnlyConfig!.path,'utf8'),/docker.enabled = false/);
 }finally{await f.close();}
});

test('same-byte renamed compiler probes recur but changed programs and input contents remain distinct',{timeout:30000},async()=>{
 const f=await fixture();try{
  const program='workflow { channel.of(1).collect(flat: false).view() }\n';await writeFile(join(f.cwd,'probe-a.nf'),program);await writeFile(join(f.cwd,'probe-b.nf'),program);
  await f.run('nextflow run probe-a.nf -preview | grep KEEP');await f.run('nextflow run probe-b.nf -preview | grep KEEP');
  assert.ok(f.captures[0].probeIdentity);assert.equal(f.captures[1].probeIdentity,f.captures[0].probeIdentity);assert.equal(f.captures[1].repeated,true);
  await writeFile(join(f.cwd,'probe-b.nf'),program.replace('of(1)','of(2)'));await f.run('nextflow run probe-b.nf -preview | grep KEEP');assert.notEqual(f.captures[2].probeIdentity,f.captures[1].probeIdentity);assert.equal(f.captures[2].repeated,false);
  await writeFile(join(f.cwd,'probe-b.nf'),'workflow { channel.fromPath(params.reads).view() }\n');await mkdir(join(f.cwd,'fixtures'));await writeFile(join(f.cwd,'fixtures/a.fa'),'>A\nAC\n');await writeFile(join(f.cwd,'params.json'),JSON.stringify({reads:'fixtures/a.fa'}));
  await f.run('nextflow run probe-b.nf -preview -params-file params.json | grep KEEP');const prior=f.captures.at(-1)!.probeIdentity;await writeFile(join(f.cwd,'fixtures/a.fa'),'>A\nGG\n');await f.run('nextflow run probe-b.nf -preview -params-file params.json | grep KEEP');assert.ok(prior);assert.notEqual(f.captures.at(-1)!.probeIdentity,prior);
 }finally{await f.close();}
});

test('capture cancellation keeps partial output and terminates the native child group',{timeout:20000},async()=>{
 const f=await fixture('printf BEGIN_NATIVE\nsleep 30 &\nchild=$!\nprintf "%s" "$child" > child.pid\nwait\n');const abort=new AbortController();
 const running=f.run('nextflow run main.nf',abort.signal);void running.catch(()=>{});
 try{
  let child:number|undefined;
  for(let attempt=0;attempt<350;attempt++){try{child=Number(await readFile(join(f.cwd,'child.pid'),'utf8'));if(child)break;}catch{}await new Promise(done=>setTimeout(done,30));}
  assert.ok(child,'fixture native child actually started');abort.abort();await assert.rejects(running,/aborted|cancel/i);
  assert.equal(f.captures.length,1);assert.equal(f.captures[0].validation.status,'BLOCKED');assert.match(await readFile(f.captures[0].artifacts.stdout,'utf8'),/BEGIN_NATIVE/);
  await new Promise(done=>setTimeout(done,100));let stopped=false;try{process.kill(child!,0);const state=spawnSync('/bin/ps',['-o','stat=','-p',String(child)],{encoding:'utf8'});stopped=state.status!==0||state.stdout.trim().startsWith('Z');}catch(error:any){stopped=error.code==='ESRCH';}assert.ok(stopped,'the native descendant must be absent or a terminated zombie, never a running orphan');
 }finally{abort.abort();await running.catch(()=>{});await f.close();}
});

test('legacy shell operations retain their command, schema and execution without capture side effects',async()=>{
 const cwd=process.cwd(),seen:any[]=[];const legacy=shellTool(cwd,{exec:async(command,directory,options)=>{seen.push({command,directory,env:options.env});options.onData(Buffer.from('ordinary output'));return{exitCode:0};}});
 const result:any=await legacy.execute('legacy',{command:'printf ordinary'},undefined,undefined,{cwd,sessionManager:{getSessionId:()=> 'legacy',getSessionFile:()=>undefined}} as any);assert.equal(result.content[0].text,'ordinary output');assert.equal(result.details?.nativeCaptures,undefined);assert.equal(seen[0].command,'printf ordinary');assert.equal(seen[0].env.IZS_NATIVE_CAPTURE_DIR,undefined);assert.deepEqual(Object.keys(legacy.parameters.properties).sort(),['command','timeout']);
});


test('explicit Java-JAR bypass stays observational and cannot manufacture a captured native pass',async()=>{
 const f=await fixture();try{
  const result:any=await f.run(quote(process.env.JAVA_BIN!)+' -jar unused.jar run main.nf | grep KEEP');assert.equal(result.structuredContent.exit_code,0);assert.equal(f.captures.length,0);assert.equal(result.details?.nativeCaptures,undefined);
 }finally{await f.close();}
});

test('local-worker capture blocks explicit container activation before launching the workflow',async()=>{
 const f=await fixture();try{
  const result:any=await f.run('nextflow run main.nf -with-docker image-not-authorized');assert.equal(f.captures.length,1);assert.equal(f.captures[0].validation.status,'BLOCKED');assert.equal(f.captures[0].exitCode,null);assert.equal(result.details.repairs.length,0);assert.match(JSON.stringify(f.captures[0]),/blocked|local-worker/i);
 }finally{await f.close();}
});


test('new native observed values remain new evidence even when program and fatal diagnostic are unchanged',{timeout:20000},async()=>{
 const f=await fixture("cat mutable-observation.txt\nprintf 'ERROR ~ Missing process or function collect\\nKEEP\\n'\nexit 23\n");try{
  await writeFile(join(f.cwd,'mutable-observation.txt'),'sample-A\n');await f.run('nextflow run main.nf -preview | grep KEEP');const first=f.captures[0];assert.ok(first.probeIdentity);
  await writeFile(join(f.cwd,'mutable-observation.txt'),'sample-B\n');await f.run('nextflow run main.nf -preview | grep KEEP');assert.notEqual(f.captures[1].evidenceHash,first.evidenceHash);assert.notEqual(f.captures[1].probeIdentity,first.probeIdentity);assert.equal(f.captures[1].repeated,false);
 }finally{await f.close();}
});
