import test from 'node:test';
import assert from 'node:assert/strict';
import {editorDigest,observedDeliveryNodes} from '../src/workflow-editor-model.ts';
import {mkdtemp,mkdir,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {EditorDraft,EditorOperation,WorkflowEditorModel} from '../../shared/workflow-editor.ts';
import {diagramCatalog,diagramOperators,operatorNeedsPeer,operatorSuffix} from '../src/diagram-operators.ts';
import {createServer} from '../src/server.ts';
import {voluntaryBuildControl} from './workflow-editor-native-control.ts';
import {projectHash,sourceHash} from '../src/files.ts';
import type {WorkerRequest} from '../src/worker.ts';

const clean = `process COPY {
  input:
  val sample
  output:
  val sample, emit: result
  exec:
  true
}
`;
const main = `include { COPY as READS } from './izs/copy'
include { COPY as BACKUP } from './nf-core/copy'
include { COPY as SPARE } from './izs/copy'
workflow INVENTORY {
  take:
  inputs
  extra
  main:
  // Keep the µ and the original source bytes.
  READS(inputs)
  BACKUP(READS.out.result)
  kept = READS.out.result.filter { item -> item != 'B' }
  emit:
  reserved = BACKUP.out.result
  selected = kept
}
workflow {
  path = channel.fromPath(params.sheet)
  rows = path.splitCsv(header: true)
  keys = rows.map { row -> row.sample }
  extra = channel.of('X')
  INVENTORY(keys, extra)
  publish:
  delivered = INVENTORY.out.selected
}
output {
  delivered {
    path 'old-name'
  }
}
`;
const emptyGraph = async (cwd:string) => ({stale:false,links:{},mermaid:'',sourceHash:await sourceHash(cwd)});
async function setup(launch?:NonNullable<Parameters<typeof createServer>[0]>['launch']){
  const runtime=await mkdtemp(join(tmpdir(),'studio-workflow-editor-'));
  const server=await createServer({runtime,launch,analyzeDiagram:emptyGraph});
  const {app,store}=server;
  store.addUser('owner','owner-example-password');
  const logged=await app.inject({method:'POST',url:'/api/auth/login',payload:{username:'owner',password:'owner-example-password'}});
  const headers={cookie:String(logged.headers['set-cookie']).split(';')[0],'x-csrf-token':logged.json().csrf};
  const publish=async (url:string,payload:object={},method:'POST'|'PUT'='POST')=>app.inject({method,url,headers,payload});
  const p=(await publish('/api/projects',{name:'Editor controls'})).json();
  const api=`/api/projects/${p.id}`;
  const base=api+'/workflow-editor';
  const cwd=join(runtime,'projects',p.id);
  await publish(api+'/sessions');
  await mkdir(join(cwd,'izs'));await mkdir(join(cwd,'nf-core'));await mkdir(join(cwd,'assets'));
  await writeFile(join(cwd,'izs','copy.nf'),clean);
  await writeFile(join(cwd,'nf-core','copy.nf'),clean);
  await writeFile(join(cwd,'main.nf'),main);
  await writeFile(join(cwd,'samples.csv'),'sample,R1,R2\nA,a1,a2\nB,b1,b2\n');
  await writeFile(join(cwd,'assets/schema_input.json'),'{"items":{"properties":{"sample":{"meta":{"id":true}}}}}');
  await writeFile(join(cwd,'params.json'),'{ "unrelated": {"value":"µ"}, "sheet": "samples.csv", "threshold": 10 }\n');
  const get=async(entry?:string)=>{
    const result=await app.inject({url:entry?base+'?entry='+encodeURIComponent(entry):base,headers});
    assert.equal(result.statusCode,200,result.body);
    return result.json<WorkflowEditorModel>();
  };
  const draft=async (operation:EditorOperation,model?:WorkflowEditorModel)=>{
    const revision=model??await get();
    const response=await publish(base+'/drafts',{entry:'main.nf',revision:revision.revision,operation});
    assert.equal(response.statusCode,200,response.body);
    return response.json<EditorDraft>();
  };
  const close=async()=>{await app.close();await rm(runtime,{recursive:true,force:true});};
  return {app,store,project:p.id,api,base,cwd,get,draft,publish,close};
}

async function historyRecord(cwd:string){
  const runtime={version:'26.10.5',parser:'v2'};
  const source=await sourceHash(cwd);
  const entrySourceSha256=editorDigest(await readFile(join(cwd,'main.nf')));
  const probeSourceSha256=editorDigest('test observation');
  const execution={...runtime,entry:'main.nf',mode:'stub',status:'PASS',sourceHash:source,entrySourceSha256,stdout:'diagnostic text'};
  return {identity:{...runtime,projectHash:await projectHash(cwd),sourceHash:source},identityRequest:{entry:'main.nf',mode:'stub'},
    execution,executionStatus:'PASS',complete:true,receiptIds:['do-not-trust'],observation:{
      status:'OBSERVED',candidateSourceSha256:entrySourceSha256,probeSourceSha256,
      execution:{...execution,entrySourceSha256:probeSourceSha256},observationCoverage:{complete:true},
      observations:[{workflow:'INVENTORY',output:'selected',values:[['sample_A',{__path:'/private/results/sample_A.txt',debug:'diagnostic text'}]]}]}};
}

test('editor history retains only a revision-bound display preview and cannot replace a Studio check',async()=>{
  const studio=await setup(async()=>{throw Error('History must not launch jobs');});
  try {
    const {cwd,base,publish,store,project,get,api}=studio;
    const data=await historyRecord(cwd);
    await publish(api+'/runtime',{version:'26.10.5',parser:'v2'},'PUT');
    const url=base+'/history?entry=main.nf';
    const result=await publish(url,{kind:'workflow_verification',data});
    assert.equal(result.statusCode,200,result.body);
    assert.deepEqual(result.json(),{ok:true});
    const model=await get();
    const evidence=model.evidence!;
    assert.equal(evidence.imported,true);
    assert.equal(evidence.freshness,'earlier');
    assert.equal(evidence.mode,'stub');
    assert.equal(evidence.verdict,undefined);
    assert.match(evidence.observationDetail!,/without an overall verification status/);
    assert.deepEqual(evidence.receipts,[]);
    assert.equal(evidence.behavior,'UNVERIFIED');
    assert.equal(evidence.outputs[0].node,model.nodes.find(n=>n.kind==='output'&&n.label==='selected')?.id);
    assert.deepEqual(evidence.outputs[0].rows,[['sample_A',{__path:'sample_A.txt'}]]);
    assert.equal(store.artifact(project,'workflow_verification'),null);
    const saved=JSON.stringify(store.artifact(project,'editor_output_history'));
    assert.doesNotMatch(saved,/private|diagnostic text|do-not-trust|entrySourceSha256/);
    const many=Array.from({length:44},()=>['row','/private/hidden.txt']);
    const again=await publish(base+'/history',{...data,observation:{...data.observation,observations:[{workflow:'INVENTORY',output:'selected',values:many}]}});
    assert.equal(again.statusCode,200,again.body);
    const output=(await get()).evidence!.outputs[0];
    assert.equal(output.count,44);
    assert.equal(output.rows.length,40);
    assert.doesNotMatch(JSON.stringify(output.rows),/private/);
    const check={...data,stale:true};
    store.saveArtifact(project,'workflow_verification',check);
    assert.equal((await publish(url,data)).statusCode,409);
    assert.deepEqual(store.artifact(project,'workflow_verification'),check);
    const local=(await get()).evidence!;
    assert.equal(local.imported,undefined);
    assert.equal(local.freshness,'earlier');
    assert.equal(local.behavior,'UNVERIFIED');
    assert.equal(store.db.prepare('select count(*) as n from jobs').get()?.n,0);
  } finally {await studio.close();}
});

test('editor history checks ownership, entry, runtime, content and output identity before saving',async()=>{
  const studio=await setup();
  try {
    const {cwd,base,publish,store,project,api,app,get}=studio;
    const data=await historyRecord(cwd);
    await publish(api+'/runtime',{version:'26.10.5',parser:'v2'},'PUT');
    const url=base+'/history';
    assert.equal((await app.inject({method:'POST',url,payload:data})).statusCode,401);
    const other=store.addProject(store.addUser('other','other-example-password'),'Other project');
    assert.equal((await publish('/api/projects/'+other.id+'/workflow-editor/history',data)).statusCode,404);
    assert.equal((await publish(url+'?entry=other.nf',data)).statusCode,409);
    for(const bad of [{kind:'validation',data},{...data,status:'free text'},{...data,identityRequest:{entry:'main.nf',mode:'functional'}},
      {...data,observation:{...data.observation,status:'BLOCKED'}},
      {...data,observation:{...data.observation,probeSourceSha256:undefined,execution:{...data.observation.execution,entrySourceSha256:undefined}}},
      {...data,observation:{...data.observation,observations:[{workflow:'INVENTORY',output:'missing',values:[]}]}}]){
      assert.equal((await publish(url,bad)).statusCode,400);
    }
    for(const change of [{parser:'v1'},{version:'26.04.6'},{projectHash:'wrong'}]){
      assert.equal((await publish(url,{...data,identity:{...data.identity,...change}})).statusCode,409);
    }
    assert.equal(store.artifact(project,'editor_output_history'),null);
    assert.equal((await publish(url,data)).statusCode,200);
    await writeFile(join(cwd,'samples.csv'),'sample,R1,R2\nC,c1,c2\n');
    assert.equal((await get()).evidence,undefined);
    assert.equal((await publish(url,data)).statusCode,409);
  } finally {await studio.close();}
});

test('editor history distinguishes a completed observation from the reported verification verdict',async()=>{
  const studio=await setup();
  try {
    const {cwd,base,publish,store,project,api,get}=studio;
    await publish(api+'/runtime',{version:'26.10.5',parser:'v2'},'PUT');
    const data=await historyRecord(cwd);
    data.observation.observations[0].values=[['A',{__path:'https://example.test/a/A.txt?token=redacted/private_B.txt#x',debug:'hidden'}]];
    for(const status of ['BLOCKED','FAIL','PASS']){
      const response=await publish(base+'/history',{...data,status});
      assert.equal(response.statusCode,200,response.body);
      const evidence=(await get()).evidence!;
      assert.equal(evidence.verdict,status);
      assert.equal(evidence.native,'PASS');
      assert.equal(evidence.observation,'OBSERVED');
      assert.match(evidence.observationDetail!,new RegExp(status));
      assert.equal(evidence.freshness,'earlier');
      assert.equal(evidence.behavior,'UNVERIFIED');
      assert.deepEqual(evidence.outputs[0].rows,[['A',{__path:'A.txt'}]]);
      assert.equal(store.artifact(project,'workflow_verification'),null);
    }
  } finally {await studio.close();}
});

test('editor history and local checks only attach to the same entry and project revision',async()=>{
  const studio=await setup();
  try {
    const {cwd,base,publish,store,project,api,get}=studio;
    await publish(api+'/runtime',{version:'26.10.5',parser:'v2'},'PUT');
    // Identical files deliberately expose the same workflow and output names.
    await writeFile(join(cwd,'other.nf'),main);
    const data=await historyRecord(cwd);
    const local={...data,status:'BLOCKED',complete:false,stale:true};
    store.saveArtifact(project,'workflow_verification',local);
    assert.equal((await get()).evidence?.freshness,'earlier');
    assert.equal((await get('other.nf')).evidence,undefined);
    const entry='other.nf';
    const other={...data,identityRequest:{...data.identityRequest,entry},execution:{...data.execution,entry},
      observation:{...data.observation,execution:{...data.observation.execution,entry}}};
    const result=await publish(base+'/history?entry='+entry,other);
    assert.equal(result.statusCode,200,result.body);
    assert.equal((await get(entry)).evidence?.imported,true);
    assert.equal((await get()).evidence?.imported,undefined);
    assert.equal((await publish(base+'/history',data)).statusCode,409);
    await publish(api+'/runtime',{version:'26.04.6',parser:'v1'},'PUT');
    assert.equal((await get(entry)).evidence,undefined);
    assert.equal((await get()).evidence,undefined);
    await publish(api+'/runtime',{version:'26.10.5',parser:'v2'},'PUT');
    await writeFile(join(cwd,'samples.csv'),'sample,R1,R2\nC,c1,c2\n');
    assert.equal((await get()).evidence,undefined);
    const updated=await historyRecord(cwd);
    assert.equal((await publish(base+'/history',updated)).statusCode,200);
    assert.equal((await get()).evidence?.imported,true);
    assert.deepEqual(store.artifact(project,'workflow_verification'),local);
  } finally {await studio.close();}
});

test('editor actions run the project with its inputs and verify the selected entry separately',async()=>{
  const requests:WorkerRequest[]=[];
  const studio=await setup(async request=>{requests.push(request);return {};});
  try {
    const {cwd,publish,store,project}=studio;
    await writeFile(join(cwd,'other.nf'),'workflow {}\n');
    const session=store.sessions(project)[0];
    const dispatch=async(path:string,body:object)=>{
      const response=await publish('/api/sessions/'+session.id+'/'+path,body);
      assert.equal(response.statusCode,200,response.body);
      const job=response.json().id;
      const status=()=>store.db.prepare('select status from jobs where id=?').get(job)?.status;
      const deadline=Date.now()+5000;
      while(['queued','running'].includes(String(status()))&&Date.now()<deadline)await new Promise(resolve=>setTimeout(resolve,10));
      assert.equal(status(),'done');
    };
    await dispatch('validate',{mode:'functional',useProjectInputs:true});
    await dispatch('verify',{entry:'other.nf',goal:'functional',channelObservation:true});
    assert.equal(requests.length,2);
    const [run,verify]=requests;
    assert.equal(run.kind,'validate');
    assert.equal(run.options.entry??'main.nf','main.nf');
    assert.equal(run.options.mode,'functional');
    assert.equal(run.options.paramsFile,'params.json');
    assert.equal(verify.kind,'verify');
    assert.equal(verify.options.entry,'other.nf');
    assert.equal(verify.options.goal,'functional');
    assert.equal(verify.options.channelObservation,true);
  } finally {await studio.close();}
});

test('the editor projects actual argument order, imported aliases, a local table, and published delivery',async()=>{
  const studio=await setup();
  try{
    const model=await studio.get();
    const inventory=model.nodes.find(node=>node.symbol==='INVENTORY')!;
    assert.deepEqual(inventory.inputs.map(port=>port.expression),['keys','extra']);
    assert.ok(inventory.expand);
    const members=model.nodes.filter(node=>node.scope===inventory.expand);
    const read=members.find(node=>node.symbol==='READS')!;
    assert.equal(read.declarationName,'COPY');
    const backup=members.find(node=>node.symbol==='BACKUP')!;
    assert.equal(read.outputs[0].expression,'READS.out.result');
    assert.equal(backup.inputs[0].expression,'READS.out.result');
    assert.ok(model.edges.some(edge=>edge.from===read.id&&edge.to===backup.id&&edge.editable));
    assert.deepEqual(model.tables.map(table=>[table.path,table.key,table.count]),[['samples.csv','sample',2]]);
    assert.ok(model.nodes.some(node=>node.kind==='output'&&node.label==='delivered'&&node.inputs.some(port=>port.expression==="'old-name'")));
    const visible=model.scopes.find(scope=>scope.id===inventory.expand)!.components;
    assert.ok(visible.some(component=>component.family==='IZS'));
    assert.ok(visible.some(component=>component.family==='nf-core'));
    assert.equal(model.operators.filter(operator=>operator.guided).length,26);
    assert.ok(model.operators.some(operator=>operator.name==='countJson'&&!operator.guided));
  }finally{await studio.close();}
});

test('table previews follow one declared parent argument without guessing other callers',async()=>{
  const studio=await setup();
  try{
    const nested=`workflow READ_TABLE {
  take:
  marker
  sheet
  main:
  rows = sheet.splitCsv(header:true)
  emit:
  rows
}
workflow VIA {
  take:
  passed
  main:
  READ_TABLE(Channel.value('x'), passed)
  emit:
  rows = READ_TABLE.out.rows
}
`;
    const modelFor=async(body:string)=>{
      await writeFile(join(studio.cwd,'main.nf'),nested+'workflow {\n'+body+'\n}\n');
      return await studio.get();
    };
    const sole=await modelFor('  VIA(channel.fromPath(params.sheet))');
    assert.equal(sole.tables.length,1);
    assert.deepEqual(sole.tables[0].rows.map(row=>row.sample),['A','B']);
    assert.equal(sole.nodes.find(node=>node.id===sole.tables[0].node)?.symbol,'splitCsv');
    const ambiguous=await modelFor("  VIA(channel.fromPath(params.sheet))\n  READ_TABLE(Channel.value('y'),channel.fromPath('other.csv'))");
    const reader=ambiguous.nodes.find(node=>node.symbol==='splitCsv')!;
    assert.ok(reader);
    assert.equal(ambiguous.nodes.filter(node=>node.expand===reader.scope).length,2);
    assert.deepEqual(ambiguous.tables,[]);
    const mapped=await modelFor('  VIA(channel.fromPath(params.sheet).map { row -> row })');
    assert.deepEqual(mapped.tables,[]);
    const dynamic=await modelFor("  VIA(channel.fromPath(params.sheet ?: 'samples.csv'))");
    assert.deepEqual(dynamic.tables,[]);
    const scalar=nested.replace('rows = sheet.splitCsv(header:true)',
      'source = Channel.fromPath(sheet)\n  rows = source.splitCsv(header:true)');
    await writeFile(join(studio.cwd,'main.nf'),scalar+'workflow {\n  VIA(params.sheet)\n}\n');
    assert.deepEqual((await studio.get()).tables.map(t=>t.rows),sole.tables.map(t=>t.rows));
    await writeFile(join(studio.cwd,'main.nf'),scalar+"workflow {\n  VIA(params.sheet ?: 'samples.csv')\n}\n");
    assert.deepEqual((await studio.get()).tables,[]);
  }finally{await studio.close();}
});

test('selection ID previews accept complete short ID lists and keep other arrays out of the inspector',async()=>{
  const studio=await setup();
  try{
    const file=join(studio.cwd,'params.json');
    await writeFile(file,JSON.stringify({selected_datasets:['DS999992','DS999993'],selected_samples:['sample_A'],
      fastp_dataset_ids:[],api_key:['DS999994'],selected_sample_ids:['sample_A','../private'],selected_dataset_ids:Array(21).fill('DS1')}));
    const model=await studio.get();
    const listed=model.settings.filter(s=>s.previewIds);
    assert.deepEqual(listed.map(s=>[s.key,s.previewIds]),[['selected_datasets',['DS999992','DS999993']],['selected_samples',['sample_A']],['fastp_dataset_ids',[]]]);
    assert.ok(listed.every(s=>!s.editable&&s.value===undefined));
    await writeFile(file,'{"selected_datasets":["DS1"],"selected_datasets":["DS2"],"selected_samples":["a secret"]}');
    assert.ok((await studio.get()).settings.every(s=>!s.previewIds));
  }finally{await studio.close();}
});

test('Studio checks v1 helper syntax without running the helper and retains a real syntax error',{
  skip:process.env.IZS_DIAGRAM_NATIVE!=='1',timeout:45_000,
},async()=>{
  const studio=await setup();
  try{
    const sentinel=join(studio.cwd,'parse-must-not-run.txt');
    const helper=`new File(${JSON.stringify(sentinel)}).text = 'unexpected'
def rows() {
  def count, extra
  for (int i = 0; i < 2; i++) { count = i }
  switch (count) { case 1: extra = 'ok'; break; default: extra = 'none' }
  try (InputStream stream = new ByteArrayInputStream(new byte[0]);) { stream.read() }
  return [extra]
}
`;
    const filename=join(studio.cwd,'helper.nf');
    await writeFile(filename,helper);
    const entry=join(studio.cwd,'main.nf');
    const workflow="include { rows } from './helper'\nworkflow { feed = Channel.fromList(rows()) }\n";
    await writeFile(entry,workflow);
    const legacy={version:'26.04.6',parser:'v1'};
    assert.equal((await studio.publish(studio.api+'/runtime',legacy,'PUT')).statusCode,200);
    const model=await studio.get();
    assert.deepEqual(model.issues,[]);
    assert.equal(model.sourceNotes?.length,1);
    assert.match(model.sourceNotes?.[0]??'',/^helper\.nf .* Legacy helper syntax accepted/);
    assert.ok(model.nodes.some(node=>node.symbol==='rows'&&node.definition?.path==='helper.nf'));
    assert.equal(await readFile(filename,'utf8'),helper);
    await assert.rejects(readFile(sentinel),{code:'ENOENT'});

    await writeFile(filename,helper.replace('  return [extra]','  def result = @\n  return [extra]'));
    const broken=await studio.get();
    assert.match(broken.issues.join('\n'),/helper\.nf .* line 7, column \d+ .* Legacy syntax error/);
    assert.equal(broken.sourceNotes,undefined);

    await writeFile(filename,helper);
    await writeFile(entry,workflow.replace('fromList(rows())','fromList(@)'));
    const invalidWorkflow=await studio.get();
    assert.ok(invalidWorkflow.issues.some(issue=>issue.startsWith('main.nf')));
    assert.equal(invalidWorkflow.sourceNotes?.length,1);
    await writeFile(entry,workflow);

    assert.equal((await studio.publish(studio.api+'/runtime',{version:'26.10.5',parser:'v2'},'PUT')).statusCode,200);
    const strict=await studio.get();
    assert.ok(strict.issues.some(issue=>issue.startsWith('helper.nf')));
    assert.equal(strict.sourceNotes,undefined);
  }finally{await studio.close();}
});

test('one rewire changes only the chosen consumer and undo restores the exact source',async()=>{
  const studio=await setup();
  try{
    const model=await studio.get();
    const backup=model.nodes.find(node=>node.symbol==='BACKUP')!;
    const extra=model.nodes.find(node=>node.scope===backup.scope&&node.kind==='input'&&node.label==='extra')!;
    const draft=await studio.draft({kind:'connect',node:backup.id,input:backup.inputs[0].id,from:extra.id,port:extra.outputs[0].id},model);
    assert.equal(draft.before,'READS.out.result');
    assert.equal(draft.after,'extra');
    assert.deepEqual(draft.affected.map(item=>item.label),['reserved']);
    assert.equal(await readFile(join(studio.cwd,'main.nf'),'utf8'),main);
    const apply=await studio.publish(studio.base+`/drafts/${draft.id}/apply`);
    assert.equal(apply.statusCode,200,apply.body);
    const updated=await readFile(join(studio.cwd,'main.nf'),'utf8');
    assert.equal(updated,main.replace('BACKUP(READS.out.result)','BACKUP(extra)'));
    const edited=await studio.get();
    assert.equal(edited.undo,draft.id);
    assert.equal(apply.json().revision,edited.revision);
    assert.notEqual(apply.json().revision,model.revision);
    const undo=await studio.publish(studio.base+`/drafts/${draft.id}/undo`);
    assert.equal(undo.statusCode,200,undo.body);
    assert.equal(undo.json().revision,model.revision);
    assert.equal(await readFile(join(studio.cwd,'main.nf'),'utf8'),main);
    assert.equal((await studio.publish(studio.base+`/drafts/${draft.id}/undo`)).statusCode,409);
  }finally{await studio.close();}
});

test('operator, predicate, and resolved delivery controls keep their other expressions intact',async()=>{
  const studio=await setup();
  try{
    let model=await studio.get();
    const filter=model.nodes.find(node=>node.symbol==='filter')!;
    assert.ok(filter.editable);
    const predicate=filter.inputs.find(port=>port.id.startsWith('predicate-'))!;
    const selected=await studio.draft({kind:'literal',node:filter.id,input:predicate.id,value:'A'},model);
    assert.equal(selected.before,"'B'");
    assert.equal(selected.after,"'A'");
    const applied=await studio.publish(studio.base+`/drafts/${selected.id}/apply`);
    assert.equal(applied.statusCode,200,applied.body);
    assert.equal(await readFile(join(studio.cwd,'main.nf'),'utf8'),main.replace("item != 'B'","item != 'A'"));
    model=await studio.get();
    const delivery=model.nodes.find(node=>node.label==='delivered')!;
    const published=await studio.draft({kind:'literal',node:delivery.id,input:'destination',value:'manifest'},model);
    assert.equal(published.before,"'old-name'");
    assert.equal(published.after,"'manifest'");
    const edge=model.edges.find(edge=>model.nodes.find(node=>node.id===edge.to)?.symbol==='BACKUP')!;
    const inserted=await studio.draft({kind:'insertOperator',edge:edge.id,operator:'unique',fields:{field:''}},model);
    assert.equal(inserted.after,'READS.out.result.unique()');
    const spare=model.scopes.find(scope=>scope.id===model.nodes.find(node=>node.id===edge.to)?.scope)?.components.find(tool=>tool.symbol==='SPARE')!;
    const insert=await studio.draft({kind:'insertComponent',edge:edge.id,component:spare.id},model);
    assert.match(insert.after,/^SPARE\(READS\.out\.result\)\n  BACKUP\(SPARE\.out\.result$/);
  }finally{await studio.close();}
});

test('a project-owned component can be imported under a confirmed alias and becomes available to the palette',async()=>{
  const studio=await setup();
  try{
    await mkdir(join(studio.cwd,'local'));
    await writeFile(join(studio.cwd,'local','report.nf'),clean.replace('COPY','REPORT'));
    const model=await studio.get();
    const draft=await studio.draft({kind:'importComponent',scope:model.root!,path:'local/report.nf',symbol:'REPORT',alias:'AUDIT_REPORT'},model);
    assert.equal(draft.before,'');
    assert.equal(draft.after,"include { REPORT as AUDIT_REPORT } from './local/report.nf'\n");
    const apply=await studio.publish(studio.base+`/drafts/${draft.id}/apply`);
    assert.equal(apply.statusCode,200,apply.body);
    const revised=await studio.get();
    assert.ok(revised.scopes.find(scope=>scope.id===revised.root)?.components.some(component=>component.symbol==='AUDIT_REPORT'));
    assert.equal(await readFile(join(studio.cwd,'local','report.nf'),'utf8'),clean.replace('COPY','REPORT'));
  }finally{await studio.close();}
});

test('legacy emits resolve after main, with ordered tuple ports and named set bindings',async()=>{
  const studio=await setup();
  try{
    const source=`process PAIR {
  input:
  val row
  output:
  val row, emit: original
  val row, emit: metadata
  exec:
  true
}
process PRODUCE {
  input:
  val row
  output:
  val row, emit: record
  exec:
  true
}
def inputRecords() { return channel.of(['A', 'B']) }
workflow INVENTORY {
  take:
  records
  emit:
  published = picked
  metadata = meta
  archive = packet.archive
  samples = packet.samples
  combined = picked.mix(meta)
  main:
  (raw, meta) = PAIR(records)
  direct = PRODUCE(records).record
  unused = raw.map { batch -> batch.last() }.set { picked }
  direct.multiMap {
    archive: it
    samples: it[0]
  }.set { packet }
}
workflow { INVENTORY(inputRecords()) }
`;
    await writeFile(join(studio.cwd,'main.nf'),source);
    const model=await studio.get();
    const node=(label:string)=>model.nodes.find(node=>node.label===label)!;
    const incoming=(target:string)=>model.edges.find(edge=>edge.to===node(target).id&&edge.in==='delivery')!;
    assert.equal(incoming('published').from,node('picked').id);
    assert.equal(incoming('metadata').out,node('PAIR').outputs[1].id);
    assert.equal(incoming('archive').out,'archive');
    assert.equal(incoming('samples').out,'samples');
    assert.equal(incoming('combined').from,node('Interleave streams').id);
    assert.ok(model.nodes.some(node=>node.symbol==='map'&&node.logic?.some(site=>site.symbol==='last')));
    assert.ok(model.edges.some(edge=>edge.from===node('inputRecords').id&&edge.to===node('INVENTORY').id));
    assert.ok(model.edges.some(edge=>edge.from===node('PRODUCE').id&&edge.to===node('direct').id));
    const draft=await studio.draft({kind:'connect',node:node('published').id,input:'delivery',from:node('PAIR').id,port:node('PAIR').outputs[1].id},model);
    assert.equal(draft.before,'picked');
    assert.equal(draft.after,'meta');
  }finally{await studio.close();}
});

test('editor lineage retains repeated takes, multiline ports, legacy imports and named component bundles',async()=>{
  const studio=await setup();
  try{
    await mkdir(join(studio.cwd,'local'),{recursive:true});
    await writeFile(join(studio.cwd,'local','pair.nf'),`process PAIR {
  input:
  val left
  val right
  output:
  val left, emit: original
  val right, emit: metadata
  exec:
  true
}
`);
    await writeFile(join(studio.cwd,'main.nf'),`include { PAIR as READ_PAIR } from './local/pair.nf' addParams(foo: params.foo)
workflow INVENTORY {
  take: left
  take: right
  main:
  READ_PAIR(left, right)
  READ_PAIR
    .out
    .original
    .collect()
    .sort { row -> row }
    .map { row -> row }
    .set { files }
  emit: files
  emit: meta = READ_PAIR.out.metadata
}
workflow {
  INVENTORY(channel.of(1), channel.of(2)).set { packet }
  packet.files.view()
  packet.meta.view()
  channel.of(1).multiMap {
    original: it
    transformed: it * 2
  }.mix()
}
`);
    const model=await studio.get();
    const node=(label:string)=>model.nodes.find(node=>node.label===label)!;
    const into=(id:string)=>model.edges.filter(edge=>edge.to===id);
    const producer=(id:string)=>model.nodes.find(node=>node.id===id);
    assert.equal(new Set(model.nodes.map(node=>node.id)).size,model.nodes.length);
    assert.deepEqual(into(node('READ_PAIR').id).map(edge=>producer(edge.from)?.label),['left','right']);
    const collect=model.nodes.find(node=>node.symbol==='collect')!;
    assert.equal(into(collect.id)[0].out,node('READ_PAIR').outputs[0].id);
    const sort=node('sort');
    assert.equal(sort.kind,'code');
    assert.equal(into(sort.id)[0].from,collect.id);
    assert.equal(into(model.nodes.find(node=>node.symbol==='map')!.id)[0].from,sort.id);
    const packet=node('packet');
    assert.deepEqual(packet.outputs.map(port=>port.expression),['packet.files','packet.meta']);
    for (const [index,view] of model.nodes.filter(node=>node.symbol==='view').entries()){
      assert.equal(into(view.id)[0].from,packet.id);
      assert.equal(into(view.id)[0].out,packet.outputs[index].id);
      assert.equal(into(packet.id)[index].out,node('INVENTORY').outputs[index].id);
    }
    const mix=model.nodes.find(node=>node.symbol==='mix')!;
    assert.deepEqual(into(mix.id).map(edge=>edge.out),['original','transformed']);
    assert.ok(into(mix.id).every(edge=>!edge.editable));
    assert.ok(model.issues.some(issue=>issue.startsWith('main.nf')));
  }finally{await studio.close();}
});

test('a saved alias binds to its unique delivery and legacy emit assignments select the defined stream',async()=>{
  const studio=await setup();
  try{
    assert.equal((await studio.publish(studio.api+'/runtime',{version:'26.04.6',parser:'v1'},'PUT')).statusCode,200);
    await mkdir(join(studio.cwd,'local'),{recursive:true});
    await writeFile(join(studio.cwd,'local','source.nf'),`workflow SOURCE {
  take:
  items
  main:
  unchanged = items
  emit:
  unchanged
  rows
  rows = items.map { item -> [item] }
}
`);
    await writeFile(join(studio.cwd,'main.nf'),`include { SOURCE as BEFORE } from './local/source.nf' addParams([:])
include { SOURCE as AFTER } from './local/source.nf' addParams([:])
workflow {
  prior = BEFORE(channel.of('a'))
  later = AFTER(prior.out.rows)
}
`);
    const model=await studio.get();
    const {nodes,edges,scopes}=model;
    const before=nodes.find(node=>node.symbol==='BEFORE')!;
    const after=nodes.find(node=>node.symbol==='AFTER')!;
    assert.ok(before.expand);
    assert.deepEqual(before.outputs.map(port=>port.label),['unchanged','rows']);
    assert.ok(edges.some(edge=>edge.from===before.id&&edge.out===before.outputs[1].id&&edge.to===after.id));
    const delivery=observedDeliveryNodes(nodes,scopes,'BEFORE','rows');
    assert.equal(delivery.length,1);
    assert.ok(edges.some(edge=>edge.to===delivery[0].id&&nodes.find(node=>node.id===edge.from)?.symbol==='map'));
    assert.deepEqual(observedDeliveryNodes(nodes,scopes,'BEFORE','unknown'),[]);
    assert.deepEqual(observedDeliveryNodes([...nodes,{...before,id:'duplicate'}],scopes,'BEFORE','rows'),[]);
  }finally{await studio.close();}
});

test('Studio v1 recognizes legacy include settings and follows a uniquely re-exported alias',async()=>{
  const studio=await setup();
  try{
    assert.equal((await studio.publish(studio.api+'/runtime',{version:'26.04.6',parser:'v1'},'PUT')).statusCode,200);
    await writeFile(join(studio.cwd,'base.nf'),`workflow SOURCE {
      take:
      items
      emit:
      records = items
    }
`);
    await writeFile(join(studio.cwd,'wrapper.nf'),"include { SOURCE as RENAMED } from './base'\n");
    const main=`#!/usr/bin/env nextflow
nextflow.enable.dsl = 2
include { RENAMED as EXPOSED } from './wrapper' addParams(
  option: params.option)
workflow {
  EXPOSED(Channel.of(1))
  EXPOSED.out.records.view()
}
`;
    await writeFile(join(studio.cwd,'main.nf'),main);
    const model=await studio.get();
    assert.deepEqual(model.issues,[]);
    assert.match(model.sourceNotes?.[0]??'',/main\.nf · line 3 · Legacy addParams include syntax/);
    const invocation=model.nodes.find(node=>node.symbol==='EXPOSED');
    assert.equal(invocation?.definition?.path,'base.nf');
    assert.ok(model.edges.some(wire=>wire.from===invocation?.id&&wire.out===invocation?.outputs[0].id));
    assert.equal(await readFile(join(studio.cwd,'main.nf'),'utf8'),main);

    await writeFile(join(studio.cwd,'main.nf'),main.replace('Channel.of(1)','Channel.of(@)'));
    const malformed=await studio.get();
    assert.ok(malformed.issues.some(issue=>issue.startsWith('main.nf')));
    assert.equal(malformed.sourceNotes,undefined);

    await writeFile(join(studio.cwd,'main.nf'),main);
    await writeFile(join(studio.cwd,'wrapper.nf'),"include { RENAMED } from './wrapper'\n");
    const circular=await studio.get();
    assert.ok(circular.issues.some(issue=>issue.includes('EXPOSED')&&issue.includes('circular')));
    assert.ok(!circular.nodes.some(node=>node.symbol==='EXPOSED'&&node.kind==='component'));

    await writeFile(join(studio.cwd,'wrapper.nf'),"include { SOURCE as RENAMED } from './base'\n");
    assert.equal((await studio.publish(studio.api+'/runtime',{version:'26.10.5',parser:'v2'},'PUT')).statusCode,200);
    const strict=await studio.get();
    assert.ok(strict.issues.some(issue=>issue.startsWith('main.nf')));
    assert.equal(strict.sourceNotes,undefined);
  }finally{await studio.close();}
});

test('Studio explains a missing named channel at the wrapper boundary',async()=>{
  const studio=await setup();
  try{
    await writeFile(join(studio.cwd,'main.nf'),`workflow REPORT_ONLY {
  take:
  items
  main:
  receipts = items.map { item -> item }
}
workflow EXPORT {
  main:
  run = REPORT_ONLY(Channel.of('a'))
  emit:
  receipt = run.out.receipts
}
workflow { EXPORT() }
`);
    const incomplete=await studio.get();
    const receipt=incomplete.nodes.find(node=>node.kind==='output'&&node.label==='receipt')!;
    assert.match(receipt.inputs[0].diagnostic?.message??'',/REPORT_ONLY has no declared named outputs.*receipts/);
    assert.equal(receipt.inputs[0].diagnostic?.definition.line,1);
    assert.ok(!incomplete.edges.some(edge=>edge.to===receipt.id));

    const file=join(studio.cwd,'main.nf');
    const source=await readFile(file,'utf8');
    await writeFile(file,source.replace('  receipts = items.map { item -> item }','  receipts = items.map { item -> item }\n  emit:\n  receipts'));
    const complete=await studio.get();
    const output=complete.nodes.find(node=>node.kind==='output'&&node.label==='receipt')!;
    assert.equal(output.inputs[0].diagnostic,undefined);
    assert.ok(complete.edges.some(edge=>edge.to===output.id));
  }finally{await studio.close();}
});

test('Studio v1 resolves a literal module beneath projectDir and leaves computed imports unresolved',async()=>{
  const studio=await setup();
  try{
    assert.equal((await studio.publish(studio.api+'/runtime',{version:'26.04.6',parser:'v1'},'PUT')).statusCode,200);
    const module=join(studio.cwd,'local','source');
    await mkdir(module,{recursive:true});
    await writeFile(join(module,'main.nf'),`workflow SOURCE {
  take:
  rows
  main:
  records = rows
  emit:
  records
}
`);
    const main=join(studio.cwd,'main.nf');
    const body=`workflow DELIVER {
  SOURCE(channel.of('a'))
  emit:
  records = SOURCE.out.records
}
workflow { DELIVER() }
`;
    for(const expression of ['$projectDir/local/source','${projectDir}/local/source']){
      await writeFile(main,`include { SOURCE } from "${expression}"\n`+body);
      const model=await studio.get();
      const src=model.nodes.find(node=>node.symbol==='SOURCE')!;
      const delivery=model.nodes.find(node=>node.kind==='output'&&node.symbol==='DELIVER.records')!;
      assert.equal(src.definition?.path,'local/source/main.nf');
      assert.ok(model.edges.some(edge=>edge.from===src.id&&edge.to===delivery.id));
      assert.deepEqual(model.issues,[]);
    }
    await writeFile(main,'include { SOURCE } from "$projectDir/local/${params.component}"\n'+body);
    const computed=await studio.get();
    assert.ok(computed.issues.some(issue=>issue.includes('unavailable import')));
    assert.ok(!computed.nodes.some(node=>node.symbol==='SOURCE'&&node.definition));
  }finally{await studio.close();}
});

test('a parenthesized multiMap destructure wires the original positional projections',async()=>{
  const studio=await setup();
  try{
    await writeFile(join(studio.cwd,'main.nf'),`workflow DELIVER {
  take:
  rows
  main:
  (keys, labels) = (
    rows.multiMap {
      first: it[0]
      second: it[1]
    }
  )
  emit:
  keys
  labels
}
workflow { DELIVER(channel.of(['a', 'label'])) }
`);
    const model=await studio.get();
    const multiMap=model.nodes.find(node=>node.symbol==='multiMap')!;
    const keys=model.nodes.find(node=>node.kind==='output'&&node.label==='keys')!;
    const labels=model.nodes.find(node=>node.kind==='output'&&node.label==='labels')!;
    assert.deepEqual(multiMap.outputs.map(port=>[port.id,port.expression,port.position]),[['first','keys',0],['second','labels',1]]);
    assert.ok(model.edges.some(edge=>edge.from===multiMap.id&&edge.out==='first'&&edge.to===keys.id));
    assert.ok(model.edges.some(edge=>edge.from===multiMap.id&&edge.out==='second'&&edge.to===labels.id));
  }finally{await studio.close();}
});

test('existing settings retain exact surrounding bytes, and source, inputs or runtime invalidate a draft',async()=>{
  const studio=await setup();
  try{
    const make=()=>studio.draft({kind:'setting',key:'threshold',value:25});
    const first=await make();
    assert.equal(first.before,'10');
    assert.equal(first.after,'25');
    const changed=await studio.publish(studio.api+'/file',{path:'samples.csv',text:'sample,R1,R2\nZ,a1,a2\n'},'PUT');
    assert.equal(changed.statusCode,200,changed.body);
    assert.equal((await studio.publish(studio.base+`/drafts/${first.id}/apply`)).statusCode,409);
    const second=await make();
    assert.equal((await studio.publish(studio.api+'/runtime',{version:'26.04.6',parser:'v1'},'PUT')).statusCode,200);
    assert.equal((await studio.publish(studio.base+`/drafts/${second.id}/apply`)).statusCode,409);
    const third=await make();
    assert.equal((await studio.publish(studio.base+`/drafts/${third.id}/apply`)).statusCode,200);
    assert.equal(await readFile(join(studio.cwd,'params.json'),'utf8'),'{ "unrelated": {"value":"µ"}, "sheet": "samples.csv", "threshold": 25 }\n');
  }finally{await studio.close();}
});

test('draft verification runs in a controlled copy, excludes concurrent saves, and cancels without applying',async()=>{
  let begin!:()=>void;
  const started=new Promise<void>(resolve=>{begin=resolve;});
  let captured='';
  const studio=await setup(async(request,_emit,signal)=>{
    assert.equal(request.kind,'verify');
    assert.equal(request.options.entry,'main.nf');
    captured=await readFile(join(request.cwd,'params.json'),'utf8');
    begin();
    return new Promise((_,reject)=>signal?.addEventListener('abort',()=>reject(Error('Draft check cancelled.')),{once:true}));
  });
  const draft=await studio.draft({kind:'setting',key:'threshold',value:25});
  const checking=studio.publish(studio.base+`/drafts/${draft.id}/check`,{goal:'stub'});
  try{
    await Promise.race([started,checking.then(result=>{throw Error(result.body);})]);
    assert.match(captured,/"threshold": 25/);
    assert.match(await readFile(join(studio.cwd,'params.json'),'utf8'),/"threshold": 10/);
    const blocked=await studio.publish(studio.api+'/file',{path:'params.json',text:'{}'},'PUT');
    assert.equal(blocked.statusCode,409,blocked.body);
    await studio.publish(studio.base+'/cancel');
    const result=await checking;
    assert.match(result.json().error,/cancelled/i);
    assert.equal((await studio.publish(studio.base+`/drafts/${draft.id}/apply`)).statusCode,200);
  }finally{await studio.publish(studio.base+'/cancel');await checking;await studio.close();}
});

test('interrupted apply is recovered from file contents and refresh does not overwrite external edits',async()=>{
  const studio=await setup();
  try{
    const draft=await studio.draft({kind:'setting',key:'threshold',value:25});
    const key='editor_draft_'+draft.id;
    const pending=studio.store.artifact(studio.project,key);
    studio.store.saveArtifact(studio.project,key,{...pending,state:'applying'});
    studio.store.saveArtifact(studio.project,'editor_journal',draft.id);
    await writeFile(join(studio.cwd,'params.json'),pending.after);
    const result=await studio.publish(studio.base+`/drafts/${draft.id}/apply`);
    assert.equal(result.statusCode,409);
    assert.equal(studio.store.artifact(studio.project,key).state,'applied');
    assert.equal(studio.store.artifact(studio.project,'editor_journal'),null);
    assert.equal(await readFile(join(studio.cwd,'params.json'),'utf8'),pending.after);
  }finally{await studio.close();}
});

test('operator catalog covers guided operations and pins runtime-specific availability',async()=>{
  const expected=["branch", "buffer", "collate", "collect", "collectFile", "combine", "concat", "cross", "filter", "first", "flatMap", "flatten", "groupTuple", "join", "last", "map", "merge", "mix", "multiMap", "reduce", "splitCsv", "splitFasta", "splitFastq", "transpose", "unique", "until"];
  assert.deepEqual(diagramOperators.map(operator=>operator.name).sort(),expected);
  for(const version of ['26.04.6','26.10.5']){
    const catalog=await diagramCatalog(version,false);
    assert.deepEqual(catalog.filter(card=>card.guided).map(card=>card.name).sort(),expected);
    for(const card of catalog.filter(card=>card.guided)){
      const suffix=operatorSuffix(card,{},operatorNeedsPeer(card.name)?'other':undefined);
      assert.ok(suffix.startsWith('.'+card.name),suffix);
      assert.ok(card.input&&card.output&&card.documentation.includes(version));
    }
  }
  const typed=await diagramCatalog('26.10.5',true);
  assert.match(typed.find(item=>item.name==='map')!.description,/null results can remain/);
  assert.equal(typed.find(item=>item.name==='join')!.guided,false);
  assert.throws(()=>operatorSuffix(diagramOperators.find(item=>item.name==='map')!,{field:'it; println "oops"'}),/field name/);
  assert.throws(()=>operatorSuffix(diagramOperators.find(item=>item.name==='collectFile')!,{name:'../outside'}),/filename/);
});

for(const [version,parser] of [['26.04.6','v1'],['26.10.5','v2']] as const){
  test(`native guided forms and output controls under Nextflow ${version}/${parser}`,{skip:process.env.IZS_DIAGRAM_NATIVE!=='1',timeout:120_000},
    ()=>voluntaryBuildControl(version,parser));
}

test('legacy callbacks retain outer Studio connections and source while edit paths abstain',async()=>{
  const studio=await setup();
  try{
    assert.equal((await studio.publish(studio.api+'/runtime',{version:'26.04.6',parser:'v1'},'PUT')).statusCode,200);
    const source=`include { COPY as READS } from './izs/copy'
workflow WINDOW {
  take:
  records
  main:
  // Keep the µ before the callback.
  READS(records)
  updated = READS.out.result
    .map { row ->
      def gathered = []
      for (int i = 0; i < row.size(); i++) {
        gathered << row[i]
      }
      return gathered
    }
    .flatMap { batch -> batch }
  other = records
  emit:
  items = updated
  kept = other
}
workflow { WINDOW(channel.of(['A', 'B'])) }
`;
    const path=join(studio.cwd,'main.nf');
    await writeFile(path,source);
    const model=await studio.get();
    const scope=model.scopes.find(scope=>scope.label==='WINDOW')!;
    assert.match(scope.readOnlyReason??'',/Open Code/);
    const members=model.nodes.filter(node=>node.scope===scope.id);
    const select=(symbol:string)=>members.find(node=>node.symbol===symbol)!;
    const into=(id:string)=>model.edges.find(edge=>edge.to===id)!;
    const output=select('WINDOW.items');
    const flow=select('flatMap');
    const map=select('map');
    assert.equal(into(output.id).from,flow.id);
    assert.equal(into(flow.id).from,map.id);
    assert.equal(into(map.id).from,select('READS').id);
    assert.equal(into(select('WINDOW.kept').id).from,select('other').id);
    assert.equal(map.logic,undefined);
    assert.match(map.sourceRule?.body??'',/for \(int i = 0; i < row.size\(\); i\+\+\)/);
    assert.match(Buffer.from(source).subarray(map.source.start,map.source.end).toString(),/\.map \{ row ->/);
    assert.ok(model.edges.filter(edge=>members.some(node=>node.id===edge.to)).every(edge=>!edge.editable));
    const reply=await studio.publish(studio.base+'/drafts',{entry:'main.nf',revision:model.revision,
      operation:{kind:'connect',node:output.id,input:'delivery',from:select('READS').id,port:select('READS').outputs[0].id}});
    assert.equal(reply.statusCode,400);
    assert.match(reply.body,/Open Code/);
    assert.equal(await readFile(path,'utf8'),source);
    for(const broken of [source.replace('items = updated','items = ???'),source.replace('    }\n    .flatMap','    .flatMap')]){
      await writeFile(path,broken);
      const partial=await studio.get();
      const resolved=partial.scopes.find(item=>item.label==='WINDOW');
      assert.ok(partial.issues.length);
      assert.equal(resolved?.readOnlyReason,undefined);
      assert.ok(!partial.nodes.some(node=>node.scope===resolved?.id&&node.symbol==='map'));
    }
    assert.equal((await studio.publish(studio.api+'/runtime',{version:'26.10.5',parser:'v2'},'PUT')).statusCode,200);
    await writeFile(path,source);
    const strict=await studio.get();
    assert.ok(!strict.scopes.find(item=>item.label==='WINDOW')?.readOnlyReason);
    assert.ok(!strict.nodes.some(node=>node.symbol==='map'));
  }finally{await studio.close();}
});

test('studio reports multiple bindings without guessing the delivered producer',async()=>{
  const studio=await setup();
  try{
    const mainPath=join(studio.cwd,'main.nf');
    const source=`workflow PACK {
  take:
  rows
  main:
  result = rows.map { row -> [row] }
    .set { result }
  alternate = rows.filter { row -> row }
  alternate = rows.filter { row -> !row }
  emit:
  result
  alternate
}
workflow { PACK(channel.of('A')) }
`;
    await writeFile(mainPath,source);
    const model=await studio.get();
    for(const [name,lines] of [['result','5, 6'],['alternate','7, 8']]){
      const output=model.nodes.find(node=>node.kind==='output'&&node.label===name)!;
      assert.ok(!model.edges.some(edge=>edge.to===output.id));
      assert.ok(output.inputs[0].diagnostic?.message.includes(`lines ${lines}`));
    }
    await writeFile(mainPath,source.replace('  result = rows.map { row -> [row] }\n    .set { result }','  rows.map { row -> [row] }.set { result }'));
    const unambiguous=await studio.get();
    const result=unambiguous.nodes.find(node=>node.kind==='output'&&node.label==='result')!;
    assert.equal(result.inputs[0].diagnostic,undefined);
    assert.ok(unambiguous.edges.some(edge=>edge.to===result.id));
  }finally{await studio.close();}
});
