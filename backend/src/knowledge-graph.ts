import {appendFile,mkdir,readFile,writeFile,realpath,stat} from 'node:fs/promises';
import {resolve,relative,sep,isAbsolute} from 'node:path';
import {createHash} from 'node:crypto';
import {config} from './config.ts';
import {files,readText,sourceHash,projectHash} from './files.ts';
import {SourceGraph,type GraphExtraction,type GraphNode,type GraphEdge,type GraphResult} from './source-graph.ts';
import {nextflowSemantics} from './nextflow-semantics.ts';
import {focusedKnowledge} from './context-budget.ts';
import {hybridContext} from './knowledge-context.ts';
import {structuralGraphReasons} from './knowledge-structure.ts';
import type {Validation} from '../../shared/types.ts';

const digest=(value:unknown)=>createHash('sha256').update(typeof value==='string'?value:JSON.stringify(value)).digest('hex');
const id=(kind:string,value:unknown)=>'kg_'+kind+'_'+digest(value).slice(0,20);
const clip=(value:unknown,n=1400)=>JSON.stringify(value).slice(0,n);
type Emit=(kind:string,data:any)=>void;
interface ObservationRecord {id:string;sourceHash:string;projectHash?:string;parametersHash:string;version?:string;parser?:string;mode:string;recordedAt?:number;result:any}
type BehaviorRecord=Omit<ObservationRecord,'id'>&{runId?:string};
export interface GraphCompletion {status:'PASS'|'FAIL'|'BLOCKED';detail:string;requiredOutputs:string[];observedOutputs:string[];sourceHash:string;projectHash:string;version:string;parser:string;mode:string;counterexamples:any[];scope:string}

