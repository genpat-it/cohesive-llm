import {createHash} from 'node:crypto';
import {constants} from 'node:fs';
import {open,realpath} from 'node:fs/promises';
import {resolve,sep} from 'node:path';
import {gunzipSync} from 'node:zlib';
import {datasetIdentity} from './dataset-identity.ts';
import type {WorkflowRequest} from './workflow-intent.ts';

type ReadPair=[string,string];
type FastqRecord=[readHeader:string,readString:string,qualityHeader:string,qualityString:string];
type InventoryRow={key:string;headers:string[];qualities:string[]};
type Inventory=Map<string,ReadPair[]>;
const limit=2_000_000;
const headerBody=(header:string)=>header.startsWith('@')?header.slice(1):header;

/** Supported dataset-and-mate packaging. No dataset equivalence is implied. */
export function pairedDeliveryRow(row:unknown){
 if(!Array.isArray(row))return;
 const meta=row[0];
 const owner=typeof meta==='string'?meta:meta&&typeof meta==='object'&&!Array.isArray(meta)&&Object.keys(meta).length===2&&
  Object.hasOwn(meta,'id')&&typeof meta.id==='string'&&Object.hasOwn(meta,'single_end')&&meta.single_end===false?meta.id as string:undefined;
 if(owner===undefined)return;
 if(row.length===2&&Array.isArray(row[1])&&row[1].length===2)return {owner,files:row[1] as unknown[]};
 if(row.length===3&&typeof meta!=='string')return {owner,files:row.slice(1) as unknown[]};
}

/** A nonempty whitespace-only payload is malformed. A genuine zero-record
 * stream and an unavailable or oversized payload convey different evidence. */
