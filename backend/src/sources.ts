import { readdir,lstat,readFile,mkdir,copyFile,chmod } from 'node:fs/promises';
import {constants} from 'node:fs';
import {createHash} from 'node:crypto';
import { relative,resolve,sep } from 'node:path';
import { config } from './config.ts';
import { files, readText, safePath } from './files.ts';
import { command } from './process.ts';
import {ripgrepBinary} from './source-search.ts';

export interface SourceQuery {query?:string;path?:string;reference?:boolean;library?:string;offset?:number;maxChars?:number}
interface SourcePage {offset:number;nextOffset:number|null;offsetUnit:'characters'|'records';totalCharacters?:number;scope:string}
export interface SourceResult {sourceRoot:string;path?:string;source?:string;libraries?:string[];entries?:Array<{path:string;type:string}>;directory?:string;totalEntries?:number;relativeNames?:string[];files?:Array<{path:string;size:number}>;matches?:Array<{path:string;line:number;text:string;startColumn?:number}>;partial?:boolean;page?:SourcePage}

const sourcePageScope='Repeat the same inspect_sources selector with offset=page.nextOffset to continue. File offsets count characters and list/search offsets count records.';

/** Declaration-only candidates. A truncated search cannot prove uniqueness.
 * The caller confirms the declarations against the pinned source parser. */
export async function approvedDeclarationPaths(symbol:string,publicSources:string,library?:string,repository?:string){
 if(!/^[A-Za-z_]\w*$/.test(symbol))return;
 const root=resolve(publicSources);
 if(library&&!/^[A-Za-z0-9][\w.-]*$/.test(library))return;
 if(repository&&(!/^[A-Za-z0-9][\w.-]*\/[A-Za-z0-9][\w.-]*$/.test(repository)||library&&repository.split('/')[0]!==library))return;
 const searchRoot=repository||library?await safePath(root,(repository??library)!):root;
 const result=await command(await ripgrepBinary(),['--null','--files-with-matches','--no-config','--no-ignore',
  '-g','*.nf','--','^\\s*(workflow|process|def)\\s+'+symbol+'\\b',searchRoot],{cwd:root,timeout:5000});
 if(result.timedOut||result.truncated||result.code>1)return;
 const paths=result.stdout.split('\0').filter(Boolean).map(path=>relative(root,path));
 if(paths.length>8||paths.some(path=>!path||path.split(sep).some(part=>part.startsWith('.'))))return;
 for(const path of paths)await safePath(root,path);
 return paths.sort();
}

function pageRecords<T>(records:T[],offset:number,maxChars:number,upstreamPartial:boolean,render:(records:T[])=>SourceResult,baseOffset=0,moreRecords=false,scope=sourcePageScope){
 const selected:T[]=[];
 const result=render(selected);
 result.page={offset:baseOffset+offset,nextOffset:null,offsetUnit:'records',scope};
 for(const row of records.slice(offset)){
  selected.push(row);
  const next=offset+selected.length;
  result.page.nextOffset=next<records.length||moreRecords?baseOffset+next:null;
  result.partial=upstreamPartial||result.page.nextOffset!==null;
  if(JSON.stringify(result).length<=maxChars)continue;
  selected.pop();result.page.nextOffset=baseOffset+offset+selected.length;result.partial=true;break;
 }
 if(!selected.length&&result.page.nextOffset!==null)throw Error('The next source record exceeds this page budget. Use a library or path containing fewer matches, or increase maxChars.');
 result.partial=upstreamPartial||result.page.nextOffset!==null;
 return result;
}

function pageSource(source:string,path:string,sourceRoot:string,offset:number,maxChars:number):SourceResult{
 const at=Math.min(offset,source.length);
 const result:SourceResult={sourceRoot,path,source:'',page:{offset:at,nextOffset:null,offsetUnit:'characters',totalCharacters:source.length,scope:sourcePageScope}};
 const setEnd=(end:number)=>{
  result.source=source.slice(at,end);
  result.page!.nextOffset=end<source.length?end:null;
  result.partial=end<source.length;
 };
 let low=at,high=Math.min(source.length,at+maxChars);
 while(low<high){
  const mid=Math.ceil((low+high)/2);setEnd(mid);
  if(JSON.stringify(result).length<=maxChars)low=mid;else high=mid-1;
 }
 // Omit an unpaired high surrogate at the end of a page.
 if(low>at&&low<source.length&&/[\uD800-\uDBFF]/.test(source[low-1]))low--;
 setEnd(low);
 if((low===at&&result.partial)||JSON.stringify(result).length>maxChars)throw Error('The file path and source excerpt exceed this page budget. Increase maxChars.');
 return result;
}

