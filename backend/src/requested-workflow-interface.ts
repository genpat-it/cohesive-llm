import {SourceGraph,type GraphExtraction,type GraphNode} from './source-graph.ts';
import {requestedWorkflows} from './workflow-context.ts';
import type {RequestedWorkflowInterface} from './frozen-score.ts';
import type {OutputStructureContract} from './output-structure.ts';
import type {WorkflowRequest} from './workflow-intent.ts';

/** Scope source assertions to one publicly named declaration along the entry's
 * source call edges. These edges establish static reachability only. */
export type WorkflowOwnerSelector={name:string}|{takes:string[]};

function ownerLabel(selector:WorkflowOwnerSelector){
 return 'name' in selector?selector.name:'reusable workflow taking '+selector.takes.join(', ');
}

export function uniquePublicWorkflowOwner(requests:readonly string[]){
 for(const request of [...requests].reverse()){
  const names=[...new Set(requestedWorkflows([request]).map(item=>item.name))];
  if(names.length)return names.length===1?names[0]:undefined;
 }
}

export function requestedInterface(graph:GraphExtraction,entry:string,selector:string|WorkflowOwnerSelector):RequestedWorkflowInterface{
 const target=typeof selector==='string'?{name:selector}:selector;
 const unresolved={status:'UNVERIFIED',name:ownerLabel(target)} as const;
 const nodes=new Map(graph.nodes.map(node=>[node.id,node]));
 const starts=graph.nodes.filter(node=>node.source_file===entry&&node.type==='workflow_definition'&&node.label==='<entry>');
 if(starts.length!==1)return unresolved;
 const outgoing=new Map<string,GraphExtraction['edges']>();
 for(const edge of graph.edges){
  if(edge.confidence!=='EXTRACTED')continue;
  const found=outgoing.get(edge.source);
  if(found)found.push(edge);else outgoing.set(edge.source,[edge]);
 }
 const ports=(owner:GraphNode,relation:string,type:string)=>(outgoing.get(owner.id)??[])
  .filter(edge=>edge.relation===relation).flatMap(edge=>{
   const port=nodes.get(edge.target);
   return port?.type===type&&typeof port.port_name==='string'&&port.port_name?[port.port_name]:[];
  });
 const seen=new Set<string>(),pending=[starts[0].id];
 const matches:GraphNode[]=[];
 const partialFiles=new Set(graph.issues.filter(issue=>issue.kind==='partial_parse').map(issue=>issue.file));
 while(pending.length){
  const id=pending.pop()!;
  if(seen.has(id))continue;
  seen.add(id);
  const node=nodes.get(id);
  if(node?.type!=='workflow_definition'||node.confidence!=='EXTRACTED')continue;
  if(partialFiles.has(node.source_file))return unresolved;
  if(node.label!=='<entry>'&&('name' in target?node.label===target.name:
   JSON.stringify(ports(node,'takes','take'))===JSON.stringify(target.takes)))matches.push(node);
  for(const edge of outgoing.get(id)??[]){
   if(edge.relation!=='contains_call')continue;
   const targets=(outgoing.get(edge.target)??[]).filter(item=>item.relation==='calls');
   if(targets.length===1)pending.push(targets[0].target);
  }
 }
 if(matches.length!==1||!matches[0].source_sha256)return unresolved;
 const [owner]=matches;
 return{status:'RESOLVED',name:owner.label,sourcePath:owner.source_file,sourceSha256:owner.source_sha256!,sourceLine:Number(/^L(\d+)/.exec(owner.source_location??'')?.[1])||undefined,takes:ports(owner,'takes','take'),outputs:ports(owner,'emits','emit')};
}

export async function inspectNamedInterface(project:string,entry:string,selector:WorkflowOwnerSelector,signal?:AbortSignal){
 const graph=new SourceGraph(project);
 try{
  const result=await graph.query({entry,structureOnly:true,export:true},signal);
  return result.extraction?requestedInterface(result.extraction,entry,selector):{status:'UNVERIFIED' as const,name:ownerLabel(selector)};
 }finally{graph.close();}
}

