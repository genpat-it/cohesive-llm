import type {EditorEvidence,EditorRuntime} from '../../shared/workflow-editor.ts';
import {readText,sourceHash} from './files.ts';
import {editorConflict,editorRecordPreview,editorDigest,inspectEditor,observedDeliveryNodes} from './workflow-editor-model.ts';

export const historyKind='editor_output_history';
export interface EditorHistory {revision:string; evidence:EditorEvidence}
const record=(value:unknown):value is Record<string,unknown> =>
  !!value && typeof value==='object' && !Array.isArray(value);

// Output paths are display values only. Never resolve a path from uploaded evidence.
function displayValue(value:unknown,depth=0):unknown {
  if(depth>12)throw Error('The saved output record is nested too deeply to preview.');
  if(typeof value==='string')return /[\\/]/.test(value)?'[path omitted]':value;
  if(Array.isArray(value))return value.map(item=>displayValue(item,depth+1));
  if(!record(value))return value;
  if(Object.hasOwn(value,'__path')){
    if(typeof value.__path!=='string')throw Error('Invalid saved file record.');
    const name=value.__path.split(/[?#]/,1)[0].split(/[\\/]/).at(-1);
    if(!name||name==='.'||name==='..')throw Error('Missing filename in the saved output.');
    return {__path:name};
  }
  return Object.fromEntries(Object.entries(value).filter(([key])=>!/[\\/]/.test(key))
    .map(([key,item])=>[key,displayValue(item,depth+1)]));
}

// Import only the visible rows. An uploaded event cannot establish a trusted verdict.
export async function editorHistory(cwd:string,runtime:EditorRuntime,body:unknown,selected?:string):Promise<EditorHistory>{
  const data=record(body)&&'kind' in body ? (body.kind==='workflow_verification'?body.data:null) : body;
  if(!record(data)||!record(data.identity)||!record(data.identityRequest)||!record(data.execution)||!record(data.observation))
    throw Error('Choose a single Studio workflow verification JSON record with observed outputs.');
  const {identity,identityRequest:request,execution,observation,status}=data;
  if(status!==undefined&&status!=='PASS'&&status!=='FAIL'&&status!=='BLOCKED')
    throw Error('Invalid overall verification status in the saved record.');
  const {entry,mode}=request;
  const probe=observation.execution;
  if(observation.status!=='OBSERVED'||!Array.isArray(observation.observations)||!observation.observations.length||
    observation.observations.length>64||!record(probe)||probe.status!=='PASS')
    throw Error('Choose a completed observation of 1 to 64 named outputs.');
  if(typeof observation.probeSourceSha256!=='string'||!/^[a-f0-9]{64}$/.test(observation.probeSourceSha256))
    throw Error('The saved observation is missing the hash of the instrumented source.');
  if((mode!=='stub'&&mode!=='functional')||execution.mode!==mode||probe.mode!==mode||
     (execution.status!=='PASS'&&execution.status!=='FAIL')||data.executionStatus!==execution.status)
    throw Error('The saved execution and output observation must describe the same stub or functional run.');
  if(typeof entry!=='string'||!entry.endsWith('.nf')||entry!==execution.entry||entry!==probe.entry||
    (selected!==undefined&&entry!==selected)||entry.split('/').some(part=>!part||part==='.'||part==='..'))
    throw editorConflict('Select the workflow file used for the saved observation.');
  if([identity,execution,probe].some(v=>v.version!==runtime.version||v.parser!==runtime.parser))
    throw editorConflict('Select the Nextflow version and parser used for the saved observation.');
  const {model,projectHash}=await inspectEditor(cwd,entry,runtime);
  if(identity.projectHash!==projectHash||identity.sourceHash!==execution.sourceHash||identity.sourceHash!==await sourceHash(cwd)||
    execution.entrySourceSha256!==editorDigest(await readText(cwd,entry))||observation.candidateSourceSha256!==execution.entrySourceSha256||
    observation.probeSourceSha256!==probe.entrySourceSha256)
    throw editorConflict('The saved observation does not match this workflow and its project files.');
  const seen=new Set<string>();
  const complete=record(observation.observationCoverage)&&observation.observationCoverage.complete===true;
  const outputs=observation.observations.map((item:unknown)=>{
    if(!record(item)||typeof item.workflow!=='string'||typeof item.output!=='string'||!Array.isArray(item.values))
      throw Error('A named output must include a workflow, output name and list of records.');
    const matches=observedDeliveryNodes(model.nodes,model.scopes,item.workflow,item.output);
    if(matches.length!==1||seen.has(matches[0].id))
      throw Error('Each saved output must match exactly one distinct output in the diagram.');
    const node=matches[0].id;
    seen.add(node);
    const rows=item.values.slice(0,40).map(value=>{
      const preview=displayValue(value);
      return editorRecordPreview(preview);
    });
    return {node,workflow:item.workflow,port:item.output,count:item.values.length,complete,rows};
  });
  return {revision:model.revision,evidence:{imported:true,freshness:'earlier',mode,native:execution.status,verdict:status,
    observationDetail:status?`The file reports an overall verification status of ${status}.`:'The file contains output observations without an overall verification status.',
    scope:'Imported records from an earlier run. Studio has not verified them in this workspace.',
    observation:'OBSERVED',behavior:'UNVERIFIED',receipts:[],outputs}};
}
