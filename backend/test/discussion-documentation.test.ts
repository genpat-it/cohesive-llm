import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdir,mkdtemp,rm,symlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import test,{type TestContext} from 'node:test';
import {moduleDocumentation} from '../src/discussion-documentation.ts';
import type {DiscussionSource} from '../src/discussion-grounding.ts';

const digest=(text:string)=>createHash('sha256').update(text).digest('hex');
const main='// demo\nprocess EXAMPLE_TABLE {\n input:\n tuple val(meta),path(rows)\n val(show_details)\n}\n';
const owner={symbol:'EXAMPLE_TABLE',kind:'process_definition',startLine:2,sections:[]};
const source={path:'public/demo/modules/local/table/main.nf',sha256:digest(main),kind:'declarations',
 parse:'ANALYSED',owners:[owner],omitted:0,omittedNamedWorkflows:0,scope:''} satisfies DiscussionSource;
const meta=`name: "example_table"
description: "Tabulate records for the desktop viewer"
tools:
  - demo:
      description: Other tool text
input:
  - - meta:
        type: map
        description: |
          Generic information
    - rows:
        type: file
        description: |
          Tabulated records or
          a plain list of values
        pattern: "*.txt"
  - show_details:
      type: boolean
      description: Include the detail page
output:
  - rows:
      type: file
      description: Different output description
`;

async function setup(t:TestContext){
 const root=await mkdtemp(join(tmpdir(),'discussion-documentation-'));
 t.after(()=>rm(root,{recursive:true,force:true}));
 const file=join(root,source.path),doc=join(dirname(file),'meta.yml');
 await mkdir(dirname(file),{recursive:true});
 await writeFile(file,main);
 const read=(candidate:DiscussionSource=source,question='Explain show_details and the input rows.')=>
  moduleDocumentation(root,candidate,question);
 return {file,doc,read};
}

test('tie literal documentation to the matched local process and quote complete input groups',async t=>{
 const {doc,read}=await setup(t);
 await writeFile(doc,meta);
 const result=await read();
 assert.equal(result?.path,'public/demo/modules/local/table/meta.yml');
 assert.equal(result.sha256,digest(meta));
 assert.deepEqual(result.lines,[2,11,12,13,14,15,17,18,19].map(line=>({line,text:meta.split('\n')[line-1]})));
 assert.ok(JSON.stringify(result.lines).length<=480);
});

test('older flat lists retain wrapped descriptions and prioritize named labels over unrelated long fields',async t=>{
 const {doc,read}=await setup(t);
 const text=`name: example_table
description: Desktop viewer
input:
  - rows:
      type: file
      description: ${'Unrelated text '.repeat(21)}
  - show_details:
      type: boolean
      description: Include the detail page
        if requested
`.replaceAll('\n','\r\n');
 await writeFile(doc,text);
 const result=await read(source,'What does show_details control?');
 assert.deepEqual(result?.lines.map(x=>x.line),[2,7,8,9,10]);
 assert.equal(result?.sha256,digest(text));
});

test('ambiguous owners, unsupported metadata and stale or symlinked sources yield no hints',async t=>{
 const {doc,file,read}=await setup(t);
 assert.equal(await read(),undefined);
 for(const text of [meta.replace('example_table','example_other'),meta+'name: example_table\n',
  meta.replace('show_details:','rows:'),meta.replace('type: boolean','type: *alias'),
  meta.replace('  - - meta:', '    - meta:'),meta.replace('description: |','description: [unclosed'),
  meta.replace('input:', 'input: &shared'),meta+'\tbad',meta+'x'.repeat(32_000)]){
  await writeFile(doc,text);
  assert.equal(await read(),undefined);
 }
 await writeFile(doc,meta);
 for(const change of [{parse:'PARTIAL' as const},{omitted:1},{owners:[owner,owner]},
  {owners:[{...owner,kind:'workflow_definition'}]},{owners:[{...owner,startLine:1}]},
  {path:'public/../demo/modules/local/table/main.nf'},{path:'public/demo/main.nf'}]){
  assert.equal(await read({...source,...change}),undefined);
 }
 await writeFile(file,main+'\n');
 assert.equal(await read(),undefined);
 await writeFile(file,main);
 await writeFile(doc+'.other',meta);
 await rm(doc);
 await symlink(doc+'.other',doc);
 assert.equal(await read(),undefined);
});
