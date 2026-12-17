import {readFile,realpath} from 'node:fs/promises';
import {resolve,sep,isAbsolute,posix} from 'node:path';
import {createHash} from 'node:crypto';
import {ROOT} from './config.ts';

const DEFAULT_ROOT=resolve(ROOT,'.tools/nextflow-docs');
export type DocumentationMode='v1'|'v2'|'typed';
const incompatible=(path:string,mode?:DocumentationMode)=>mode!==undefined&&mode!=='typed'&&/(?:static[-_]types|typed[-_]syntax|typed[-_]process|typed[-_]workflow)/i.test(path);

interface Document {path:string;title:string;sha256:string;lines:number;source:string}
interface Corpus {version:string;revision:string;documents:Document[]}
interface Example {path:string;source:string;sha256:string;text:string;partial:boolean}
interface ReadResult {status:'PASS'|'BLOCKED';detail?:string;version?:string;revision?:string;path?:string;source?:string;sha256?:string;startLine?:number;endLine?:number;totalLines?:number;text?:string;partial?:boolean;examples?:Example[];unavailableExamples?:string[]}
interface Match {path:string;title:string;section:string;startLine:number;endLine:number;score:number;excerpt:string;source:string;sha256:string}
interface SearchResult {status:'PASS'|'BLOCKED';detail:string;version?:string;revision?:string;query?:string;documents?:number;matches?:Match[]}
async function corpus(version:string,root:string):Promise<Corpus|undefined>{
 if(!['26.04.6','26.10.5'].includes(version))throw new Error('Unknown pinned Nextflow documentation version');
 try{return JSON.parse(await readFile(resolve(root,version,'corpus-manifest.json'),'utf8'));}
 catch(e:any){if(e.code==='ENOENT')return;throw e;}
}
async function documentText(version:string,doc:Document,root:string){
 if(isAbsolute(doc.path)||doc.path.split(/[\\/]/).some(part=>part==='..'||part===''))throw new Error('Invalid documentation path');
 const base=await realpath(resolve(root,version,'corpus')),path=await realpath(resolve(base,doc.path));
 if(!path.startsWith(base+sep))throw new Error('Documentation path escapes corpus');
 const text=await readFile(path,'utf8');
 if(createHash('sha256').update(text).digest('hex')!==doc.sha256)throw new Error('Pinned documentation hash mismatch: '+doc.path);
 return text;
}
const unavailable={status:'BLOCKED' as const,detail:'Full pinned documentation is not installed. Run python3 scripts/install_nextflow_docs.py.'};
export async function readNextflowDoc(version:string,path:string,startLine=1,root=DEFAULT_ROOT,throughLine?:number,mode?:DocumentationMode):Promise<ReadResult>{
 if(isAbsolute(path)||path.split(/[\\/]/).some(part=>part==='..'||part===''))throw new Error('Invalid documentation path');
 if(!Number.isSafeInteger(startLine)||startLine<1)throw new Error('startLine must be a positive integer');
 if(incompatible(path,mode))return{status:'BLOCKED',detail:'This document requires opt-in typed syntax; it is excluded for the selected '+mode+' ordinary DSL2 mode. Use the exact operator/process reference instead.'};
 const index=await corpus(version,root);if(!index)return unavailable;
 const doc=index.documents.find(item=>item.path===path);if(!doc)return{status:'BLOCKED',detail:'No such document in the pinned release. Search the corpus first.'};
 const lines=(await documentText(version,doc,root)).split('\n'),end=Math.min(lines.length,startLine+149,throughLine??Number.POSITIVE_INFINITY);
 if(startLine>lines.length)return{status:'BLOCKED',detail:`Document has ${lines.length} lines.`};
 const full=lines.slice(startLine-1,end).join('\n'),text=full.slice(0,18000);
 const examples:Example[]=[],unavailableExamples:string[]=[];let remaining=12000;
 for(const target of [...new Set([...text.matchAll(/\{literalinclude\}\s+([^\s`]+)/g)].map(m=>m[1]))].slice(0,6)){
  const included=posix.normalize(posix.join(posix.dirname(path),target));
  if(posix.isAbsolute(target)||included==='..'||included.startsWith('../')){unavailableExamples.push(target);continue;}
  const example=index.documents.find(item=>item.path===included);
  if(incompatible(included,mode)){unavailableExamples.push(included);continue;}
  if(!example){unavailableExamples.push(included);continue;}
  const original=await documentText(version,example,root),content=original.slice(0,Math.min(4000,remaining));remaining-=content.length;
  examples.push({path:included,source:example.source,sha256:example.sha256,text:content,partial:content.length<original.length});
 }
 return{status:'PASS',version,revision:index.revision,path,source:doc.source,sha256:doc.sha256,startLine,endLine:end,totalLines:lines.length,text,partial:startLine>1||end<lines.length||text.length<full.length,...(examples.length?{examples}:{}),...(unavailableExamples.length?{unavailableExamples,detail:'Some literalinclude examples are unavailable. Reinstall the pinned documentation corpus; do not invent the missing syntax.'}:{})};
}
export interface NextflowOperatorSection {name:string;path:string;startLine:number;endLine:number}

/** Enumerate the named operators from the hash-verified reference for this release. */
export async function readNextflowOperatorSections(version:string,root=DEFAULT_ROOT):Promise<NextflowOperatorSection[]>{
 const index=await corpus(version,root);
 const doc=index?.documents.find(item=>/^reference\/operator\.mdx?$/.test(item.path));
 if(!doc)return [];
 const lines=(await documentText(version,doc,root)).split('\n');
 const names=lines.flatMap((line,index)=>{
  const name=/^##\s+`?([A-Za-z]\w*)`?\s*$/.exec(line)?.[1];
  return name?[{name,startLine:index+1}]:[];
 });
 return names.map((entry,index)=>({...entry,path:doc.path,endLine:(names[index+1]?.startLine??lines.length+1)-1}));
}

/** Exact pinned headings take precedence over broad text ranking. */
export async function readNextflowSymbol(version:string,symbol:string,root=DEFAULT_ROOT,mode?:DocumentationMode):Promise<ReadResult>{
 const index=await corpus(version,root);if(!index)return unavailable;
 const requested=symbol.toLowerCase(),paths=requested==='path'||requested==='tuple'?['process']:['reference/operator','reference/stdlib-namespaces/channel','reference/channel','workflow','process'];
 for(const prefix of paths)for(const doc of index.documents.filter(doc=>doc.path.replace(/\.mdx?$/,'')===prefix)){
  const lines=(await documentText(version,doc,root)).split('\n');
  for(let i=0;i<lines.length;i++){
   const heading=/^(#{2,6})\s+(.+)$/.exec(lines[i]);if(!heading)continue;
   const title=heading[2].replace(/[`*_]/g,'').trim(),inline=[...heading[2].matchAll(/`([A-Za-z_]\w*)`/g)].map(match=>match[1].toLowerCase());
   if(title.toLowerCase()!==requested&&!inline.includes(requested))continue;
   let end=i+1;while(end<lines.length&&!new RegExp('^#{1,'+heading[1].length+'}\\s').test(lines[end]))end++;
   return readNextflowDoc(version,doc.path,i+1,root,Math.min(end,i+80),mode);
  }
 }
 return{status:'BLOCKED',detail:'No exact pinned documentation heading for '+symbol};
}

const stopWords=new Set(['a','an','and','are','as','at','be','by','for','from','in','is','it','of','on','or','the','this','to','with']);
export async function searchNextflowDocs(version:string,query:string,root=DEFAULT_ROOT,mode?:DocumentationMode):Promise<SearchResult>{
 const terms=[...new Set((query.toLowerCase().match(/[\p{L}\p{N}_]+/gu)??[]).filter(word=>!stopWords.has(word)))];
 if(!terms.length||query.length>1500)throw new Error('Provide a concise documentation search query');
 const index=await corpus(version,root);if(!index)return unavailable;
 const symbol=terms.find(term=>!['operator','workflow','process','input','output','arguments','take','positional'].includes(term));
 if(symbol){const exact=await readNextflowSymbol(version,symbol,root,mode);if(exact.status==='PASS')return{status:'PASS',version,revision:index.revision,query,documents:index.documents.length,matches:[{path:exact.path!,title:symbol,section:symbol,startLine:exact.startLine!,endLine:exact.endLine!,score:100,excerpt:exact.text!.slice(0,1200),source:exact.source!,sha256:exact.sha256!}],detail:'Exact pinned documentation heading; read this section and its bounded literalinclude example.'};}
 const matches:Match[]=[];
 for(const doc of index.documents){
  if(incompatible(doc.path,mode))continue;
  const lines=(await documentText(version,doc,root)).split('\n');let heading=doc.title;
  for(let start=0;start<lines.length;start+=80){
   const section=lines.slice(start,start+100),text=section.join('\n'),lower=text.toLowerCase();
   heading=section.find(line=>/^#{1,6}\s/.test(line))?.replace(/^#+\s*/,'')??heading;
   const hits=terms.filter(term=>lower.includes(term));if(!hits.length)continue;
   const title=(doc.title+' '+heading+' '+doc.path).toLowerCase();
   const score=hits.length/terms.length*10+terms.filter(term=>title.includes(term)).length*3+(lower.includes(query.toLowerCase())?5:0);
   const lineScores=section.map(line=>hits.filter(term=>line.toLowerCase().includes(term)).length);
   const first=lineScores.indexOf(Math.max(...lineScores)),snippetStart=Math.max(0,first-2);
   matches.push({path:doc.path,title:doc.title,section:heading,startLine:start+snippetStart+1,endLine:Math.min(lines.length,start+snippetStart+14),score,excerpt:section.slice(snippetStart,snippetStart+14).join('\n').slice(0,1200),source:doc.source,sha256:doc.sha256});
  }
 }
 matches.sort((a,b)=>b.score-a.score||a.path.localeCompare(b.path)||a.startLine-b.startLine);
 return{status:matches.length?'PASS':'BLOCKED',version,revision:index.revision,query,documents:index.documents.length,matches:matches.slice(0,8),detail:matches.length?'Read a result path at startLine for the full example and surrounding caveats.':'No matching official text. Try a shorter language or operator term.'};
}
export async function documentationInstructions(version:string,root=DEFAULT_ROOT){
 const index=await corpus(version,root);
 return `Official Nextflow ${version} documentation: ${index?index.documents.length+' files at revision '+index.revision:'full corpus unavailable; install scripts/install_nextflow_docs.py'}.\nIn staged mode, use workflow_context with kind=docs and the operator or declaration symbol first. For a broader lookup, use nextflow-docs search 'terms or native diagnostic', then pass the exact returned path and line to nextflow-docs read. Paths and file extensions come from the index. The JSON examples field resolves bounded snippet content with pinned hashes. The read-only corpus is at ${resolve(root,version,'corpus')}.\nCheck parser compatibility before applying syntax from the documentation. Typed examples use nextflow.enable.types = true. Preserve the selected parser, runtime and scientist request.`;
}
