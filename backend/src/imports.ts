import { mkdir,writeFile,readFile,rm } from 'node:fs/promises';
import { dirname } from 'node:path';
import yauzl from 'yauzl';
import { zipSync } from 'fflate';
import { safePath,files } from './files.ts';
import { command } from './process.ts';
export async function importZip(root:string,buffer:Buffer){
 await new Promise<void>((resolve,reject)=>{yauzl.fromBuffer(buffer,{lazyEntries:true,validateEntrySizes:true},(error,zip)=>{if(error||!zip)return reject(error);let bytes=0,count=0;const fail=(e:Error)=>{zip.close();reject(e);};zip.on('error',fail);zip.on('entry',async entry=>{try{
   if(++count>10000||bytes+entry.uncompressedSize>50_000_000)throw new Error('Archive exceeds import limits');bytes+=entry.uncompressedSize;
   const unixMode=entry.externalFileAttributes>>>16;if((unixMode&0xf000)===0xa000)throw new Error('Archive symbolic links are not accepted');
   const path=await safePath(root,entry.fileName.replace(/\/$/,''));if(entry.fileName.endsWith('/')){await mkdir(path,{recursive:true});zip.readEntry();return;}
   await mkdir(dirname(path),{recursive:true});zip.openReadStream(entry,(e,stream)=>{if(e||!stream)return fail(e??new Error('Cannot read archive'));const chunks:Buffer[]=[];let length=0;stream.on('data',b=>{length+=b.length;if(length>entry.uncompressedSize||length>20_000_000){stream.destroy(new Error('Archive entry exceeds declared size'));}else chunks.push(b);});stream.on('error',fail);stream.on('end',()=>{writeFile(path,Buffer.concat(chunks)).then(()=>zip.readEntry(),fail);});});
  }catch(e:any){fail(e);}});zip.on('end',resolve);zip.readEntry();});});
}
export async function importGit(root:string,url:string){
 const u=new URL(url);const hosts=(process.env.GIT_IMPORT_HOSTS??'github.com,gitlab.com,bitbucket.org').split(',');
 if(u.protocol!=='https:'||u.username||u.password||u.port||u.search||u.hash||!hosts.includes(u.hostname))throw new Error('Use a public HTTPS repository on an approved Git host');
 const result=await command('git',['-c','core.hooksPath=/dev/null','clone','--depth','1','--no-recurse-submodules','--',u.href,root],{cwd:dirname(root),timeout:120000,env:{PATH:process.env.PATH,HOME:process.env.TMPDIR??'/tmp',GIT_TERMINAL_PROMPT:'0',GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null'}});
 if(result.code!==0)throw new Error('Git import failed: '+result.stderr.slice(-1000));await rm(root+'/.git',{recursive:true,force:true});
}
export async function exportZip(root:string){const entries:Record<string,Uint8Array>={};let size=0;for(const f of await files(root)){size+=f.size;if(size>50_000_000)throw new Error('Export exceeds 50 MB; download larger data through your storage system');entries[f.path]=await readFile(await safePath(root,f.path));}return Buffer.from(zipSync(entries,{level:6}));}
