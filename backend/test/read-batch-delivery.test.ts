import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {gzipSync} from 'node:zlib';
import {compareCompleteReadBatches,pairedChunkDiscrepancy,readBatchRequirement,sortedReadBatchDiscrepancy} from '../src/read-batch-delivery.ts';

const fastq=(rows:string[][])=>rows.map(([header,sequence,label,quality])=>`@${header}\n${sequence}\n+${label}\n${quality}\n`).join('');
const record=([readHeader,readString,qualityHeader,qualityString]:string[])=>({readHeader,readString,qualityHeader,qualityString});

test('batch requirement needs explicit width, data source, order and duplicate retention',()=>{
 const prefix='Pool records from its actual trimmed FASTQ files in ascending full-read-header order after all files have been read.';
 const rule='Deliver non-overlapping batches of three records, keeping a final short batch.';
 const request=[prefix,rule,'Retain duplicate headers and every sequence and quality field.'].join(' ');
 const flexible=readBatchRequirement(request);
 assert.equal(flexible?.size,3);
 assert.equal(flexible?.kind==='sorted-batches'&&flexible.allowsText,true);
 const explicit=readBatchRequirement(request+' Emit the records as maps.');
 assert.equal(explicit?.kind==='sorted-batches'&&explicit.allowsText,false);
 assert.equal(readBatchRequirement([prefix,rule].join(' ')),undefined);
 assert.equal(readBatchRequirement('Do not '+rule.toLowerCase()),undefined);
});

test('sorted complete batches retain tied headers and match every record and the short tail',async()=>{
 const copy=await mkdtemp(join(tmpdir(),'read-batch-'));
 try{
  const reads=[['later','G','secondary','P'],['early','A','','J'],['early','C','','K']];
  const first=join(copy,'a.fastq.gz'),second=join(copy,'b.fq');
  await writeFile(first,gzipSync(fastq(reads.slice(0,2))));
  await writeFile(second,fastq(reads.slice(2)));
  const [later,a,b]=reads.map(record),paths=[first,second];
  assert.equal(await sortedReadBatchDiscrepancy(copy,paths,[[b,a],[later]],2),undefined);
  const decorated={...later,readHeader:'@'+later.readHeader,qualityHeader:'+'+later.qualityHeader};
  assert.equal(await sortedReadBatchDiscrepancy(copy,paths,[[b,a],[decorated]],2),undefined);
  assert.deepEqual(await sortedReadBatchDiscrepancy(copy,paths,[],2),{kind:'count',expected:2,actual:0,sourceRecords:3});
  assert.deepEqual(await sortedReadBatchDiscrepancy(copy,paths,[[a],[b,later]],2),{kind:'length',index:1,expected:2,actual:1});
  assert.deepEqual(await sortedReadBatchDiscrepancy(copy,paths,[[a,a],[later]],2),{kind:'contents',sourceRecords:3});
  assert.deepEqual(await sortedReadBatchDiscrepancy(copy,paths,[[later,a],[b]],2),{kind:'order',index:2});
  assert.equal(await sortedReadBatchDiscrepancy(copy,paths,[[{sequence:a.readString},b],[later]],2),undefined);
  await writeFile(first,gzipSync(''));await writeFile(second,'');
  assert.equal(await sortedReadBatchDiscrepancy(copy,paths,[],2),undefined);
 }finally{await rm(copy,{recursive:true,force:true});}
});

test('complete read comparison admits FASTQ text while preserving the ordered batches and every field',()=>{
 const first=['read one','AG','read one','KL'], second=['read one','AT','','MN'], third=['read two','AC','','OP'];
 const expected=[[record(first),record(second)],[record(third)]];
 const [a,b,c]=[first,second,third].map(row=>fastq([row]));
 assert.equal(compareCompleteReadBatches(expected,[[b,a],[c]],2)?.status,'PASS');
 assert.equal(compareCompleteReadBatches(expected,[[a,a],[c]],2)?.status,'FAIL');
 assert.equal(compareCompleteReadBatches(expected,[[a,b],[c.replace('OP','PQ')]],2)?.status,'FAIL');
 assert.equal(compareCompleteReadBatches(expected,[[c,a],[b]],2)?.status,'FAIL');
 assert.equal(compareCompleteReadBatches(expected,[[a],[b,c]],2)?.status,'FAIL');
 assert.equal(compareCompleteReadBatches(expected,[[a,b]],2)?.status,'FAIL');
 assert.equal(compareCompleteReadBatches(expected,[[a+b],[c]],2),undefined);
});

test('paired chunk discrepancies use actual records independently of the filename',async()=>{
 const copy=await mkdtemp(join(tmpdir(),'paired-chunk-'));
 try{
  const left=join(copy,'first.fq'),right=join(copy,'second.fq'),tail=join(copy,'last.fq'),tailMate=join(copy,'mate.fq');
  const entries=(mate:number,ids:string[])=>fastq(ids.map(id=>[id+'/'+mate,'AG','','KL']));
  await writeFile(left,entries(1,['one','two']));
  await writeFile(right,entries(2,['one','two']));
  await writeFile(tail,entries(1,['third']));
  await writeFile(tailMate,entries(2,['third']));
  const chunk=(r1:string,r2:string)=>['sample',{__path:r1},{__path:r2}];
  const pair=chunk(left,right);
  assert.equal(await pairedChunkDiscrepancy(copy,[pair,chunk(tail,tailMate)],2),undefined);
  assert.deepEqual(await pairedChunkDiscrepancy(copy,[pair],1),{kind:'size',row:1,key:'sample',counts:[2,2]});
  assert.deepEqual(await pairedChunkDiscrepancy(copy,[chunk(right,left)],2),{kind:'mates',row:1,key:'sample',counts:[2,2],record:1});
  await writeFile(right,entries(2,['two','one']));
  assert.deepEqual(await pairedChunkDiscrepancy(copy,[pair],2),{kind:'mates',row:1,key:'sample',counts:[2,2],record:1});
  await writeFile(right,fastq([['one','AG','','KL'],['two','AG','','KL']]));
  assert.equal(await pairedChunkDiscrepancy(copy,[pair],2),undefined);
  await writeFile(right,'incomplete file');
  assert.equal(await pairedChunkDiscrepancy(copy,[pair],2),undefined);
 }finally{await rm(copy,{recursive:true,force:true});}
});