export async function whitespaceFastqPayload(project:string,path:string){
 if(!/\.(?:fq|fastq)(?:\.gz)?$/i.test(path))return;
 try{
  const [root,file]=await Promise.all([realpath(project),realpath(path)]);
  if(!(path.startsWith(root+sep)||path.startsWith(project+sep))||!file.startsWith(root+sep))return;
  const handle=await open(file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{
   const info=await handle.stat();
   if(!info.isFile()||!info.size||info.size>64_000)return;
   const bytes=Buffer.alloc(info.size+1),{bytesRead}=await handle.read({buffer:bytes,position:0});
   if(bytesRead!==info.size)return;
   const data=bytes.subarray(0,bytesRead);
   const decoded=/\.gz$/i.test(path)?gunzipSync(data,{maxOutputLength:64_000}):data;
   if(decoded.length&&decoded.every(byte=>byte===32||byte===9||byte===10||byte===13))return {storedBytes:info.size,decodedBytes:decoded.length};
  }finally{await handle.close();}
 }catch{return;}
}

/** Case-owned FASTQ reads, bounded on both sides of decompression. */
export async function readOwnedFastqRecords(project:string,paths:string[]):Promise<FastqRecord[][]|undefined>{
 if(!paths.length||paths.length>16)return;
 try{
  const root=await realpath(project),files=await Promise.all(paths.map(file=>realpath(file)));
  if(new Set(files).size!==files.length||files.some(file=>!file.startsWith(root+sep)||!/\.(?:fq|fastq)(?:\.gz)?$/i.test(file)))return;
  let bytesRead=0,bytesDecoded=0;
  const records:FastqRecord[][]=[];
  for(const file of files){
   const handle=await open(file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
   let bytes:Buffer;
   try{
    const info=await handle.stat();
    bytesRead+=info.size;
    if(!info.isFile()||bytesRead>limit)return;
    const data=Buffer.alloc(info.size+1),{bytesRead:read}=await handle.read({buffer:data,position:0});
    if(read!==info.size)return;
    bytes=data.subarray(0,read);
   }finally{await handle.close();}
   const contents=/\.gz$/i.test(file)?gunzipSync(bytes,{maxOutputLength:limit}):bytes;
   bytesDecoded+=contents.length;
   if(bytesDecoded>limit)return;
   const text=new TextDecoder('utf-8',{fatal:true}).decode(contents);
   const entries:FastqRecord[]=[];
   if(text){
    const lines=text.replace(/\r?\n$/,'').split(/\r?\n/);
    if(lines.length%4!==0)return;
    for(let index=0;index<lines.length;index+=4){
     const [header,sequence,plus,quality]=lines.slice(index,index+4);
     if(!/^@\S+/.test(header)||!plus.startsWith('+')||!/^[!-~]+$/.test(quality)||!/^[!-~]+$/.test(sequence)||sequence.length!==quality.length)return;
     entries.push([headerBody(header),sequence,plus.slice(1),quality]);
    }
   }
   records.push(entries);
  }
  return records;
 }catch{return;}
}

export async function readOwnedFastqPairs(project:string,paths:string[]):Promise<ReadPair[][]|undefined>{
 const records=await readOwnedFastqRecords(project,paths);
 return records?.map(rows=>rows.map(([header,,,quality])=>[header,quality]));
}

/** Compare unkeyed complete records with multiplicity across source files. */
export async function checkCompleteFastqRecords(project:string,paths:string[],observed:unknown[]){
 const records=await readOwnedFastqRecords(project,paths);
 if(!records)return;
 const expected=records.flat();
 if(observed.length!==expected.length)return `The approved files contain ${expected.length} complete records. This output emitted ${observed.length}.`;
 const fields=['readHeader','readString','qualityHeader','qualityString'];
 const counts=new Map<string,number>();
 for(const row of expected){const key=JSON.stringify(row);counts.set(key,(counts.get(key)??0)+1);}
 for(const row of observed){
  if(!row||typeof row!=='object'||Array.isArray(row)||Object.keys(row).length!==fields.length)
   return 'This output does not preserve the four requested FASTQ record fields.';
  const key=JSON.stringify(fields.map(field=>Object.hasOwn(row,field)?(row as Record<string,unknown>)[field]:undefined));
  const remaining=counts.get(key)??0;
  if(!remaining)return 'An emitted FASTQ record has changed fields or repeats more often than in the approved files.';
  counts.set(key,remaining-1);
 }
 return null;
}

export function publicFastqFilePreview(quote:string){
 const limit=/\bUse splitFastq with record true and limit ([1-9]\d*) to preview\b[^.!?\n]{1,120}\bfrom each actual [\w-]+ source file, in that file's order\b/i.exec(quote);
 if(!limit||/\b(?:do not|never|avoid|optionally)\s*$/i.test(quote.slice(Math.max(0,limit.index-28),limit.index))||
    !/\bper-file cap, not a global cap\b/i.test(quote)||
    /\b(?:bare|unwrapped|unkeyed)\s+(?:(?:FASTQ|preview)\s+)?(?:maps?|records?|rows?)\b/i.test(quote)||
    !/\bPreserve readHeader, readString, qualityHeader and qualityString\b/i.test(quote))return;
 const size=Number(limit[1]);
 return Number.isSafeInteger(size)&&size<=1000?size:undefined;
}

/** Match complete records per file. A bare record only proves ownership
 * when its full contents are unique to one delivered file. */
export async function checkFastqFilePreview(project:string,deliveries:unknown[],observed:unknown[],limit:number){
 const fail=(detail:string)=>({status:'FAIL' as const,detail});
 const blocked=(detail:string)=>({status:'BLOCKED' as const,detail});
 if(!deliveries.length)return blocked('No stable file ownership is available for this preview.');
 const sources=deliveries.flatMap(row=>Array.isArray(row)&&row.length===2&&typeof row[0]==='string'&&
  row[0].length&&typeof row[1]?.__path==='string'?[[row[0],row[1].__path] as const]:[]);
 if(sources.length!==deliveries.length||new Set(sources.map(([id])=>id)).size!==sources.length)
  return blocked('Each delivery needs a unique execution ID and one concrete Path to establish file ownership.');
 const files=await readOwnedFastqRecords(project,sources.map(([,path])=>path));
 if(!files)return blocked('Same-run source files could not be read as bounded, complete FASTQ records.');
 const fields=['readHeader','readString','qualityHeader','qualityString'];
 const exactRecord=(value:unknown)=>{
  if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).length!==fields.length)return;
  const values=fields.map(field=>Object.hasOwn(value,field)?(value as Record<string,unknown>)[field]:undefined);
  if(values.every(item=>typeof item==='string'))return JSON.stringify(values);
 };
 const expected=new Map(sources.map(([id],index)=>[id,files[index].slice(0,limit).map(row=>JSON.stringify(row))]));
 const membership=new Map<string,Set<string>>();
 files.forEach((rows,index)=>rows.forEach(row=>{
  const value=JSON.stringify(row),owners=membership.get(value)??new Set<string>();
  owners.add(sources[index][0]);
  membership.set(value,owners);
 }));
 const offsets=new Map<string,number>(),keyed=observed.some(Array.isArray);
 for(const row of observed){
  if(keyed&&(!Array.isArray(row)||row.length!==2||typeof row[0]!=='string'))
   return blocked('The preview uses a mixed or unsupported provenance layout.');
  const value=exactRecord(keyed?(row as unknown[])[1]:row);
  if(!value)return fail('A preview row does not preserve all four FASTQ record fields.');
  const matches=membership.get(value);
  if(!keyed&&matches&&matches.size>1)return blocked('A bare record occurs in multiple delivered files, so its owner is ambiguous.');
  const owner=keyed?(row as [string,unknown])[0]:matches?.values().next().value;
  if(!owner||!expected.has(owner))return fail('A preview row has no matching delivered file owner.');
  const offset=offsets.get(owner)??0;
  if(expected.get(owner)![offset]!==value)
   return fail(`Preview for ${owner} differs from its source file at position ${offset+1} or exceeds its cap of ${limit}.`);
  offsets.set(owner,offset+1);
 }
 for(const [owner,rows] of expected)if((offsets.get(owner)??0)!==rows.length)
  return fail(`Preview for ${owner} is missing one or more of its first ${rows.length} source records.`);
 return {status:'PASS' as const,detail:'Complete preview records preserve each delivered file’s prefix, order and multiplicity.'};
}

