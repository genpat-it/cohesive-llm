import {readFile} from 'node:fs/promises';
import {gunzipSync} from 'node:zlib';
import {createHash} from 'node:crypto';
import {basename,isAbsolute} from 'node:path';
import {datasetIdentity,datasetIdentityAuthorityIssue} from './dataset-identity.ts';
export {datasetIdentity,datasetIdentityAuthority,datasetIdentityAuthorityIssue} from './dataset-identity.ts';
import {compareReference} from './reference-comparison.ts';
import {pairedDeliveryRow} from './fastq-quality-inventory.ts';
export {pairedDeliveryRow} from './fastq-quality-inventory.ts';
import type {Verdict} from '../../shared/types.ts';

export type Selector=Array<string|number>;
export interface SemanticRule {
 kind:'auto'|'literal'|'string'|'path'|'path-list-envelope'|'number'|'dataset_id'|'record'|'array'|'artifact'|'map-key-roles'|'dictionary'|'paired-dataset-paths'|'paired-raw-sample-id';
 /** Reviewed presentation aliases for map keys. The first key is canonical. */
 keys?:string[][];
 fields?:Array<{role:string;reference:Selector;candidate:Selector;candidateAlternatives?:Selector[];rule?:SemanticRule}>;
 /** Additive public-role binding: retain the complete original layout instead
  * of projecting away undeclared fields. Restricted to same-position fields. */
 preserveUnselected?:boolean;
 optionalMetadataDefault?:{key:string;value:boolean};
 /** Public roles may also use dataset IDs outside the pinned IZS encoding. */
 preserveUnknownDatasetId?:boolean;
 item?:SemanticRule;order?:'ordered'|'multiset';
 /** Verify each run's native Path sort before comparing file membership across runs. */
 naturalPathOrder?:true;
 allowAdditionalItems?:boolean;
 absoluteTolerance?:number;relativeTolerance?:number;
 format?:'json'|'fasta';header?:'full'|'id';
 nameRequired?:boolean;ignoreFilenameExtension?:boolean;
}
export interface BehavioralContract {
 version:1;id:string;requestSha256?:string;
 allowExtraOutputs?:boolean;allowOutputAliases?:boolean;
 outputs?:Array<{role:string;reference:string;candidate?:string;ordered?:boolean;rule?:SemanticRule;observedOwnerPorts?:string[]}>;
}
export interface ExecutedRequirement {
 id:string;status:Verdict;detail:string;
 sourceHash:string;projectHash:string;mode:string;
}
export interface BehaviorEvidence {
 sourceHash:string;projectHash:string;mode:string;
 checks?:ExecutedRequirement[];
 graph?:{sourceHash:string;projectHash:string;detail:string};
}
type Canonical={endpoints:Record<string,any[]>;arrivalEndpoints?:Record<string,any[]>;artifacts?:Record<string,any>;ordering?:{orderedEndpoints?:string[]};
 excludedArtifacts?:Array<{output:string;code:string;detail:string}>};
type Status='PASS'|'FAIL'|'BLOCKED';
class Unavailable extends Error {}
const own=(value:any,key:string|number)=>value!==null&&typeof value==='object'&&Object.hasOwn(value,key);
const auto:SemanticRule={kind:'auto'};