export async function copyReference(cwd:string,source:string,destination:string,overwrite=false,publicSources=config.publicSources){
 if(source.split('/').some(p=>p.startsWith('.')))throw new Error('Archived or hidden references are not public libraries');
 const from=await safePath(publicSources,source),info=await lstat(from);
 const entries=info.isDirectory()?await files(from):[{path:'',size:info.size}];
 if(entries.length>2000||entries.reduce((n,f)=>n+f.size,0)>50_000_000)throw new Error('Select a smaller source module or dependency directory');
 const copied=[];
 for(const entry of entries){
  const original=entry.path?await safePath(from,entry.path):from;
  const path=entry.path?`${destination}/${entry.path}`:destination,target=await safePath(cwd,path);
  const bytes=await readFile(original),sha256=createHash('sha256').update(bytes).digest('hex');
  const previous=await readFile(target).catch((e:any)=>{if(e.code!=='ENOENT')throw e;return null;});
  if(previous&&!previous.equals(bytes)&&!overwrite)throw new Error(`${path} differs from the reference. Use overwrite=true to intentionally restore the reference bytes.`);
  if(!previous||!previous.equals(bytes)){await mkdir(resolve(target,'..'),{recursive:true});if(previous&&overwrite)await chmod(target,((await lstat(target)).mode&0o777)|0o200);await copyFile(original,target,overwrite?0:constants.COPYFILE_EXCL);}
  // Reference snapshots stay read-only; editable project copies retain source
  // execute permissions and owner write access, without changing their bytes.
  await chmod(target,((await lstat(original)).mode&0o777)|0o200);
  copied.push({source:entry.path?`${source}/${entry.path}`:source,path,sha256,unchanged:previous?.equals(bytes)??false});
 }
 return{files:copied,bytes:entries.reduce((n,f)=>n+f.size,0),scope:'Exact public source copies; no generated or adapted source code'};
}

