import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {readGuidance} from '../src/guidance.ts';

test('pinned documentation selects a bounded relevant section and reports unavailable text',async()=>{
 const root=await mkdtemp(join(tmpdir(),'izs-guidance-'));
 try{
  const folder=join(root,'26.04.6');await mkdir(folder);
  await writeFile(join(folder,'operators.md'),Array.from({length:200},()=> 'Introduction').join('\n')+'\n## join\nKeyed pairing\n'+Array.from({length:200},()=> 'More reference').join('\n'));
  await writeFile(join(folder,'operators-manifest.json'),JSON.stringify({source:'https://example.org/pinned-reference'}));
  const result=await readGuidance('26.04.6','operators','join',root);
  assert.equal(result.status,'PASS');assert.equal(result.source,'https://example.org/pinned-reference');assert.equal(result.startLine,199);assert.ok(result.text?.includes('Keyed pairing'));assert.equal(result.text?.split('\n').length,150);assert.equal(result.partial,true);assert.match(result.sha256!,/^[a-f0-9]{64}$/);
  assert.equal((await readGuidance('26.04.6','operators','absent',root)).status,'BLOCKED');
  assert.equal((await readGuidance('26.10.5','process','tuple',root)).status,'BLOCKED');
  await assert.rejects(()=>readGuidance('../private','process',undefined,root));
 }finally{await rm(root,{recursive:true,force:true});}
});