export function publicOutputRequirements(requests:string[]){
 const labels=new Set<string>();let minimum=0;
 const ignored=new Set(['both','all','one','each','the','a','an','it','them','two','these','those','only','separate','for']);
 for(const request of requests){
  for(const label of [...labels])if(new RegExp('\\b(?:remove|drop|stop emitting)\\s+(?:the\\s+)?(?:output\\s+)?[`"\']?'+label+'\\b','i').test(request))labels.delete(label);
  for(const m of request.matchAll(/\brename\s+(?:output\s+)?([A-Za-z_]\w*)\s+to\s+([A-Za-z_]\w*)/gi))if(labels.has(m[1])){labels.delete(m[1]);labels.add(m[2]);}
  for(const m of request.matchAll(/\bemit\s+(?:an?\s+)?(?:(['"`])([A-Za-z_]\w*)\1|([A-Za-z_]\w*))/gi)){
   const label=m[2]??m[3],tail=request.slice(m.index!+m[0].length);
   // An English modifier followed by prose is not an output identifier.
   // Recognize code-marked names or a bare label at a naming boundary; leave
   // broader natural-language requirements to the coder/public checks.
   const named=!!m[1]||label.includes('_')||/^\s*(?:[.,;!?]|$|\b(?:and|from)\b)/i.test(tail);
   if(named&&!ignored.has(label.toLowerCase()))labels.add(label);
  }
  for(const sentence of request.split(/(?<=[.!?])\s+/))if(/\b(?:emit|output)\b/i.test(sentence))for(const m of sentence.matchAll(/\bas\s+[`"']?([A-Za-z_]\w*_[A-Za-z_]\w*)/g))labels.add(m[1]);
  if(/\bemit both outputs\b/i.test(request))minimum=Math.max(minimum,2);
 }
 for(const tuple of publicTupleRequirements(requests))labels.add(tuple.output);
 return{labels:[...labels],minimum};
}

/** Recognize only an explicit outer tuple followed by a named output. */
export function publicTupleRequirements(requests:string[]){
 const requirements=new Map<string,{output:string;arity:number;source:string}>();
 for(const request of requests){
  for(const label of requirements.keys())if(new RegExp('\\b(?:remove|drop|stop emitting)\\s+(?:the\\s+)?(?:output\\s+)?[`"\']?'+label+'\\b','i').test(request))requirements.delete(label);
  for(const rename of request.matchAll(/\brename\s+(?:output\s+)?([A-Za-z_]\w*)\s+to\s+([A-Za-z_]\w*)/gi)){const previous=requirements.get(rename[1]);if(previous){requirements.delete(rename[1]);requirements.set(rename[2],{...previous,output:rename[2]});}}
  for(const match of request.matchAll(/\bemit\s+\[/gi)){
   const start=match.index!+match[0].length-1;let depth=0,arity=1,end=-1,quote='';
   for(let i=start;i<Math.min(request.length,start+1800);i++){
    const char=request[i];if(quote){if(char===quote&&request[i-1]!=='\\')quote='';continue;}if(char==='"'||char==="'"){quote=char;continue;}
    if(char==='[')depth++;else if(char===']'){depth--;if(depth===0){end=i;break;}}else if(char===','&&depth===1)arity++;
   }
   if(end<0||!request.slice(start+1,end).trim())continue;
   const output=/^\s+(?:records\s+)?as\s+[`"']?([A-Za-z_]\w*)/i.exec(request.slice(end+1))?.[1];
   if(output)requirements.set(output,{output,arity,source:request.slice(match.index!,end+1)});
  }
 }
 return[...requirements.values()];
}

/** Per-project semantic graph: source + pinned rules + immutable requests + actual execution evidence. */
export class WorkflowKnowledge {
 private project:SourceGraph;private references:SourceGraph;
 private source?:GraphExtraction;private entry:string;private lastFingerprint='';
 private requests:string[];private observations:ObservationRecord[]=[];private validations:Array<Validation&{projectHash?:string;recordedAt?:number}>=[];
 private currentHash='';private modelContext='';private serial=0;private completion?:GraphCompletion;
 private behavior:BehaviorRecord[]=[];
 private latest?:GraphResult;private artifactPaths=new Map<string,ObservationRecord>();
 private inputParameters:Record<string,any>={};
 private seenQueries=new Set<string>();
 private home:string;private currentProjectHash='';
 private graphUnavailable?:string;private explicitGraphFocus=false;
 private previousEntryCalls=new Set<string>();private recentEntryCalls=new Set<string>();private operatorSourceHash='';
 constructor(private options:{cwd:string;state:string;entry?:string;version:string;parser:string;prompt:string;emit:Emit;mode:'stub'|'functional';paramsFile?:string;strategy?:'hybrid'|'source'|'graph';focused?:boolean}){
  this.project=new SourceGraph(options.cwd);this.references=new SourceGraph(config.publicSources);this.requests=[options.prompt];
  this.entry=options.entry??'main.nf';
  // Two entries can have identical project hashes and different observations.
  // Keep the original primary ledger readable across application upgrades.
  this.home=resolve(options.state,'knowledge',this.entry==='main.nf'?'.':digest(this.entry));
 }
 async initialize(options:{deferSource?:boolean}={}){
  await mkdir(this.home,{recursive:true});
  try{const saved=JSON.parse(await readFile(resolve(this.home,'ledger.json'),'utf8'));this.observations=saved.observations??[];this.validations=saved.validations??[];this.behavior=saved.behavior??[];}catch(e:any){if(e.code!=='ENOENT')throw e;}
  for(const record of this.observations)this.indexArtifacts(record);
  if(!options.deferSource)await this.refresh();
 }
 async requirements(requests:string[],options:{deferSource?:boolean}={}){this.requests=[...requests];if(!options.deferSource)await this.refresh();}
 contextForModel(){return this.modelContext;}
 sourceIdentity(){return this.currentHash;}
 projectIdentity(){return this.currentProjectHash;}
 lastCompletion(){return this.completion;}
 async parametersHash(path=this.options.paramsFile){try{return path?digest(await readText(this.options.cwd,path)):digest(null);}catch{return digest(null);}}
 async faultGraph(entry:string,signal?:AbortSignal){
  return this.project.query({entry,structureOnly:true,export:true,depth:1,budget:900,retrievalGoal:'repair'},signal);
 }
 async inspect(args:{file?:string;entry?:string;symbol?:string;query?:string;reference?:boolean;depth?:number;budget?:number;goal?:'implementation'|'symbol'|'dataflow'|'repair'|'completion';explore?:boolean},signal?:AbortSignal){
  const client=args.reference?this.references:this.project;
  const query={entry:args.entry??args.file??this.entry,file:args.file,symbol:args.symbol,query:args.query,depth:args.depth??(this.options.focused?1:undefined),budget:args.budget,...(this.options.focused&&!args.explore?{retrievalGoal:args.goal??(args.symbol?'symbol':'dataflow')}:{})};
  const sourceOnly=this.options.strategy==='source';
  const initial=await client.query({...query,export:!sourceOnly,...(sourceOnly?{structureOnly:true}:{})},signal);
  let result:GraphResult;
  if(sourceOnly)result={...initial,retrieval:'structural',graphStatus:'DISABLED_BY_MODE'};
  else if(!initial.extraction){
   if(this.options.strategy!=='hybrid'||initial.status!=='BLOCKED')return initial;
   const structural=await client.query({...query,structureOnly:true},signal);
   result={...structural,retrieval:'structural_fallback',graphStatus:initial.status,graphDetail:initial.detail,scope:'Actual CST source facts; Graphify traversal is unavailable. Native checks and automatic runtime/contract evidence remain active.'};
  }else{
   const overlay=await this.overlay(initial.extraction,!!args.reference);
   result=await client.query({...query,overlay},signal);
   if(this.options.strategy==='hybrid'&&result.status!=='BLOCKED'){this.graphUnavailable=undefined;if(!args.reference)this.explicitGraphFocus=true;}
  }
  const identity=digest([result.stats?.fingerprint,result.stats?.overlayFingerprint,args]);
  result.sourceEvidenceIdentity=identity;result.sourceEvidenceUnchanged=this.seenQueries.has(identity);this.seenQueries.add(identity);
  if(this.seenQueries.size>256)this.seenQueries.delete(this.seenQueries.values().next().value!);
  if(result.sourceEvidenceUnchanged)result.reuseNote='This query has unchanged source and knowledge evidence. Reuse it; new source, inputs or execution evidence will invalidate this identity.';
  this.options.emit('knowledge_query',{reference:!!args.reference,file:args.file,symbol:args.symbol,status:result.status,fingerprint:result.stats?.fingerprint,overlayFingerprint:result.stats?.overlayFingerprint});
  return result;
 }
 async refresh(signal?:AbortSignal){
  this.currentHash=await sourceHash(this.options.cwd);
  this.currentProjectHash=await projectHash(this.options.cwd);
  try{this.inputParameters=this.options.paramsFile?JSON.parse(await readText(this.options.cwd,this.options.paramsFile)):{};}catch{this.inputParameters={};}
  // Before the first write an imported workspace can contain many other
  // entry workflows. Never infer one of them when Studio selected a target.
  const available=(await files(this.options.cwd)).filter(f=>this.options.entry?f.path===this.entry:f.path.endsWith('.nf')&&!f.path.startsWith('fixtures/'));
  if(!available.length){this.latest=undefined;this.source=undefined;this.modelContext=await this.initialContext();return{status:'WAITING_FOR_SOURCE'};}
  if(!available.some(f=>f.path===this.entry)){
   const terms=this.requests.join(' ').toLowerCase().match(/[A-Za-z][\w-]{3,}/g)??[];
   available.sort((a,b)=>terms.filter(t=>b.path.toLowerCase().includes(t)).length-terms.filter(t=>a.path.toLowerCase().includes(t)).length||a.path.localeCompare(b.path));this.entry=available[0].path;
  }
  if(available.some(f=>f.path==='main.nf'))this.entry='main.nf';
  const hybrid=this.options.strategy==='hybrid'||this.options.strategy==='source';
  const result=await this.project.query({entry:this.entry,export:true,budget:1200,...(hybrid?{structureOnly:true}:{})},signal);
  if(!result.extraction){
   this.latest=result;this.source=undefined;
   this.modelContext=hybrid?(this.options.focused?((value:any,_expanded?:boolean)=>focusedKnowledge(value)):hybridContext)({sourceStatus:result.status,sourceHash:this.currentHash,projectHash:this.currentProjectHash,requirements:this.requests,sourceFacts:[],channelFacts:[],rules:[],runtime:[],retrieval:{backend:'unavailable',reasons:[],graphStatus:'NOT_REQUESTED',detail:result.detail}},false):JSON.stringify({knowledgeGraph:result.status,detail:result.detail,requirements:this.requests,scope:'Unavailable source graph is not a successful analysis'});
   return result;
  }
  this.source=result.extraction;
  const overlay=await this.overlay(this.source,false);
  const reasons=hybrid?await this.graphReasons():['full_graph_mode'];
  let enriched:GraphResult;
  let retrieval={backend:'graph',reasons,graphStatus:'AVAILABLE',detail:undefined as string|undefined};
  if(hybrid){
   const extraction={...this.source,nodes:[...this.source.nodes,...overlay.nodes],edges:[...this.source.edges,...overlay.edges]};
   enriched={...result,extraction,nodes:extraction.nodes.length,edges:extraction.edges.length,stats:{...result.stats,overlayFingerprint:digest(overlay)}};
   retrieval={backend:'structural',reasons,graphStatus:'NOT_REQUESTED',detail:undefined};
   if(this.options.strategy==='source')retrieval={backend:'structural',reasons,graphStatus:'DISABLED_BY_MODE',detail:undefined};
   else if(reasons.length){
    const focus=await this.graphFocus();
    const graph:GraphResult=this.graphUnavailable?{status:'BLOCKED',detail:this.graphUnavailable}:await this.project.query({entry:this.entry,...focus,query:this.requests.at(-1)?.slice(0,200)??'workflow',overlay,export:true,budget:1800,depth:this.options.focused?1:3,...(this.options.focused?{retrievalGoal:reasons.some(r=>r.includes('failure')||r.includes('diagnostic'))?'repair':'implementation'}:{})},signal);
    if(graph.extraction){enriched=graph;retrieval={backend:'graph',reasons,graphStatus:'AVAILABLE',detail:undefined};}
    else{if(graph.status==='BLOCKED')this.graphUnavailable=graph.detail??graph.status;retrieval={backend:'structural_fallback',reasons,graphStatus:graph.status,detail:graph.detail??graph.status};}
   }
  }else enriched=await this.project.query({entry:this.entry,query:this.requests.at(-1)?.slice(0,200)??'workflow',overlay,export:true,budget:1800},signal);
  this.explicitGraphFocus=false;
  this.latest=enriched;
  const related=new Set<string>(hybrid?enriched.relatedNodeIds??[]:[]);
  const inFocus=(n:GraphNode)=>!this.options.focused||!related.size||related.has(n.id);
  const sourceFacts=this.source.nodes.filter(inFocus).filter(n=>['take','emit','returned_field'].includes(n.type)||(n.type==='process_definition'&&n.metadata_fields?.length)).sort((a,b)=>Number(related.has(b.id))-Number(related.has(a.id))).slice(0,28).map(n=>({kind:n.type,label:n.label,file:n.source_file,line:n.source_location,source:(n.contract??n.summary)?.slice(0,900),metadataFields:n.metadata_fields,confidence:n.confidence}));
  const channelFacts=this.source.nodes.filter(inFocus).filter(n=>n.branch_labels?.length||hybrid&&n.closure_labels?.length||n.source_file===this.entry&&(n.projection_syntax||n.named_arguments?.length||n.type==='binding'||hybrid&&n.dataflow_candidate)).sort((a,b)=>Number(!!b.branch_labels?.length)-Number(!!a.branch_labels?.length)).slice(0,16).map(n=>({kind:n.type,label:n.label,file:n.source_file,line:n.source_location,expression:n.expression?.slice(0,600),namedArguments:n.named_arguments,projection:n.projection_syntax,branchLabels:n.branch_labels?.length?n.branch_labels:undefined,destructuredOutputs:n.destructured_outputs?.length?n.destructured_outputs:undefined,...(hybrid?{syntacticInputs:n.syntactic_inputs,closureLabels:n.closure_labels?.length?n.closure_labels:undefined}:{} )}));
  const relevantRules=overlay.nodes.filter(n=>n.type==='semantic_rule').map(n=>({rule:n.label,detail:n.summary,examples:n.examples,provenance:n.provenance}));
  const focusCalls=new Set(this.source.nodes.filter(n=>n.type==='call'&&n.source_file===this.entry).map(n=>n.label));
  if(this.options.focused&&this.operatorSourceHash!==this.currentHash){const added=[...focusCalls].filter(name=>!this.previousEntryCalls.has(name));if(added.length)this.recentEntryCalls=new Set(added);this.previousEntryCalls=focusCalls;this.operatorSourceHash=this.currentHash;}
  if(hybrid)relevantRules.sort((a,b)=>(this.options.focused?Number(this.recentEntryCalls.has(b.rule))-Number(this.recentEntryCalls.has(a.rule)):0)||Number(focusCalls.has(b.rule))-Number(focusCalls.has(a.rule)));
  const summarized=new Set(relevantRules.map(rule=>rule.rule)),otherCalls=[...new Set(this.source.nodes.filter(n=>n.type==='call'&&n.dataflow_candidate&&!n.resolved_kind&&!summarized.has(n.label)).map(n=>n.label))];
  const semanticCoverage=hybrid?{otherCalls:otherCalls.slice(0,12),otherCallsOmitted:Math.max(0,otherCalls.length-12),scope:'Source relationships are extracted for arbitrary calls. A missing curated rule may describe ordinary Groovy or a custom operator; its semantics are unproved, not invalid.'}:undefined;
  const runtime=overlay.nodes.filter(n=>['runtime_binding','runtime_output','counterexample','diagnostic','behavioral_check',...(hybrid?['runtime_type']:[])].includes(n.type)).slice(hybrid?-60:-18).map(n=>({kind:n.type,label:n.label,detail:n.summary,validity:n.validity,provenance:n.provenance,...(hybrid?{verdict:n.verdict,checkStatus:n.checkStatus}:{} )}));
  const snapshot={protocol:hybrid?'workflow-knowledge-hybrid-v1':'workflow-knowledge-v1',strategy:this.options.strategy??'graph',retrieval,graphContext:hybrid&&retrieval.backend==='graph'?enriched.context:undefined,sourceFingerprint:result.stats?.fingerprint,sourceHash:this.currentHash,projectHash:this.currentProjectHash,sourceStatus:result.status,requirements:this.requests.map(text=>text.slice(0,6000)),sourceFacts,channelFacts,rules:relevantRules,runtime,relationships:(enriched as any).relationships,completion:this.completion,semanticCoverage,scope:'Source facts and documented semantics guide repair. Runtime values apply only to the recorded source, parameters and execution mode. Stale observations are historical counterexamples, not passes for edited code.'};
  // Replace the ephemeral retrieval context; do not append a growing graph to chat history.
  const frame={...snapshot,requirements:this.requests.map(text=>text.slice(0,2000)),sourceFacts:[...sourceFacts],channelFacts:[...channelFacts],rules:[...relevantRules],runtime:[...runtime]};
  while(JSON.stringify(frame).length>20000&&(frame.sourceFacts.length>4||frame.channelFacts.length>4||frame.rules.length>4||frame.runtime.length>3)){
   if(frame.sourceFacts.length>4)frame.sourceFacts.pop();else if(frame.channelFacts.length>4)frame.channelFacts.pop();else if(frame.rules.length>4)frame.rules.pop();else frame.runtime.shift();
  }
  this.modelContext=hybrid?(this.options.focused?focusedKnowledge(snapshot):hybridContext(snapshot,reasons.length>0)):JSON.stringify(frame);
  const fingerprint=digest({source:this.source.files,overlay,...(hybrid?{retrieval}:{} )});
  if(fingerprint!==this.lastFingerprint){
   this.lastFingerprint=fingerprint;await writeFile(resolve(this.home,'graph.json'),JSON.stringify({...enriched.extraction,sourceProtocol:enriched.extraction?.protocol,protocol:snapshot.protocol,sourceHash:this.currentHash,retrieval},null,2));
   await writeFile(resolve(this.home,'context.json'),JSON.stringify(snapshot,null,2));
   this.options.emit('knowledge_update',{sourceHash:this.currentHash,fingerprint,nodes:enriched.nodes,edges:enriched.edges,rules:relevantRules.length,runtimeFacts:runtime.length,sourceStatus:result.status,...(hybrid?{strategy:'hybrid',retrieval,contextCharacters:this.modelContext.length}:{})});
  }
  return enriched;
 }
 private async initialContext(){
  const operators=new Set(this.requests.join(' ').match(/[A-Za-z]\w*/g)??[]);
  const rules=(await nextflowSemantics(this.options.version)).filter(r=>operators.has(r.operator)||['of','fromList','value','map'].includes(r.operator));
  const snapshot={protocol:'workflow-knowledge-v1',sourceStatus:'WAITING_FOR_SOURCE',requirements:this.requests,rules,action:'Copy exact public components and create the workflow. The graph will refresh automatically after source changes; inspect_workflow_context can also inspect reference:true files before copying.'};
  return this.options.strategy==='hybrid'||this.options.strategy==='source'?(this.options.focused?((value:any,_expanded?:boolean)=>focusedKnowledge(value)):hybridContext)({...snapshot,strategy:this.options.strategy,sourceFacts:[],channelFacts:[],runtime:[],retrieval:{backend:'structural',reasons:[],graphStatus:'NOT_REQUESTED'},rules:rules.map(r=>({rule:r.operator,detail:r.summary,provenance:r.documentation}))},false):JSON.stringify(snapshot);
 }
 private async graphFocus(){
  const source=this.source!;
  const params=await this.parametersHash(),latest=[...this.observations].reverse().find(o=>this.isCurrent(o,this.currentHash,this.currentProjectHash,params));
  const failure=latest&&this.findCounterexamples(latest).find(c=>c.file&&['PUBLIC_REQUIREMENT_FAILURE','REVIEW_REQUIRED'].includes(c.verdict));
  const target=failure?source.nodes.filter(n=>n.source_file===failure.file&&n.type.endsWith('_definition')).find(n=>{const start=Number(/\d+/.exec(n.source_location??'')?.[0]),line=Number(/\d+/.exec(failure.location??'')?.[0]);return start<=line&&line<=Number(n.source_location?.split('-L')[1]??start);}):undefined;
  const call=source.nodes.filter(n=>n.type==='call'&&n.dataflow_candidate).sort((a,b)=>(b.syntactic_inputs?.length??0)+(b.closure_labels?.length??0)-(a.syntactic_inputs?.length??0)-(a.closure_labels?.length??0))[0];
  const owner=target??(call?source.nodes.find(n=>n.source_file===call.source_file&&n.type.endsWith('_definition')&&(n.start_byte??0)<=(call.start_byte??0)&&(n.end_byte??0)>=(call.end_byte??0)):undefined);
  return owner?{file:owner.source_file,symbol:owner.label}:{};
 }
 private async graphReasons(){
  const reasons:string[]=this.source?structuralGraphReasons(this.source):[];
  if(this.explicitGraphFocus)reasons.push('explicit_graph_query');
  const params=await this.parametersHash(),current=this.observations.filter(o=>this.isCurrent(o,this.currentHash,this.currentProjectHash,params));
  if(current.some(o=>this.findCounterexamples(o).some(c=>['PUBLIC_REQUIREMENT_FAILURE','REVIEW_REQUIRED'].includes(c.verdict))))reasons.push('observed_contract_discrepancy');
  if(current.at(-1)?.result.execution?.status==='FAIL')reasons.push('native_failure');
  const last=current.at(-1),failed=[...this.validations].reverse().find(v=>v.sourceHash===this.currentHash&&v.projectHash===this.currentProjectHash&&v.version===this.options.version&&v.parser===this.options.parser&&v.status==='FAIL');
  if(failed&&(!last||last.result.execution?.status!=='PASS'||(failed.recordedAt??0)>=(last.recordedAt??0)))reasons.push('native_diagnostic');
  const checks=this.behavior.filter(check=>this.isCurrent(check,this.currentHash,this.currentProjectHash,params)),run=checks.at(-1)?.runId;
  if(checks.some(check=>check.runId===run&&check.result.status==='FAIL'))reasons.push('public_behavior_failure');
  return reasons;
 }
 private async overlay(source:GraphExtraction,reference:boolean){
  const nodes:GraphNode[]=[],edges:GraphEdge[]=[];
  const add=(kind:string,key:unknown,label:string,summary:string,provenance:any,validity='CURRENT',confidence='EXTRACTED')=>{
   const nid=id(kind,key);nodes.push({id:nid,label,type:kind,file_type:'concept',source_file:provenance?.source_file??'knowledge/'+kind,source_location:provenance?.source_location,summary,knowledge:true,confidence,validity,provenance,_origin:'ast'});return nid;
  };
  const link=(a:string,b:string,relation:string,confidence='INFERRED')=>edges.push({source:a,target:b,relation,confidence,source_file:'knowledge/links'});
  const words=new Set(this.requests.join(' ').match(/[A-Za-z]\w*/g)??[]),calls=source.nodes.filter(n=>n.type==='call');
  for(const rule of await nextflowSemantics(this.options.version)){
   const uses=rule.operator==='process_path'?source.nodes.filter(n=>n.type==='emit'&&/\bpath\b/.test(n.contract??'')):calls.filter(n=>n.label===rule.operator);if(!uses.length&&!words.has(rule.operator)&&!['of','fromList','map'].includes(rule.operator))continue;
   const d=rule.documentation,doc=add('documentation',[d.sha256,d.startLine],d.path+'#'+rule.operator,'Pinned official documentation for '+rule.operator,{...d,source_file:'documentation/'+d.path,source_location:'L'+d.startLine});
   const r=add('semantic_rule',[this.options.version,rule.operator],rule.operator,rule.summary,d,'CURRENT','INFERRED');link(r,doc,'grounded_in','EXTRACTED');for(const use of uses)link(r,use.id,'applies_to');
   if(rule.examples?.length){nodes.find(n=>n.id===r)!.examples=rule.examples;for(const example of rule.examples){const code=add('documentation_example',example.sha256,example.path,example.text,{...example,version:this.options.version,source_file:'documentation/'+example.path},'CURRENT','EXTRACTED');link(r,code,'illustrated_by','EXTRACTED');}}
  }
  const requirementNodes:string[]=[];
  for(const [index,text] of this.requests.entries()){
   const req=add('requirement',text,'Scientist request '+(index+1),text.slice(0,6000),{origin:'scientist',requestSha256:digest(text),source_file:'requirements/request-'+index},index===this.requests.length-1?'CURRENT_CHANGE':'PRESERVED_HISTORY');
   requirementNodes.push(req);
   for(const n of source.nodes.filter(n=>['emit','take','process_definition','workflow_definition'].includes(n.type))){const token=String(n.port_name??n.label);if(token&&text.includes(token))link(req,n.id,'mentions_source_contract');}
  }
  if(reference)return{nodes,edges};
  const parametersHash=await this.parametersHash();
  for(const observation of this.observations.slice(-6)){
   const current=this.isCurrent(observation,this.currentHash,this.currentProjectHash,parametersHash);
   const validity=current?'CURRENT':'STALE_AFTER_SOURCE_OR_INPUT_CHANGE';
   for(const b of observation.result.intermediates??[]){
    const provenance={...b.location,sourceHash:observation.sourceHash,parametersHash:observation.parametersHash,mode:observation.mode,nativeStatus:observation.result.execution?.status,directory:observation.result.directory};
    const runtime=add('runtime_binding',[observation.id,b.location],`${b.location.workflow}.${b.location.binding}`,clip({scope:b.scope,count:b.count,values:b.values.slice(0,2),types:b.types.slice(0,2),truncated:b.truncated},2000),provenance,validity);
    for(const n of source.nodes.filter(n=>n.source_file===b.location.source_file&&(n.label===`${b.location.workflow}.${b.location.binding}`||n.label===b.location.workflow)))link(runtime,n.id,current?'observed_at':'previously_observed_at','EXTRACTED');
    const classes=new Map<string,string[]>();
    const collect=(type:any,path:string)=>{if(!type)return;const locations=classes.get(type.className)??[];if(locations.length<2)locations.push(path);classes.set(type.className,locations);for(const [i,t] of (type.items??[]).entries())collect(t,path+'['+i+']');for(const [key,t] of Object.entries(type.fields??{}))collect(t,path+'.'+key);};
    b.types.slice(0,2).forEach((type:any,i:number)=>collect(type,'record['+i+']'));
    for(const [className,paths] of [...classes].slice(0,6)){const type=add('runtime_type',[observation.id,b.location,className],className,clip({paths,scope:'Actual types in bounded observed records, not a universal type inference'}),provenance,validity);link(runtime,type,'has_observed_type','EXTRACTED');}
   }
   for(const output of observation.result.observations??[]){
    const runtime=add('runtime_output',[observation.id,output.workflow,output.output],`${output.workflow}.${output.output}`,clip({count:output.values.length,values:output.values.slice(0,2),types:output.types?.slice(0,2)},2000),{sourceHash:observation.sourceHash,parametersHash:observation.parametersHash,mode:observation.mode,directory:observation.result.directory},validity);
    for(const n of source.nodes.filter(n=>n.type==='emit'&&(n.label===`${output.workflow}.${output.output}`||n.port_name===output.output)))link(runtime,n.id,current?'observed_at':'previously_observed_at','EXTRACTED');
   }
   for(const counterexample of this.findCounterexamples(observation)){
    const c=add('counterexample',[observation.id,counterexample],counterexample.kind,clip(counterexample,1800),{sourceHash:observation.sourceHash,parametersHash:observation.parametersHash,mode:observation.mode},validity,'INFERRED');
    nodes.find(n=>n.id===c)!.verdict=counterexample.verdict;
    for(const n of source.nodes.filter(n=>n.source_file===counterexample.file&&n.source_location===counterexample.location))link(c,n.id,'investigate_at');
    const trace=observation.result.intermediates?.find((b:any)=>b.location.source_file===counterexample.file&&b.location.binding===counterexample.binding);
    if(trace)link(id('runtime_binding',[observation.id,trace.location]),c,'supports_review','EXTRACTED');
    for(const req of requirementNodes)link(c,req,'review_against_public_request');
   }
  }
  const lastBehaviorRun=[...this.behavior].reverse().find(check=>this.isCurrent(check,this.currentHash,this.currentProjectHash,parametersHash))?.runId;
  const behaviorForContext=[...this.behavior].sort((a,b)=>Number(a.runId===lastBehaviorRun)-Number(b.runId===lastBehaviorRun)||Number(a.result.status!=='PASS')-Number(b.result.status!=='PASS')).slice(-8);
  for(const check of behaviorForContext){
   const current=this.isCurrent(check,this.currentHash,this.currentProjectHash,parametersHash),validity=!current?'STALE_AFTER_SOURCE_OR_INPUT_CHANGE':check.runId===lastBehaviorRun?'CURRENT':'SUPERSEDED_CHECK';
   const b=add('behavioral_check',[check.runId,check.sourceHash,check.result],check.result.relation,clip(check.result,2400),{sourceHash:check.sourceHash,projectHash:check.projectHash,parametersHash:check.parametersHash,version:check.version,parser:check.parser,mode:check.mode,scope:check.result.evidenceScope,origin:'executed public behavioral obligation'},validity,'EXTRACTED');
   nodes.find(n=>n.id===b)!.checkStatus=check.result.status;
   for(const req of requirementNodes)link(b,req,'checks_public_obligation');
  }
  for(const validation of this.validations.slice(-3))for(const finding of validation.findings.filter(f=>f.status==='FAIL')){
   let validity=validation.sourceHash===this.currentHash?'CURRENT':'STALE_AFTER_SOURCE_OR_INPUT_CHANGE';
   if(this.options.strategy==='hybrid'||this.options.strategy==='source'){
    const current=validation.sourceHash===this.currentHash&&validation.projectHash===this.currentProjectHash&&validation.version===this.options.version&&validation.parser===this.options.parser;
    const later=[...this.observations].reverse().find(o=>this.isCurrent(o,this.currentHash,this.currentProjectHash,parametersHash)&&o.result.execution?.status==='PASS');
    validity=!current?'STALE_AFTER_SOURCE_OR_INPUT_CHANGE':later&&(later.recordedAt??0)>(validation.recordedAt??0)?'SUPERSEDED_BY_NATIVE_PASS':'CURRENT';
   }
   const d=add('diagnostic',[validation.id,finding],finding.kind,finding.detail.slice(0,2200),{source_file:finding.path,source_location:finding.line?'L'+finding.line:undefined,sourceHash:validation.sourceHash,version:validation.version,parser:validation.parser,mode:validation.mode},validity);
   for(const n of source.nodes.filter(n=>n.source_file===finding.path&&n.type.endsWith('_definition')))link(d,n.id,'diagnosed_in');
  }
  return{nodes,edges};
 }
 private findCounterexamples(observation:ObservationRecord){
  const examples:any[]=[];const result=observation.result;
  for(const requirement of publicTupleRequirements(this.requests))for(const output of result.observations??[]){
   if(output.output!==requirement.output)continue;
   const index=output.values.findIndex((value:any)=>!Array.isArray(value)||value.length!==requirement.arity);if(index<0)continue;
   const location=this.source?.nodes.find(n=>n.type==='emit'&&n.port_name===output.output&&n.label===`${output.workflow}.${output.output}`);
   examples.push({kind:'emitted_tuple_shape',file:location?.source_file,location:location?.source_location,output:output.output,expectedArity:requirement.arity,actual:output.values[index],types:output.types?.[index],publicRequirement:requirement.source,verdict:'PUBLIC_REQUIREMENT_FAILURE',detail:`The public request explicitly emits a ${requirement.arity}-field tuple as ${output.output}, but an observed emission is ${Array.isArray(output.values[index])?'a '+output.values[index].length+'-field list':'a scalar value'}. Keep the record boundary intact; native success alone does not satisfy that shape.`,scope:'Explicit public outer tuple arity on actual observed records; nested meanings and biological validity are not inferred'});
  }
  for(const trace of result.intermediates??[]){
   const classes=JSON.stringify(trace.types??[]);
   if(classes.includes('GString'))examples.push({kind:'observed_interpolated_string',file:trace.location.source_file,location:trace.location.source_location,binding:trace.location.binding,actual:trace.values.slice(0,1),types:trace.types.slice(0,1),detail:'A Groovy GString was observed. Java collection/hash-key equality can differ from Groovy value equality with JSON Strings. Check actual predicate operands; the printable text alone is insufficient.',verdict:'INVESTIGATE',scope:'Observed values only; not a universal return type'});
   if(trace.scope==='channel'&&trace.count===0){
    const upstream=(result.intermediates??[]).filter((b:any)=>b.location.workflow===trace.location.workflow&&b.scope==='channel'&&b.count>0);
    if(upstream.length){
     const selectors=Object.entries(this.inputParameters).filter(([key,value])=>/select/i.test(key)&&Array.isArray(value)&&value.every(v=>typeof v==='string')).flatMap(([,value])=>value as string[]);
     const strings=(v:any):string[]=>typeof v==='string'?[v]:Array.isArray(v)?v.flatMap(strings):v&&typeof v==='object'&&!v.__path?Object.values(v).flatMap(strings):[];
     const present=upstream.flatMap((b:any)=>b.values.flatMap(strings));
     const selected=selectors.find(s=>present.includes(s));
     const predicate=this.source?.nodes.find(n=>n.source_file===trace.location.source_file&&n.label===`${trace.location.workflow}.${trace.location.binding}`)?.expression??'';
     const intent=this.requests.at(-1)??'',exclusion=/\b(?:exclude|remove|drop|discard|reject)\b[^.!?]{0,60}\bselect(?:ed|ion)?\b/i.test(intent);
     const selection=!!selected&&!exclusion&&/\b(?:select|keep|retain|include)\b/i.test(intent)&&/\.filter\b/.test(predicate)&&/select/i.test(predicate);
     examples.push({kind:selection?'selected_value_disappears':'empty_downstream_channel',file:trace.location.source_file,location:trace.location.source_location,binding:trace.location.binding,before:upstream.slice(0,2).map((b:any)=>({binding:b.location.binding,count:b.count,example:b.values[0]})),after:[],...(selection?{selectedValue:selected,smallExample:{selected:[selected],record:upstream.flatMap((b:any)=>b.values).find((v:any)=>strings(v).includes(selected!))},assumptions:'Selection intent inferred from the public request, selector parameter and source filter. Confirm the relationship; this is not a hidden expected answer.'}:{}),verdict:selection?'REVIEW_REQUIRED':'INVESTIGATE',detail:selection?'A publicly selected printable value is present upstream but disappears at this selection filter. Inspect its concrete value/type and the predicate before declaring completion.':'An upstream value is present while this downstream channel is empty. Empty filtering is not automatically an error.'});
    }
   }
  }
  const priority=(example:any)=>example.verdict==='PUBLIC_REQUIREMENT_FAILURE'?2:example.verdict==='REVIEW_REQUIRED'?1:0;
  return examples.sort((a,b)=>priority(b)-priority(a)).slice(0,8);
 }
 async recordValidation(validation:Validation,beforeProjectHash=this.currentProjectHash){this.validations.push({...validation,projectHash:beforeProjectHash,recordedAt:Date.now()});this.validations=this.validations.slice(-8);await this.saveLedger();await this.refresh();}
 async recordObservation(result:any,beforeHash:string,paramsFile=this.options.paramsFile,beforeProjectHash=this.currentProjectHash){
  const record={id:'execution_'+(++this.serial)+'_'+digest(result.directory??result).slice(0,12),sourceHash:beforeHash,projectHash:beforeProjectHash,parametersHash:await this.parametersHash(paramsFile),version:result.execution?.version??this.options.version,parser:result.execution?.parser??this.options.parser,mode:result.execution?.mode??this.options.mode,recordedAt:Date.now(),result};
  this.observations.push(record);this.observations=this.observations.slice(-8);
  this.indexArtifacts(record);
  await appendFile(resolve(this.home,'executions.jsonl'),JSON.stringify(record)+'\n');await this.saveLedger();await this.refresh();
 }
 async recordBehavior(results:any[],beforeHash=this.currentHash,beforeProjectHash=this.currentProjectHash){
  const runId=id('behavior_run',[Date.now(),this.behavior.length,results]);this.behavior=this.behavior.slice(-8);
  // Keep every obligation from the latest run for completion, even when only a
  // bounded selection is rendered into the model context.
  for(const result of results)this.behavior.push({runId,sourceHash:beforeHash,projectHash:beforeProjectHash,parametersHash:await this.parametersHash(),version:this.options.version,parser:this.options.parser,mode:this.options.mode,result});
  await this.saveLedger();await this.refresh();
 }
 private async saveLedger(){await writeFile(resolve(this.home,'ledger.json'),JSON.stringify({requests:this.requests,observations:this.observations,validations:this.validations,behavior:this.behavior},null,2));}
 private indexArtifacts(record:ObservationRecord){const visit=(v:any)=>{if(Array.isArray(v)){for(const item of v)visit(item);}else if(v&&typeof v==='object'){if(typeof v.__path==='string')this.artifactPaths.set(v.__path,record);else for(const item of Object.values(v))visit(item);}};visit(record.result.observations);visit(record.result.intermediates);}
 async readArtifact(path:string){
  const record=this.artifactPaths.get(path);if(!isAbsolute(path)||!record)throw new Error('Choose an exact artifact Path returned by observe_nextflow');
  const canonical=await realpath(path),base=await realpath(resolve(this.options.state,'observations'));
  if(!canonical.startsWith(base+sep))throw new Error('Observed artifact escapes this project observation root');
  if((await stat(canonical)).size>200000)throw new Error('Artifact is larger than the text preview limit');
  const current=this.isCurrent(record,await sourceHash(this.options.cwd),await projectHash(this.options.cwd),await this.parametersHash());
  return{path,content:await readFile(canonical,'utf8'),validity:current?'CURRENT':'STALE_AFTER_SOURCE_OR_INPUT_CHANGE',sourceHash:record.sourceHash,projectHash:record.projectHash,version:record.version,parser:record.parser,mode:record.mode,scope:'Actual observed artifact; stale content is historical evidence, not a current-source pass. No expected answer supplied'};
 }
 async checkCompletion():Promise<GraphCompletion>{
  const current=await sourceHash(this.options.cwd),currentProject=await projectHash(this.options.cwd),params=await this.parametersHash(),required=publicOutputRequirements(this.requests);
  const execution=[...this.observations].reverse().find(r=>this.isCurrent(r,current,currentProject,params));
  const output=execution?.result.observations?.map((o:any)=>o.output)??[];
  let status:GraphCompletion['status']='BLOCKED',detail='No current-source native emission observation is available.';
  if(execution?.result.status==='OBSERVED'&&execution.result.execution?.status==='PASS'){
   const missing=required.labels.filter(label=>!output.includes(label));
   status=missing.length||output.length<required.minimum?'FAIL':'PASS';detail=status==='FAIL'?'Requested named outputs are absent: '+(missing.join(', ')||`at least ${required.minimum} outputs required`):'Current native observations cover the explicitly named public outputs. Scientific values and additional obligations require their own checks.';
  }else if(execution?.result.execution?.status==='FAIL'){status='FAIL';detail='The current-source native observation failed.';}
  const counterexamples=execution?this.findCounterexamples(execution):[];
  const tupleFailure=counterexamples.find(c=>c.verdict==='PUBLIC_REQUIREMENT_FAILURE');
  if(tupleFailure){status='FAIL';detail=tupleFailure.detail;}
  else if(status==='PASS'&&publicTupleRequirements(this.requests).some(r=>execution!.result.observations?.some((o:any)=>o.output===r.output&&o.values.length===0))){status='BLOCKED';detail='The explicitly requested tuple output has no observed records, so its runtime shape is unverified. Empty output alone is not classified as a scientific failure.';}
  if(status==='PASS'&&counterexamples.some(c=>c.verdict==='REVIEW_REQUIRED')){status='BLOCKED';detail='A public selection relationship has an observed disappearance that needs review before completion. No universal scientific failure is inferred.';}
  const currentBehavior=this.behavior.filter(check=>this.isCurrent(check,current,currentProject,params)),lastRun=currentBehavior.at(-1)?.runId,behavior=currentBehavior.filter(check=>check.runId===lastRun);
  const failed=behavior.find(check=>check.result.status==='FAIL'),blocked=behavior.find(check=>check.result.status==='BLOCKED');
  if(failed){status='FAIL';detail='An executed public behavioral obligation failed: '+failed.result.relation+'. '+failed.result.detail;}
  else if(blocked&&status!=='FAIL'){status='BLOCKED';detail='A public behavioral obligation remains untested: '+blocked.result.relation+'. '+blocked.result.detail;}
  const native=[...this.validations].reverse().find(v=>v.sourceHash===current&&v.projectHash===currentProject&&v.version===this.options.version&&v.parser===this.options.parser&&v.mode===this.options.mode&&v.status==='FAIL');
  if(status==='BLOCKED'&&native){status='FAIL';detail='Current source has a recorded native failure: '+native.findings.find(f=>f.status==='FAIL')?.detail.slice(0,1200);}
  this.completion={status,detail,requiredOutputs:required.labels,observedOutputs:output,sourceHash:current,projectHash:currentProject,version:this.options.version,parser:this.options.parser,mode:this.options.mode,counterexamples,scope:'Execution freshness, explicit named-output and supported outer tuple contracts, available public behavioral checks and conservative review notices; this is not full scientific requirement satisfaction or biological validation'};
  await writeFile(resolve(this.home,'completion.json'),JSON.stringify(this.completion,null,2));return this.completion;
 }
 private isCurrent(o:Omit<ObservationRecord,'id'|'result'>,source:string,project:string,params:string){return o.sourceHash===source&&o.projectHash===project&&o.parametersHash===params&&o.version===this.options.version&&o.parser===this.options.parser&&o.mode===this.options.mode;}
 async needsObservation(){const params=await this.parametersHash();return !this.observations.some(o=>this.isCurrent(o,this.currentHash,this.currentProjectHash,params)&&o.result.status==='OBSERVED');}
 close(){this.project.close();this.references.close();}
}
