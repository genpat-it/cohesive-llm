import {createHash} from 'node:crypto';
import {constants} from 'node:fs';
import {open,readFile,realpath} from 'node:fs/promises';
import {isAbsolute,relative,resolve,sep} from 'node:path';
import type {Diagram,Validation} from '../../shared/types.ts';
import {safePath,sourceHash} from './files.ts';
import type {GraphExtraction} from './source-graph.ts';
import type {WorkflowVerificationReceipt} from './workflow-verification.ts';

const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const below=(root:string,path:string)=>{
 const child=relative(root,path);return !!child&&!isAbsolute(child)&&child!=='..'&&!child.startsWith('..'+sep);
};

/** Use only the artifact owned by this successful Nextflow validation. */
export async function readNextflowRunDiagram(cwd:string,validation:Validation,project:{sourceHash:string;projectHash:string},entry='main.nf'):Promise<Diagram|undefined>{
 if(validation.status!=='PASS'||validation.mode==='lint'||validation.entry!==entry||!uuid.test(validation.id)||validation.sourceHash!==project.sourceHash)return;
 try{
  const root=await realpath(cwd);
  const bytes=await readFile(await safePath(root,entry));
  if(createHash('sha256').update(bytes).digest('hex')!==validation.entrySourceSha256||await sourceHash(root)!==project.sourceHash)return;
  const path=resolve(root,'.izs/validation',validation.id,'dag.mmd');
  if(await realpath(path)!==path)return;
  const file=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{
   const stat=await file.stat();if(!stat.isFile()||!stat.size||stat.size>512_000)return;
   const mermaid=await file.readFile('utf8');
   if(!/^flowchart\s+(?:TB|TD|LR|RL|BT)\b/.test(mermaid)||!/^\s*v\d+\s*[[({]/m.test(mermaid))return;
   return{sourceHash:project.sourceHash,revisionHash:project.sourceHash,viewPath:entry,origin:'nextflow-run',mermaid,links:{},stale:false,
    run:{id:validation.id,entry,mode:validation.mode,version:validation.version,parser:validation.parser,projectHash:project.projectHash,artifactSha256:createHash('sha256').update(mermaid).digest('hex')}};
  }finally{await file.close();}
 }catch(error:any){if(['ENOENT','EISDIR','ENOTDIR','ELOOP'].includes(error.code))return;throw error;}
}

/** A historical receipt can describe a check without certifying cache reuse or output correctness. */
export async function retainedRunDiagram(state:string,project:{sourceHash:string;projectHash:string},profile?:{version:string;parser:string},entry='main.nf'){
 try{
  const owner=await realpath(state),ledger=resolve(owner,'workflow/verification.jsonl');
  if(await realpath(ledger)!==ledger)return;
  const rows=(await readFile(ledger,'utf8')).trim().split('\n');
  for(const line of rows.reverse()){
   if(!line)continue;
   let row:WorkflowVerificationReceipt;try{row=JSON.parse(line);}catch{continue;}
   if(row.kind!=='validation'||row.instrumentation!=='untouched'||!row.freshArtifacts||!row.stable||row.blockingIssue||row.inputAudit?.status==='MISMATCH'||
    row.identity?.sourceHash!==project.sourceHash||row.identity?.projectHash!==project.projectHash||row.after?.sourceHash!==project.sourceHash||row.after?.projectHash!==project.projectHash||
    !row.artifactRoot||!row.validation||profile&&(row.validation.version!==profile.version||row.validation.parser!==profile.parser))continue;
   const root=resolve(row.artifactRoot),runs=resolve(owner,'workflow/runs');
   if(!below(runs,root)||!/^[-a-f0-9]+\/project$/i.test(relative(runs,root))||await realpath(root).catch(()=>null)!==root)continue;
   const diagram=await readNextflowRunDiagram(root,row.validation,project,entry);
   if(diagram)return diagram;
  }
 }catch(error:any){if(error.code!=='ENOENT')throw error;}
}

/** Resolve only unambiguous process names and included aliases. Runtime node IDs carry no source location. */
export function linkRunDiagram(diagram:Diagram,extraction:GraphExtraction|undefined):Diagram{
 if(!extraction)return diagram;
 const definitions=new Map(extraction.nodes.filter(node=>node.type==='process_definition').map(node=>[node.id,node]));
 const aliases=new Map(extraction.nodes.filter(node=>node.type==='import').map(node=>[node.id,node.label]));
 const matches=new Map<string,Set<string>>();
 const add=(name:string,id:string)=>{const set=matches.get(name)??new Set<string>();set.add(id);matches.set(name,set);};
 for(const [id,node] of definitions)add(node.label,id);
 for(const edge of extraction.edges)if(edge.relation==='aliases'&&edge.confidence==='EXTRACTED'&&definitions.has(edge.target)&&aliases.has(edge.source))add(aliases.get(edge.source)!,edge.target);
 const links:Diagram['links']={};
 for(const match of diagram.mermaid.matchAll(/^\s*(v\d+)\(\["([\w$:]+)"\]\)\s*$/gm)){
  const ids=matches.get(match[2].split(':').at(-1)!);
  if(ids?.size!==1)continue;
  const node=definitions.get([...ids][0])!,line=Number(node.source_location?.match(/^L(\d+)/)?.[1]);
  if(line>0&&node.source_file&&!isAbsolute(node.source_file)&&!node.source_file.split('/').includes('..'))links[match[1]]={path:node.source_file,line,label:match[2]};
 }
 const scoped=new Set([...diagram.mermaid.matchAll(/^\s*subgraph\s+"([\w$]+) \[[^"\r\n]+\]"\s*$/gm)].map(match=>match[1]));
 const nodes=new Map(extraction.nodes.map(node=>[node.id,node]));
 const interfaces=[...scoped].slice(0,8).flatMap(name=>{
  const workflows=extraction.nodes.filter(node=>node.type==='workflow_definition'&&node.label===name);
  if(workflows.length!==1)return [];
  const ports=(relation:'takes'|'emits')=>[...new Set(extraction.edges.filter(edge=>edge.source===workflows[0].id&&edge.relation===relation&&edge.confidence==='EXTRACTED')
   .map(edge=>nodes.get(edge.target)?.port_name).filter((port):port is string=>typeof port==='string'&&/^[\w$]+$/.test(port)))].slice(0,12);
  const inputs=ports('takes'),outputs=ports('emits');
  return inputs.length||outputs.length?[{name,inputs,outputs}]:[];
 });
 return{...diagram,links,...(interfaces.length?{interfaces}:{})};
}
