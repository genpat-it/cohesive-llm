import type {KnowledgeCheck} from '../../shared/types';

export default function GraphEvidence({check,onSource}:{check:KnowledgeCheck|null;onSource:(path:string,line:number)=>void}){
 if(!check)return null;
 return <div className="result-card">
  <div><span className={'verdict '+check.status.toLowerCase()}>{check.stale?'STALE':check.status}</span><strong>Execution and requested outputs</strong></div>
  <p>{check.detail}</p><small>{check.mode==='stub'?'Source-owned stubs':check.mode==='functional'?'Functional execution':'Execution mode unavailable'}{check.version?' · Nextflow '+check.version:''}{check.parser?' · parser '+check.parser:''}</small><p><small>{check.scope}</small></p>
  {check.counterexamples.map((finding,index)=><details key={index}>
   <summary>{finding.kind==='selected_value_disappears'?`Review selected record ${finding.selectedValue??''}`:finding.kind==='empty_downstream_channel'?'No records reached this step':'Recorded runtime evidence'}</summary>
   <p>{finding.detail}</p>
   {finding.file&&<button onClick={()=>onSource(finding.file!,Number(/\d+/.exec(finding.location??'')?.[0]??1))}>Open {finding.file}{finding.location?' · '+finding.location:''}</button>}
   <pre>{JSON.stringify(finding,null,2)}</pre>
  </details>)}
 </div>;
}