export function validateBehavioralContract(c:BehavioralContract){
 if(c.version!==1||!c.id?.trim())throw new Error('A versioned behavioral contract is required');
 for(const flag of [c.allowExtraOutputs,c.allowOutputAliases])if(flag!==undefined&&typeof flag!=='boolean')throw new Error('Output permissions must be boolean');
 if(c.requestSha256!==undefined&&!/^[a-f0-9]{64}$/.test(c.requestSha256))throw new Error('Invalid request checksum');
 const roles=new Set<string>();
 function rule(r:SemanticRule,depth=0){
  if(depth>24||!['auto','literal','string','path','path-list-envelope','number','dataset_id','record','array','artifact','map-key-roles','dictionary','paired-dataset-paths','paired-raw-sample-id'].includes(r.kind))throw new Error('Invalid semantic rule');
  if(r.kind==='map-key-roles'&&(!r.keys?.length||r.keys.some(keys=>!keys.length||keys.some(key=>!/^[A-Za-z_]\w*$/.test(key)))||
     new Set(r.keys.flat()).size!==r.keys.flat().length))throw new Error('Map key aliases must belong to distinct roles');
  for(const n of [r.absoluteTolerance,r.relativeTolerance])if(n!==undefined&&(!Number.isFinite(n)||n<0))throw new Error('Invalid numeric tolerance');
  if(r.order!==undefined&&!['ordered','multiset'].includes(r.order))throw new Error('Invalid order policy');
  if(r.naturalPathOrder!==undefined&&(r.naturalPathOrder!==true||r.kind!=='array'||r.item?.kind!=='path'||
     r.order!=='multiset'||r.allowAdditionalItems))throw new Error('Natural Path order requires a complete list of actual Paths');
  for(const flag of [r.allowAdditionalItems,r.nameRequired,r.preserveUnselected])if(flag!==undefined&&typeof flag!=='boolean')throw new Error('Rule permissions must be boolean');
  if(r.ignoreFilenameExtension!==undefined&&(typeof r.ignoreFilenameExtension!=='boolean'||r.kind!=='path'||r.nameRequired))throw new Error('Filename extension permission requires a filename-independent Path role');
  if(r.preserveUnselected&&r.kind!=='record')throw new Error('Only records support preserving unselected fields');
  if(r.optionalMetadataDefault){
   const {key,value}=r.optionalMetadataDefault;
   if(r.kind!=='record'||!r.preserveUnselected||!/^[A-Za-z_]\w*$/.test(key)||key==='__proto__'||typeof value!=='boolean'||
      !r.fields?.every(field=>typeof field.reference[0]==='string'&&field.reference[0]!==key))
    throw new Error('A metadata default must apply to an undeclared field of a preserved map');
  }
  if(r.kind==='record'){
   if(!r.fields?.length||new Set(r.fields.map(f=>f.role)).size!==r.fields.length)throw new Error('Record roles must be nonempty and unique');
   for(const f of r.fields){
    if(!f.role)throw new Error('Missing field role');
    for(const path of [f.reference,f.candidate,...f.candidateAlternatives??[]])if(!Array.isArray(path)||path.length>24||path.some(p=>typeof p!=='string'&&(!Number.isSafeInteger(p)||p<0)))throw new Error('Invalid field selector');
    if(new Set([f.candidate,...f.candidateAlternatives??[]].map(p=>JSON.stringify(p))).size!==1+(f.candidateAlternatives?.length??0))throw new Error('Duplicate candidate field selector');
    if(r.preserveUnselected&&(f.reference.length!==1||JSON.stringify(f.reference)!==JSON.stringify(f.candidate)||f.candidateAlternatives?.length))throw new Error('Preserving unselected fields requires identical direct selectors');
    rule(f.rule??auto,depth+1);
   }
   if(r.preserveUnselected&&new Set(r.fields!.map(f=>JSON.stringify(f.reference))).size!==r.fields!.length)throw new Error('Preserved record selectors must be unique');
   if(r.preserveUnselected){const keys=r.fields!.map(f=>f.reference[0]);if(keys.some(k=>typeof k==='number')&&(!keys.every(k=>typeof k==='number')||keys.some((_,i)=>!keys.includes(i))))throw new Error('Preserved tuple selectors must cover every position');}
  }
  if(r.kind==='array')rule(r.item??auto,depth+1);
  if(r.kind==='dictionary'){
   if(!r.item)throw new Error('A dictionary needs a value rule');
   rule(r.item,depth+1);
  }
  if(r.kind==='artifact'){
   if(!['json','fasta'].includes(r.format??''))throw new Error('Unsupported artifact codec');
   if(r.header!==undefined&&!['full','id'].includes(r.header))throw new Error('Invalid FASTA header policy');
   if(r.item)rule(r.item,depth+1);
  }
 }
 for(const o of c.outputs??[]){if(!o.role||!o.reference||roles.has(o.role))throw new Error('Output roles must be nonempty and unique');if(o.ordered!==undefined&&typeof o.ordered!=='boolean')throw new Error('Output ordering must be boolean');roles.add(o.role);rule(o.rule??auto);}
 return c;
}

