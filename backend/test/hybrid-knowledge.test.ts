import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {knowledgeMode} from '../src/knowledge-mode.ts';
import {hybridContext} from '../src/knowledge-context.ts';
import {structuralGraphReasons} from '../src/knowledge-structure.ts';
import {SourceGraph} from '../src/source-graph.ts';
import {WorkflowKnowledge} from '../src/knowledge-graph.ts';
import {observeProject} from '../src/observe.ts';
import {validate} from '../src/nextflow.ts';
import {sourceHash,projectHash} from '../src/files.ts';

test('website hybrid default preserves explicit full-graph, off and comparison conditions',()=>{
 assert.equal(knowledgeMode({}, {}, 'hybrid'),'hybrid');assert.equal(knowledgeMode({}),'off');
 assert.equal(knowledgeMode({knowledgeGraph:true},{IZS_KNOWLEDGE_MODE:'hybrid'},'hybrid'),'graph');
 assert.equal(knowledgeMode({knowledgeGraph:false},{IZS_KNOWLEDGE_MODE:'hybrid'},'hybrid'),'off');
 assert.equal(knowledgeMode({knowledgeMode:'hybrid',knowledgeGraph:true}),'hybrid');
 assert.equal(knowledgeMode({knowledgeMode:'source'}),'source');
 assert.equal(knowledgeMode({condition:'pi-guidance'},{IZS_KNOWLEDGE_MODE:'hybrid'},'hybrid'),'off');
 assert.equal(knowledgeMode({},{IZS_KNOWLEDGE_GRAPH:'0'},'hybrid'),'off');
 assert.throws(()=>knowledgeMode({knowledgeMode:'guess'}),/knowledgeMode/);
 assert.throws(()=>knowledgeMode({knowledgeMode:{toString:()=> 'hybrid'}}),/knowledgeMode/);
});

test('hybrid context bounds excerpts, prioritizes proven current failures and marks old completion stale',()=>{
 const snapshot={sourceHash:'new',projectHash:'input-new',sourceStatus:'INDEXED',retrieval:{backend:'graph',reasons:['test'],graphStatus:'AVAILABLE'},requirements:Array(20).fill('scientist request '.repeat(100)),completion:{status:'PASS',detail:'old check',sourceHash:'old',projectHash:'old-input'},
  sourceFacts:Array.from({length:80},(_,i)=>({label:'port'+i,source:'x'.repeat(2000)})),channelFacts:Array.from({length:40},(_,i)=>({label:'binding'+i,expression:'x'.repeat(2000)})),rules:Array.from({length:30},(_,i)=>({rule:'operator'+i,detail:'guidance '.repeat(500)})),
  runtime:[{kind:'counterexample',label:'actual_shape_failure',verdict:'PUBLIC_REQUIREMENT_FAILURE',validity:'CURRENT',detail:'A scalar violated the explicitly requested pair.'},...Array.from({length:80},(_,i)=>({kind:'runtime_binding',label:'historical'+i,validity:'STALE_AFTER_SOURCE_OR_INPUT_CHANGE',detail:'x'.repeat(2500)}))]};
 for(const expanded of [false,true]){const text=hybridContext(snapshot,expanded),frame=JSON.parse(text);assert.ok(text.length<=(expanded?20000:8000));assert.ok(frame.runtime.some((r:any)=>r.label==='actual_shape_failure'));assert.equal(frame.completion.status,'BLOCKED');assert.equal(frame.completion.stale,true);assert.equal(frame.contextTruncated,true);assert.ok(frame.omitted.sourceFacts>0);}
});

const custom=`workflow FLOW {
 take:
 left
 right
 main:
 first = left.map { it }
 second = first.futureCombine(right)
 routes = second.futureRoute { chosen: it; other: true }
 output = routes.chosen
 emit: results = output
}
workflow { FLOW(channel.of(1), channel.of(2)) }
`;