// Search results use the same root-relative paths accepted by the read operation.
export async function inspectSources(cwd:string,args:SourceQuery,publicSources=config.publicSources,profile?:'discussion'):Promise<SourceResult>{
 const root=resolve(args.reference?publicSources:cwd);
 const sourceRoot=args.reference?'references':'project';
 const discussion=profile==='discussion';
 const bounded=discussion||args.maxChars!==undefined||args.offset!==undefined,offset=args.offset??0,maxChars=args.maxChars??4200;
 if(!Number.isSafeInteger(offset)||offset<0||!Number.isSafeInteger(maxChars)||maxChars<1024||maxChars>12000)throw Error('Use a nonnegative offset and maxChars from 1024 to 12000.');
 const list=async(directory:string)=>{
  const entries=(await readdir(directory,{withFileTypes:true})).filter(e=>!e.name.startsWith('.')&&!e.isSymbolicLink()).sort((a,b)=>a.name.localeCompare(b.name)).map(e=>({path:relative(root,resolve(directory,e.name)),type:e.isDirectory()?'directory':'file'}));
  if(!bounded)return {sourceRoot,entries:entries.slice(0,100),partial:entries.length>100};
  const normal=pageRecords(entries,offset,maxChars,false,entries=>({sourceRoot,entries}));
  if(!discussion||!args.reference||(!offset&&!normal.partial))return normal;
  // Avoid repeating a long public path on every row. Count visible children
  // from the same directory read, even when the remaining names need paging.
  const base=relative(root,directory);
  const names=entries.map(e=>e.path.slice(base?base.length+1:0)+(e.type==='directory'?'/':''));
  return pageRecords(names,offset,maxChars,false,relativeNames=>({
   sourceRoot,directory:base,totalEntries:names.length,relativeNames
  }),0,false,'Names relative to directory. Trailing / marks a folder. A partial page cannot establish absence. Continue at page.nextOffset.');
 };
 let searchRoot=root;
 if(args.library){
  if(!args.reference||!args.library||args.library.startsWith('.')||/[\\/]/.test(args.library))throw new Error('Choose a visible reference library name');
  searchRoot=await safePath(root,args.library);
 }
 if(args.path&&args.path!=='.'){
  if(args.reference&&args.path.split('/').some(p=>p.startsWith('.')))throw new Error('Archived or hidden references are not public libraries');
  const path=await safePath(root,args.path);
  if(path!==searchRoot&&!path.startsWith(searchRoot+sep))throw Error('Source path is outside the selected library.');
  searchRoot=path;
  if(!args.query?.trim()){
   if((await lstat(path)).isDirectory())return list(path);
   const source=await readText(root,args.path);
   return bounded?pageSource(source,args.path,sourceRoot,offset,maxChars):{sourceRoot,path:args.path,source};
  }
 }
 if(!args.query?.trim()){
  if(args.library||args.path)return list(searchRoot);
  if(args.reference){
   const libraries=(await readdir(root,{withFileTypes:true})).filter(d=>d.isDirectory()&&!d.name.startsWith('.')).map(d=>d.name).sort();
   return bounded?pageRecords(libraries,offset,maxChars,false,libraries=>({sourceRoot,libraries})):{sourceRoot,libraries};
  }
  const entries=await files(root);return bounded?pageRecords(entries,offset,maxChars,false,files=>({sourceRoot,files})):{sourceRoot,files:entries.slice(0,100),partial:entries.length>100};
 }
 // A discussion workspace can sit below an unreadable .git. Never ask rg to
 // inspect ancestor metadata, and keep internal project directories excluded.
 const isolation=args.reference||discussion?['--no-config','--no-ignore-vcs','--no-ignore-parent']:[];
 const helpers=discussion?['-g','*.py','-g','*.[rR]','-g','!**/{.*,node_modules,work}/**']:[];
 // Apply exclusions below the selected public/project root. Absolute paths can
 // contain hidden workspace ancestors, excluding every nested match in rg.
 const target=discussion?(relative(root,searchRoot)||'.'):searchRoot;
 const result=await command(await ripgrepBinary(),['--json',...isolation,...(bounded?['--sort','path']:[]),'--max-count','3','--max-filesize','300K','--fixed-strings','--ignore-case','-g','*.nf','-g','*.md','-g','*.config','-g','*.json','-g','*.yml','-g','*.yaml',...helpers,'--',args.query,target],{cwd:args.reference?root:cwd,timeout:15000});
 if(result.timedOut||result.code>1)throw new Error(result.timedOut?'Source search exceeded its deadline':`Source search failed: ${result.stderr.slice(-1000)}`);
 const matches:NonNullable<SourceResult['matches']>=[];
 let count=0;
 for(const line of result.stdout.split('\n')){
  if(!line)continue;
  let entry:any;try{entry=JSON.parse(line);}catch{continue;}
  if(entry.type!=='match'||!entry.data.path.text||typeof entry.data.lines?.text!=='string')continue;
  count++;
  if(count<=offset||matches.length>=(bounded?60:100))continue;
  const path=relative(root,discussion?resolve(root,entry.data.path.text):entry.data.path.text);
  await safePath(root,path);
  const text:string=entry.data.lines.text.trimEnd();
  if(bounded){
   const hit=Buffer.from(text).subarray(0,entry.data.submatches?.[0]?.start??0).toString().length;
   const start=Math.max(0,hit-100);
   matches.push({path,line:entry.data.line_number,startColumn:start+1,text:text.slice(start,start+320)});
  }else matches.push({path,line:entry.data.line_number,text:text.slice(0,2000)});
 }
 if(bounded){
  // Ripgrep already applied the record offset. Keep externally reported offsets
  // relative to the full set of available matches.
  const scope=discussion?'Literal search, up to 3 hits/file (NF, config, JSON, YAML, Markdown, Python, R; 300 KiB limit). '+
   (result.truncated?'Output clipped. Narrow the path. ':!count?'No literal hit. Try one identifier. ':'')+
   (args.reference?'':'Project only. Use reference:true for approved sources. ')+
   'Use page.nextOffset for more records. A miss cannot prove absence.':sourcePageScope;
  return pageRecords(matches,0,maxChars,result.truncated,matches=>({sourceRoot,matches}),offset,count>offset+matches.length,scope);
 }
 return {sourceRoot,matches,partial:result.truncated||count>matches.length};
}