function usesDatasetRule(rule:SemanticRule):boolean{return rule.kind==='dataset_id'||rule.kind==='paired-dataset-paths'||!!rule.item&&usesDatasetRule(rule.item)||!!rule.fields?.some(f=>usesDatasetRule(f.rule??auto));}
const artifactContentRule=(r:SemanticRule):SemanticRule=>r.item??(r.format==='fasta'?{kind:'array',item:{kind:'literal'},order:r.order??'multiset'}:auto);


function select(value:any,path:Selector){for(const key of path){if(!own(value,key))throw new Error('Missing declared semantic field');value=value[key];}return value;}
const pathFile=(v:any)=>v&&typeof v==='object'&&!Array.isArray(v)&&v.type==='Path'&&typeof v.sha256==='string';
function assertNaturalPathOrder(values:unknown[],side:'reference'|'candidate',canonical:Canonical){
 if(values.some(value=>!pathFile(value))){
  const detail='The naturally sorted inventory must contain actual Paths';
  throw side==='reference'?new Unavailable(detail):new Error(detail);
 }
 const identity=(file:any)=>JSON.stringify([file.name,file.bytes,file.sha256]);
 const paths=new Map<string,string[]>();
 for(const [path,file] of Object.entries(canonical.artifacts??{})){
  if(!pathFile(file)||!isAbsolute(path)||basename(path)!==file.name)continue;
  const key=identity(file);
  const matches=paths.get(key)??[];
  matches.push(path);
  paths.set(key,matches);
 }
 const ordered=values.map(value=>{
  const matches=paths.get(identity(value));
  if(matches?.length!==1)throw new Unavailable('Natural Path order needs one unambiguous original Path for each captured file');
  return Buffer.from(matches[0]);
 });
 if(ordered.some((path,index)=>index>0&&Buffer.compare(ordered[index-1],path)>0)){
  const detail='Observed Path list is not naturally sorted within its own run';
  throw side==='reference'?new Unavailable(detail):new Error(detail);
 }
}
const artifactFormat=(name:string)=>{
 const extension=name.replace(/\.gz$/i,'').split('.').at(-1)?.toLowerCase()??'';
 return /^(fa|fasta|fna|faa|fas)$/.test(extension)?'fasta':/^(fq|fastq)$/.test(extension)?'fastq':extension==='htm'?'html':extension;
};

function pairedFile(value:unknown):value is {type:'Path';name:string;bytes:number;sha256:string}{
 if(!pathFile(value))return false;
 const path=value as {name?:unknown;bytes?:unknown;sha256:string};
 return typeof path.name==='string'&&typeof path.bytes==='number'&&Number.isSafeInteger(path.bytes)&&path.bytes>0&&/^[a-f0-9]{64}$/.test(path.sha256);
}

