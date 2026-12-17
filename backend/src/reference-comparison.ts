import {readFile,stat,lstat,open,opendir,realpath} from 'node:fs/promises';
import {constants} from 'node:fs';
import {resolve,basename,sep} from 'node:path';
import {createHash} from 'node:crypto';
import {gunzipSync} from 'node:zlib';
import {missingOwnedArtifact} from './workflow-findings.ts';

const digest=(value:Uint8Array)=>createHash('sha256').update(value).digest('hex');
const maxArtifactBytes=20_000_000,maxDirectoryEntries=2000,maxDirectoryDepth=15;

export class ReferenceComparisonError extends Error{
 constructor(readonly code:string,readonly category:'infrastructure'|'unsupported',message:string,readonly output?:string,readonly artifact?:string){super(message);}
}
export const missingRequiredArtifact=(error:unknown,outputs:string[])=>error instanceof ReferenceComparisonError&&
 error.code==='OBSERVED_ARTIFACT_MISSING'&&!!error.output&&outputs.includes(error.output);

/** Use this only for the candidate side after a complete required-output observation. */
export const invalidRequiredGzip=(error:unknown,outputs:string[],complete:boolean)=>complete&&
 error instanceof ReferenceComparisonError&&error.code==='OBSERVED_GZIP_INVALID'&&!!error.output&&outputs.includes(error.output);

/** Use exact member bytes and relative identities. Never follow a directory
 * artifact outside its observed execution or follow a link inside the tree. */
