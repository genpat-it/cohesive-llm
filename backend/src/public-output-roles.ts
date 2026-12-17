import {createHash} from 'node:crypto';
import {datasetRole,outputStructureContracts,type Shape,type OutputStructureContract} from './output-structure.ts';
import {datasetIdentityAuthority,validateBehavioralContract,type BehavioralContract,type SemanticRule} from './behavior-comparison.ts';
import type {WorkflowRequest} from './workflow-intent.ts';

const hash=(text:string)=>createHash('sha256').update(text).digest('hex');
export function roleRule(shape:Shape):{rule:SemanticRule;datasets:number;pathLists?:number}{
 if(datasetRole(shape))return{rule:{kind:'dataset_id',preserveUnknownDatasetId:true},datasets:1};
 if(shape.kind==='union'&&shape.variants.length===2&&shape.variants.some(item=>item.kind==='path')&&
    shape.variants.some(item=>item.kind==='list'&&item.item.kind==='path'))return{rule:{kind:'path-list-envelope'},datasets:0,pathLists:1};
 if(shape.kind==='list'){const item=roleRule(shape.item);return{rule:{kind:'array',item:item.rule,order:'ordered'},datasets:item.datasets,pathLists:item.pathLists};}
 if(shape.kind==='tuple'||shape.kind==='map'){
  const entries=shape.kind==='tuple'?shape.items.map((value,index)=>[index,value] as const):Object.entries(shape.fields),resolved=entries.map(([key,value])=>({key,...roleRule(value)}));
  if(!resolved.length)return{rule:{kind:'auto'},datasets:0};
  return{rule:{kind:'record',preserveUnselected:true,fields:resolved.map(({key,rule})=>({role:'public_'+String(key),reference:[key],candidate:[key],rule}))},
   datasets:resolved.reduce((n,value)=>n+value.datasets,0),pathLists:resolved.reduce((n,value)=>n+(value.pathLists??0),0)};
 }
 return{rule:{kind:'auto'},datasets:0};
}
export interface PublicRoleBinding {output:string;datasetRoles:number;pathListRoles?:number;authority:OutputStructureContract['authority'];adapter?:typeof datasetIdentityAuthority;scope:string}

/** Derive role positions solely from exact public output descriptions. Existing
 * reviewed semantic rules take precedence. No value or private answer is read.
 * The adapter's pinned public-source bytes are checked by compareBehavior. */
export function bindPublicOutputRoles(contract:BehavioralContract,requests:WorkflowRequest[]){
 validateBehavioralContract(contract);const derived=structuredClone(contract),bindings:PublicRoleBinding[]=[];
 if(!requests.length||new Set(requests.map(r=>r.id)).size!==requests.length||requests.some(r=>hash(r.text)!==r.sha256)||contract.requestSha256&&contract.requestSha256!==requests.at(-1)!.sha256)return{contract:derived,bindings};
 const structures=outputStructureContracts(requests);
 let tallyBound=false;
 for(const output of derived.outputs??[]){
  if(output.rule&&output.rule.kind!=='auto')continue;
  const candidates=structures.filter(c=>c.output===output.reference&&!c.conflict);if(candidates.length!==1)continue;
  const structure=candidates[0],request=requests.find(r=>r.id===structure.authority.requestId);if(!request||hash(request.text)!==request.sha256||request.text.slice(structure.authority.start,structure.authority.end)!==structure.authority.quote)continue;
  if(structure.deliveryTally){
   tallyBound=true;
   output.rule={kind:'record',preserveUnselected:true,fields:[
    {role:'delivery count',reference:[0],candidate:[0],rule:{kind:'number'}},
    {role:'file count',reference:[1],candidate:[1],rule:{kind:'number'}},
   ]};
   continue;
  }
  const {rule,datasets,pathLists}=roleRule(structure.shape);if(!datasets&&!pathLists)continue;
  output.rule=rule;bindings.push({output:output.reference,datasetRoles:datasets,authority:structure.authority,
   ...(datasets?{adapter:datasetIdentityAuthority}:{}),...(pathLists?{pathListRoles:pathLists}:{}),
   scope:pathLists?'An explicitly allowed Path or Path-list field may use a singleton list. Preserve the file contents, multiplicity, within-list order and record ownership.':
    'Dataset-ID fields only, with complete tuple/map layout and all non-ID values preserved. Execution IDs, filenames, Paths, counts, order and ownership receive no new equivalence permission.'});
 }
 if(bindings.length||tallyBound)derived.id=contract.id+'+public-roles-v2';
 validateBehavioralContract(derived);return{contract:derived,bindings};
}
