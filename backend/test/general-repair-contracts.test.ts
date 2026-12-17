import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {nativeDiagnostic,subjectsFor,createRepairContext} from '../src/repair-context.ts';
import {createWorkflowContext} from '../src/workflow-context.ts';
import {searchNextflowDocs,readNextflowDoc} from '../src/documentation.ts';
import {nextflowRepairFacts,isNextflowBuiltin} from '../src/nextflow-semantics.ts';
import {ToolEvidence,type EvidenceRevision} from '../src/tool-evidence.ts';
import {evidenceContext} from '../src/pi-evidence-context.ts';
import {selectEvidence} from '../src/evidence-selector.ts';

const native={id:'public-native',sourceHash:'source',entry:'main.nf',version:'26.04.6',parser:'v1' as const,mode:'stub' as const,status:'FAIL' as const,findings:[],stdout:'',stderr:'',elapsedMs:0};
const sha=(text:string)=>createHash('sha256').update(text).digest('hex');

test('receiver and callee contracts precede adjacent import/operator keywords',()=>{
 const diagnostic=(message:string)=>nativeDiagnostic({...native,stdout:'ERROR ~ '+message})!;
 assert.deepEqual(subjectsFor(diagnostic('Module compilation error'),"routes = values.branch { selected: it -> it > 0 }",false),['branch']);
 assert.equal(subjectsFor(diagnostic('No signature of method: java.util.ArrayList.map()'),"files.map { it.name } // later join",false)[0],'collection_methods');
 assert.equal(subjectsFor(diagnostic('No signature of method: nextflow.util.ArrayBag.toSortedList()'),"list.toSortedList()",false)[0],'collection_methods');
 assert.equal(subjectsFor(diagnostic("No such property: 'out' for class: nextflow.script.ChannelOut"),'returned.out.result',false)[0],'named_outputs');
 for(const symbol of ['collate','collectFile','buffer','transpose'])assert.equal(isNextflowBuiltin(symbol),true);
 assert.equal(isNextflowBuiltin('customReader'),false);
 assert.ok(!subjectsFor(diagnostic('Missing process or function LOCAL_JOIN'),'LOCAL_JOIN(values)',true).includes('join'));
});

test('launcher option failures do not create speculative source repairs',async()=>{
 let reads=0;const context={inspect:async()=>{reads++;throw Error('Source inspection should not run');}} as any;
 const result=await createRepairContext({context,version:'26.04.6',parser:'v1',validation:{...native,stdout:'WARN optional JVM setting\nUnknown option: -workdir\n'}});
 assert.equal(reads,0);assert.match(result.nextAction,/command arguments/);assert.match(result.scope,/launcher/);assert.equal(result.repairFocus,undefined);assert.match(result.diagnostic!.message,/Unknown option/);
});

test('parser-mode search excludes typed migration pages but explicit typed mode remains available',async()=>{
 const root=await mkdtemp(join(tmpdir(),'izs-mode-docs-')),base=join(root,'26.04.6','corpus');await mkdir(join(base,'tutorials'),{recursive:true});await mkdir(join(base,'reference'));
 const docs=[{path:'tutorials/static-types-operators.md',text:'# Typed collectFile migration\ncollectFile migration preferred example nextflow.enable.types=true\n'},{path:'reference/operator.md',text:'# Operators\n## collectFile\ncollectFile(name: report.txt, newLine: true)\n'}];
 try{
  for(const d of docs)await writeFile(join(base,d.path),d.text);
  await writeFile(join(root,'26.04.6','corpus-manifest.json'),JSON.stringify({version:'26.04.6',revision:'public-control',documents:docs.map(d=>({path:d.path,title:d.path,sha256:sha(d.text),source:'https://example.invalid/'+d.path}))}));
  const ordinary=await searchNextflowDocs('26.04.6','migration preferred example',root,'v1');assert.ok(!ordinary.matches?.some(m=>m.path.includes('static-types')));
  const typed=await searchNextflowDocs('26.04.6','migration preferred example',root,'typed');assert.ok(typed.matches?.some(m=>m.path.includes('static-types')));
  assert.equal((await readNextflowDoc('26.04.6',docs[0].path,1,root,undefined,'v1')).status,'BLOCKED');
 }finally{await rm(root,{recursive:true,force:true});}
});

test('active applicable facts survive bounded frame rebuilding without session history',async()=>{
 const root=await mkdtemp(join(tmpdir(),'izs-active-fact-'));const revision:EvidenceRevision={sourceHash:'s',projectHash:'p',progressHash:'g',inputHash:'i',version:'26.04.6',parser:'v1',dependencies:[]};
 try{
  const ledger=new ToolEvidence(join(root,'state'),root,async()=>revision);await ledger.initialize();
  const facts=await nextflowRepairFacts('26.04.6',['collectFile','collate']);assert.equal(facts.length,2);
  const focus={id:'repair-public',version:'26.04.6',parser:'v1',facts,evidenceIds:facts.flatMap(f=>f.evidenceIds),unresolvedQuestion:'Correct the actual argument expression while preserving the scientist request.'};
  for(const sourceUnchanged of [true,false]){
   const frame=evidenceContext(ledger,revision,['Keep all sample keys'],undefined,'stub',true,{focus,sourceUnchanged});
   assert.ok(JSON.stringify(frame.messages).length<=8000);const data=JSON.parse(frame.messages[0].content);assert.equal(data.activeRepair.sourceUnchanged,sourceUnchanged);assert.ok(data.activeRepair.facts.some((f:any)=>f.subject==='collectFile'&&f.example.code.includes("name: 'report.txt'")));
  }
 }finally{await rm(root,{recursive:true,force:true});}
});

test('missing selector paths expose bounded roots without inferring an observation',()=>{
 const result=selectEvidence(JSON.stringify({observations:[{sample:'S1',files:['mate1','mate2']}]}),{pointer:'/result/details/observations'},0,512);
 assert.equal(result.status,'EMPTY');assert.deepEqual(result.availablePointers,['/observations']);assert.deepEqual(result.items,[]);assert.ok(JSON.stringify(result).length<=512);
 const selected=selectEvidence(JSON.stringify({observations:[{sample:'S1',files:['mate1','mate2']}]}),{pointer:'/observations',match:{field:'sample',equals:'S1'}},0,1000);assert.equal(selected.status,'OBSERVED');assert.deepEqual(selected.items[0].files,['mate1','mate2']);
});

test('actual source repair resolves builtin signatures without inventing custom imports',{skip:process.env.RUN_PARSER!=='1'},async()=>{
 const root=await mkdtemp(join(tmpdir(),'izs-builtin-repair-'));const context=createWorkflowContext({cwd:root,state:join(root,'state'),publicSources:join(root,'refs'),version:'26.04.6',parser:'v1'});
 try{
  for(const [name,expression]of [['collectFile',"channel.of('x').collectFile('result.txt', newLine: true)"],['collate',"channel.of(1,2,3).collate(includeIncomplete: false, 3, 1)"]]){
   await writeFile(join(root,'main.nf'),`workflow {\n ${expression}\n}\n`);
   const result=await context.repair({...native,stdout:`ERROR ~ Missing process or function ${name}\n-- Check script 'main.nf' at line: 2\n`});
   assert.ok(result.repairFocus!.facts.some(f=>f.subject===name),JSON.stringify(result));assert.ok(!result.unresolvedQuestion?.includes('Where is'));
  }
 }finally{context.close();await rm(root,{recursive:true,force:true});}
});
