import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {files,safePath,sourceHash} from './files.ts';

/** Only called by website jobs. Evaluation does no polling or diagram work. */
export class LiveSource {
 private known=new Map<string,string>();
 constructor(private cwd:string,private emit:(kind:string,data:any)=>void){}
 private async inventory(){
  const current=new Map<string,string>();
  for(const file of await files(this.cwd)){
   if(/^(?:inputs|fixtures|check-inputs|check-output|results)\//.test(file.path)||!/(?:\.(?:nf|config|groovy|py|sh|bash|[rR]|pl|js|ts)|^params\.json)$/.test(file.path)||file.size>2_000_000)continue;
   try{current.set(file.path,createHash('sha256').update(await readFile(await safePath(this.cwd,file.path))).digest('hex'));}catch(e:any){if(e.code!=='ENOENT')throw e;}
  }
  return current;
 }
 async initialize(){this.known=await this.inventory();}
 async refresh(){
  const current=await this.inventory(),paths=[...new Set([...current.keys(),...this.known.keys()])].filter(path=>current.get(path)!==this.known.get(path)).sort();
  this.known=current;if(paths.length)this.emit('files_changed',{sourceHash:await sourceHash(this.cwd),paths});
 }
}