test('arbitrary call relationships trigger hybrid retrieval and parser-only fallback without Graphify',{
 skip:process.env.RUN_PARSER!=='1',timeout:30000,
},async()=>{
 const root=await mkdtemp(join(tmpdir(),'izs-hybrid-source-')),cwd=join(root,'project'),state=join(root,'state');await mkdir(cwd);await mkdir(state);await writeFile(join(cwd,'main.nf'),custom);
 const saved={checkout:process.env.GRAPHIFY_CHECKOUT,dependencies:process.env.GRAPH_DEPENDENCIES};process.env.GRAPHIFY_CHECKOUT=join(root,'absent-graphify');process.env.GRAPH_DEPENDENCIES=join(root,'absent-networkx');
 const client=new SourceGraph(cwd),manager=new WorkflowKnowledge({cwd,state,prompt:'Route the requested records.',mode:'functional',version:'26.04.6',parser:'v1',strategy:'hybrid',emit:()=>{}});
 try{
  const extracted=await client.query({entry:'main.nf',structureOnly:true,export:true});assert.ok(extracted.extraction,JSON.stringify(extracted));
  const call=extracted.extraction!.nodes.find(n=>n.type==='call'&&n.label==='futureCombine')!;assert.deepEqual(call.syntactic_inputs,['first','right']);assert.equal(call.dataflow_candidate,true);
  const reasons=structuralGraphReasons(extracted.extraction!);assert.ok(reasons.includes('multiple_binding_inputs'));assert.ok(reasons.includes('multiple_labeled_outputs'));
  // Unknown names are parser evidence only; this intentionally does not claim
  // that nonexistent future operators are executable or semantically checked.
  await manager.initialize();const frame=JSON.parse(manager.contextForModel());assert.equal(frame.retrieval.backend,'structural_fallback');assert.ok(frame.semanticCoverage.otherCalls.includes('futureCombine'));
  const inspected=await manager.inspect({file:'main.nf',symbol:'FLOW'});assert.equal(inspected.retrieval,'structural_fallback');assert.ok(inspected.contractFacts.some((f:any)=>f.label==='FLOW.results'));
  assert.equal((await manager.checkCompletion()).status,'BLOCKED');
 }finally{client.close();manager.close();if(saved.checkout===undefined)delete process.env.GRAPHIFY_CHECKOUT;else process.env.GRAPHIFY_CHECKOUT=saved.checkout;if(saved.dependencies===undefined)delete process.env.GRAPH_DEPENDENCIES;else process.env.GRAPH_DEPENDENCIES=saved.dependencies;await rm(root,{recursive:true,force:true});}
});

test('full Graphify queries retain unknown dataflow calls and reuse unchanged overlay graphs',{
 skip:process.env.RUN_GRAPH!=='1',timeout:30000,
},async()=>{
 const root=await mkdtemp(join(tmpdir(),'izs-hybrid-graph-')),cwd=join(root,'project'),state=join(root,'state');await mkdir(cwd);await mkdir(state);await writeFile(join(cwd,'main.nf'),custom);
 const manager=new WorkflowKnowledge({cwd,state,prompt:'Inspect these source relationships.',mode:'functional',version:'26.04.6',parser:'v1',strategy:'hybrid',emit:()=>{}});
 try{await manager.initialize();assert.equal(JSON.parse(manager.contextForModel()).retrieval.backend,'graph');
  assert.ok(JSON.parse(manager.contextForModel()).graphContext.text.includes('futureCombine'));
  await manager.inspect({file:'main.nf',symbol:'FLOW'});const repeated=await manager.inspect({file:'main.nf',symbol:'FLOW'});assert.equal(repeated.stats.overlayCacheHit,true);assert.ok(repeated.context?.includes('futureCombine'));
  const graph=JSON.parse(await readFile(join(state,'knowledge/graph.json'),'utf8'));assert.ok(graph.nodes.some((n:any)=>n.label==='futureCombine'&&n.dataflow_candidate));
 }finally{manager.close();await rm(root,{recursive:true,force:true});}
});

