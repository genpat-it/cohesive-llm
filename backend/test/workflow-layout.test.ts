import test from 'node:test';
import assert from 'node:assert/strict';
import type {EditorEdge,EditorNode,EditorSource} from '../../shared/workflow-editor.ts';
import {connectedFocus,graphLayout,linkEndpoints} from '../../frontend/src/workflow-layout.ts';
import {diagramOperators} from '../src/diagram-operators.ts';

const source:EditorSource={path:'main.nf',line:1,start:0,end:1,sha256:'source'};
const step=(id:string,kind:EditorNode['kind']='component',symbol=id):EditorNode=>({
  id,kind,symbol,label:id,scope:'workflow',source,inputs:[{id:'in',label:'Input'}],outputs:[{id:'out',label:'Output'}],
});
const edge=(from:string,to:string,out='out',input='in'):EditorEdge=>({id:`${from}:${out}:${to}:${input}`,from,to,out,in:input,editable:true});

test('layout lines up connected lanes and keeps every edge bound to its source and target port',()=>{
  const nodes=[step('A'),step('B'),step('Y'),step('X')];
  const edges=[edge('A','X'),edge('B','Y')];
  const graph=graphLayout(nodes,edges,true);
  const position=(id:string)=>graph.layout.find(item=>item.node.id===id)!.position;
  assert.ok(position('A').x<position('X').x);
  assert.ok((position('A').y-position('B').y)*(position('X').y-position('Y').y)>0);
  for(const [index,link] of graph.links.entries()){
    const end=linkEndpoints(link,nodes);
    assert.deepEqual([end.producer?.id,end.output?.id,end.consumer?.id,end.input?.id],
      [edges[index].from,'out',edges[index].to,'in']);
  }
  assert.deepEqual(connectedFocus(graph.links,'A','').nodes,new Set(['A','X']));
  assert.deepEqual(connectedFocus(graph.links,'',edges[1].id).edges,new Set([edges[1].id]));
});

test('only linear projections collapse and the compact arrow names its real endpoints',()=>{
  const nodes=[step('reads','input'),step('project','operator','map'),step('keep','operator','filter'),step('result','output')];
  const edges=[edge('reads','project'),edge('project','keep'),edge('keep','result')];
  const compact=graphLayout(nodes,edges,false);
  assert.deepEqual(compact.layout.map(item=>item.node.id),['reads','keep','result']);
  const condensed=compact.links.find(link=>link.from==='reads')!;
  assert.equal(condensed.to,'keep');
  assert.equal(condensed.editable,false);
  assert.deepEqual(condensed.via.map(node=>node.symbol),['map']);
  const full=graphLayout(nodes,edges,true);
  assert.deepEqual(full.links.map(link=>link.id),edges.map(link=>link.id));
  assert.ok(!full.links.some(link=>link.id===condensed.id),'a compact link must never implicitly select an editable segment');
  assert.equal(connectedFocus(full.links,'',condensed.id).active,false);
  assert.equal(connectedFocus(compact.links,'',condensed.id).active,true);
  const shared=graphLayout(nodes,[...edges,edge('project','result')],false);
  assert.ok(shared.layout.some(item=>item.node.id==='project'));
});

test('the same arrow projection and focus handle each of the 26 catalog operators',()=>{
  assert.equal(diagramOperators.length,26);
  for(const operator of diagramOperators){
    const nodes=[step('source','input'),step('operation','operator',operator.name),step('result','output')];
    const edges=[edge('source','operation'),edge('operation','result')];
    const graph=graphLayout(nodes,edges,true);
    assert.equal(graph.links.length,2,operator.name);
    assert.ok(graph.layout.some(item=>item.node.symbol===operator.name),operator.name);
    assert.deepEqual(connectedFocus(graph.links,'operation','').nodes,new Set(['operation','source','result']),operator.name);
  }
  const route=step('route','operator','branch');
  route.outputs=[{id:'primary',label:'Primary'},{id:'reserve',label:'Reserve'}];
  const routing=graphLayout([route,step('primary'),step('reserve')],
    [edge('route','primary','primary'),edge('route','reserve','reserve')],false);
  assert.deepEqual(routing.links.map(link=>link.out),['primary','reserve']);
});

test('a cycle of projections stays inspectable and linked scope endpoints stay local',()=>{
  const nodes=[step('a','operator','map'),step('b','operator','map')];
  const graph=graphLayout(nodes,[edge('a','b'),edge('b','a'),edge('b','outside')],false);
  assert.deepEqual(graph.layout.map(item=>item.node.id),['a','b']);
  assert.deepEqual(graph.links.map(link=>[link.from,link.to]),[['a','b'],['b','a']]);
});
