import type {ControllerProgress,WorkflowRequirements,WorkflowVerificationView} from '../../shared/types';

type StudioCheck=WorkflowVerificationView & {
 freshness?:{stable:boolean;reusable:boolean;unknowns:string[]};
 observation?:{status:string};
};

function recordedRunOnly(check:StudioCheck){
 return (check.status==='BLOCKED'||check.status==='PASS')&&!check.complete&&(check.evidenceUse==='last_observed'||check.evidenceUse==='fresh')&&check.coverageStatus==='UNVERIFIED'
  &&check.execution.status==='PASS'&&check.executionStatus==='PASS'&&['stub','functional'].includes(check.execution.mode)
  &&check.freshness?.stable&&!check.freshness.reusable&&check.freshness.unknowns.length>0
  &&!check.blockingIssue&&!check.repairFindings?.length&&check.execution.publication?.status!=='COLLISION'
  &&(!check.observation||check.observation.status==='OBSERVED')
  &&(!check.outputStructure||['PASS','NOT_APPLICABLE'].includes(check.outputStructure.status))
  &&!check.coverage.unverified.length&&check.checks.every(item=>item.status==='PASS');
}

export default function WorkflowVerification({check,requirements,progress,busy,goal,onGoal,onVerify,available}:{check:StudioCheck|null;requirements:WorkflowRequirements|null;progress:ControllerProgress|null;busy:boolean;goal:'functional'|'stub';onGoal:(goal:'functional'|'stub')=>void;onVerify:(forceRun?:boolean)=>void;available:boolean}){
 const recorded=check&&progress?.stage!=='blocked'&&recordedRunOnly(check);
 return <section className="workflow-verification" aria-label="Workflow verification">
  <div className="verification-heading"><h3>Workflow verification</h3><label>Execution<select aria-label="Verification execution" value={goal} disabled={busy} onChange={event=>onGoal(event.target.value as 'functional'|'stub')}><option value="functional">Project tools</option><option value="stub">Source stubs</option></select></label><button disabled={busy||!available} onClick={()=>onVerify(false)}>Verify current workflow</button>{check&&<button disabled={busy||!available} onClick={()=>onVerify(true)}>Run again</button>}</div>
  <p>This setting also applies to checks by the workflow assistant. {goal==='stub'?'Source stubs simulate tool outputs.':'Project tools require the configured dependencies.'}</p>
  {progress&&<p className="controller-progress" role="status"><strong>{progress.stage.replaceAll('_',' ')}</strong> · {progress.detail}</p>}
  {requirements&&<details><summary>{requirements.requirements.length} recorded requirement{requirements.requirements.length===1?'':'s'}</summary>{requirements.requirements.map(requirement=><p key={requirement.id}>{requirement.description}</p>)}{requirements.assumptions.map((assumption,index)=><p key={index}>Assumption: {assumption}</p>)}<p>{requirements.scope}</p></details>}
  {check&&<div className="result-card"><div><span className={'verdict '+check.status.toLowerCase()}>{check.stale?'STALE':recorded?'UNVERIFIED':check.complete?'VERIFIED':check.status}</span><strong>{recorded?'Recorded run only':check.complete&&!check.stale?'Bound independent checks passed':'Scoped verification'}</strong><small>{check.stale||check.evidenceUse==='last_observed'?'Previous observation':check.evidenceUse==='fresh'?'Fresh execution':check.reused?'Reused current receipt':'Recorded execution'}</small></div>
   {check.blockingIssue&&<div role="status"><strong>{check.blockingIssue.category==='cancelled'?'Checking interrupted':'Checking blocked'}</strong><p>{check.blockingIssue.detail}</p><details><summary>Checking details</summary>{check.blockingIssue.owner} · {check.blockingIssue.phase} · {check.blockingIssue.code}</details></div>}
   <p>{recorded?'Nextflow passed on the recorded inputs. Studio could not verify all execution dependencies, so it cannot certify the current workflow.':check.detail??check.scope}</p>
   <p>{check.stale||check.evidenceUse==='last_observed'?'Last observed native':'Native'} {check.execution.mode}: {check.executionStatus??check.execution.status}. {check.coverage.verified.length} requirement{check.coverage.verified.length===1?'':'s'} independently checked.</p>
   {!!check.freshness?.unknowns.length&&<details><summary>Why the execution record cannot be reused</summary>{recorded&&<p>{check.detail??check.scope}</p>}<ul>{check.freshness.unknowns.map(issue=><li key={issue}>{issue}</li>)}</ul></details>}
   {check.repairFindings?.map((finding,index)=><div key={`${finding.code}-${index}`}><strong>{finding.status==='FAIL'?'Required repair':'Evidence to investigate'}</strong><p>{finding.detail}</p><p>{finding.nextAction}</p><details><summary>Source and observations</summary>{finding.source&&<p><code>{finding.source.path}:{finding.source.line}</code></p>}{finding.requirement&&<p>{finding.requirement.quote}</p>}{finding.observed!==undefined&&<pre>{JSON.stringify(finding.observed,null,2)}</pre>}</details></div>)}
   {check.execution.publication?.status==='COLLISION'&&<div><strong>Published file collision</strong><p>{check.execution.publication.detail}</p><ul>{check.execution.publication.collisions.map(item=><li key={item.destination}><code>{item.destination}</code> · {item.sourceCount} competing sources</li>)}</ul><p>{check.execution.publication.scope}</p></div>}
   {check.outputStructure&&<div><strong>Output structure · {check.outputStructure.status}</strong><p>{check.outputStructure.detail}</p>{check.outputStructure.checks.map(item=><div key={item.output}><p>{item.output}: {item.status}{item.issues[0]?' · '+item.issues[0].detail:''}</p><details><summary>Record structure details</summary><pre>{JSON.stringify(item,null,2)}</pre></details></div>)}</div>}
   {check.coverageStatus==='UNVERIFIED'&&<p>Some scientific requirements remain unverified. Native execution and output structure report their own evidence.</p>}
   {!check.complete&&check.coverageStatus!=='UNVERIFIED'&&<p>Complete requirement coverage has not been established.</p>}
   {check.checks.map(item=><p key={item.id}><strong>{item.certified?'Independent':'Exploratory'} check · {item.status}</strong><br/>{item.path}: {item.detail}</p>)}
   {check.coverage.unverified.map(item=><p key={item.id}>Unverified {item.id}: {item.reason}</p>)}
   {check.limitations.map((limitation,index)=><p key={index}>{limitation}</p>)}
  </div>}
 </section>;
}
