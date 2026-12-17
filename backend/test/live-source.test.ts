import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm,unlink} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {LiveSource} from '../src/live-source.ts';

test('web source updates detect ordinary and shell file changes without treating output logs as code',async()=>{
 const cwd=await mkdtemp(join(tmpdir(),'izs-live-source-')),events:any[]=[];
 try{
  const live=new LiveSource(cwd,(kind,data)=>events.push({kind,data}));await live.initialize();await writeFile(join(cwd,'main.nf'),'workflow {\n');await live.refresh();assert.deepEqual(events[0].data.paths,['main.nf']);assert.equal(events[0].data.sourceHash.length,64);
  await mkdir(join(cwd,'bin'));await writeFile(join(cwd,'bin/count.py'),'print(1)\n');await live.refresh();assert.deepEqual(events[1].data.paths,['bin/count.py']);
  await mkdir(join(cwd,'results'));await writeFile(join(cwd,'results/result.py'),'output artifact');await writeFile(join(cwd,'.nextflow.log'),'log');await live.refresh();assert.equal(events.length,2);
  await unlink(join(cwd,'main.nf'));await live.refresh();assert.deepEqual(events[2].data.paths,['main.nf']);await live.refresh();assert.equal(events.length,3);
 }finally{await rm(cwd,{recursive:true,force:true});}
});
