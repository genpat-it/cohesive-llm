import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {readNextflowSymbol,searchNextflowDocs} from '../src/documentation.ts';
import {createWorkflowContext,starterIdioms} from '../src/workflow-context.ts';
import {validate} from '../src/nextflow.ts';
import {config} from '../src/config.ts';

for(const symbol of ['tuple','path','collect'])test('first fatal '+symbol+' returns its exact pinned section and source in the same repair packet',{timeout:15000},async()=>{
 const root=await mkdtemp(join(tmpdir(),'izs-immediate-repair-')),cwd=join(root,'project');await mkdir(cwd);await writeFile(join(cwd,'main.nf'),'workflow { channel.of(1).view() }\n');
 const context=createWorkflowContext({cwd,state:join(root,'state'),publicSources:join(root,'references'),version:'26.04.6',parser:'v1'});
 try{
  const native={id:'native',sourceHash:'fixture',version:'26.04.6',parser:'v1' as const,mode:'preview' as const,status:'FAIL' as const,entry:'main.nf',findings:[],elapsedMs:0,stdout:'WARN secondary\nERROR ~ Missing process or function '+symbol+"\n-- Check script 'main.nf' at line: 1\n",stderr:''};
  const packet=await context.repair(native),doc=packet.context!.items.find(item=>item.kind==='docs')!;assert.equal(packet.diagnostic?.message,'ERROR ~ Missing process or function '+symbol);assert.equal(doc.match,'exact_heading');assert.match(String(doc.sha256),/^[a-f0-9]{64}$/);assert.ok(packet.repairFocus!.source!.expression.includes('channel.of(1)'));assert.ok(packet.repairFocus!.facts.some(fact=>fact.subject===(symbol==='tuple'?'tuple_nesting':symbol)));
  if(symbol==='collect')assert.ok((doc.examples as any[]).some(example=>example.path.endsWith('collect.nf')));
  const search=await searchNextflowDocs('26.04.6',symbol+' operator workflow');assert.match(search.detail,/Exact pinned/);assert.equal(search.matches?.length,1);
 }finally{context.close();await rm(root,{recursive:true,force:true});}
});

test('public starter idioms execute with the pinned legacy runtime and retain documented tuple/list behavior',{
 skip:process.env.RUN_NATIVE!=='1',timeout:60000,
},async()=>{
 const root=await mkdtemp(join(tmpdir(),'izs-starter-compat-')),before=config.localWorker;config.localWorker=true;
 try{
  for(const idiom of starterIdioms){const cwd=join(root,idiom.id);await mkdir(cwd);await writeFile(join(cwd,'main.nf'),idiom.code);await writeFile(join(cwd,'input.fa'),'>A\nACGT\n');
   const result=await validate(cwd,'functional',{version:'26.04.6',parser:'v1',parameters:{input:'input.fa'},runtimeHome:join(root,'runtime')});assert.equal(result.status,'PASS',JSON.stringify(result));
   if(idiom.id==='collect-flat-false')assert.match(result.stdout,/\[\['?sample_A'?, 1\], \['?sample_B'?, 2\]\]/);
   for(const symbol of idiom.symbols){const doc=await readNextflowSymbol('26.04.6',symbol);assert.equal(doc.status,'PASS');assert.match(doc.sha256!,/^[a-f0-9]{64}$/);}
  }
 }finally{config.localWorker=before;await rm(root,{recursive:true,force:true});}
});
