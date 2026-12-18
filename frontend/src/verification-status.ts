import type {WorkflowVerificationView} from '../../shared/types';

export type StudioCheck=WorkflowVerificationView & {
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

// A successful execution can still have no independent evidence for the request.
// Keep the original status and its native receipt intact for the detailed view.
export function verificationStatus(check:StudioCheck,controllerBlocked=false){
 if(check.stale)return {label:'STALE',tone:'blocked',title:'Previous check is stale'};
 if(check.status==='FAIL'){
  // Keep the receipt verdict. An exploratory mismatch is a finding to inspect,
  // not proof that an independently specified requirement failed.
  const failed=check.checks.filter(item=>item.status==='FAIL');
  const exploratory=failed.length>0&&failed.every(item=>!item.certified)
   &&(check.executionStatus??check.execution.status)==='PASS'&&check.coverageStatus!=='FAIL'
   &&check.execution.publication?.status!=='COLLISION'&&check.outputStructure?.status!=='FAIL'
   &&!check.repairFindings?.some(finding=>finding.status==='FAIL');
  return {label:'FAIL',tone:'fail',title:exploratory?'Exploratory check failed':'Verification failed'};
 }
 if(!controllerBlocked&&recordedRunOnly(check))return {label:'UNVERIFIED',tone:'blocked',title:'Recorded run only',recorded:true};
 if(check.status==='BLOCKED')return {label:'BLOCKED',tone:'blocked',title:'Verification blocked'};
 if(check.evidenceUse==='last_observed')return {label:'UNVERIFIED',tone:'blocked',title:'Previous observation only'};
 if(!check.checks.length&&!check.outputStructure?.checks.length
  &&['functional','stub'].includes(check.execution.mode)&&(check.executionStatus??check.execution.status)==='PASS')
  return {label:'UNVERIFIED',tone:'blocked',title:'Execution passed · no output checks'};
 if(!check.coverage.verified.length||!check.checks.some(item=>item.certified&&item.status==='PASS'))
  return {label:'UNVERIFIED',tone:'blocked',title:'No requirements independently verified'};
 if(!check.complete||check.coverage.unverified.length||(check.coverageStatus&&check.coverageStatus!=='PASS'))
  return {label:'PARTIAL',tone:'blocked',title:'Some requirements remain unverified'};
 return {label:'VERIFIED',tone:'pass',title:'All tracked requirements passed'};
}
