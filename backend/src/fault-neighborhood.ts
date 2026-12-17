import type {GraphExtraction,GraphNode} from './source-graph.ts';

export interface FaultSite {
 path:string;
 sha256:string;
 line:number;
 expression?:string;
 symbol?:string;
}

const relationNames=new Set(['reads_port','syntactic_receiver','exports_binding','emits','calls','defines_binding','takes','aliases','occurs_in_value_expression']);
const siteKinds=new Set(['binding','call','emit','take','output_port','input_port']);

function range(node:GraphNode){
 const parsed=/^L(\d+)(?:-L(\d+))?$/.exec(node.source_location??'');
 return parsed?[Number(parsed[1]),Number(parsed[2]??parsed[1])] as const:undefined;
}

function reference(node:GraphNode){
 return {label:node.label.slice(0,100),kind:node.type,path:node.source_file,lines:node.source_location,sha256:node.source_sha256,
  declaration:(node.contract??node.expression)?.slice(0,140)};
}

export function faultNeighborhood(graph:GraphExtraction|undefined,site:FaultSite){
 if(!graph?.files.some(file=>file.path===site.path&&file.sha256===site.sha256)){
  return {status:'ABSTAINED' as const,reason:'The current graph does not attest the fault source revision.'};
 }
 const pins=new Map(graph.files.map(file=>[file.path,file.sha256]));
 const nodes=new Map(graph.nodes.filter(node=>node.source_sha256&&pins.get(node.source_file)===node.source_sha256).map(node=>[node.id,node]));
 const activeEdges=graph.edges.filter(edge=>relationNames.has(edge.relation)&&nodes.has(edge.source)&&nodes.has(edge.target)&&
  ['EXTRACTED','RESOLVED'].includes(edge.confidence));
 const connected=new Set(activeEdges.flatMap(edge=>[edge.source,edge.target]));
 const candidates=[...nodes.values()].flatMap(node=>{
  const lines=range(node);
  return node.source_file===site.path&&node.source_sha256===site.sha256&&siteKinds.has(node.type)&&connected.has(node.id)&&
   lines&&lines[0]<=site.line&&site.line<=lines[1]?[{node,span:lines[1]-lines[0],
    priority:site.symbol&&site.symbol===node.label?-1:node.type==='binding'||node.type==='emit'?0:1}]:[];
 }).sort((a,b)=>a.priority-b.priority||a.span-b.span);
 const best=candidates[0];
 if(!best||candidates[1]?.priority===best.priority&&candidates[1].span===best.span)return {status:'ABSTAINED' as const,reason:'The fault line does not select one connected source expression.'};
 const relationships=activeEdges.filter(edge=>edge.source===best.node.id||edge.target===best.node.id)
  .slice(0,3).map(edge=>({relation:edge.relation,direction:edge.source===best.node.id?'outgoing':'incoming',
   neighbor:reference(nodes.get(edge.source===best.node.id?edge.target:edge.source)!)}));
 return {status:'LOCATED' as const,anchor:reference(best.node),relationships,
  scope:'Static source relations. Runtime behavior comes from the cited failure observation.'};
}
