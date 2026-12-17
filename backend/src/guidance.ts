import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {createHash} from 'node:crypto';
import {ROOT} from './config.ts';
export type GuidanceTopic='workflow'|'process'|'operators'|'channels';
export async function readGuidance(version:string,topic:GuidanceTopic='workflow',query?:string,root=resolve(ROOT,'.tools/nextflow-docs')){
 if(!['26.04.6','26.10.5'].includes(version)||!['workflow','process','operators','channels'].includes(topic))throw new Error('Unknown pinned documentation selection');
 const text=await readFile(resolve(root,version,topic+'.md'),'utf8').catch(()=>null);
 if(text===null)return{status:'BLOCKED',detail:`No cached ${topic} reference for ${version}. Run scripts/install-tools.py.`};
 const lines=text.split('\n'),needle=query?.trim().toLowerCase();
 let start=0;
 if(needle){
  let found=lines.findIndex(line=>line.startsWith('#')&&line.toLowerCase().includes(needle));
  if(found<0)found=lines.findIndex(line=>line.toLowerCase().includes(needle));
  if(found<0)return{status:'BLOCKED',detail:`No section or text matched ${JSON.stringify(query)} in ${topic}. Try a related term.`};
  start=Math.max(0,found-2);
 }
 const end=Math.min(lines.length,start+150),excerpt=lines.slice(start,end).join('\n');
 const metadata=await readFile(resolve(root,version,topic==='workflow'?'manifest.json':topic+'-manifest.json'),'utf8').then(JSON.parse).catch(()=>({}));
 return{status:'PASS',version,topic,source:metadata.source??metadata.url??null,sha256:createHash('sha256').update(text).digest('hex'),startLine:start+1,endLine:end,totalLines:lines.length,text:excerpt,partial:end<lines.length||start>0};
}
