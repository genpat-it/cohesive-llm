import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {inspectNextflow} from '../src/cst.ts';
test('official CST inspection preserves source offsets and separates legacy parser gaps from native validity',{skip:process.env.RUN_PARSER!=='1'},async()=>{
 const cwd=await mkdtemp(join(tmpdir(),'izs-cst-'));
 try{
  const source='// α\nworkflow BUILD {\n take:\n reads\n main:\n result = reads.map { it }\n emit:\n manifest = result\n}\nworkflow { BUILD(channel.of(1)) }\n';
  await writeFile(join(cwd,'main.nf'),source);
  const result:any=await inspectNextflow(cwd);assert.equal(result.status,'ANALYSED',JSON.stringify(result));
  const workflow=result.definitions.find((d:any)=>d.name==='BUILD');assert.equal(workflow.startLine,2);assert.equal(Buffer.from(source).subarray(workflow.startByte,workflow.endByte).toString().startsWith('workflow BUILD'),true);
  assert.equal(workflow.sections.find((s:any)=>s.type==='emit_section').entries[0].name,'manifest');
  await writeFile(join(cwd,'main.nf'),'def legacy() { for (int i=0; i<2; i++) { println i } }\n');
  assert.equal((await inspectNextflow(cwd)).status,'PARTIAL');
 }finally{await rm(cwd,{recursive:true,force:true});}
});
