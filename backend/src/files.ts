import { lstat, readdir, open, mkdir, writeFile, realpath } from 'node:fs/promises';
import { resolve, relative, dirname, isAbsolute, join } from 'node:path';
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import type {FileEntry} from '../../shared/types.ts';
export const excluded=new Set(['.git','node_modules','work','.nextflow','.nf-test','.izs','.pi']);
export function lexicalPath(root:string,path:string){if(!path||path.includes('\0')||path.includes('\\')||isAbsolute(path)||path.split('/').some(p=>excluded.has(p)||p==='..'))throw new Error('Invalid project path');const result=resolve(root,path);if(!result.startsWith(resolve(root)+'/'))throw new Error('Path escapes project');return result;}
export class ProjectSymlink extends Error {
 constructor(readonly path:string){super(`Symbolic links are not accessible at project path ${JSON.stringify(path.slice(0,240))}`);}
}
export async function safePath(root:string,path:string){const result=lexicalPath(root,path);let p=resolve(root);for(const part of relative(root,result).split('/')){p=join(p,part);try{if((await lstat(p)).isSymbolicLink())throw new ProjectSymlink(relative(root,p));}catch(e:any){if(e.code==='ENOENT')break;throw e;}}return result;}
export const isWorkspaceChange=(error:unknown)=>['ENOENT','EISDIR','ENOTDIR','ESTALE'].includes((error as NodeJS.ErrnoException)?.code??'');
/** Discard the whole partial inventory or hash before retrying concurrent edits. */
export async function retryWorkspaceRead<T>(read:()=>Promise<T>){try{return await read();}catch(error){if(!isWorkspaceChange(error))throw error;return read();}}
// The Studio startup probe only needs a root filename. Match the directory
// entry exactly, including on case-insensitive hosts, and ignore symlinks.
export async function rootParameterFile(root:string){
 const entries=await readdir(root,{withFileTypes:true});
 return entries.some(e=>e.name==='params.json'&&e.isFile())?'params.json':undefined;
}
export async function files(root:string,prefix=''):Promise<FileEntry[]>{return retryWorkspaceRead(async()=>{
 const output:FileEntry[]=[];
 async function walk(dir:string,rel:string){
  for(const entry of await readdir(dir,{withFileTypes:true})){
   if(excluded.has(entry.name)||entry.name.startsWith('.nextflow.log')||entry.isSymbolicLink())continue;
   const path=rel?`${rel}/${entry.name}`:entry.name,absolute=join(dir,entry.name);
   if(entry.isDirectory()&&path.split('/').length<15)await walk(absolute,path);
   else if(entry.isFile()){
    const info=await lstat(absolute);
    if(!info.isFile())throw Object.assign(Error('Project file changed during inventory: '+path),{code:'ESTALE'});
    output.push({path,size:info.size});
   }
   if(output.length>10000)throw new Error('Project exceeds 10,000 visible files');
  }
 }
 await walk(root,prefix);return output.sort((a,b)=>a.path.localeCompare(b.path));
 });}
export async function openProjectFile(root:string,path:string){
 const handle=await open(await safePath(root,path),constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK).catch(error=>{
  if(error.code==='ELOOP')throw new ProjectSymlink(path);
  throw error;
 });
 try{
  const info=await handle.stat();
  if(!info.isFile())throw Object.assign(Error('Expected a regular project file: '+path),{code:info.isDirectory()?'EISDIR':'EINVAL'});
  return{handle,info};
 }catch(error){await handle.close();throw error;}
}
export async function readText(root:string,path:string,limit=2_000_000){
 const {handle,info}=await openProjectFile(root,path);
 try{if(info.size>limit)throw Object.assign(Error('File exceeds editor size limit'),{code:'EFBIG'});return await handle.readFile('utf8');}finally{await handle.close();}
}
export async function saveText(root:string,path:string,text:string){if(Buffer.byteLength(text)>2_000_000)throw new Error('File exceeds editor size limit');const p=await safePath(root,path);await mkdir(dirname(p),{recursive:true});await writeFile(p,text,'utf8');}
async function hashFiles(root:string,sourceOnly:boolean,outputDirectory?:string,replacement?:{path:string;bytes:Buffer}){return retryWorkspaceRead(async()=>{
 const hash=createHash('sha256');
 let found=false;
 for(const {path,size} of await files(root)){
  if(outputDirectory&&path.startsWith(outputDirectory+'/'))continue;
  if(sourceOnly&&(size>=2_000_000||!(/\.(nf|config|json|ya?ml|groovy|py|sh|bash|zsh|[rR]|pl|jl|[cm]?js|ts|awk)$/.test(path)||/^(bin|scripts|templates)\//.test(path))))continue;
  const {handle,info}=await openProjectFile(root,path);
  try{
   if(info.size!==size)throw Object.assign(Error('Project file changed during hashing: '+path),{code:'ESTALE'});
   const bytes=replacement?.path===path?replacement.bytes:undefined;
   hash.update(sourceOnly?path+'\0':path+'\0'+(bytes?.length??size)+'\0');
   if(bytes){hash.update(bytes);found=true;}
   else if(sourceOnly)hash.update(await handle.readFile());
   else for await(const chunk of handle.createReadStream({autoClose:false}))hash.update(chunk);
   const after=await lstat(join(root,path));
   if(after.ino!==info.ino||after.dev!==info.dev||after.size!==info.size||after.mtimeMs!==info.mtimeMs||after.ctimeMs!==info.ctimeMs)throw Object.assign(Error('Project file changed during hashing: '+path),{code:'ESTALE'});
  }finally{await handle.close();}
 }
 if(replacement&&!found)throw Error('The edited file is no longer part of the project inventory.');
 return hash.digest('hex');
 });}
export function sourceHash(root:string,outputDirectory?:string){return hashFiles(root,true,outputDirectory);}
export function projectHash(root:string){return hashFiles(root,false);}
export function projectHashWithFile(root:string,path:string,content:string){return hashFiles(root,false,undefined,{path,bytes:Buffer.from(content)});}
export async function assertRoot(root:string){if(await realpath(root)!==resolve(root))throw new Error('Workspace root may not be a symlink');}