async function prepare(v:any,r:SemanticRule,side:'reference'|'candidate',canonical:Canonical,used:Set<string>):Promise<any>{
 if(r.kind==='dataset_id'){const id=datasetIdentity(v,r.preserveUnknownDatasetId);if(id!==v)used.add('dataset_identity_encoding');return id;}
 if(r.kind==='paired-dataset-paths'){
  const row=pairedDeliveryRow(v);
  if(!row||!row.files.every(pairedFile))throw new Unavailable('A complete supported dataset and two-Path delivery is required.');
  const mates=row.files.map(path=>[...path.name.matchAll(/(?:^|[_.-])R([12])(?=[_.-]|$)/gi)].map(match=>match[1]));
  if(mates.some(mate=>mate.length!==1))throw new Unavailable('The observed Path names do not identify the two mate positions.');
  if(mates[0][0]!=='1'||mates[1][0]!=='2'){
   const detail='The delivered pair must retain mate 1 followed by mate 2.';
   throw side==='reference'?new Unavailable(detail):new Error(detail);
  }
  let owner:string;
  try{owner=datasetIdentity(row.owner);}catch{throw new Unavailable('The paired delivery has no supported dataset identity.');}
  used.add('paired_dataset_path_layout');
  return [owner,...await Promise.all(row.files.map(path=>prepare(path,{kind:'path'},side,canonical,used)))];
 }
 if(r.kind==='string'){if(typeof v!=='string')throw new Error('Expected a string in the declared role');return v;}
 if(r.kind==='paired-raw-sample-id'){
  if(typeof v==='string'&&v.length)return v;
  if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).length!==3||
     typeof v.source_id!=='string'||!v.source_id.length||v.id!==v.source_id+'.raw'||v.single_end!==false)
   throw new Error('Expected the original sample ID or matching raw paired metadata with single_end=false.');
  used.add('paired_raw_metadata_source_id');
  return v.source_id;
 }
 if(r.kind==='path-list-envelope'){
  const paths=Array.isArray(v)?v:[v];
  if(!paths.length||!paths.every(pathFile))throw new Error('Expected an actual Path or a nonempty ordered list of Paths in the declared role');
  used.add('public_path_or_path_list');
  return Promise.all(paths.map(file=>prepare(file,{kind:'path'},side,canonical,used)));
 }
 if(r.kind==='path'&&!pathFile(v))throw new Error('Expected an actual Path in the declared role');
 if(r.kind==='number'){if(typeof v!=='number'||!Number.isFinite(v))throw new Error('Expected a finite numeric value');return v;}
 if(r.kind==='dictionary'){
  if(!v||typeof v!=='object'||Array.isArray(v)||pathFile(v)){
   const detail='The keyed inventory must be a dictionary';
   throw side==='reference'?new Unavailable(detail):new Error(detail);
  }
  try{
   return Object.fromEntries(await Promise.all(Object.entries(v).map(async ([key,value])=>[key,await prepare(value,r.item!,side,canonical,used)])));
  }catch(error){
   if(side==='reference'&&error instanceof Error)throw new Unavailable(error.message);
   throw error;
  }
 }
 if(r.kind==='map-key-roles'){
  const missing=(detail:string)=>side==='reference'?new Unavailable(detail):new Error(detail);
  if(!v||typeof v!=='object'||Array.isArray(v)||pathFile(v))throw missing('Expected a map for the reviewed key roles');
  const keys=new Map<string,string>();
  for(const role of r.keys!){
   const present=role.filter(key=>own(v,key));
   if(present.length>1)throw new Unavailable('Multiple fields claim the reviewed map role '+role[0]);
   if(!present.length)throw missing('Missing reviewed map role '+role[0]);
   keys.set(present[0],role[0]);
  }
  const result=Object.fromEntries(Object.entries(v).map(([key,value])=>[keys.get(key)??key,value]));
  if([...keys].some(([key,role])=>key!==role))used.add('reviewed_map_key_alias');
  return prepare(result,{kind:'literal'},side,canonical,used);
 }
 if(r.kind==='record'){
  if(r.preserveUnselected){
   if(!v||typeof v!=='object')throw new Error('Expected a complete record layout');
   const tuple=typeof r.fields![0].reference[0]==='number';if(tuple?!Array.isArray(v)||v.length!==r.fields!.length:Array.isArray(v))throw new Error('Declared public record layout or tuple arity differs');
   const prepared=await prepare(v,auto,side,canonical,used),result:any=Array.isArray(prepared)?[...prepared]:{...prepared};
   for(const f of r.fields!){const key=f[side][0];if(!own(v,key))throw new Error('Missing declared semantic field');result[key]=await prepare(v[key],f.rule??auto,side,canonical,used);}
   if(r.optionalMetadataDefault){
    const {key,value}=r.optionalMetadataDefault;
    if(own(v,key)&&v[key]!==value){
     const message=`Reviewed optional metadata ${key} must be ${value} when supplied`;
     throw side==='reference'?new Unavailable(message):new Error(message);
    }
    if(!own(v,key)){Object.defineProperty(result,key,{value,enumerable:true});used.add('reviewed_optional_metadata_default');}
   }
   used.add('public_roles_preserving_layout');return result;
  }
  used.add('declared_record_roles');const result:Record<string,any>={};
  for(const f of r.fields!){
   let value:any;
   if(side==='candidate'&&f.candidateAlternatives?.length){
    const possibilities:any[]=[];
    for(const path of [f.candidate,...f.candidateAlternatives])try{possibilities.push(await prepare(select(v,path),f.rule??auto,side,canonical,used));}catch(e){if(e instanceof Unavailable)throw e;}
    if(!possibilities.length)throw new Error('No declared layout supplies the required '+f.role+' role');
    if(possibilities.length>1)throw new Unavailable('Ambiguous field roles across allowed layouts; declare a binding');
    value=possibilities[0];
   }else value=await prepare(select(v,f[side]),f.rule??auto,side,canonical,used);
   Object.defineProperty(result,f.role,{value,enumerable:true});
  }
  return result;
 }
 if(r.kind==='array'){
  if(!Array.isArray(v))throw new Error('Expected an array in the declared role');
  if(r.naturalPathOrder){assertNaturalPathOrder(v,side,canonical);used.add('natural_path_order_per_run');}
  return Promise.all(v.map(x=>prepare(x,r.item??auto,side,canonical,used)));
 }
 if(r.kind==='artifact'){
  if(!pathFile(v))throw new Error('Expected an actual Path artifact');
  const artifacts=Object.entries(canonical.artifacts??{}).filter(([,a])=>a.name===v.name&&a.sha256===v.sha256&&a.bytes===v.bytes);
  const paths=artifacts.map(([path])=>path);
  if(!paths.length)throw new Unavailable('Artifact bytes are unavailable for the approved semantic codec');
  let bytes:Buffer;try{bytes=await readFile(paths[0]);if(paths[0].endsWith('.gz'))bytes=gunzipSync(bytes,{maxOutputLength:20_000_000});}catch{throw new Unavailable('Recorded artifact is no longer readable within the codec limit');}
  if(bytes.length>20_000_000)throw new Unavailable('Artifact exceeds the small-fixture codec limit');
  const recorded=artifacts[0][1];
  if(bytes.length!==(recorded.rawBytes??v.bytes)||createHash('sha256').update(bytes).digest('hex')!==(recorded.rawPayloadSha256??v.sha256))throw new Unavailable('Artifact bytes changed after the recorded observation; fresh execution is required');
  let parsed:any;
  if(r.format==='json'){try{parsed=JSON.parse(bytes.toString('utf8'));}catch{throw new Error('Artifact is not valid JSON');}}
  else{
   const records:Array<{header:string;sequence:string}>=[];
   for(const line of bytes.toString('utf8').split(/\r?\n/)){
    if(line.startsWith('>')){const header=line.slice(1).trim();if(!header)throw new Error('FASTA record lacks a header');records.push({header:r.header==='id'?header.split(/\s+/)[0]:header,sequence:''});}
    else if(line.trim()){if(!records.length)throw new Error('FASTA sequence precedes its header');records.at(-1)!.sequence+=line.replace(/\s/g,'');}
   }
   if(!records.length)throw new Error('FASTA has no records');parsed=records;
  }
  used.add('artifact_'+r.format+'_content');
  return{...(r.nameRequired?{name:v.name}:{}),content:await prepare(parsed,artifactContentRule(r),side,canonical,used)};
 }
 if(pathFile(v)&&r.kind!=='literal'){
  const {name,...rest}=v;if(r.nameRequired)return v;used.add('unconstrained_artifact_name');
  if(r.ignoreFilenameExtension){used.add('byte_identical_path_payload');return rest;}
  return{...rest,format:artifactFormat(name)};
 }
 if(Array.isArray(v))return Promise.all(v.map(x=>prepare(x,r.kind==='literal'?r:auto,side,canonical,used)));
 if(v&&typeof v==='object'){
  const result:Record<string,any>={};for(const k of Object.keys(v))Object.defineProperty(result,k,{value:await prepare(v[k],r.kind==='literal'?r:auto,side,canonical,used),enumerable:true});return result;
 }
 return v;
}

