import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm,symlink} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {searchNextflowDocs,readNextflowDoc,documentationInstructions} from '../src/documentation.ts';
import {launchWorker} from '../src/runner.ts';
import {readFile} from 'node:fs/promises';

test('full documentation search reads pinned examples, paginates, and rejects tampering and path escapes',async()=>{
 const root=await mkdtemp(join(tmpdir(),'izs-docs-')),folder=join(root,'26.10.5'),base=join(folder,'corpus');await mkdir(join(base,'reference'),{recursive:true});
 const text='# Process inputs\n'+Array(180).fill('Reference context.').join('\n')+'\n## Input staging\nMultiple input files with the same name cause a file name collision.\nUse stageAs to assign unique staged paths.\n';
 const path='reference/process.mdx',sha256=createHash('sha256').update(text).digest('hex');
 await writeFile(join(base,path),text);await writeFile(join(folder,'corpus-manifest.json'),JSON.stringify({version:'26.10.5',revision:'pinned-test-revision',documents:[{path,title:'Process inputs',sha256,lines:text.split('\n').length,source:'https://example.org/pinned/process'}]}));
 try{
  const search=await searchNextflowDocs('26.10.5','file name collision',root);assert.equal(search.status,'PASS');assert.equal(search.revision,'pinned-test-revision');assert.equal(search.matches![0].path,path);assert.ok(search.matches![0].excerpt.includes('stageAs'));
  const doc=await readNextflowDoc('26.10.5',path,search.matches![0].startLine,root);assert.equal(doc.status,'PASS');assert.equal(doc.sha256,sha256);assert.ok(doc.text?.includes('unique staged paths'));assert.equal(doc.partial,true);
  const first=await readNextflowDoc('26.10.5',path,1,root);assert.equal(first.endLine,150);assert.equal(first.text?.split('\n').length,150);
  assert.equal((await searchNextflowDocs('26.04.6','collision',root)).status,'BLOCKED');
  assert.equal((await readNextflowDoc('26.10.5','absent.md',1,root)).status,'BLOCKED');
  await assert.rejects(()=>readNextflowDoc('26.10.5','../../private',1,root));
  await assert.rejects(()=>searchNextflowDocs('../private','collision',root));
  const instructions=await documentationInstructions('26.10.5',root);assert.ok(instructions.includes('nextflow-docs search'));assert.ok(!instructions.includes('Multiple input files'));
  await writeFile(join(base,path),'tampered');await assert.rejects(()=>readNextflowDoc('26.10.5',path,1,root),/hash mismatch/);
  await rm(join(base,path));await writeFile(join(root,'outside.txt'),text);await symlink(join(root,'outside.txt'),join(base,path));await assert.rejects(()=>readNextflowDoc('26.10.5',path,1,root),/escapes corpus/);
 }finally{await rm(root,{recursive:true,force:true});}
});

test('native worker can run the JSON documentation CLI with its Node runtime',{skip:process.env.RUN_NATIVE!=='1'||process.env.RUN_LOCAL_SANDBOX!=='1'||process.platform!=='darwin',timeout:60000},async()=>{
 const root=await mkdtemp(join(tmpdir(),'izs-docs-worker-')),cwd=join(root,'project'),state=join(root,'state');await mkdir(cwd);
 try{
  // Handwritten runtime control, never a generated scientist-workflow result.
  await writeFile(join(cwd,'main.nf'),`process DOCUMENTATION {
    publishDir '.', mode: 'copy'
    output:
    path 'documentation.json'
    script:
    """
    nextflow-docs search 'input file name collision' > documentation.json
    """
  }
  workflow { DOCUMENTATION() }
  `);
  const execution=await launchWorker({kind:'validate',cwd,state,sessionId:'docs-runtime-control',options:{mode:'functional',version:'26.10.5',parser:'v2'}},()=>{});
  assert.equal(execution.status,'PASS',JSON.stringify(execution.findings));
  const result=JSON.parse(await readFile(join(cwd,'documentation.json'),'utf8'));assert.equal(result.status,'PASS');assert.equal(result.version,'26.10.5');assert.ok(result.documents>100);assert.ok(result.matches.length);
 }finally{await rm(root,{recursive:true,force:true});}
});

test('operator reads resolve pinned literalinclude code and retain missing examples without trusting escapes',async()=>{
 const root=await mkdtemp(join(tmpdir(),'izs-doc-examples-')),folder=join(root,'26.04.6'),base=join(folder,'corpus');await mkdir(join(base,'reference'),{recursive:true});await mkdir(join(base,'snippets'));
 const documents=[{path:'reference/operator.md',text:'# Operators\n## branch\n```{literalinclude} ../snippets/branch.nf\n```\n```{literalinclude} ../snippets/missing.out\n```\n```{literalinclude} ../../outside.nf\n```'},
 {path:'snippets/branch.nf',text:"channel.of(1, 2).branch { small: it < 2; large: true }.set { routes }\nroutes.small.view()\n"}];
 for(const doc of documents)await writeFile(join(base,doc.path),doc.text);
 await writeFile(join(folder,'corpus-manifest.json'),JSON.stringify({version:'26.04.6',revision:'pinned-fixture',documents:documents.map(doc=>({path:doc.path,title:doc.path,sha256:createHash('sha256').update(doc.text).digest('hex'),source:'https://example.org/pinned/'+doc.path}))}));
 try{
  const read=await readNextflowDoc('26.04.6','reference/operator.md',1,root);assert.equal(read.status,'PASS');assert.equal(read.examples?.length,1);assert.equal(read.examples?.[0].text,documents[1].text);assert.ok(read.examples?.[0].sha256);assert.deepEqual(read.unavailableExamples,['snippets/missing.out','../../outside.nf']);
  assert.equal((await searchNextflowDocs('26.04.6','routes',root)).matches?.[0].path,'snippets/branch.nf');
  await writeFile(join(base,'snippets/branch.nf'),'tampered');await assert.rejects(readNextflowDoc('26.04.6','reference/operator.md',1,root),/hash mismatch/);
 }finally{await rm(root,{recursive:true,force:true});}
});