async function canonicalDirectory(path:string,owned:boolean){
 const unsupported=(message:string)=>new ReferenceComparisonError('REFERENCE_DIRECTORY_UNSUPPORTED','unsupported',message);
 if(!owned||(await lstat(path)).isSymbolicLink())throw unsupported('Directory artifact is outside the observed project or is a symbolic link');
 const manifest:Array<[string,'directory']|[string,'file',number,string]>=[];
 let bytes=0,entries=0;
 async function visit(directory:string,prefix:string,depth:number){
  if(depth>maxDirectoryDepth)throw unsupported('Directory artifact exceeds the comparison depth limit');
  for await(const entry of await opendir(directory)){
   if(++entries>maxDirectoryEntries)throw unsupported('Directory artifact exceeds the comparison entry limit');
   const member=resolve(directory,entry.name),name=prefix+entry.name;
   if(entry.isDirectory()){
    if((await lstat(member)).isSymbolicLink())throw unsupported('Directory artifact contains a symbolic link');
    manifest.push([name,'directory']);
    await visit(member,name+'/',depth+1);
   }else if(entry.isFile()){
    const file=await open(member,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
    try{
     const info=await file.stat();
     if(!info.isFile())throw unsupported('Directory artifact contains a non-regular member');
     if(bytes+info.size>maxArtifactBytes)throw unsupported('Directory artifact exceeds the combined comparison byte limit');
     const hash=createHash('sha256');let fileBytes=0;
     for await(const chunk of file.createReadStream({autoClose:false})){
      fileBytes+=chunk.length;
      if(bytes+fileBytes>maxArtifactBytes)throw unsupported('Directory artifact exceeds the combined comparison byte limit');
      hash.update(chunk);
     }
     if(fileBytes!==info.size)throw new ReferenceComparisonError('REFERENCE_DIRECTORY_CHANGED','infrastructure','Directory member changed during comparison');
     bytes+=fileBytes;
     manifest.push([name,'file',fileBytes,hash.digest('hex')]);
    }finally{await file.close();}
   }else throw unsupported('Directory artifact contains a link or unsupported member type');
  }
 }
 await visit(path,'',0);
 manifest.sort(([a],[b])=>a<b?-1:a>b?1:0);
 return {type:'Directory',name:basename(path),bytes,sha256:digest(Buffer.from(JSON.stringify(manifest))),entries:manifest.length};
}

export async function canonicalObservations(observation:any,orderedEndpoints:string[]=[],unorderedAlignedColumns:Record<string,number[]>={},
 optionalMissingArtifacts?:ReadonlySet<string>){
 if(observation.status!=='OBSERVED'||observation.execution?.status!=='PASS')throw new ReferenceComparisonError('REFERENCE_OBSERVATION_INCOMPLETE','unsupported','Execution did not produce complete observable outputs');
 const endpoints:Record<string,any[]>={},arrivalEndpoints:Record<string,any[]>={},artifacts:Record<string,unknown>={};
 const project=resolve(observation.directory,'project');
 // Native Path values can use the physical project prefix while the observer
 // retained its absolute launch prefix, for example /private/var and /var.
 const physicalProject=await realpath(project).catch(error=>{
  if(error.code==='ENOENT')return project;
  throw error;
 });
 const projectRoots=[...new Set([physicalProject,project])].sort((a,b)=>b.length-a.length);
 const escapedRoots=projectRoots.map(root=>root.replace(/[.*+?^${}()|[\]\\]/g,'\\$&'));
 const rootPattern=new RegExp('(?<![\\w/.-])(?:'+escapedRoots.join('|')+')(?![\\w.-])','g');
 let containsDirectory=false;
 const stableText=(text:string)=>text.replace(rootPattern,'<project>').replace(/\/\.izs\/validation\/[^/]+\/work\/[a-f0-9]{2}\/[a-f0-9]+\//g,'/<work>/');
 const excludedArtifacts:Array<{output:string;code:string;detail:string}>=[];
 async function value(item:any,output:string):Promise<any>{
  if(item&&typeof item==='object'&&!Array.isArray(item)&&typeof item.__path==='string'){
   const path=resolve(item.__path);
   const info=await stat(path).catch(async error=>{
    if(['ENOENT','ENOTDIR'].includes(error.code)&&await missingOwnedArtifact(path,path.startsWith(physicalProject+sep)?physicalProject:project)){
     const detail=`Output ${output} emitted a Path that does not exist in the completed run (${basename(path)}).`;
     if(optionalMissingArtifacts?.has(output)){
      if(!excludedArtifacts.some(item=>item.output===output))excludedArtifacts.push({output,code:'OBSERVED_ARTIFACT_MISSING',detail});
      return;
     }
     throw new ReferenceComparisonError('OBSERVED_ARTIFACT_MISSING','unsupported',detail,output);
    }
    throw error;
   });
   if(!info)return;
   const physical=await realpath(path);
   // A spelling may be relative to either known root. The resolved target
   // must still stay inside the physical project, including for symlinks.
   const owned=projectRoots.some(root=>path.startsWith(root+sep))&&physical.startsWith(physicalProject+sep);
   if(info.isDirectory()){
    const directory=await canonicalDirectory(path,owned);artifacts[path]=directory;containsDirectory=true;return directory;
   }
   if(!info.isFile())throw new ReferenceComparisonError('REFERENCE_ARTIFACT_TYPE_UNSUPPORTED','unsupported','Output artifact has an unsupported filesystem type');
   if(info.size>maxArtifactBytes)throw new ReferenceComparisonError('REFERENCE_ARTIFACT_SIZE_UNSUPPORTED','unsupported','Artifact exceeds small-fixture comparison limit');
   if(!owned)throw new ReferenceComparisonError('REFERENCE_ARTIFACT_UNOWNED','unsupported','File artifact resolves outside the observed execution project');
   const bytes=await readFile(physical);
   let content=bytes;
   if(path.endsWith('.gz'))try{content=gunzipSync(bytes,{maxOutputLength:maxArtifactBytes});}
   catch(error){
    const code=(error as NodeJS.ErrnoException).code,artifact=basename(path);
    if(code==='Z_BUF_ERROR'||code==='Z_DATA_ERROR')throw new ReferenceComparisonError('OBSERVED_GZIP_INVALID','unsupported',
     `Output ${output} emitted ${JSON.stringify(artifact)} with an invalid or incomplete gzip payload.`,output,artifact);
    if(code==='ERR_BUFFER_TOO_LARGE')throw new ReferenceComparisonError('REFERENCE_ARTIFACT_SIZE_UNSUPPORTED','unsupported',
     `The decoded artifact ${JSON.stringify(artifact)} exceeds the small-fixture comparison limit.`,output,artifact);
    throw error;
   }
   // Manifest text can legitimately contain the current execution's absolute
   // paths. Normalize only that known root and Nextflow work-directory hashes;
   // retain raw payload evidence and all scientific values, filenames and rows.
   const comparable=/\.(txt|tsv|csv|json|ya?ml|log)$/.test(path)?Buffer.from(stableText(content.toString('utf8'))):content;
   const file={type:'Path',name:basename(path),bytes:comparable.length,sha256:digest(comparable)};artifacts[path]={...file,rawBytes:content.length,rawPayloadSha256:digest(content)};return file;
  }
  if(Array.isArray(item))return Promise.all(item.map(field=>value(field,output)));
  if(item&&typeof item==='object'){const entries=[];for(const key of Object.keys(item).sort())entries.push([key,await value(item[key],output)]);return Object.fromEntries(entries);}
  if(typeof item==='string')return stableText(item);
  return item;
 }
 const seen=new Set<string>();
 for(const output of observation.observations){
  if(seen.has(output.output)||output.output in endpoints)throw new Error('Ambiguous output label across multiple named workflows: '+output.output);
  seen.add(output.output);
  const values=await Promise.all(output.values.map((item:any)=>value(item,output.output)));
  if(excludedArtifacts.some(item=>item.output===output.output))continue;
  const columns=unorderedAlignedColumns[output.output];
  if(columns)for(let row=0;row<values.length;row++){
   const record=values[row];
   if(!Array.isArray(record)||!columns.every(column=>Array.isArray(record[column])))continue;
   const length=record[columns[0]].length;if(!columns.every(column=>record[column].length===length))continue;
   // Reorder whole aligned deliveries, never each column independently. A
   // sample/file or sample/execution mispairing must remain observable.
   const deliveries=Array.from({length},(_,i)=>columns.map(column=>record[column][i])).sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b)));
   for(let i=0;i<columns.length;i++)record[columns[i]]=deliveries.map(delivery=>delivery[i]);
  }
  arrivalEndpoints[output.output]=structuredClone(values);
  endpoints[output.output]=orderedEndpoints.includes(output.output)?values:values.sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b)));
 }
 return{endpoints:Object.fromEntries(Object.entries(endpoints).sort(([a],[b])=>a.localeCompare(b))),arrivalEndpoints,artifacts,ordering:{outerStream:'multiset unless explicitly ordered',orderedEndpoints,unorderedAlignedColumns,nestedValues:'order and nesting preserved except explicitly unordered, jointly aligned delivery columns'},fileComparison:'Path type, basename and payload hash; gzip decompressed; known execution roots/work hashes normalized in manifest text; raw payload hashes retained',...(containsDirectory?{directoryComparison:'Directory type, basename, and deterministic recursive relative member paths, types and exact byte hashes'}:{}),
  ...(excludedArtifacts.length?{excludedArtifacts}:{})};
}
export function compareReference(reference:any,candidate:any){
 if(reference.excludedArtifacts?.length||candidate.excludedArtifacts?.length)
  return{status:'BLOCKED',scope:'Strict equivalence needs complete canonical outputs.',checks:[]};
 if(reference.scopedDuplicateOutputs?.length||candidate.scopedDuplicateOutputs?.length)
  return{status:'BLOCKED',scope:'Strict equivalence needs unambiguous original output labels.',checks:[]};
 const expected=reference.endpoints,actual=candidate.endpoints,labels=[...new Set([...Object.keys(expected),...Object.keys(actual)])].sort();
 const checks=labels.map(endpoint=>({endpoint,status:JSON.stringify(expected[endpoint])===JSON.stringify(actual[endpoint])?'PASS':'FAIL',referenceRecords:expected[endpoint]?.length??null,candidateRecords:actual[endpoint]?.length??null,expected:expected[endpoint],actual:actual[endpoint]}));
 return{status:checks.length&&checks.every(c=>c.status==='PASS')?'PASS':'FAIL',scope:'Finite-fixture equivalence to an independently executed frozen reference; not general program equivalence or biological validity',checks};
}

