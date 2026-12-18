import test,{type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {mkdir,mkdtemp,readFile,rm,symlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {ROOT} from '../src/config.ts';
import {rootParameterFile} from '../src/files.ts';
import {createWorkflowContext} from '../src/workflow-context.ts';
import {WorkflowKnowledge} from '../src/knowledge-graph.ts';

const needsParser={skip:!existsSync(join(ROOT,'.tools/tree-sitter-python/bin/python'))};
const imported="workflow { channel.of('Original').view() }\n";
const draft="workflow { channel.of('New').view() }\n";
const report=`workflow step_report {
 take:
 rows
 main:
 labels = rows.map { row -> row.toString() }
 emit:
 output = labels
}
`;
async function fixture(t:TestContext){
 const root=await mkdtemp(join(tmpdir(),'studio-entry-context-'));
 t.after(()=>rm(root,{recursive:true,force:true}));
 const cwd=join(root,'project'),state=join(root,'state'),publicSources=join(root,'public');
 for(const dir of [join(cwd,'steps'),state,join(publicSources,'lab')])await mkdir(dir,{recursive:true});
 await writeFile(join(cwd,'main.nf'),imported);
 const options={cwd,state,publicSources,version:'26.04.6',parser:'v1' as const};
 const context=(request:string,entry='workflow.nf')=>createWorkflowContext({
  ...options,entry,requests:[request],focusedFileBatch:true,studioAuthoringContext:{discussion:[],requireEntry:true}
 });
 return {cwd,state,publicSources,context,options};
}

test('A missing Studio entry keeps the original workflow separate and previews named local files only',async t=>{
 const {cwd,context}=await fixture(t);
 await writeFile(join(cwd,'steps/report.nf'),report+' '.repeat(900));
 await writeFile(join(cwd,'steps/private.nf'),report);
 const ctx=context('Create a new workflow using steps/report.nf.');
 const packet=await ctx.prepare();
 assert.match(packet.unknowns.join(' '),/workflow\.nf does not exist/);
 assert.equal(packet.localPreviews?.length,1);
 assert.equal(packet.localPreviews?.[0].path,'steps/report.nf');
 assert.equal(packet.localPreviews?.[0].partial,true);
 assert.match(packet.localPreviews![0].text,/workflow step_report/);
 assert.deepEqual(packet.fullEvidence.filter(row=>row.kind==='source'&&!row.reference).map(row=>row.path),['steps/report.nf']);
 assert.equal(packet.draft,undefined);
 assert.equal(await readFile(join(cwd,'main.nf'),'utf8'),imported);
 await writeFile(join(cwd,'report.nf'),report);
 const ambiguous=await context('Create a new workflow using report.nf and ../private.nf.').prepare();
 assert.equal(ambiguous.localPreviews,undefined);
 assert.ok(ambiguous.unknowns.some(detail=>detail.includes('Multiple project files named report.nf')));
});

test('Preparation and graph inspection target the selected source outside a bounded root listing',async t=>{
 const {cwd,context,options}=await fixture(t);
 await Promise.all(Array.from({length:105},(_,i)=>writeFile(join(cwd,'a'+i+'.txt'),'test')));
 await writeFile(join(cwd,'workflow.nf'),draft);
 await writeFile(join(cwd,'steps/nested.nf'),draft);
 for(const entry of ['workflow.nf','steps/nested.nf']){
  const packet=await context('Edit the workflow.',entry).prepare();
  assert.ok(packet.fullEvidence.some(row=>row.kind==='source'&&row.path===entry));
  assert.ok(!packet.fullEvidence.some(row=>row.kind==='source'&&row.path==='main.nf'));
  assert.ok(!packet.unknowns.some(detail=>detail.includes('does not exist')));
  const queries:string[]=[];
  const ctx=createWorkflowContext({...options,entry,graph:async request=>{queries.push(request.file!);}});
  await ctx.inspect({kind:'graph'});
  await ctx.inspect({kind:'graph',path:'main.nf'});
  assert.deepEqual(queries,[entry,'main.nf']);
 }
});

test('Prepared public imports belong to the requested sibling exclusively',needsParser,async t=>{
 const {cwd,publicSources,context}=await fixture(t);
 await writeFile(join(publicSources,'lab/step_report.nf'),report);
 await writeFile(join(cwd,'steps/step_report.nf'),report.replace('toString()', 'toUpperCase()'));
 const local=await context('Create a workflow using step_report.nf.').prepare();
 assert.equal(local.localPreviews?.[0].path,'steps/step_report.nf');
 assert.equal(local.draft,undefined);
 assert.equal(local.partialDraft,undefined);
 const ctx=context('Create a workflow using lab step_report.');
 const first=await ctx.prepare();
 assert.equal(first.draft?.entry,'workflow.nf');
 assert.deepEqual(first.draft?.copyItems,[{source:'lab/step_report.nf',destination:'lab/step_report.nf'}]);
 await writeFile(join(cwd,'workflow.nf'),draft);
 const existing=await ctx.prepare();
 assert.equal(existing.draft,undefined);
 const result=await ctx.inspect({kind:'interface'});
 assert.ok(result.fullEvidence.some(row=>row.kind==='interface'&&row.path==='workflow.nf'));
 assert.ok(!result.fullEvidence.some(row=>row.path==='main.nf'));
});

test('Knowledge waits for the selected draft and never reuses observations across entries',needsParser,async t=>{
 const {cwd,options}=await fixture(t);
 const manager=(entry?:string)=>{
  const client=new WorkflowKnowledge({...options,entry,prompt:'Prepare a report.',mode:'functional',strategy:'source',emit:()=>{}});
  t.after(()=>client.close());
  return client;
 };
 const next=manager('workflow.nf');
 await next.initialize();
 assert.equal(JSON.parse(next.contextForModel()).sourceStatus,'WAITING_FOR_SOURCE');
 await writeFile(join(cwd,'workflow.nf'),draft);
 const graph=await next.refresh();
 assert.ok('extraction' in graph&&graph.extraction?.nodes.some(n=>n.source_file==='workflow.nf'));
 assert.ok(!graph.extraction?.nodes.some(n=>n.source_file==='main.nf'));
 await next.recordObservation({status:'OBSERVED',observations:[]},next.sourceIdentity());
 const reopened=manager('workflow.nf');
 await reopened.initialize();
 assert.equal(await reopened.needsObservation(),false);
 const primary=manager();
 await primary.initialize();
 assert.equal(await primary.needsObservation(),true);
});

test('Studio detects only a regular root parameter file and rechecks on each turn',async t=>{
 const {cwd}=await fixture(t);
 const target=join(cwd,'params.json');
 await writeFile(join(cwd,'steps/params.json'),'{}');
 await symlink('steps/params.json',target);
 assert.equal(await rootParameterFile(cwd),undefined);
 await rm(target);
 assert.equal(await rootParameterFile(cwd),undefined);
 await writeFile(target,'{}');
 assert.equal(await rootParameterFile(cwd),'params.json');
});

test('parallel Studio documentation reads preserve the sequential starter examples',async t=>{
 const {context,options}=await fixture(t);
 const local=context('Display a list of labels.');
 const control=createWorkflowContext({...options,entry:'workflow.nf',requests:['Display a list of labels.']});
 t.after(()=>{local.close();control.close();});
 const [live,baseline]=await Promise.all([local.prepare(),control.prepare()]);
 assert.deepEqual(live.items.filter(item=>item.kind==='starter_idiom'),baseline.items.filter(item=>item.kind==='starter_idiom'));
});