export function requestedQualityInventory(request:WorkflowRequest|undefined){
 if(!request||createHash('sha256').update(request.text).digest('hex')!==request.sha256||
    !/\bread-header list and corresponding raw quality-string list, in aligned positions\b/i.test(request.text)||
    !/\bkeep repeats\b/i.test(request.text))return;
 const matches=[...request.text.matchAll(/(?:^|[.!?]\s+|\n\nPublic interface clarification:\s*)(Match the read-header and quality pairs on ([A-Za-z_]\w*) to the FASTQ records on ([A-Za-z_]\w*))(?=\.|$)/g)];
 if(matches.length!==1||matches[0][2]===matches[0][3])return;
 const [clause,quote,output,companion]=matches[0],start=matches[0].index!+clause.indexOf(quote);
 const datasetKey=/\bUse one dataset ID keyed tuple or an equivalent keyed inventory\./i.exec(request.text);
 const keyAuthority=datasetKey?{requestId:request.id,sha256:request.sha256,start:datasetKey.index,
  end:datasetKey.index+datasetKey[0].length,quote:datasetKey[0]}:undefined;
 return {output,companion,authority:{requestId:request.id,sha256:request.sha256,start,end:start+quote.length,quote},keyAuthority};
}

function rowsOfInventory(rows:unknown){
 if(!Array.isArray(rows))return;
 const inventories:InventoryRow[]=[];
 const add=(key:unknown,headers:unknown,qualities:unknown)=>{
  if(typeof key!=='string'||!key||!Array.isArray(headers)||!Array.isArray(qualities)||
     headers.some(value=>typeof value!=='string')||qualities.some(value=>typeof value!=='string'))return false;
  inventories.push({key,headers,qualities});
  return true;
 };
 for(const row of rows){
  if(Array.isArray(row)){
   if(row.length!==3||!add(row[0],row[1],row[2]))return;
   continue;
  }
  if(!row||typeof row!=='object'||!Object.keys(row).length)return;
  for(const [key,value] of Object.entries(row)){
   if(!value||typeof value!=='object'||Array.isArray(value))return;
   const keys=Object.keys(value),headers=keys.filter(name=>['headers','readHeaders'].includes(name));
   const qualities=keys.filter(name=>['qualities','quals','qualityStrings'].includes(name));
   const fields=value as Record<string,unknown>;
   if(headers.length!==1||qualities.length!==1||!add(key,fields[headers[0]],fields[qualities[0]]))return;
  }
 }
 return inventories;
}

