/** A bounded view of the evidence ledger, not a replacement for its contracts. */
export function hybridContext(snapshot:any,expanded:boolean){
 const limit=expanded?20000:8000;
 const current=(item:any)=>item.validity==='CURRENT';
 const critical=(item:any)=>current(item)&&(item.kind==='diagnostic'||item.kind==='counterexample'&&['PUBLIC_REQUIREMENT_FAILURE','REVIEW_REQUIRED'].includes(item.verdict)||item.kind==='behavioral_check'&&item.checkStatus==='FAIL');
 const compact=(item:any)=>({...item,detail:item.detail?.slice(0,expanded?1800:1000),provenance:item.provenance?{source_file:item.provenance.source_file,source_location:item.provenance.source_location,sourceHash:item.provenance.sourceHash,mode:item.provenance.mode}:undefined});
 const retrieval=snapshot.retrieval?{backend:snapshot.retrieval.backend,reasons:snapshot.retrieval.reasons.slice(0,12).map((reason:string)=>reason.slice(0,80)),graphStatus:snapshot.retrieval.graphStatus,detail:snapshot.retrieval.detail?.slice(0,1200)}:undefined;
 const semanticCoverage=snapshot.semanticCoverage?{...snapshot.semanticCoverage,otherCalls:snapshot.semanticCoverage.otherCalls.slice(0,12).map((name:string)=>name.slice(0,120))}:undefined;
 const frame:any={protocol:'workflow-knowledge-hybrid-v1',strategy:snapshot.strategy??'hybrid',retrieval,sourceFingerprint:snapshot.sourceFingerprint,sourceHash:snapshot.sourceHash,projectHash:snapshot.projectHash,sourceStatus:snapshot.sourceStatus,
  requirements:snapshot.requirements.slice(-3).map((text:string)=>text.slice(0,700)),semanticCoverage,
  completion:snapshot.completion?{status:snapshot.completion.sourceHash!==snapshot.sourceHash||snapshot.completion.projectHash!==snapshot.projectHash?'BLOCKED':snapshot.completion.status,detail:snapshot.completion.detail.slice(0,500),sourceHash:snapshot.completion.sourceHash,stale:snapshot.completion.sourceHash!==snapshot.sourceHash||snapshot.completion.projectHash!==snapshot.projectHash}:undefined,
  sourceFacts:[],channelFacts:[],rules:[],runtime:[],omitted:{},scope:'Bounded reference excerpts. Complete requests/contracts and observations remain in the ledger. Runtime facts apply only to their recorded source, inputs and execution mode; graph traversal is supporting evidence, not a native or scientific verdict.'};
 if(expanded&&snapshot.graphContext)frame.graphContext={text:snapshot.graphContext.slice(0,3200),scope:'Focused Graphify dependency context; source/runtime contracts remain authoritative'};
 const candidates:any={
  sourceFacts:snapshot.sourceFacts.map((fact:any)=>({...fact,source:fact.source?.slice(0,expanded?700:350)})),
  channelFacts:snapshot.channelFacts.map((fact:any)=>({...fact,expression:fact.expression?.slice(0,expanded?600:350),branchLabels:fact.branchLabels?.slice(0,8).map((label:any)=>({...label,source:label.source?.slice(0,240)})),branchLabelsTruncated:fact.branchLabels?.length>8||undefined})),
  rules:snapshot.rules.map((rule:any)=>({...rule,detail:rule.detail.slice(0,expanded?900:550),examples:expanded?rule.examples?.slice(0,1).map((example:any)=>({...example,text:example.text.slice(0,500),partial:true})):undefined})),
  runtime:snapshot.runtime.map(compact).sort((a:any,b:any)=>Number(current(b))-Number(current(a))||Number(b.kind==='runtime_type')-Number(a.kind==='runtime_type')),
 };
 const add=(key:string,item:any)=>{frame[key].push(item);if(JSON.stringify(frame).length>limit-200){frame[key].pop();return false;}return true;};
 const urgent=candidates.runtime.filter(critical);
 for(const item of urgent)add('runtime',item);
 candidates.runtime=candidates.runtime.filter((item:any)=>!urgent.includes(item));
 // Interleave contracts, channel expressions, actual values/types and guidance.
 // A large library cannot use the whole frame before current evidence appears.
 for(let index=0;index<Math.max(...Object.values(candidates).map((items:any)=>items.length));index++)for(const key of ['channelFacts','sourceFacts','runtime','rules'])if(candidates[key][index])add(key,candidates[key][index]);
 for(const key of Object.keys(candidates))frame.omitted[key]=snapshot[key].length-frame[key].length;
 frame.contextTruncated=Object.values(frame.omitted).some((count:any)=>count>0)||snapshot.requirements.length>3||snapshot.requirements.some((text:string)=>text.length>700)||snapshot.sourceFacts.some((fact:any)=>(fact.source?.length??0)>(expanded?700:350))||snapshot.runtime.some((fact:any)=>(fact.detail?.length??0)>(expanded?1800:1000));
 return JSON.stringify(frame);
}
