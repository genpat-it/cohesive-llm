import type {GraphExtraction} from './source-graph.ts';

/** Retrieval triggers from source relationships, never a supported-operator allowlist. */
export function structuralGraphReasons(source:GraphExtraction){
 const reasons=new Set<string>();
 const uses=new Map<string,Set<string>>();
 for(const edge of source.edges)if(edge.relation==='source_dependency'){
  const dependents=uses.get(edge.source)??new Set();dependents.add(edge.target);uses.set(edge.source,dependents);
 }
 if([...uses.values()].some(dependents=>dependents.size>1))reasons.add('shared_binding_dependencies');
 for(const node of source.nodes)if(node.type==='call'&&node.dataflow_candidate){
  if((node.syntactic_inputs?.length??0)>1)reasons.add('multiple_binding_inputs');
  if((node.closure_labels?.length??0)>1)reasons.add('multiple_labeled_outputs');
  if((node.destructured_outputs?.length??0)>1)reasons.add('positional_output_bindings');
 }
 if(source.files.length>4)reasons.add('multiple_source_modules');
 if(source.issues.some(issue=>['unresolved_import','unresolved_symbol','map_call_argument'].includes(issue.kind)))reasons.add('unresolved_source_interface');
 return[...reasons];
}
