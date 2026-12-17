import assert from 'node:assert/strict';
import test from 'node:test';
import {missingChannelOutAction,repairLookup,retrieveRepairCandidate,scopeRepairCandidates,sourceRepairRoute} from '../src/repair-retrieval.ts';
import type {GraphEdge,GraphExtraction,GraphNode} from '../src/source-graph.ts';

const location={path:'main.nf',line:9,sha256:'source'};
const node=(id:string,type:string,label:string,start:number,end=start,extras:Partial<GraphNode>={}):GraphNode=>({
 id,type,label,file_type:'code',source_file:location.path,source_location:`L${start}-L${end}`,source_sha256:location.sha256,confidence:'EXTRACTED',...extras,
});
const edge=(source:string,target:string,relation:string):GraphEdge=>({source,target,relation,confidence:'EXTRACTED',source_file:location.path});
const graph=(nodes:GraphNode[],edges:GraphEdge[]):GraphExtraction=>({nodes,edges,files:[{path:location.path,sha256:location.sha256}],issues:[]});
const owner=node('owner','workflow_definition','input',1,12);
const alias=node('alias','binding','input.ch_records',3,3,{expression:'channel.of(records)'});
const other=node('other','workflow_definition','another',14,20);
const wrongScope=node('wrongScope','binding','another.records',16);
const echo=node('echo','call','view',9,9,{summary:'records records records'});
const binding=repairLookup('ERROR ~ No such variable: records')!;

test('BM25 can surface a supported local alias and abstains when the scoped evidence is missing',()=>{
 const extraction=graph([owner,alias,other,wrongScope,echo],[edge(owner.id,alias.id,'defines_binding'),edge(other.id,wrongScope.id,'defines_binding'),edge(owner.id,echo.id,'contains_call')]);
 const result=retrieveRepairCandidate(extraction,binding,location);
 assert.equal(result.status,'SELECTED');
 if(result.status==='SELECTED'){
  assert.equal(result.method,'bm25');
  assert.equal(result.candidate.node.id,alias.id);
 }
 assert.equal(retrieveRepairCandidate({...extraction,nodes:extraction.nodes.filter(item=>item!==alias)},binding,location).status,'ABSTAINED');
 assert.equal(retrieveRepairCandidate(extraction,binding,{...location,sha256:'stale'}).status,'ABSTAINED');
});

test('exact source wins and equal lexical aliases abstain',()=>{
 const given=node('given','take','input.records',2,2,{port_name:'records'});
 const alias2=node('alias2','binding','input.channel_records',4,4,{expression:alias.expression});
 const nodes=[owner,alias,alias2];
 const edges=nodes.slice(1).map(item=>edge(owner.id,item.id,'defines_binding'));
 assert.equal(retrieveRepairCandidate(graph(nodes,edges),binding,location).status,'ABSTAINED');
 const stronger={...alias,expression:'records records records records'};
 const verbose={...alias2,expression:'source.map { row -> [id: row.id, name: row.name, path: row.path, group: row.group, status: row.status] }'};
 const ranked=retrieveRepairCandidate(graph([owner,stronger,verbose],edges),binding,location);
 assert.equal(ranked.status,'SELECTED');
 if(ranked.status==='SELECTED'){
  assert.equal(ranked.compatibleCandidates,2);
  assert.equal(ranked.candidate.node.id,alias.id);
 }
 const exact=retrieveRepairCandidate(graph([...nodes,given],[...edges,edge(owner.id,given.id,'takes')]),binding,location);
 assert.equal(exact.status,'SELECTED');
 if(exact.status==='SELECTED'){
  assert.equal(exact.method,'exact');
  assert.equal(exact.candidate.node.id,given.id);
 }
});

test('emit evidence requires a resolved call to the owner that actually declares the port',()=>{
 const call=node('call','call','another',9);
 const port=node('port','emit','another.records',18,18,{port_name:'records'});
 const lookup=repairLookup('Missing workflow output parameter: records')!;
 const nodes=[owner,call,other,port];
 const emits=edge(other.id,port.id,'emits');
 assert.equal(retrieveRepairCandidate(graph(nodes,[emits]),lookup,location).status,'ABSTAINED');
 const exact=retrieveRepairCandidate(graph(nodes,[emits,edge(call.id,other.id,'calls')]),lookup,location);
 assert.equal(exact.status==='SELECTED'&&exact.method,'exact');
 const ambiguous=node('second','call','otherCall',9);
 assert.equal(retrieveRepairCandidate(graph([...nodes,ambiguous],[emits,edge(call.id,other.id,'calls'),edge(ambiguous.id,owner.id,'calls')]),lookup,location).status,'ABSTAINED');
 assert.equal(repairLookup("ERROR ~ No such variable: Exception evaluating property 'records' for nextflow.script.ChannelOut"),undefined);
});

