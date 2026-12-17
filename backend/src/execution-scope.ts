import type {Validation} from '../../shared/types.ts';

export type ExecutionGoal='stub'|'functional';
export function validationScope(result:Pick<Validation,'mode'|'status'|'findings'|'stdout'|'stderr'>,required:ExecutionGoal){
 const optional=result.mode==='functional'&&required==='stub';
 const detail=[result.stdout,result.stderr,...result.findings.map(f=>f.detail)].join('\n');
 const path=result.status==='FAIL'?/(\/scripts\/[A-Za-z0-9_./-]+):\s*(?:No such file or directory|not found)/.exec(detail)?.[1]:undefined;
 return{requiredMode:required,attemptedMode:result.mode,optionalForThisGoal:optional,
  ...(path?{limitation:{kind:'missing_host_path',path,detail:'The native attempt could not find this host path. Verify dependency/source provenance before adapting it; this is not a scientific correctness verdict.'}}:{}),
  ...(optional&&path?{nextAction:'This functional check is additional to the selected stub-verification goal. Complete current stub execution and inspect the requested outputs; report this functional limitation explicitly. Do not repeatedly rerun the unavailable optional check or change scientific requirements to hide it.'}:{})};
}
export function requiredValidationMode(mode:string|undefined,goal:ExecutionGoal){return mode===goal||mode==='preview'||mode==='lint';}

export function isControlledCandidatePass(event:{kind:string;data:any}){
 const receipt=event.data;
 return event.kind==='workflow_verification_receipt'&&receipt?.controlledCandidate===true&&
   receipt.kind==='validation'&&receipt.instrumentation==='untouched'&&receipt.status==='PASS'&&
   ['stub','functional'].includes(receipt.mode)&&typeof receipt.validationId==='string'&&
   /^[a-f0-9]{64}$/.test(receipt.entrySourceSha256??'')&&!receipt.blockingIssue;
}
