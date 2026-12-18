import assert from 'node:assert/strict';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {inspectEditor} from '../src/workflow-editor-model.ts';
import type {EditorNode,EditorSource} from '../../shared/workflow-editor.ts';

// Static source inspection only. No Nextflow execution or application state.
async function inspect(body:string,entry='  DESKS(a,b)',extraEmit='') {
  const dir=await mkdtemp(join(tmpdir(),'studio-local-flow-'));
  const source=[
    'workflow DESKS {','take:','  left','  right','main:','  // µ before the operator offsets',body,
    'emit:','  results',extraEmit,'}','workflow {',
    "  a = Channel.fromPath('desk_a.csv')","  b = Channel.fromPath('desk_b.csv')",entry,'}'
  ].join('\n');
  try{
    await writeFile(join(dir,'main.nf'),source);
    await writeFile(join(dir,'desk_a.csv'),'id,file\n01,note.pdf\n');
    await writeFile(join(dir,'desk_b.csv'),'id,file\n01,index.txt\n');
    const {model}=await inspectEditor(dir,'main.nf',{version:'26.04.6',parser:'v1'});
    const scope=model.scopes.find(s=>s.label==='DESKS');
    assert.ok(scope,model.issues.join('\n'));
    const nodes=model.nodes.filter(n=>n.scope===scope.id);
    const text=(s:EditorSource)=>Buffer.from(source).subarray(s.start,s.end).toString();
    const get=(symbol:string)=>nodes.filter(n=>n.symbol===symbol);
    const preceding=(node:EditorNode,input:string)=>{
      const edges=model.edges.filter(e=>e.to===node.id&&e.in===input);
      assert.equal(edges.length,1,node.symbol+' '+input);
      assert.equal(edges[0].editable,false);
      const producer=nodes.find(n=>n.id===edges[0].from);
      assert.ok(producer);
      return producer;
    };
    return {get,model,text,preceding,nodes};
  }finally{await rm(dir,{recursive:true,force:true});}
}

const entries='  def entries = { file -> file.splitCsv(header: true).map { row -> [row.id, row.file] } }';

test('local closure calls on both sides of join resolve independently to the correct CSV',async()=>{
  const {get,model,text,preceding,nodes}=await inspect(entries+'\n  results = entries(left)\n    .join(entries(right), by: [0], failOnDuplicate: true)');
  assert.deepEqual(model.issues,[]);
  assert.equal(get('map').length,2);
  assert.equal(get('splitCsv').length,2);
  assert.equal(new Set(nodes.map(n=>n.id)).size,nodes.length);
  for(const [port,name,file] of [['receiver','left','desk_a.csv'],['argument-0','right','desk_b.csv']]){
    const map=preceding(get('join')[0],port);
    const reader=preceding(map,'receiver');
    assert.equal(preceding(reader,'receiver').label,name);
    assert.equal(model.tables.find(t=>t.node===reader.id)?.path,file);
    for(const node of [map,reader]){
      assert.equal(text(node.source),'entries('+name+')');
      assert.equal(text(node.operatorSource!),node.symbol);
      assert.equal(text(node.definition!),entries.trim());
      assert.equal(node.operatorSource!.line,7);
      assert.equal(node.editable,false);
    }
  }
  assert.ok(!nodes.some(n=>n.symbol==='entries'));
});

test('each mix arm owns its own literal reviewer list, operator path and invocation',async()=>{
  const {get,model,preceding}=await inspect([
    '  def packets = { desk ->','    desk.splitCsv(header: true)',
    "        .combine(Channel.from([ ['A'], ['B'], ['C'] ]))",
    '        .map { row, review -> [row.id, [review: review, files: [row.file]]] }','  }',
    '  results = packets(left).mix(packets(right))'
  ].join('\n'));
  assert.deepEqual(model.issues,[]);
  const factories=new Set<string>();
  for(const [port,name] of [['receiver','left'],['argument-0','right']]){
    const map=preceding(get('mix')[0],port);
    const combine=preceding(map,'receiver');
    const factory=preceding(combine,'argument-0');
    assert.equal(factory.symbol,'from');
    factories.add(factory.id);
    const reader=preceding(combine,'receiver');
    assert.equal(preceding(reader,'receiver').label,name);
  }
  assert.equal(factories.size,2);
});

test('a closure result assigned to a name can be consumed later without editing the shared operator',async()=>{
  const {model,get,preceding}=await inspect(entries+'\n  def receipts = entries(left)\n  results = receipts.mix(right)');
  assert.deepEqual(model.issues,[]);
  assert.equal(preceding(get('mix')[0],'receiver').symbol,'map');
});

