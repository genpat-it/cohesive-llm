import {constants} from 'node:fs';
import {open,realpath} from 'node:fs/promises';
import {isAbsolute,relative,resolve,sep} from 'node:path';
import type {PublicationAudit} from '../../shared/types.ts';

const logLimit=8*1024*1024;
const scope='Local Nextflow file publish attempts observed on these inputs. Direct writes outside the publisher and unseen inputs remain unverified.';
const relativeInside=(roots:readonly string[],path:string)=>{
 if(!isAbsolute(path))return;
 for(const root of roots){
  const child=relative(root,path);
  if(child&&child!=='..'&&!child.startsWith('..'+sep)&&!isAbsolute(child))return child;
 }
};

export function summarizePublicationTrace(log:string,projectRoots:readonly string[],incomplete=false):PublicationAudit{
 const byDestination=new Map<string,Set<string>>();
 // v26.04 traces PublishDir. v26.10 delegates to FilePublisher for DSL2 and workflow outputs.
 const messages=/^[^\r\n]*\bTRACE[ \t]+(?:nextflow|n)\.(?:processor\.PublishDir|file\.FilePublisher)[ \t]+- [Pp]ublishing file: (.+?) -\[[A-Z_]+\]-> (.+)$/gm;
 for(const match of log.matchAll(messages)){
  const source=relativeInside(projectRoots,match[1]);
  const destination=relativeInside(projectRoots,match[2]);
  if(!source||!destination||destination.startsWith('.izs'+sep))continue;
  const sources=byDestination.get(destination)??new Set<string>();
  sources.add(source);byDestination.set(destination,sources);
 }
 const competing=[...byDestination].filter(([,sources])=>sources.size>1).sort(([a],[b])=>a.localeCompare(b));
 const collisions=competing.slice(0,8).map(([destination,sources])=>({destination,sourceCount:sources.size,sources:[...sources].sort().slice(0,4)}));
 const status=collisions.length?'COLLISION':!incomplete&&byDestination.size?'OBSERVED':'UNVERIFIED';
 const detail=collisions.length?`Distinct sources attempted to publish to the same ${competing.length===1?'destination':`${competing.length} destinations`}. Each destination can retain only one output.`:
  incomplete?'The publication trace was unavailable or incomplete.':byDestination.size?'Observed local publication attempts had distinct destinations or repeated the same source.':'No local publication attempts were observed.';
 return{status,observedDestinations:byDestination.size,collisionCount:competing.length,collisions,detail,scope:scope+(incomplete?' The trace is incomplete.':'')};
}

export async function auditPublicationLog(logPath:string,projectRoot:string):Promise<PublicationAudit>{
 try{
  // Nextflow can preserve the CLI's work path and canonicalize its publish path in the same event.
  const roots=[resolve(projectRoot),await realpath(projectRoot)];
  const file=await open(logPath,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{
   const info=await file.stat();if(!info.isFile())return summarizePublicationTrace('',roots,true);
   const {size}=info,limit=Math.min(size,logLimit);
   const buffer=Buffer.alloc(limit);let received=0;
   while(received<limit){const {bytesRead}=await file.read(buffer,received,limit-received,received);if(!bytesRead)break;received+=bytesRead;}
   const text=buffer.toString('utf8',0,received),incomplete=received!==size;
   return summarizePublicationTrace(incomplete?text.slice(0,text.lastIndexOf('\n')+1):text,roots,incomplete);
  }finally{await file.close();}
 }catch{return summarizePublicationTrace('',[],true);}
}
