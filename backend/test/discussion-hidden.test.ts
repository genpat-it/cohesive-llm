import assert from 'node:assert/strict';
import {mkdir,mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {inspectSources} from '../src/sources.ts';
test('nested public hits survive hidden checkout ancestors, with root-relative paths and nested exclusions',async t=>{
 const home=await mkdtemp(join(tmpdir(),'discussion-hidden-'));
 t.after(()=>rm(home,{recursive:true,force:true}));
 const root=join(home,'.checkout','work','public');
 for(const [sub,file] of [['scripts','run.py'],['nested','mod.nf'],['work','ignored.nf'],['node_modules','ignored.nf'],['.metadata','ignored.nf']]){
  await mkdir(join(root,'lab',sub),{recursive:true});
  await writeFile(join(root,'lab',sub,file),'needle');
 }
 const query={reference:true,query:'needle',maxChars:2048};
 const all=await inspectSources(home,query,root,'discussion');
 assert.deepEqual(all.matches?.map(m=>m.path),['lab/nested/mod.nf','lab/scripts/run.py']);
 const local=await inspectSources(home,{...query,library:'lab',path:'lab/nested'},root,'discussion');
 assert.deepEqual(local.matches?.map(m=>m.path),['lab/nested/mod.nf']);
 const project=await inspectSources(root,{reference:false,path:'.',query:'needle'},home,'discussion');
 assert.deepEqual(project.matches,all.matches);
});