test('a scalar helper used inside an operator callback does not produce a missing stream warning',async()=>{
  const {model,get}=await inspect([
    '  def receiptKey = { row -> row.id }',
    '  rows = left.map { row -> [receiptKey(row), row.file] }',
    '  results = rows.filter { row -> receiptKey(row) != null }'
  ].join('\n'));
  assert.deepEqual(model.issues,[]);
  assert.equal(get('receiptKey').length,1);
  assert.equal(get('receiptKey')[0].kind,'binding');
  assert.ok(model.edges.some(e=>e.from===get('map')[0].id&&e.to===get('filter')[0].id));
});

test('ambiguous and unsupported closures raise a source warning without inventing a stream',async()=>{
  for(const body of [
    entries+'\n  entries = { file -> file.map { it } }\n  results = entries(left).mix(right)',
    '  def entries = { file -> file.map { row -> [row, right] } }\n  results = entries(left).mix(right)',
    '  def entries = { file -> file.join(right) }\n  results = entries(left).mix(right)',
    entries+'\n  results = entries(left, right).mix(right)',
    entries+'\n  results = entries.call(left).mix(right)',
    entries+'\n  results = entries(left.records).mix(right)',
    '  def entries = { file -> file.map { it }\n    right }\n  results = entries(left).mix(right)'
  ]){
    const {model,get}=await inspect(body);
    assert.match(model.issues.join('\n'),/Local closure entries on line \d+:/,body);
    assert.ok(!model.edges.some(e=>e.to===get('mix')[0].id&&e.in==='receiver'),body);
    assert.equal(get('splitCsv').length,0);
  }
});

test('a single parenthesized alias selects the one declared component result for a downstream view',async()=>{
  const entry='  (receipts) = DESKS(a,b)\n  receipts.view { row -> row }';
  const {model,text}=await inspect('  results = left.mix(right)',entry);
  assert.deepEqual(model.issues,[]);
  const component=model.nodes.find(n=>n.scope===model.root&&n.symbol==='DESKS')!;
  const view=model.nodes.find(n=>n.scope===model.root&&n.symbol==='view')!;
  assert.equal(component.outputs[0].label,'results');
  assert.equal(component.outputs[0].expression,'receipts');
  assert.equal(text(component.source),'DESKS(a,b)');
  assert.equal(text(view.operatorSource!),'view');
  const edge=model.edges.find(e=>e.from===component.id&&e.to===view.id);
  assert.equal(edge?.out,component.outputs[0].id);
  assert.equal(edge?.in,'receiver');
});

test('a parenthesized alias does not guess among multiple outputs or multiple bindings',async()=>{
  const entry='  (receipts) = DESKS(a,b)\n  receipts.view { row -> row }';
  for(const [caller,extra] of [[entry,'  audit = right'],['  receipts = a\n'+entry,'']]){
    const {model}=await inspect('  results = left.mix(right)',caller,extra);
    const view=model.nodes.find(n=>n.scope===model.root&&n.symbol==='view')!;
    assert.ok(!model.edges.some(e=>e.to===view.id));
    assert.match(model.issues.join('\n'),/line \d+ .*Cannot resolve \(receipts\) from DESKS/);
  }
});

test('a stream created from a singleton list traces its take input without rewriting the list',async()=>{
  for(const [factory,method,list] of [
    ['Channel','from','[left]'],
    ['channel','fromList','[ /* µ */ left ]'],
  ]){
    const expr=factory+'.'+method+'('+list+')';
    const {get,preceding,model,text}=await inspect('  results = right.combine('+expr+')');
    const stream=get(method)[0];
    assert.equal(stream.kind,'input');
    assert.equal(text(stream.source),expr);
    assert.equal(stream.inputs[0].expression,list);
    assert.equal(preceding(stream,'argument-0').label,'left');
    assert.ok(model.edges.some(e=>e.from===stream.id&&e.to===get('combine')[0].id&&e.in==='argument-0'));
  }
});

test('factory lists do not assign a producer to strings, multiple values or composite expressions',async()=>{
  const literals=["['left']",'[left, right]','[[left]]','[left + right]','[unknown]','[]'];
  const {get,model}=await inspect(literals.map((value,i)=>'  xs'+i+' = Channel.from('+value+')').join('\n')+'\n  results = right');
  assert.equal(get('from').length,literals.length);
  for(const stream of get('from'))assert.ok(!model.edges.some(e=>e.to===stream.id),stream.detail);
});

test('factory inputs still respect shadowed receivers and ambiguous local definitions',async()=>{
  const shadow=await inspect('  def channel = right\n  results = channel.from([left])');
  assert.ok(!shadow.get('from').some(node=>node.kind==='input'));
  const {get,model}=await inspect('  xs = left.map { it }\n  xs = right.map { it }\n  results = Channel.from([xs])');
  const stream=get('from')[0];
  assert.ok(!model.edges.some(e=>e.to===stream.id));
  assert.match(stream.inputs[0].diagnostic?.message??'',/multiple source definitions/);
});