export function extraOutputsOnly(reference:any,candidate:any){
 const expected=Object.keys(reference.endpoints),actual=Object.keys(candidate.endpoints);
 // Diagnostic only. Strict interface equivalence still fails. Every requested
 // endpoint must retain its complete canonical values, types and ordering;
 // additional outputs cannot compensate for a missing or incorrect one.
 return expected.length>0&&actual.length>expected.length&&expected.every(label=>
  Object.hasOwn(candidate.endpoints,label)&&JSON.stringify(reference.endpoints[label])===JSON.stringify(candidate.endpoints[label]));
}

export function artifactBasenamesOnly(reference:any,candidate:any){
 const removeName=(value:any):any=>{
  if(Array.isArray(value))return value.map(removeName);
  if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).filter(([key])=>!(value.type==='Path'&&key==='name')).map(([key,item])=>[key,removeName(item)]));
  return value;
 };
 // Diagnostic only. An unconstrained filename can differ without a dataflow
 // error, but a requested source component or explicit filename still matters.
 // Never ignore output names, content, Path type, nested order or multiplicity.
 return compareReference(reference,candidate).status==='FAIL'&&compareReference({endpoints:removeName(reference.endpoints)},{endpoints:removeName(candidate.endpoints)}).status==='PASS';
}

export async function outputNamesOnly(reference:any,observation:any,orderedEndpoints:string[]=[],unorderedAlignedColumns:Record<string,number[]>={}){
 const expected=Object.keys(reference.endpoints),actual=observation.observations??[];
 const labels=actual.map((o:any)=>o.output);
 if(!expected.length||expected.length!==actual.length||new Set(labels).size!==labels.length)return false;
 // Diagnostic only: retain the primary interface failure. Recanonicalize the raw
 // sequence with each expected endpoint's ordering policy. Existing labels must
 // match their own values; never explain swapped named outputs as mere aliases.
 const equal=async(label:string,output:any)=>{
  const relabelled={...observation,observations:[{...output,output:label}]};
  const canonical=await canonicalObservations(relabelled,orderedEndpoints,unorderedAlignedColumns);
  return JSON.stringify(reference.endpoints[label])===JSON.stringify(canonical.endpoints[label]);
 };
 for(const label of expected.filter(label=>labels.includes(label)))if(!await equal(label,actual.find((o:any)=>o.output===label)))return false;
 const missing=expected.filter(label=>!labels.includes(label)),extra=actual.filter((o:any)=>!expected.includes(o.output));
 if(!missing.length)return false;
 const edges=await Promise.all(missing.map(label=>Promise.all(extra.map((output:any)=>equal(label,output)))));
 const owners=new Map<number,number>();
 function assign(row:number,visited:Set<number>):boolean{
  for(let column=0;column<extra.length;column++)if(edges[row][column]&&!visited.has(column)){
   visited.add(column);const owner=owners.get(column);
   if(owner===undefined||assign(owner,visited)){owners.set(column,row);return true;}
  }
  return false;
 }
 return missing.every((_,row)=>assign(row,new Set()));
}