export function reusableWorkflowPorts(request:string){
 return [...request.matchAll(/\b(?:emit|export|return)\s+`?([A-Za-z_]\w*)`?\s+from\s+a\s+reusable workflow taking\s+([^.;\n]+)/gi)].flatMap(match=>{
  const takes=match[2].replace(/`/g,'').trim().split(/\s*(?:,\s*(?:then\s+|and\s+)?|\s+(?:then|and)\s+)\s*/);
  return takes.length&&takes.every(name=>/^[A-Za-z_]\w*$/.test(name))?[{output:match[1],takes}]:[];
 });
}

export function requestedOutputOwner(requests:WorkflowRequest[],contract:OutputStructureContract):WorkflowOwnerSelector|'ambiguous'|undefined{
 const output=contract.replaces?.output??contract.output;
 // Resolve the most recent explicit owner declaration for this output. A later
 // rename keeps the prior owner until the scientist specifies a different one.
 for(const {text} of [...requests].reverse()){
  const selectors:WorkflowOwnerSelector[]=[
   ...requestedWorkflows([text]).filter(item=>item.emit===output||item.emit===contract.output).map(item=>({name:item.name})),
   ...reusableWorkflowPorts(text).filter(item=>item.output===output||item.output===contract.output).map(item=>({takes:item.takes})),
  ];
  const distinct=new Map(selectors.map(selector=>[JSON.stringify(selector),selector]));
  if(distinct.size)return distinct.size===1?[...distinct.values()][0]:'ambiguous';
 }
}

/** Use a signature only when every requested interface in scope resolves to
 * the same declaration. Observation still has to verify its call path. */
export function resolvedObservationOwner(interfaces:Iterable<RequestedWorkflowInterface|undefined>){
 const owners=[...interfaces];
 const [first]=owners;
 if(first?.status!=='RESOLVED'||owners.some(owner=>owner?.status!=='RESOLVED'||
    owner.name!==first.name||owner.sourcePath!==first.sourcePath||owner.sourceSha256!==first.sourceSha256))return;
 return first.name;
}

export async function publicObservationOwner(project:string,entry:string,requests:readonly string[],signal?:AbortSignal){
 const named=uniquePublicWorkflowOwner(requests);
 if(named)return named;
 const latest=[...requests].reverse().find(text=>reusableWorkflowPorts(text).length||requestedWorkflows([text]).length);
 if(!latest||requestedWorkflows([latest]).length)return;
 const signatures=reusableWorkflowPorts(latest);
 if(new Set(signatures.map(item=>JSON.stringify(item.takes))).size!==1)return;
 const result=await inspectNamedInterface(project,entry,{takes:signatures[0].takes},signal).catch(()=>undefined);
 return resolvedObservationOwner([result]);
}

export function hasOwnedPortObservation(owner:RequestedWorkflowInterface|undefined,observation:any,output:string){
 if(owner?.status!=='RESOLVED')return false;
 const interfaces=observation?.interfaces?.filter((item:any)=>(item.exportedName??item.name)===owner.name&&
  item.sourcePath===owner.sourcePath&&item.sourceSha256===owner.sourceSha256)??[];
 return interfaces.length===1&&observation.observations?.some((item:any)=>item.workflow===interfaces[0].name&&item.output===output);
}

export async function inspectRequestedInterface(project:string,entry:string,request:string,signal?:AbortSignal){
 const owners=[...new Set(requestedWorkflows([request]).map(item=>item.name))];
 const signatures=reusableWorkflowPorts(request);
 if(owners.length===1&&!signatures.length)return inspectNamedInterface(project,entry,{name:owners[0]},signal);
 if(!owners.length&&signatures.length===1)return inspectNamedInterface(project,entry,{takes:signatures[0].takes},signal);
}