// Perfect matching preserves multiplicity; approximate numbers must not be
// greedily assigned or sorted independently of their sample/file owners.
function matching(edges:boolean[][],columns:number,complete=true){
 if(complete?edges.length!==columns:edges.length>columns)return false;
 const owners=new Map<number,number>();
 function assign(row:number,seen:Set<number>):boolean{for(let c=0;c<columns;c++)if(edges[row][c]&&!seen.has(c)){seen.add(c);const old=owners.get(c);if(old===undefined||assign(old,seen)){owners.set(c,row);return true;}}return false;}
 return edges.every((_,row)=>assign(row,new Set()));
}
function equal(a:any,b:any,r:SemanticRule):boolean{
 if(r.kind==='map-key-roles')return equal(a,b,{kind:'literal'});
 if(r.kind==='number')return Math.abs(a-b)<=(r.absoluteTolerance??0)+(r.relativeTolerance??0)*Math.max(Math.abs(a),Math.abs(b));
 if(Object.is(a,b))return true;
 if(Array.isArray(a)||Array.isArray(b)){
  if(!Array.isArray(a)||!Array.isArray(b)||(r.allowAdditionalItems?a.length>b.length:a.length!==b.length))return false;
  const item=r.kind==='array'?r.item??auto:r.kind==='literal'?r:auto;
  if(r.kind==='array'&&r.order==='multiset')return matching(a.map(x=>b.map(y=>equal(x,y,item))),b.length,!r.allowAdditionalItems);
  if(r.kind==='array'&&r.allowAdditionalItems){let next=0;return a.every(x=>{while(next<b.length&&!equal(x,b[next],item))next++;return next++<b.length;});}
  return a.every((x,i)=>equal(x,b[i],r.kind==='record'&&r.preserveUnselected?r.fields!.find(f=>f.reference[0]===i)?.rule??auto:item));
 }
 if(a&&b&&typeof a==='object'&&typeof b==='object'){
  const keys=Object.keys(a);if((r.kind==='literal'||r.kind==='dictionary')&&keys.length!==Object.keys(b).length)return false;
  if(r.kind==='record'&&r.preserveUnselected&&keys.length!==Object.keys(b).length)return false;
  return keys.every(key=>own(b,key)&&equal(a[key],b[key],r.kind==='record'?(r.preserveUnselected?r.fields!.find(f=>f.reference[0]===key):r.fields!.find(f=>f.role===key))?.rule??auto:r.kind==='artifact'&&key==='content'?artifactContentRule(r):r.kind==='literal'?r:r.kind==='dictionary'?r.item!:auto));
 }
 return false;
}