const pairsOf=(row:InventoryRow,sourceHeaders?:Set<string>)=>row.headers.map((value,index):ReadPair=>
 [sourceHeaders?.has(value)?value:headerBody(value),row.qualities[index]]);
const bucket=(pairs:ReadPair[])=>pairs.map(pair=>JSON.stringify(pair)).sort();
const pairCount=(pairs:ReadPair[])=>new Set(pairs.map(pair=>pair[0])).size;

export function canonicalQualityInventory(rows:unknown){
 const inventory=rowsOfInventory(rows);
 if(!inventory||inventory.some(row=>row.headers.length!==row.qualities.length)||
    new Set(inventory.map(row=>row.key)).size!==inventory.length)return;
 return inventory.map(row=>[row.key,bucket(pairsOf(row))]);
}

export function qualityInventoryAlignment(rows:unknown){
 const row=rowsOfInventory(rows)?.find(row=>row.headers.length!==row.qualities.length);
 if(row)return {key:row.key,reason:'alignment' as const,headers:row.headers.length,qualities:row.qualities.length};
}

/** Prove a wrong key from the two delivered ports without certifying task ownership. */
export function qualityInventoryReceiptKey(rows:unknown,companions:unknown){
 if(!Array.isArray(companions)||!companions.length||!companions.every(row=>Array.isArray(row)&&row.length===2&&
    typeof row[0]==='string'&&typeof row[1]?.__path==='string'))return;
 const receipts=new Set(companions.map(row=>row[0]));
 const row=rowsOfInventory(rows)?.find(row=>receipts.has(row.key)&&/^\d+-\d+-[^-]+-.+$/.test(row.key));
 if(row)return {key:datasetIdentity(row.key),reason:'dataset' as const,observedKey:row.key};
}

/** A file may yield zero reads. Nothing in that file proves a missing read. */
export function qualityInventoryDiscrepancy(rows:unknown,expected:Inventory){
 const inventory=rowsOfInventory(rows);
 if(!inventory)return;
 const seen=new Set<string>();
 for(const row of inventory){
  const key=datasetIdentity(row.key,true),original=expected.get(key);
  if(seen.has(key))return {key,reason:'duplicate' as const};
  seen.add(key);
  if(row.headers.length!==row.qualities.length)return {key,reason:'alignment' as const,headers:row.headers.length,qualities:row.qualities.length};
  if(!original)return {key,reason:'unexpected' as const};
  const empty=row.qualities.filter(value=>value.length===0).length;
  if(empty&&original.length)return {key,reason:'empty-quality' as const,empty,example:original[0][0].slice(0,120),expectedLength:original[0][1].length};
  const wanted=bucket(original),found=bucket(pairsOf(row,new Set(original.map(pair=>pair[0]))));
  let index=0;
  while(index<wanted.length&&index<found.length&&wanted[index]===found[index])index++;
  if(index!==wanted.length||index!==found.length){
   const matchingHeader=row.headers.findIndex(header=>headerBody(header)===original[0]?.[0]);
   return {key,reason:'reads' as const,expected:original.length,actual:found.length,distinctSourceHeaders:pairCount(original),
    ...(matchingHeader>=0?{actualQualityLength:row.qualities[matchingHeader].length,sourceQualityLength:original[0][1].length}:{})};
  }
  if(row.key!==key)return {key,reason:'dataset' as const,observedKey:row.key};
 }
 const missing=[...expected].find(([key,pairs])=>pairs.length&&!seen.has(key));
 if(missing)return {key:missing[0],reason:'missing' as const,expected:missing[1].length};
}