test('dispatch ordinary properties and optional output syntax before source candidate selection',()=>{
 assert.equal(sourceRepairRoute('No such variable: name','a[0] == b[0] ? a[1].name <=> b[1].name : 0').kind,'member_value');
 assert.equal(sourceRepairRoute('No such variable: parentFile','manifest.parentFile.mkdirs()').kind,'member_value');
 assert.equal(sourceRepairRoute('No such variable: secondary',"path '*_extra.txt', emit: secondary, optional true").kind,'output_option');
 assert.equal(sourceRepairRoute('No such variable: name',"log.info('sample.name')").kind,'lookup');
});

test('a missing ChannelOut member offers only ports on the resolved receiver',()=>{
 const call=node('call','call','BUILD',3),producer=node('producer','process_definition','BUILD',14,22);
 const output=node('two','emit','BUILD.review',18,18,{port_name:'review'}),primary=node('one','emit','BUILD.deliveries',19,19,{port_name:'deliveries'});
 const unrelated=node('unrelated','emit','another.records',16,16,{port_name:'records'});
 const result=node('handle','binding','input.handle',3,3);
 const extraction=graph([owner,call,producer,primary,output,other,unrelated,result],[edge(owner.id,call.id,'contains_call'),edge(call.id,producer.id,'calls'),edge(producer.id,primary.id,'emits'),edge(producer.id,output.id,'emits'),edge(other.id,unrelated.id,'emits'),edge(owner.id,result.id,'defines_binding'),edge(call.id,result.id,'occurs_in_value_expression')]);
 const diagnostic="ERROR ~ No such variable: Exception evaluating property 'records' for nextflow.script.ChannelOut";
 const lookup=sourceRepairRoute(diagnostic,'handle.records.view()').lookup!;
 assert.equal(lookup.kind,'member_emit');
 const scope=scopeRepairCandidates(extraction,lookup,location);assert.equal(scope.status,'SHORTLIST');
 if(scope.status==='SHORTLIST')assert.deepEqual(scope.candidates.map(item=>item.node.id),['one','two']);
 assert.equal(scopeRepairCandidates(extraction,{...lookup,symbol:'deliveries'},location).status,'EXACT');
 assert.equal(scopeRepairCandidates(extraction,{...lookup,receiver:{name:'unresolved',form:'binding'}},location).status,'ABSTAINED');
});

test('a downstream native location resolves the single port on the failed receiver',()=>{
 const call=node('call','call','ALIAS',3),producer=node('producer','workflow_definition','BUILD',14,22);
 const port=node('port','emit','BUILD.deliveries',18,18,{port_name:'deliveries'});
 const extraction=graph([owner,call,producer,port],[
  edge(owner.id,call.id,'contains_call'),edge(call.id,producer.id,'calls'),edge(producer.id,port.id,'emits'),
 ]);
 const receiver={text:'ALIAS.out.records',startLine:8};
 const tree={status:'ANALYSED',sourceSha256:location.sha256,calls:[{inWorkflow:true,startLine:8,endLine:9,receiver}]};
 const message="ERROR ~ Exception evaluating property 'records' for nextflow.script.ChannelOut";
 assert.match(missingChannelOutAction(message,location,tree,extraction)??'',/main\.nf:8, change ALIAS\.out\.records to ALIAS\.out\.deliveries/);
 assert.equal(missingChannelOutAction(message,{...location,sha256:'stale'},tree,extraction),undefined);
 assert.equal(missingChannelOutAction(message,location,tree,{
  ...extraction,nodes:[...extraction.nodes,node('alternative','emit','BUILD.alternative',20,20,{port_name:'alternative'})],
  edges:[...extraction.edges,edge(producer.id,'alternative','emits')],
 }),undefined);
 assert.equal(missingChannelOutAction(message,location,tree,{
  ...extraction,issues:[{kind:'partial_parse',file:'main.nf'}],
 }),undefined);
});
