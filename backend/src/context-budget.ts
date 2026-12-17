import {createHash} from 'node:crypto';

export const digestContext=(value:unknown)=>createHash('sha256').update(typeof value==='string'?value:JSON.stringify(value)).digest('hex');
/** Add whole records only. Tuple shapes, keys and nesting are never paraphrased. */
export function selectedContext(base:Record<string,any>,groups:Record<string,any[]>,limit:number){
 const frame:any={...base,...Object.fromEntries(Object.keys(groups).map(key=>[key,[]])),omitted:Object.fromEntries(Object.entries(groups).map(([key,rows])=>[key,rows.length])),duplicatesOmitted:0};
 const seen=new Set<string>();
 for(let i=0;i<Math.max(0,...Object.values(groups).map(rows=>rows.length));i++)for(const [key,rows] of Object.entries(groups)){
  const row=rows[i];if(row===undefined)continue;
  const identity=digestContext([row.id??null,row.file??row.source_file,row.line??row.source_location,row.source??row.expression??row.statement??row.detail??row]);
  if(seen.has(identity)){frame.duplicatesOmitted++;continue;}seen.add(identity);
  frame[key].push(row);frame.omitted[key]--;
  if(JSON.stringify(frame).length>limit){frame[key].pop();frame.omitted[key]++;}
 }
 // Base fields are host-authored and bounded; never return malformed JSON.
 if(JSON.stringify(frame).length>limit)return JSON.stringify({protocol:base.protocol,status:'OMITTED',detail:'Envelope exceeds allowance; retrieve a narrower evidence page',retrieval:base.retrieval,omitted:frame.omitted});
 return JSON.stringify(frame);
}

export function focusedKnowledge(snapshot:any,limit=4400){
 const current=(row:any)=>row.validity==='CURRENT';
 const runtime=[...(snapshot.runtime??[])].sort((a,b)=>Number(current(b)&&['diagnostic','counterexample','behavioral_check'].includes(b.kind))-Number(current(a)&&['diagnostic','counterexample','behavioral_check'].includes(a.kind))).map(row=>({...row,detail:row.detail?.slice(0,1000),detailIsPartial:(row.detail?.length??0)>1000,provenance:row.provenance?{source_file:row.provenance.source_file,source_location:row.provenance.source_location,sourceHash:row.provenance.sourceHash,mode:row.provenance.mode}:undefined}));
 const rules=(snapshot.rules??[]).map((row:any)=>({id:'rule-'+digestContext([row.rule,row.provenance?.sha256??row.provenance?.sourceHash]).slice(0,20),rule:row.rule,detail:row.detail,authority:{path:row.provenance?.path??row.provenance?.source_file,line:row.provenance?.startLine??row.provenance?.source_location,sha256:row.provenance?.sha256??row.provenance?.sourceHash},retrieval:{tool:'workflow_context',kind:'docs',symbol:row.rule}}));
 return selectedContext({protocol:'workflow-focused-context-v1',sourceHash:snapshot.sourceHash,projectHash:snapshot.projectHash,sourceStatus:snapshot.sourceStatus,
  goal:snapshot.goal??(runtime.some(row=>current(row)&&['diagnostic','counterexample'].includes(row.kind))?'repair':'implementation'),
  requestReferences:(snapshot.requirements??[]).map((text:string,index:number)=>({index,sha256:digestContext(text)})),
  completion:snapshot.completion?{status:snapshot.completion.status,sourceHash:snapshot.completion.sourceHash,stale:snapshot.completion.sourceHash!==snapshot.sourceHash||snapshot.completion.projectHash!==snapshot.projectHash}:undefined,
  retrieval:{tool:'workflow_context',evidenceTool:'read_tool_evidence',mode:snapshot.retrieval?.backend,scope:'Exact requests remain authoritative. Graph facts do not certify scientific behavior.'}},
  {runtime,rules,sourceFacts:snapshot.sourceFacts??[],channelFacts:snapshot.channelFacts??[],relationships:snapshot.relationships??[]},limit);
}
