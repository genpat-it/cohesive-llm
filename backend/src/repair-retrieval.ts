import type {GraphExtraction,GraphNode} from './source-graph.ts';

export type RepairLookup = {kind:'binding'|'emit'|'named_arguments'|'member_emit';symbol:string;arity?:number;receiver?:{name:string;form:'call'|'binding'|'component'}};
export type ScopedCandidate = {node:GraphNode;anchors:GraphNode[];startLine:number;endLine:number};
export type RepairCandidate = ScopedCandidate & {score:number};
export type KevDecisionReceipt = {status:'SELECTED'|'ABSTAINED'|'UNAVAILABLE';candidateCount:number;ms:number;cacheHit:boolean;probability?:number;margin?:number};
export type RepairRetrieval = ({status:'ABSTAINED';reason:string} | {
 status:'SELECTED';method:'exact'|'bm25'|'kev';kind:RepairLookup['kind'];symbol:string;
 path:string;startLine:number;endLine:number;sha256:string;excerpt:string;nodeId:string;
}) & {kev?:KevDecisionReceipt};

export function repairLookup(message:string):RepairLookup|undefined {
 for(const line of message.split('\n')){
  const cause=line.trim().replace(/^(?:ERROR\s*[~:]|[-]\s*cause:|Caused by:)\s*/i,'');
  const binding=/^(?:No such variable:\s*['"]?([A-Za-z_]\w*)['"]?|Variable ['"]?([A-Za-z_]\w*)['"]? is not defined)\.?$/i.exec(cause);
  if(binding)return {kind:'binding',symbol:binding[1]??binding[2]};
  const emit=/^Missing workflow output parameter:\s*['"]?([A-Za-z_]\w*)['"]?\.?$/i.exec(cause);
  if(emit)return {kind:'emit',symbol:emit[1]};
  const arity=/^Workflow\s+[`'"]([A-Za-z_]\w*)[`'"]\s+declares\s+(\d+) input channels? but 1 (?:was )?(?:were )?given\.?$/i.exec(cause);
  if(arity&&Number(arity[2])>1)return {kind:'named_arguments',symbol:arity[1],arity:Number(arity[2])};
 }
}

/** Use the native line before routing a missing property as a lexical name.
 * A member on an ordinary value has no workflow port shortlist. */
export function sourceRepairRoute(message:string,line?:string){
 const lookup=repairLookup(message);
 const channelProperty=/\b(?:Exception evaluating property|No such property:)\s*['`"]?([A-Za-z_]\w*)['`"]?\s+(?:for|on)(?:\s+class:)?\s+nextflow\.script\.ChannelOut\b/i.exec(message)?.[1];
 const symbol=channelProperty??(lookup?.kind==='binding'?lookup.symbol:undefined);
 if(!symbol||!line)return{lookup,kind:lookup?'lookup':'unsupported'} as const;
 const outputOption=new RegExp('^\\s*(?:tuple|path|file|val|env|stdout|eval)\\b[^\\n]*\\bemit\\s*:\\s*'+symbol+'\\b[^\\n]*,\\s*optional\\s+(true|false)\\s*(?:\\)|//.*)?$').exec(line);
 if(outputOption)return{kind:'output_option' as const,symbol,option:outputOption[1],lookup:undefined};
 // Remove same-line quoted literals so a mention in a string does not turn a
 // true missing variable into a receiver error.
 const code=line.replace(/(['"])(?:\\.|(?!\1)[^\\])*?\1/g,'').replace(/\/\/.*$/,'');
 const receiver=new RegExp('\\b([A-Za-z_]\\w*)\\s*(\\([^()]*\\)|\\.\\s*out)?\\s*\\.\\s*'+symbol+'\\b','g');
 const matches=[...code.matchAll(receiver)];
 if(matches.length===1){
  const [expression,name,qualifier]=matches[0];
  if(channelProperty||qualifier?.trim().startsWith('.')){
   const route:RepairLookup={kind:'member_emit',symbol,receiver:{name,form:!qualifier?'binding':qualifier.trim().startsWith('(')?'call':'component'}};
   return{kind:'lookup' as const,lookup:route};
  }
  return{kind:'member_value' as const,symbol,expression,lookup:undefined};
 }
 if(matches.length>1||new RegExp('\\.\\s*'+symbol+'\\b').test(code))return{kind:'member_value' as const,symbol,expression:code.trim(),lookup:undefined};
 return{lookup,kind:lookup?'lookup':'unsupported'} as const;
}

const tokens=(text:string)=>text.replace(/([a-z0-9])([A-Z])/g,'$1 $2').toLowerCase().match(/[\p{L}\p{N}]+/gu)??[];
const bindingName=(node:GraphNode)=>node.port_name??node.label.split('.').at(-1)??'';
const bindingStem=(name:string)=>name.replace(/^(?:ch|channel)_/,'');
const range=(node:GraphNode)=>{
 const match=/^L(\d+)(?:-L(\d+))?$/.exec(node.source_location??'');
 return match?[Number(match[1]),Number(match[2]??match[1])]:undefined;
};

function bm25(query:string[],documents:string[][]){
 const average=documents.reduce((sum,doc)=>sum+doc.length,0)/documents.length||1;
 const weights=new Map(query.map(term=>{
  const count=documents.filter(doc=>doc.includes(term)).length;
  return [term,Math.log1p((documents.length-count+0.5)/(count+0.5))];
 }));
 return documents.map(doc=>{
  const lengthNorm=1.2*(0.25+0.75*doc.length/average);
  let score=0;
  for(const [term,weight] of weights){
   const frequency=doc.filter(token=>token===term).length;
   score+=weight*2.2*frequency/(frequency+lengthNorm);
  }
  return score;
 });
}

type NoCandidate = {status:'ABSTAINED';reason:string};
export function scopeRepairCandidates(graph:GraphExtraction,lookup:RepairLookup,location:{path:string;line:number;sha256:string}):
 NoCandidate|{status:'EXACT';candidate:ScopedCandidate}|{status:'SHORTLIST';candidates:ScopedCandidate[]} {
 const files=new Map(graph.files.map(file=>[file.path,file.sha256]));
 const abstain=(reason:string)=>({status:'ABSTAINED' as const,reason});
 if(files.get(location.path)!==location.sha256)return abstain('Graph source differs from the diagnostic source.');
 const nodes=new Map(graph.nodes.filter(node=>node.confidence==='EXTRACTED'&&node.source_sha256&&files.get(node.source_file)===node.source_sha256&&range(node)).map(node=>[node.id,node]));
 const edges=graph.edges.filter(edge=>edge.confidence==='EXTRACTED'&&nodes.has(edge.source)&&nodes.has(edge.target));
 const children=(id:string,relation:string)=>edges.filter(edge=>edge.source===id&&edge.relation===relation).map(edge=>nodes.get(edge.target)!);
 const covering=[...nodes.values()].filter(node=>{
  const [first,last]=range(node)!;
  return node.source_file===location.path&&first<=location.line&&location.line<=last;
 });
 const candidates:Array<{node:GraphNode;anchors:GraphNode[]}>=[];
 let exact=false;
 if(lookup.kind==='binding'){
  const owners=covering.filter(node=>node.type==='workflow_definition'||node.type==='function_definition'||node.type==='process_definition');
  if(owners.length!==1)return abstain('The native line has no unique indexed declaration scope.');
  const [owner]=owners;
  const bindings=[...children(owner.id,'takes'),...children(owner.id,'defines_binding')].filter(node=>node.type==='take'||node.type==='binding'&&range(node)![1]<location.line);
  const direct=bindings.filter(node=>bindingName(node)===lookup.symbol);
  const variants=bindings.filter(node=>bindingStem(bindingName(node))===bindingStem(lookup.symbol));
  exact=direct.length>0;
  for(const node of exact?direct:variants)candidates.push({node,anchors:[owner]});
 }else if(lookup.kind==='member_emit'){
  const caller=covering.filter(node=>node.type==='workflow_definition');
  if(caller.length!==1||!lookup.receiver)return abstain('The named member access has no unique indexed workflow scope.');
  const receiver=lookup.receiver;
  const calls=children(caller[0].id,'contains_call').filter(node=>range(node)![0]<=location.line);
  let matches:GraphNode[];
  if(receiver.form==='binding'){
   const bindings=children(caller[0].id,'defines_binding').filter(node=>bindingName(node)===receiver.name&&range(node)![1]<location.line);
   if(bindings.length!==1)return abstain('The receiver has no unique earlier binding.');
   matches=calls.filter(node=>edges.some(edge=>edge.source===node.id&&edge.target===bindings[0].id&&edge.relation==='occurs_in_value_expression'));
  }else matches=calls.filter(node=>node.label===receiver.name&&(receiver.form==='component'||range(node)![1]>=location.line));
  if(matches.length!==1)return abstain('The receiver has no unique resolved call.');
  const [call]=matches,owners=children(call.id,'calls').filter(node=>['workflow_definition','process_definition'].includes(node.type));
  if(owners.length!==1)return abstain('The receiver does not resolve to a single process or workflow.');
  const [owner]=owners,ports=children(owner.id,'emits').filter(node=>node.type==='emit'&&/^[A-Za-z_]\w*$/.test(bindingName(node)));
  const direct=ports.filter(node=>bindingName(node)===lookup.symbol);
  exact=direct.length>0;
  for(const node of exact?direct:ports)candidates.push({node,anchors:[owner,call]});
 }else{
  const callers=covering.filter(call=>call.type==='call').flatMap(call=>children(call.id,'calls')
   .filter(owner=>owner.type==='workflow_definition').map(owner=>({call,owner})));
  if(lookup.kind==='emit'){
   const scopes=callers.length?callers:covering.filter(owner=>owner.type==='workflow_definition'&&children(owner.id,'emits').some(port=>{
    const [first,last]=range(port)!;
    return first<=location.line&&location.line<=last;
   })).map(owner=>({owner,call:undefined}));
   const owners=new Set(scopes.map(({owner})=>owner.id));
   if(owners.size!==1)return abstain('The native line has no unique resolved workflow output scope.');
   for(const {owner,call} of scopes){
    for(const node of children(owner.id,'emits').filter(node=>node.type==='emit'&&node.port_name===lookup.symbol)){
     candidates.push({node,anchors:call?[call,owner]:[owner]});
     // An exact port name in the uniquely resolved callee identifies its
     // declaration even when the native diagnostic points at the caller.
     const [first,last]=range(node)!;
     if(call||node.source_file===location.path&&first<=location.line&&location.line<=last)exact=true;
    }
   }
  }else{
   for(const {owner,call} of callers){
    if(call.label===lookup.symbol&&call.named_arguments?.length>=2&&children(owner.id,'takes').length===lookup.arity){
     candidates.push({node:call,anchors:[owner]});
     exact=true;
    }
   }
  }
 }
 const distinct=[...new Map(candidates.map(candidate=>[candidate.node.id,candidate])).values()];
 if(!distinct.length)return abstain('No compatible source evidence was found for this diagnostic.');
 // Multiple compatible declarations require a clearer runtime anchor. Textual
 // similarity cannot establish which one the native error referred to.
 if(distinct.length>1&&!['binding','member_emit'].includes(lookup.kind))return abstain('Several source locations match; the relevant one is ambiguous.');
 if(exact&&distinct.length>1)return abstain('Several exact declarations match the native scope.');

 const scoped=distinct.map(candidate=>{
  const [startLine,endLine]=range(candidate.node)!;
  return {...candidate,startLine,endLine};
 });
 return exact?{status:'EXACT',candidate:scoped[0]}:{status:'SHORTLIST',candidates:scoped};
}

/** A downstream operator can be the native location for its missing receiver port. */
export function missingChannelOutAction(message:string,location:{path:string;line:number;sha256:string},tree:any,graph:GraphExtraction){
 if(!message.includes('nextflow.script.ChannelOut')||tree?.status!=='ANALYSED'||tree.sourceSha256!==location.sha256)return;
 const sites=(tree.calls??[]).flatMap((call:any)=>{
  const receiver=call.receiver;
  if(!call.inWorkflow||call.hasError||!receiver||call.startLine>location.line||call.endLine<location.line)return [];
  const lookup=sourceRepairRoute(message,receiver.text).lookup;
  if(lookup?.kind!=='member_emit'||lookup.receiver?.form!=='component'||
     receiver.text!==lookup.receiver.name+'.out.'+lookup.symbol)return [];
  return [{lookup,receiver,receiverName:lookup.receiver.name}];
 });
 if(sites.length!==1)return;
 const [{lookup,receiver,receiverName}]=sites;
 const scope=scopeRepairCandidates(graph,lookup,{...location,line:receiver.startLine});
 if(scope.status!=='SHORTLIST'||scope.candidates.length!==1)return;
 const [{node,anchors}]=scope.candidates;
 const owner=anchors[0];
 if(graph.issues.some(issue=>issue.kind==='partial_parse'&&issue.file===owner.source_file))return;
 return `At ${location.path}:${receiver.startLine}, change ${receiver.text} to ${receiverName}.out.${bindingName(node)}. The resolved ${owner.label} declares that single output at ${node.source_file}:${range(node)![0]}. Preserve the receiving projection and other outputs.`;
}

/** Use indexed source roles and resolved edges as eligibility constraints. BM25
 * only orders supported excerpts. Free-text matches cannot supply a missing edge. */
export function retrieveRepairCandidate(graph:GraphExtraction,lookup:RepairLookup,location:{path:string;line:number;sha256:string}):
 NoCandidate|{status:'SELECTED';method:'exact'|'bm25';candidate:RepairCandidate;compatibleCandidates:number} {
 const scope=scopeRepairCandidates(graph,lookup,location);
 if(scope.status==='ABSTAINED')return scope;
 if(scope.status==='EXACT')return {status:'SELECTED',method:'exact',candidate:{...scope.candidate,score:0},compatibleCandidates:1};
 const distinct=scope.candidates;
 const terms=tokens(bindingStem(lookup.symbol));
 const documents=distinct.map(({node})=>tokens([bindingName(node),node.contract??node.expression??'',node.summary??''].join(' ')));
 const scores=bm25(terms,documents);
 const ranked=distinct.map((row,i)=>({...row,score:scores[i]})).sort((a,b)=>b.score-a.score);
 const best=ranked[0],next=ranked[1];
 if(best.score<=0||next&&best.score<next.score*1.25)return {status:'ABSTAINED',reason:'BM25 did not find a clearly leading source candidate.'};
 return {status:'SELECTED',method:'bm25',candidate:best,compatibleCandidates:distinct.length};
}
