import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {mkdir,mkdtemp,realpath,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {projectHash,sourceHash} from '../src/files.ts';
import {linkRunDiagram,retainedRunDiagram} from '../src/run-diagram.ts';

test('only an exact untouched successful check can provide a run diagram',async t=>{
 const state=await realpath(await mkdtemp(join(tmpdir(),'izs-diagram-receipt-')));t.after(()=>rm(state,{recursive:true,force:true}));
 const root=join(state,'workflow/runs',randomUUID(),'project'),id=randomUUID(),validationDir=join(root,'.izs/validation',id);
 await mkdir(validationDir,{recursive:true});
 const source='workflow { COUNT() }\n';await writeFile(join(root,'main.nf'),source);
 const identity={sourceHash:await sourceHash(root),projectHash:await projectHash(root)};
 const validation={id,sourceHash:identity.sourceHash,entry:'main.nf',entrySourceSha256:createHash('sha256').update(source).digest('hex'),
  status:'PASS',mode:'stub',version:'26.04.6',parser:'v1'};
 const receipt={kind:'validation',instrumentation:'untouched',stable:true,freshArtifacts:true,identity,after:identity,artifactRoot:root,validation};
 const ledger=join(state,'workflow/verification.jsonl');
 const save=(value:unknown)=>writeFile(ledger,JSON.stringify(value)+'\n');
 await writeFile(join(validationDir,'dag.mmd'),'flowchart TB\n  v0(["COUNT"])\n');
 await save(receipt);const pinned=await retainedRunDiagram(state,identity,validation);
 assert.equal(pinned?.origin,'nextflow-run');assert.equal(pinned?.run?.id,id);
 assert.equal(await retainedRunDiagram(state,{...identity,projectHash:'changed-inputs'},validation),undefined);
 assert.equal(await retainedRunDiagram(state,identity,{...validation,parser:'v2'}),undefined);
 assert.equal(await retainedRunDiagram(state,identity,validation,'workflow.nf'),undefined);
 for(const change of [{...receipt,instrumentation:'named-emissions-v1'},{...receipt,stable:false},{...receipt,validation:{...validation,status:'FAIL'}},
  {...receipt,after:{...identity,sourceHash:'changed'}},{...receipt,artifactRoot:join(state,'unrelated')},{...receipt,inputAudit:{status:'MISMATCH'}}]){
  await save(change);assert.equal(await retainedRunDiagram(state,identity,validation),undefined);
 }
 await save(receipt);await writeFile(join(root,'main.nf'),source+'// changed source\n');
 assert.equal(await retainedRunDiagram(state,identity,validation),undefined);
 if(!pinned)throw Error('Missing pinned test artifact');
 const process={id:'definition',label:'ORIGINAL',type:'process_definition',file_type:'nextflow',source_file:'module.nf',source_location:'L4-L8'};
 const alias={id:'alias',label:'COUNT',type:'import',file_type:'nextflow',source_file:'main.nf'};
 const edge={source:'alias',target:'definition',relation:'aliases',confidence:'EXTRACTED',source_file:'main.nf'};
 assert.deepEqual(linkRunDiagram(pinned,{nodes:[process,alias],edges:[edge],issues:[],files:[]}).links,{v0:{path:'module.nf',line:4,label:'COUNT'}});
 assert.deepEqual(linkRunDiagram(pinned,{nodes:[process,alias,{...process,id:'other',label:'COUNT',source_file:'other.nf'}],edges:[edge],issues:[],files:[]}).links,{});
});
