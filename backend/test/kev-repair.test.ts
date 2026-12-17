import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {KevRepairSelector} from '../src/kev-repair.ts';
import type {GraphNode,GraphResult} from '../src/source-graph.ts';
import {createWorkflowContext} from '../src/workflow-context.ts';
import {sourceRepairRoute} from '../src/repair-retrieval.ts';

const origin='http://127.0.0.1:18808';
const lookup={kind:'binding',symbol:'records'} as const;
const sha256=(text:string)=>createHash('sha256').update(text).digest('hex');
const reply=(first:number)=>Response.json({answers:{binding:{probabilities:{candidate_1:first,none:1-first}}}});

test('Kev enforces the confidence guard and only sends opted-in scoped excerpts to loopback',async()=>{
 assert.throws(()=>new KevRepairSelector('http://example.test:18808'),/127\.0\.0\.1/);
 const inputs:Array<{state:string;questions:{binding:{criteria:Record<string,string>}}}>=[];
 const client=new KevRepairSelector(origin,async(url,request)=>{
  assert.equal(String(url),origin+'/v1/systemone');
  assert.equal(request?.redirect,'error');
  inputs.push(JSON.parse(String(request?.body)));
  return reply(inputs.length===1?0.69:0.9);
 });
 const input={lookup,requests:['Emit approved records.'],diagnostic:'No such variable: records',consumer:'records.view()',upstream:[],candidates:[{id:'bound-source',excerpt:'ch_records = source.filter { it.approved }'}],sourceIdentity:'source'};
 const weak=await client.select(input);
 assert.equal(weak.receipt.status,'ABSTAINED');
 assert.equal(weak.choice,undefined);
 assert.equal((await client.select(input)).receipt.cacheHit,true);
 assert.equal((await client.select({...input,sourceIdentity:'new-source'})).choice,'bound-source');
 assert.equal(inputs.length,2);
 assert.match(inputs[0].state,/Emit approved records/);
 assert.deepEqual(Object.keys(inputs[0].questions.binding.criteria),['candidate_1','none']);
 const malformed=new KevRepairSelector(origin,async()=>Response.json({answers:{binding:{probabilities:{unlisted:1,none:0}}}}));
 assert.equal((await malformed.select(input)).receipt.status,'UNAVAILABLE');
});

test('a named port on a resolved receiver reaches the guarded Kev selector',async()=>{
 const cwd=await mkdtemp(join(tmpdir(),'izs-kev-member-'));
 const source='workflow BUILD {\n emit:\n products = channel.of(1)\n reviews = channel.of(2)\n}\nworkflow {\n BUILD()\n BUILD.out.records.view()\n}\n';
 await writeFile(join(cwd,'main.nf'),source);
 const sha=sha256(source),base={file_type:'code',source_file:'main.nf',source_sha256:sha,confidence:'EXTRACTED'};
 const node=(id:string,type:string,label:string,span:string,port_name?:string)=>({...base,id,type,label,source_location:span,port_name});
 const edge=(source:string,target:string,relation:string)=>({source,target,relation,source_file:'main.nf',confidence:'EXTRACTED'});
 const graph:GraphResult={status:'INDEXED',extraction:{files:[{path:'main.nf',sha256:sha}],issues:[],nodes:[
  node('entry','workflow_definition','<entry>','L6-L9'),node('build','workflow_definition','BUILD','L1-L5'),node('call','call','BUILD','L7-L7'),
  node('products','emit','BUILD.products','L3-L3','products'),node('reviews','emit','BUILD.reviews','L4-L4','reviews'),
 ],edges:[edge('entry','call','contains_call'),edge('call','build','calls'),edge('build','products','emits'),edge('build','reviews','emits')]}};
 let sent=0;
 const selector=new KevRepairSelector(origin,async(_url,request)=>{
  sent++;const {criteria,instructions}=JSON.parse(String(request?.body)).questions.binding;
  assert.match(instructions,/declared port on the resolved receiver/);
  assert.match(criteria.candidate_1,/products/);assert.match(criteria.candidate_2,/reviews/);
  return Response.json({answers:{binding:{probabilities:{candidate_1:0.87,candidate_2:0.08,none:0.05}}}});
 });
 const context=createWorkflowContext({cwd,state:join(cwd,'state'),publicSources:cwd,version:'26.04.6',parser:'v1',requests:['Emit the product records.'],kev:selector});
 try{
  const message="No such variable: Exception evaluating property 'records' for nextflow.script.ChannelOut";
  const route=sourceRepairRoute(message,'BUILD.out.records.view()');
  assert.ok(route.lookup);
  const result=await context.retrieveRepairSource(route.lookup,{path:'main.nf',line:8,sha256:sha},'main.nf',graph,undefined,message);
  assert.equal(result.retrieval.status,'SELECTED');assert.equal(result.retrieval.status==='SELECTED'&&result.retrieval.nodeId,'products');assert.equal(sent,1);
 }finally{context.close();await rm(cwd,{recursive:true,force:true});}
});

test('the staged context judges a single source candidate, preserves exact matches, and rechecks source after Kev',async()=>{
 const cwd=await mkdtemp(join(tmpdir(),'izs-kev-scope-'));
 const source='workflow {\n  ch_records = channel.of(1)\n  records.view()\n}\n';
 const path=join(cwd,'main.nf'),sha=sha256(source),location={path:'main.nf',line:3,sha256:sha};
 const base={file_type:'code',source_file:'main.nf',source_sha256:sha,confidence:'EXTRACTED'};
 const owner:GraphNode={...base,id:'owner',type:'workflow_definition',label:'entry',source_location:'L1-L4'};
 const binding:GraphNode={...base,id:'binding',type:'binding',label:'entry.ch_records',source_location:'L2-L2'};
 const graph:GraphResult={status:'INDEXED',extraction:{nodes:[owner,binding],edges:[{relation:'defines_binding',confidence:'EXTRACTED',source:'owner',target:'binding',source_file:'main.nf'}],files:[{path:'main.nf',sha256:sha}],issues:[]}};
 await writeFile(path,source);
 let calls=0;
 const client=new KevRepairSelector(origin,async()=>{calls++;return reply(0.9);});
 const options={cwd,state:join(cwd,'state'),publicSources:cwd,version:'26.04.6',parser:'v1' as const,requests:['Emit approved records.']};
 const defaults=createWorkflowContext(options),staged=createWorkflowContext({...options,kev:client});
 try{
  assert.equal((await defaults.retrieveRepairSource(lookup,location,'main.nf',graph)).retrieval.status,'SELECTED');
  const exact=await staged.retrieveRepairSource({...lookup,symbol:'ch_records'},location,'main.nf',graph,undefined,'Native diagnostic');
  assert.equal(exact.retrieval.status==='SELECTED'&&exact.retrieval.method,'exact');
  assert.equal(calls,0);
  const decision=await staged.retrieveRepairSource(lookup,location,'main.nf',graph,undefined,'Native diagnostic');
  assert.equal(decision.retrieval.status==='SELECTED'&&decision.retrieval.method,'kev');
  assert.equal(decision.retrieval.kev?.candidateCount,1);
  assert.equal(calls,1);
  const stale=createWorkflowContext({...options,kev:new KevRepairSelector(origin,async()=>{await writeFile(path,source+'\n');return reply(0.9);})});
  try{
   const result=await stale.retrieveRepairSource(lookup,location,'main.nf',graph,undefined,'Native diagnostic');
   assert.equal(result.retrieval.status,'ABSTAINED');
  }finally{stale.close();}
 }finally{defaults.close();staged.close();await rm(cwd,{recursive:true,force:true});}
});