test('source-only ablation keeps the same evidence manager but never activates Graphify queries',{
 skip:process.env.RUN_PARSER!=='1',timeout:30000,
},async()=>{
 const root=await mkdtemp(join(tmpdir(),'izs-source-ablation-')),cwd=join(root,'project'),state=join(root,'state');await mkdir(cwd);await mkdir(state);await writeFile(join(cwd,'main.nf'),custom);
 const manager=new WorkflowKnowledge({cwd,state,prompt:'Inspect the routing relationships.',mode:'functional',version:'26.04.6',parser:'v1',strategy:'source',emit:()=>{}});
 try{await manager.initialize();const frame=JSON.parse(manager.contextForModel());assert.equal(frame.strategy,'source');assert.equal(frame.retrieval.graphStatus,'DISABLED_BY_MODE');assert.ok(!frame.graphContext);
  const inspected=await manager.inspect({file:'main.nf',symbol:'FLOW'});assert.equal(inspected.graphStatus,'DISABLED_BY_MODE');assert.ok(inspected.contractFacts.some((f:any)=>f.label==='FLOW.results'));assert.equal((await manager.checkCompletion()).status,'BLOCKED');
  const graph=JSON.parse(await readFile(join(state,'knowledge/graph.json'),'utf8'));assert.equal(graph.graphify_build_sha256,null);
 }finally{manager.close();await rm(root,{recursive:true,force:true});}
});

test('hybrid native contracts stay active when Graphify is missing and source/input changes invalidate evidence',{
 skip:process.env.RUN_PARSER!=='1'||process.env.RUN_NATIVE!=='1',timeout:90000,
},async()=>{
 const root=await mkdtemp(join(tmpdir(),'izs-hybrid-contracts-')),cwd=join(root,'project'),state=join(root,'state');await mkdir(cwd);await mkdir(state);
 const source='workflow DELIVER {\n take: records\n main: rows = records.map { n -> [n, "sequence"] }.flatten()\n emit: results = rows\n}\nworkflow { DELIVER(channel.fromList(params.records)) }\n';
 await writeFile(join(cwd,'main.nf'),source);await writeFile(join(cwd,'params.json'),JSON.stringify({records:[1]}));await writeFile(join(cwd,'input.txt'),'original bytes');
 const saved={checkout:process.env.GRAPHIFY_CHECKOUT,dependencies:process.env.GRAPH_DEPENDENCIES};process.env.GRAPHIFY_CHECKOUT=join(root,'absent-graphify');process.env.GRAPH_DEPENDENCIES=join(root,'absent-networkx');
 const manager=new WorkflowKnowledge({cwd,state,prompt:'Emit [ID,sequence] as results.',mode:'functional',version:'26.04.6',parser:'v1',strategy:'hybrid',paramsFile:'params.json',emit:()=>{}});
 const execute=async()=>{await manager.refresh();const before=await sourceHash(cwd),beforeProject=await projectHash(cwd);const result=await observeProject(cwd,{mode:'functional',trace:true,paramsFile:'params.json',version:'26.04.6',parser:'v1',evidenceRoot:join(state,'observations'),execute:req=>validate(req.cwd,'functional',{...req.options,runtimeHome:join(state,'runtime'),timeout:45000})});assert.equal(result.execution?.status,'PASS');await manager.recordObservation(result,before,'params.json',beforeProject);};
 try{await manager.initialize();assert.equal(JSON.parse(manager.contextForModel()).retrieval.backend,'structural');await execute();assert.equal((await manager.checkCompletion()).status,'FAIL');let frame=JSON.parse(manager.contextForModel());assert.equal(frame.retrieval.backend,'structural_fallback');assert.ok(frame.retrieval.reasons.includes('observed_contract_discrepancy'));assert.ok(frame.runtime.some((r:any)=>r.verdict==='PUBLIC_REQUIREMENT_FAILURE'));
  await writeFile(join(cwd,'main.nf'),source.replace('.flatten()',''));await execute();assert.equal((await manager.checkCompletion()).status,'PASS');assert.equal(JSON.parse(manager.contextForModel()).retrieval.backend,'structural');
  await writeFile(join(cwd,'input.txt'),'changed bytes');await manager.refresh();assert.equal((await manager.checkCompletion()).status,'BLOCKED');frame=JSON.parse(manager.contextForModel());assert.equal(frame.completion.stale,true);assert.ok(manager.contextForModel().length<=8000);
 }finally{manager.close();if(saved.checkout===undefined)delete process.env.GRAPHIFY_CHECKOUT;else process.env.GRAPHIFY_CHECKOUT=saved.checkout;if(saved.dependencies===undefined)delete process.env.GRAPH_DEPENDENCIES;else process.env.GRAPH_DEPENDENCIES=saved.dependencies;await rm(root,{recursive:true,force:true});}
});
