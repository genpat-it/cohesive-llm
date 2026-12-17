import {stat} from 'node:fs/promises';
import {resolve} from 'node:path';
import {ROOT} from './config.ts';
import {nextflowCommand} from './nextflow.ts';
import {command} from './process.ts';

type HelperSource = {sha256:string; text:string};
export type HelperSyntax =
  | {status:'PARSED'}
  | {status:'ERROR';line:number;column:number;message:string}
  | {status:'UNAVAILABLE'};

const cache=new Map<string,Promise<HelperSyntax>>();
const unavailable:HelperSyntax={status:'UNAVAILABLE'};
// Match the existing per-file Tree-sitter bound when grouping helper sources.
const maxBatchBytes=2_000_000;

function isResult(value:unknown):value is HelperSyntax {
  if(typeof value!=='object'||!value||!('status' in value))return false;
  return value.status==='PARSED'||value.status==='UNAVAILABLE'||value.status==='ERROR'&&
    'line' in value&&typeof value.line==='number'&&Number.isSafeInteger(value.line)&&value.line>0&&
    'column' in value&&typeof value.column==='number'&&Number.isSafeInteger(value.column)&&value.column>0&&
    'message' in value&&typeof value.message==='string'&&value.message.length<=180;
}

async function checkBatch(java:string,archive:string,sources:HelperSource[]):Promise<HelperSyntax[]> {
  try{
    const stdin=sources.map(source=>Buffer.from(source.text,'utf8').toString('base64')).join('\n')+'\n';
    const result=await command(java,[
      '-Dgroovy.grape.enable=false','-Xmx192m','-cp',archive,'groovy.ui.GroovyMain',
      resolve(ROOT,'scripts/check-legacy-helper-syntax.groovy'),
    ],{cwd:ROOT,stdin,timeout:10_000});
    if(result.code===0){
      const parsed:unknown=JSON.parse(result.stdout);
      if(Array.isArray(parsed)&&parsed.length===sources.length&&parsed.every(isResult))return parsed;
    }
  }catch{ /* Keep the original Tree-sitter diagnostic when the syntax check is unavailable. */ }
  return sources.map(()=>unavailable);
}

/** Reuse the bundled Groovy syntax parser for helper-body gaps in Studio's v1 mode. */
export async function inspectLegacyHelpers(version:string,sources:HelperSource[]):Promise<Map<string,HelperSyntax>> {
  if(!sources.length)return new Map();
  const runtime=await nextflowCommand(version).catch(()=>undefined);
  if(!runtime)return new Map();
  const archive=resolve(runtime.args.at(-2)==='-jar'?runtime.args.at(-1)!:runtime.exe);
  const identity=await stat(archive).catch(()=>undefined);
  if(!identity?.isFile())return new Map();
  const java=process.env.JAVA_BIN??'java';
  const key=(sha256:string)=>JSON.stringify([version,java,archive,identity.ino,identity.size,identity.mtimeMs,identity.ctimeMs,sha256]);
  const selected=new Map<string,Promise<HelperSyntax>>();

  const pending=new Map<string,HelperSource>();
  const batches:HelperSource[][]=[];
  let batch:HelperSource[]=[],bytes=0;
  for(const source of sources){
    const existing=cache.get(key(source.sha256));
    if(existing){selected.set(source.sha256,existing);continue;}
    if(pending.has(source.sha256))continue;
    const size=Buffer.byteLength(source.text);
    if(size>maxBatchBytes)continue;
    pending.set(source.sha256,source);
    if(bytes+size>maxBatchBytes&&batch.length){
      batches.push(batch);
      batch=[];bytes=0;
    }
    batch.push(source);
    bytes+=size;
  }
  if(batch.length)batches.push(batch);
  let ready:Promise<unknown>=Promise.resolve();
  for(const batch of batches){
    const checked=ready.then(()=>checkBatch(java,archive,batch));
    ready=checked;
    for(const [index,source] of batch.entries()){
      const id=key(source.sha256);
      const verdict=checked.then(results=>{
        const result=results[index];
        if(result.status==='UNAVAILABLE')cache.delete(id);
        return result;
      });
      cache.set(id,verdict);
      selected.set(source.sha256,verdict);
    }
  }
  while(cache.size>256)cache.delete(cache.keys().next().value!);
  return new Map(await Promise.all([...selected].map(async([sha256,checked])=>[sha256,await checked] as const)));
}