/** Compare required scientific views, never source spelling/operator choices.
 * PASS is bounded to the executed fixtures and declared equivalence rules.
 * Unknown value differences need evidence; a similar graph never grants PASS. */
export async function compareBehavior(reference:Canonical,candidate:Canonical,contract:BehavioralContract,evidence?:BehaviorEvidence){
 validateBehavioralContract(contract);
 const roles:NonNullable<BehavioralContract['outputs']>=contract.outputs??Object.keys(reference.endpoints).map(name=>({role:name,reference:name}));
 if(!roles.length)throw new Error('No required output roles to evaluate');
 const candidateNames=Object.keys(candidate.endpoints),used=new Set<string>();
 const checks:Array<{role:string;reference:string;candidate?:string;equivalentCandidates?:string[];status:Status;detail:string;expected?:unknown;observed?:unknown}>=[];
 const alternatives=new Map<number,Array<(typeof checks)[number]&{candidate:string}>>();
 const assigned=new Set<string>();
 const authorityFailure=roles.some(o=>usesDatasetRule(o.rule??auto))?await datasetIdentityAuthorityIssue():undefined;
 for(const role of roles){
  const rule=role.rule??auto,rawReference=role.ordered?reference.arrivalEndpoints?.[role.reference]??reference.endpoints[role.reference]:reference.endpoints[role.reference];
  if(authorityFailure&&usesDatasetRule(rule)){checks.push({role:role.role,reference:role.reference,status:'BLOCKED',detail:authorityFailure});continue;}
  if(!Array.isArray(rawReference)){checks.push({...role,status:'BLOCKED',detail:'The required reference view is unavailable'});continue;}
  if(role.ordered&&reference.ordering&&!reference.arrivalEndpoints?.[role.reference]&&!reference.ordering.orderedEndpoints?.includes(role.reference)){checks.push({role:role.role,reference:role.reference,status:'BLOCKED',detail:'Ordered reference needs retained arrival order; a sorted view cannot establish it'});continue;}
  let expected:unknown[];
  try{
   expected=await Promise.all(rawReference.map(value=>prepare(value,rule,'reference',reference,used)));
  }catch(error){
   if(!(error instanceof Error))throw error;
   const preferred=role.candidate??role.reference;
   const present=Object.hasOwn(candidate.endpoints,preferred)&&(!role.observedOwnerPorts||role.observedOwnerPorts.includes(preferred));
   checks.push({role:role.role,reference:role.reference,...(present?{candidate:preferred}:{}),
    status:'BLOCKED',detail:'Reference view could not establish the declared role. '+error.message});
   continue;
  }
  const preferred=role.candidate??role.reference;
  // Reserve explicit/present bindings for the other roles before considering
  // aliases. Two empty files with different roles must not make an otherwise
  // unambiguous renamed archive compete with the named HTML output.
  const reserved=new Set(roles.filter(o=>o!==role).map(o=>o.candidate??o.reference).filter(n=>Object.hasOwn(candidate.endpoints,n)));
  const admissible=candidateNames.filter(name=>!role.observedOwnerPorts||role.observedOwnerPorts.includes(name));
  const flexiblePair=rule.kind==='paired-dataset-paths'&&!role.candidate&&contract.allowOutputAliases!==false;
  const names=!flexiblePair&&admissible.includes(preferred)?[preferred]:role.candidate||contract.allowOutputAliases===false?[]:admissible.filter(n=>!reserved.has(n));
  const possible=[];
  for(const name of names){
   const values=role.ordered?candidate.arrivalEndpoints?.[name]??candidate.endpoints[name]:candidate.endpoints[name];let status:Status='FAIL',detail='Required record cardinality differs',observed:any;
   try{
    if(role.ordered&&candidate.ordering&&!candidate.arrivalEndpoints?.[name]&&!candidate.ordering.orderedEndpoints?.includes(name))throw new Unavailable('Ordered alias needs retained arrival order; a previously sorted view cannot establish it');
    observed=await Promise.all(values.map(v=>prepare(v,rule,'candidate',candidate,used)));
    if(expected.length===observed.length){
     const same=role.ordered?expected.every((v:any,i:number)=>equal(v,observed[i],rule)):matching(expected.map((x:any)=>observed.map((y:any)=>equal(x,y,rule))),observed.length);
     status=same?'PASS':rule.kind==='auto'?'BLOCKED':'FAIL';
     detail=same?'Required behavior matches under the declared scientific view':status==='BLOCKED'?'Values differ without an approved equivalence rule; behavioral evidence or a semantic adapter is required':'A declared scientific role or value relation differs';
    }
   }catch(e:any){status=e instanceof Unavailable?'BLOCKED':'FAIL';detail=e.message;}
   possible.push({role:role.role,reference:role.reference,candidate:name,status,detail,expected,observed});
  }
  const passes=possible.filter(c=>c.status==='PASS');
  if(flexiblePair&&passes.length>1)checks.push({role:role.role,reference:role.reference,status:'BLOCKED',detail:'Several ports match the complete reviewed mate pair; its public binding is unresolved.'});
  else if(passes.length){alternatives.set(checks.length,passes);checks.push(passes[0]);}
  else if(possible.length===1)checks.push(possible[0]);
  else checks.push({role:role.role,reference:role.reference,status:possible.some(c=>c.status==='BLOCKED')?'BLOCKED':'FAIL',detail:names.length?'No output satisfies this required role':'Required output is missing'});
 }
 // Multiple equivalent outputs are allowed. Assign whole ports one-to-one so
 // an extra equivalent view cannot cause a false alarm, and a single port
 // cannot silently stand in for two required outputs. Matching avoids greedy
 // assignment failures when scientific roles have overlapping allowed views.
 const owners=new Map<string,number>();
 function assign(row:number,seen:Set<string>):boolean{
  for(const option of alternatives.get(row)??[])if(!seen.has(option.candidate)){
   seen.add(option.candidate);const previous=owners.get(option.candidate);
   if(previous===undefined||assign(previous,seen)){owners.set(option.candidate,row);return true;}
  }
  return false;
 }
 for(const row of alternatives.keys())if(!assign(row,new Set()))checks[row]={...checks[row],status:'FAIL',candidate:undefined,detail:'Required output roles have no distinct complete binding'};
 for(const [name,row]of owners){const options=alternatives.get(row)!;checks[row]={...options.find(o=>o.candidate===name)!,...(options.length>1?{equivalentCandidates:options.map(o=>o.candidate)}:{})};assigned.add(name);if(name!==checks[row].reference)used.add('output_alias');}
 for(const [row,check]of checks.entries())if(!alternatives.has(row)&&check.candidate)assigned.add(check.candidate);
 const extraOutputs=candidateNames.filter(name=>!assigned.has(name));
 let outputStatus:Status=checks.some(c=>c.status==='FAIL')?'FAIL':checks.some(c=>c.status==='BLOCKED')?'BLOCKED':'PASS';
 if(contract.allowExtraOutputs===false&&extraOutputs.length)outputStatus='FAIL';
 const obligations=(evidence?.checks??[]).map(c=>({...c,status:c.sourceHash===evidence!.sourceHash&&c.projectHash===evidence!.projectHash&&c.mode===evidence!.mode?c.status:'BLOCKED' as Verdict}));
 const status=outputStatus==='FAIL'||obligations.some(c=>c.status==='FAIL')?'FAIL':outputStatus==='BLOCKED'||obligations.some(c=>!['PASS'].includes(c.status))?'BLOCKED':'PASS';
 return{protocol:'behavioral-equivalence-v1',contractId:contract.id,status,outputStatus,strictReference:compareReference(reference,candidate).status,checks,obligations,
  extraOutputs:extraOutputs.map(name=>({name,accepted:contract.allowExtraOutputs!==false,benefit:'UNASSESSED',detail:'Additional output does not invalidate satisfied requirements; its scientific claims need independent checks'})),
  equivalencesUsed:[...used].sort(),graphEvidence:evidence?.graph?{...evidence.graph,current:evidence.graph.sourceHash===evidence.sourceHash&&evidence.graph.projectHash===evidence.projectHash,authority:'Supporting source/dataflow evidence; never an equivalence verdict'}:undefined,
  scope:'Required observed behavior under declared views on checked fixtures. Different implementations are allowed. General program equivalence, unchecked requirements, extra-output benefits and biological validity are not inferred.'};
}
