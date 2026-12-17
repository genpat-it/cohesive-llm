import type {BlockingIssue} from './observe.ts';
import {ReferenceComparisonError} from './reference-comparison.ts';

function referenceIssue(phase:BlockingIssue['phase'],code:string,detail:string,category:BlockingIssue['category']='unsupported'):BlockingIssue{
 return {category,phase,code,owner:'independent-reference',detail};
}

/** Keep reference preparation, native failures and observation limits distinct. */
export function referenceObservationIssue(observation:any):BlockingIssue|undefined{
 if(observation?.status==='OBSERVED'&&observation.execution?.status==='PASS')return;
 if(observation?.blockingIssue)return observation.blockingIssue;
 const native=observation?.execution??observation?.nativeEntryCheck;
 if(native?.status==='FAIL'){
  const lines=(native.findings??[]).flatMap((finding:any)=>typeof finding.detail==='string'?finding.detail.split('\n'):[]);
  const missing=lines.find((line:string)=>/\bmissing required param(?:eter)?s?\b/i.test(line));
  const diagnostic=missing??lines.find((line:string)=>/^(?:ERROR\s*~|Caused by:)/i.test(line.trim()));
  return referenceIssue('native',missing?'REFERENCE_PARAMETERS_MISSING':'REFERENCE_NATIVE_FAILED',diagnostic?.trim().slice(0,500)??'Independent reference execution failed. No candidate execution was attempted.','infrastructure');
 }
 return referenceIssue('observation','REFERENCE_OBSERVATION_UNAVAILABLE',observation?.detail??'Independent reference did not produce complete native observation evidence.');
}

export function referenceComparisonIssue(error:unknown):BlockingIssue{
 if(error instanceof ReferenceComparisonError)return referenceIssue('artifacts',error.code,error.message,error.category);
 return referenceIssue('artifacts','REFERENCE_COMPARISON_UNAVAILABLE',error instanceof Error?error.message:'Canonical reference evidence could not be read.','infrastructure');
}

/** Only bind a positive, explicit public allowance to the endpoints it names.
 * Words like "empty" in an unbound explanation do not waive a requirement. */
function explicitlyEmptyAllowed(request:string):Set<string>{
 const allowed=new Set<string>();
 const statement=/\b(?:emit|export|publish|expose|return)\s+([\w`,"'\s]{1,300}?)\s+even\s+(?:when|if)\s+(?:(?:an?|any|the)\s+)?(?:(?:output\s+)?(?:paths?|streams?|routes?|branches|channels?|outputs?)\s+(?:is|are)\s+empty|no\s+(?:records|items|results|deliveries)\s+match)\b/gi;
 for(const match of request.matchAll(statement)){
  // Skip negated emit directives. The named list has to resolve entirely to identifiers.
  const prefix=request.slice(Math.max(0,match.index!-48),match.index!);
  if(/\b(?:do\s+not|don't|never|not)\s*$/i.test(prefix))continue;
  const names=match[1].split(/\s*,\s*(?:and\s+)?|\s+and\s+/i).map(name=>name.trim().replace(/^([`'\"])([A-Za-z_]\w*)\1$/,'$2'));
  if(names.every(name=>/^[A-Za-z_]\w*$/.test(name)))for(const name of names)allowed.add(name);
 }
 return allowed;
}

/** Evaluate only reference readiness. Historical frozen assertion scores stay raw.
 * An empty allowed route needs successful complete capture, and public wording
 * cannot turn an entirely empty required observation into useful evidence. */
export function referenceNonvacuityIssue(input:{request:string;assertions:readonly any[];observation:any}):BlockingIssue|undefined{
 const requirements=input.assertions.filter(assertion=>assertion.kind==='observation_nonvacuous');
 if(!requirements.length)return;
 const unavailable=referenceObservationIssue(input.observation);
 if(unavailable)return unavailable;
 const rows=input.observation.observations;
 if(!Array.isArray(rows))return referenceIssue('observation','REFERENCE_OBSERVATION_SCHEMA_INVALID','The reference observation has no output records.');
 const permitted=explicitlyEmptyAllowed(input.request);
 const perLabel=new Map<string,boolean>();
 for(const assertion of requirements){
  const expected=assertion.expected;
  if(!Array.isArray(expected?.labels)||!expected.labels.every((label:unknown)=>typeof label==='string'&&label))return referenceIssue('observation','REFERENCE_OBSERVATION_SCHEMA_INVALID','The frozen nonvacuity assertion has invalid endpoint labels.');
  for(const label of expected.labels)perLabel.set(label,(perLabel.get(label)??true)&&expected.allow_empty===true);
 }
 const observed=new Map<string,any>();
 for(const label of perLabel.keys()){
  const matches=rows.filter((row:any)=>row?.output===label);
  if(matches.length!==1||!Array.isArray(matches[0].values))return referenceIssue('observation','REFERENCE_REQUIRED_OUTPUT_UNOBSERVED','The reference did not capture one unambiguous record for required output '+label+'.');
  observed.set(label,matches[0]);
 }
 const hasRequiredData=[...observed.values()].some(row=>row.values.length>0);
 const coverage=input.observation.observationCoverage;
 for(const [label,frozenAllowance]of perLabel){
  const row=observed.get(label);
  if(row.values.length>0||frozenAllowance)continue;
  const captured=coverage?.complete===true&&Array.isArray(coverage.outputs)&&coverage.outputs.some((entry:any)=>entry.workflow===row.workflow&&entry.output===label&&entry.subscribed===true&&entry.captured===true);
  if(permitted.has(label)&&captured&&hasRequiredData)continue;
  return referenceIssue('observation','REFERENCE_REQUIRED_OUTPUT_EMPTY','The reference produced no records for required output '+label+' and lacks sufficient evidence to admit that empty route.');
 }
}
