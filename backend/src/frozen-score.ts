import type {Finding} from '../../shared/types.ts';

export function valuesAt(value:any,path:any[]):any[]{
 if(!path.length)return[value];const [head,...rest]=path;
 if(head==='*')return(Array.isArray(value)?value:Object.values(value??{})).flatMap((v:any)=>valuesAt(v,rest));
 return value!=null&&head in Object(value)?valuesAt(value[head],rest):[];
}
const equal=(a:any,b:any)=>JSON.stringify(a)===JSON.stringify(b);
const encodedOracle=(value:any):boolean=>Array.isArray(value)?value.some(encodedOracle):!!value&&typeof value==='object'&&(
 (['str','int','float','bool','null'].includes(value.type)&&'value'in value)||
 (['list','tuple','map'].includes(value.type)&&'items'in value)||
 value.type==='observed_physical_asset'||Object.values(value).some(encodedOracle));
export type RequestedWorkflowInterface=
 | {status:'RESOLVED';name:string;sourcePath:string;sourceSha256:string;sourceLine?:number;takes:string[];outputs:string[]}
 | {status:'UNVERIFIED';name:string};

export function scoreFrozenAssertions(assertions:any[],evidence:{source:string;tree?:any;interfaces?:any[];requestedWorkflow?:RequestedWorkflowInterface;endpoints?:Record<string,any[]>;execution?:any;fixtureVerified:boolean;observationSourceMatches:boolean;componentIds?:string[];ownershipVerified?:boolean}):Finding[]{
 const workflows=evidence.interfaces??evidence.tree?.definitions?.filter((d:any)=>d.type==='workflow_definition'&&d.name)??[];
 const labels=[...new Set(workflows.flatMap((d:any)=>d.sections.filter((s:any)=>s.type==='emit_section').flatMap((s:any)=>s.entries.map((e:any)=>e.name))))];
 const takes=workflows.flatMap((d:any)=>d.sections.filter((s:any)=>s.type==='take_section').flatMap((s:any)=>s.entries.map((e:any)=>e.name)));
 // Tree-sitter visits an outer chained call before its receiver, so traversal
 // order incorrectly reverses reduce(...).map(...) and splitCsv(...).filter(...).
 // Call completion offsets put receivers first without guessing from source text.
 const byCompletion=(calls:any[])=>[...calls].sort((a,b)=>(a.endByte??0)-(b.endByte??0));
 const calls=(evidence.interfaces?workflows.flatMap((d:any)=>byCompletion(d.calls??[])):byCompletion(evidence.tree?.calls??[])).filter((c:any)=>c.inWorkflow);
 const operators=calls.flatMap((call:any)=>{
  const identifier=call.callee?.name??/(?:^|\.)\s*([A-Za-z_]\w*)\s*$/.exec(call.function??'')?.[1];
  return !call.hasError&&/^[A-Za-z_]\w*$/.test(identifier??'')?[identifier]:[];
 });
 return assertions.map(assertion=>{
  const a=assertion,expected=a.expected;let status:Finding['status']='BLOCKED',detail='This frozen assertion has no implemented independent reader. It remains mandatory and unscored.',observed:any;
  const verdict=(ok:boolean,message:string)=>{status=ok?'PASS':'FAIL';detail=message;};
  if(a.kind==='source_present')verdict(!!evidence.source.trim(),'Candidate source presence');
  else if(a.kind==='cst_complete'&&evidence.tree){observed=evidence.tree.status;if(observed==='ANALYSED')verdict(true,'Official CST completeness');else detail='Official grammar cannot completely analyse this legacy source. No native-invalid verdict is inferred.';}
  else if(a.kind==='exact_source')verdict(evidence.source===expected,'Exact required source bytes');
  else if(a.kind==='cst_take_arity'){
   const owner=evidence.requestedWorkflow;
   const unique=workflows.length===1&&!workflows[0].hasError&&evidence.tree?.status==='ANALYSED';
   if(owner?.status==='RESOLVED')observed=owner.takes.length;
   else if(!owner&&unique)observed=takes.length;
   if(observed===undefined)detail='Take arity needs one fully analysed public workflow interface.';
   else verdict(observed===expected,'Requested input arity independent of local parameter names');
  }
  else if((a.kind==='cst_outputs'||a.kind==='cst_takes')&&evidence.requestedWorkflow){
   const owner=evidence.requestedWorkflow;
   if(owner.status==='UNVERIFIED')detail='The requested workflow '+owner.name+' could not be uniquely resolved from the entry.';
   else{
    const identifiers=a.kind==='cst_outputs'?owner.outputs:owner.takes;
    observed=identifiers;
    verdict(expected.every((name:string)=>identifiers.includes(name)),'Required interface identifiers of '+owner.name+' in '+owner.sourcePath);
   }
  }
  else if(a.kind==='cst_outputs'&&evidence.tree){observed=labels;verdict(expected.every((label:string)=>labels.includes(label)),'Required named workflow output labels');}
  else if(a.kind==='cst_takes'&&evidence.tree){observed=takes;verdict(expected.every((name:string)=>takes.includes(name)),'Required named workflow take identifiers');}
  else if(a.kind==='cst_components'&&evidence.componentIds){observed=evidence.componentIds;verdict(expected.every((id:string)=>observed.includes(id)),'Invoked source owner identities from byte-exact approved modules');}
  else if(a.kind==='catalog_ownership'&&evidence.ownershipVerified!==undefined)verdict(evidence.ownershipVerified,'At least one invoked component is bound to its byte-exact approved source; custom source is not a catalog identity');
  else if(a.kind==='observation_identity'){verdict(evidence.fixtureVerified&&evidence.observationSourceMatches,'Pinned fixture bytes and candidate/probe source identity');}
  else if(a.kind==='observation_complete')verdict(evidence.execution?.status==='PASS'&&!!evidence.endpoints,'Controlled execution completed and named emissions were captured');
  else if(a.kind==='observation_nonvacuous'&&evidence.endpoints){observed=Object.fromEntries(Object.entries(evidence.endpoints).map(([k,v])=>[k,v.length]));verdict((expected.labels??[]).every((label:string)=>Array.isArray(evidence.endpoints![label])&&(expected.allow_empty||evidence.endpoints![label].length>0)),'Required observation endpoints and nonvacuity');}
  else if(a.kind==='cst_operator_sequence'&&evidence.tree){
   let at=0;for(const op of operators)if(op===expected[at])at++;observed=operators;
   if(at===expected.length)verdict(true,'Requested operator sequence occurs in syntactic call-completion order; runtime behavior and dataflow are checked independently');
   else if((evidence.tree.status==='ANALYSED'||evidence.tree.status===undefined)&&calls.length===operators.length)verdict(false,'Requested operator sequence is absent from the analysed call-completion order');
   else detail='Incomplete call analysis cannot establish whether the requested operator sequence is absent.';
  }
  else if(a.kind==='reference_values'&&evidence.endpoints&&a.endpoint in evidence.endpoints){
   observed=evidence.endpoints[a.endpoint];
   if(encodedOracle(expected))detail='This frozen oracle uses typed values and/or physical-asset producer identities. Raw emitted values and Paths use a different evidence format; this reader cannot establish that identity contract. Executed-reference comparison is reported separately. A serialization mismatch is not a workflow failure.';
   else{const ordered=(xs:any)=>a.order==='multiset'&&Array.isArray(xs)?xs.map(x=>JSON.stringify(x)).sort():xs;verdict(equal(ordered(observed),ordered(expected)),a.order==='multiset'?'Frozen runtime values as an outer multiset; nested order and duplicates retained':'Frozen exact runtime values');}
  }
  else if(['count','contains_values','excluded_values','each_equal','values_set_equal'].includes(a.kind)&&evidence.endpoints&&a.endpoint in evidence.endpoints){
   const selected=valuesAt(evidence.endpoints[a.endpoint],a.path??[]);observed=selected;
   if(a.kind==='count')verdict(selected.length===1&&Array.isArray(selected[0])&&selected[0].length===expected,'Frozen collection cardinality');
   if(a.kind==='contains_values')verdict(expected.every((v:any)=>selected.some(item=>equal(v,item))),'Frozen required runtime values');
   if(a.kind==='excluded_values')verdict(expected.every((v:any)=>!selected.some(item=>equal(v,item))),'Frozen excluded runtime values');
   if(a.kind==='each_equal')verdict(selected.length>0&&selected.every(item=>equal(item,expected)),'Frozen per-value equality, with nonvacuity');
   if(a.kind==='values_set_equal'){const keys=(xs:any[])=>[...new Set(xs.map(x=>JSON.stringify(x)))].sort();verdict(equal(keys(selected),keys(expected)),'Frozen set equality');}
  }
  return{kind:a.kind,status,detail,expected,observed,...{assertionId:a.assertion_id,required:a.required,evidencePointer:a.evidence_pointer}};
 });
}
