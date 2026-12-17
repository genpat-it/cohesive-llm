import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {ToolEvidence,evidenceRevision,restorePublicEvidence} from '../src/tool-evidence.ts';

test('unfiltered native diagnostics remain immutable and readable after evidence restoration',async()=>{
 const root=await mkdtemp(join(tmpdir(),'izs-native-evidence-')),cwd=join(root,'project'),state=join(root,'old-state'),next=join(root,'new-state');
 try{
  await mkdir(cwd);await writeFile(join(cwd,'main.nf'),'workflow {}\n');const capture=join(state,'native-bash','tool','native');await mkdir(capture,{recursive:true});
  const combined=join(capture,'combined.txt'),raw='ERROR ~ earliest native failure\n'+('unfiltered output\n'.repeat(1000));await writeFile(combined,raw);
  const revision=()=>evidenceRevision(cwd,'26.04.6','v1'),ledger=new ToolEvidence(state,cwd,revision);await ledger.initialize();await ledger.start('call','bash',{command:'nextflow run main.nf | tail -1'},'session');
  const entry=await ledger.finish('call','bash',{content:[{type:'text',text:'filtered final line'}],details:{nativeCaptures:[{id:'native-1',artifacts:{combined}}]}},false,'session');
  const page=await ledger.read({id:entry.id,part:'native',nativeId:'native-1',maxChars:12000});assert.ok('text'in page&&page.text.startsWith('ERROR ~ earliest'));
  await restorePublicEvidence(state,next,root);await rm(join(state,'native-bash'),{recursive:true,force:true});
  const restored=new ToolEvidence(next,cwd,revision);await restored.initialize();const full=await restored.read({id:entry.id,part:'native',offset:12000,maxChars:12000});assert.ok('text'in full&&full.totalCharacters===raw.length);assert.ok(entry.nativeOutputs?.[0].sha256);
  await assert.rejects(()=>restored.read({id:entry.id,part:'native',nativeId:'not-captured'}),/no separate full/);
 }finally{await rm(root,{recursive:true,force:true});}
});
