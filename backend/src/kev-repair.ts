import {createHash} from 'node:crypto';
import type {KevDecisionReceipt,RepairLookup} from './repair-retrieval.ts';

export const KEV_REPAIR_MODEL='kev-4b-q4-experiment';
const MIN_PROBABILITY=0.70,MIN_MARGIN=0.20;

type DecisionInput = {lookup:RepairLookup;requests:readonly string[];diagnostic:string;consumer:string;
 upstream:string[];candidates:Array<{id:string;excerpt:string}>;sourceIdentity:string};
type Decision = {choice?:string;receipt:KevDecisionReceipt;reason?:string};

function instructions(kind:RepairLookup['kind']):string {
 switch(kind){
  case 'binding':return 'Which candidate binding supplies the records required by the workflow request to the failing consumer?';
  case 'emit':return 'Which candidate declares the requested workflow output and is the source to inspect for this specific diagnostic?';
  case 'member_emit':return 'Which declared port on the resolved receiver supplies the records required by the workflow request? Abstain if none is supported.';
  case 'named_arguments':return 'Which candidate invocation shows the reported input-arity mismatch that should be inspected first?';
 }
}

/** The administrator opts in by supplying a local origin. Agents cannot set
 * the URL, choose a model, change the guard, or supply endpoint credentials. */
export class KevRepairSelector {
 private readonly url:URL;
 private readonly cache=new Map<string,Decision>();
 constructor(origin:string,private readonly send:typeof fetch=fetch){
  const url=new URL(origin);
  if(url.protocol!=='http:'||url.hostname!=='127.0.0.1'||!url.port||url.username||url.password||url.pathname!=='/'||url.search||url.hash){
   throw Error('IZS_KEV_URL must be an http://127.0.0.1 origin with an explicit port.');
  }
  this.url=new URL('/v1/systemone',url);
 }
 async select(input:DecisionInput,signal?:AbortSignal):Promise<Decision>{
  signal?.throwIfAborted();
  const started=performance.now(),candidateCount=input.candidates.length;
  const abstain=(reason:string,status:KevDecisionReceipt['status']='ABSTAINED'):Decision=>({reason,receipt:{status,candidateCount,ms:performance.now()-started,cacheHit:false}});
  if(!candidateCount||candidateCount>6||!input.requests.length||input.requests.some(request=>!request.trim()))return abstain('Kev requires a bounded source shortlist and the exact workflow request.');
  const options=Object.fromEntries(input.candidates.map((candidate,index)=>[`candidate_${index+1}`,candidate.excerpt]));
  const criteria={...options,none:'None of the supplied excerpts supports the requested repair or the evidence is insufficient.'};
  const state=['Exact workflow requests (in order):',...input.requests,'Native diagnostic: '+input.diagnostic,
   'Failing consumer: '+input.consumer,...(input.upstream.length?['Related source:',...input.upstream]:[])].join('\n');
  const body=JSON.stringify({model:KEV_REPAIR_MODEL,state,questions:{binding:{type:'choice',
   instructions:instructions(input.lookup.kind)+' Choose none if all shown candidates conflict with the request or the evidence is insufficient.',criteria}}});
  if(body.length>6000)return abstain('Kev input exceeds the bounded evidence allowance.');
  const key=createHash('sha256').update(input.sourceIdentity).update(body).digest('hex');
  const previous=this.cache.get(key);
  if(previous)return {...previous,receipt:{...previous.receipt,ms:performance.now()-started,cacheHit:true}};
  let decision:Decision;
  try{
   const deadline=AbortSignal.timeout(45000),requestSignal=signal?AbortSignal.any([signal,deadline]):deadline;
   const response=await this.send(this.url,{method:'POST',headers:{'Content-Type':'application/json'},body,signal:requestSignal,redirect:'error'});
   if(!response.ok)throw Error('Kev request failed');
   const result=await response.json();
   const answer=result?.answers?.binding;
   const probabilities=answer?.probabilities;
   const keys=Object.keys(criteria);
   if(result?.truncated||!probabilities||Object.keys(probabilities).length!==keys.length||keys.some(id=>
    typeof probabilities[id]!=='number'||!Number.isFinite(probabilities[id])||probabilities[id]<0||probabilities[id]>1))throw Error('Invalid Kev distribution');
   const ranked=keys.map(id=>({id,probability:probabilities[id] as number})).sort((a,b)=>b.probability-a.probability);
   if(Math.abs(ranked.reduce((sum,row)=>sum+row.probability,0)-1)>0.01)throw Error('Invalid Kev probability mass');
   const [first,second]=ranked,margin=first.probability-second.probability;
   const eligible=first.id!=='none'&&first.probability>=MIN_PROBABILITY&&margin>=MIN_MARGIN;
   const receipt:KevDecisionReceipt={status:eligible?'SELECTED':'ABSTAINED',candidateCount,ms:performance.now()-started,cacheHit:false,probability:first.probability,margin};
   decision=eligible?{choice:input.candidates[keys.indexOf(first.id)].id,receipt}:{receipt,reason:first.id==='none'?'Kev found no applicable source evidence.':'Kev did not clear the confidence and margin guard.'};
  }catch{
   signal?.throwIfAborted();
   decision=abstain('The optional Kev decision was unavailable or invalid.','UNAVAILABLE');
  }
  if(this.cache.size>=32)this.cache.delete(this.cache.keys().next().value!);
  this.cache.set(key,decision);
  return decision;
 }
}
