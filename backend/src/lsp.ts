import {spawn,type ChildProcessWithoutNullStreams} from 'node:child_process';
import {access,readFile,appendFile,realpath} from 'node:fs/promises';
import {pathToFileURL,fileURLToPath} from 'node:url';
import {relative,basename,dirname} from 'node:path';
import {config,ROOT} from './config.ts';
import {files,safePath,sourceHash} from './files.ts';
import {localSandbox} from './local-sandbox.ts';
import type {Diagram,DiagramDiagnostic} from '../../shared/types.ts';

/** A project-owned official LSP session. No execution or model calls. */
export class NextflowDiagramSession {
 private child?:ChildProcessWithoutNullStreams;private ready?:Promise<void>;private closed=false;private generation=0;
 private pending=new Map<number,{resolve:(value:any)=>void;reject:(error:Error)=>void}>();
 private sequence=0;private buffer=Buffer.alloc(0);private log='';private documents=new Map<string,{text:string;version:number}>();private diagnostics=new Map<string,any[]>();private queue:Promise<unknown>=Promise.resolve();
 constructor(private cwd:string,private options:{command?:{exe:string;args:string[]};timeoutMs?:number;state?:string}={}){}
 private send(value:unknown){const bytes=Buffer.from(JSON.stringify(value));this.child!.stdin.write(`Content-Length: ${bytes.length}\r\n\r\n`);this.child!.stdin.write(bytes);}
 private notify(method:string,params:unknown){this.send({jsonrpc:'2.0',method,params});}
 private rpc(method:string,params:unknown){if(!this.child)return Promise.reject(new Error('Language server is not running'));return new Promise<any>((accept,reject)=>{const id=++this.sequence;this.pending.set(id,{resolve:accept,reject});this.send({jsonrpc:'2.0',id,method,params});});}
 private fail(error:Error){for(const pending of this.pending.values())pending.reject(error);this.pending.clear();}
 private stop(error=new Error('Language server closed')){this.generation++;const child=this.child;this.child=undefined;this.ready=undefined;this.documents.clear();this.diagnostics.clear();this.buffer=Buffer.alloc(0);this.fail(error);child?.kill('SIGTERM');if(child)setTimeout(()=>child.kill('SIGKILL'),500).unref();}
 private async initialize(){
  if(this.closed)throw Error('Language server session is closed');if(this.ready)return this.ready;
  const generation=this.generation;this.ready=(async()=>{
   if(!this.options.command)await access(config.lspJar);
   let command=this.options.command??{exe:process.env.JAVA_BIN??'java',args:['-jar',config.lspJar]},env={...process.env};
   if(this.options.state&&process.platform==='darwin'){
    const publicRoot=await realpath(config.publicSources).catch(()=>config.publicSources),root=await realpath(ROOT),origin=basename(publicRoot)==='public'&&basename(dirname(publicRoot))==='data'?dirname(dirname(publicRoot)):undefined;
    const sandbox=await localSandbox(this.cwd,this.options.state,config.publicSources,process.env.IZS_READONLY_ORIGIN??(origin!==root?origin:undefined));
    await appendFile(sandbox.path,`\n(deny file-write* (require-not (subpath ${JSON.stringify(await realpath(this.options.state))})))\n(deny network-outbound)\n`);
    env={...env,HOME:this.options.state,TMPDIR:sandbox.scratch};
    const args=this.options.command?command.args:['-Duser.home='+this.options.state,'-Djava.io.tmpdir='+sandbox.scratch,...command.args];
    command={exe:'/usr/bin/sandbox-exec',args:['-f',sandbox.path,command.exe,...args]};
   }
   if(this.closed||generation!==this.generation)throw Error('Language server initialization was cancelled');
   const child=spawn(command.exe,command.args,{cwd:this.cwd,stdio:'pipe',env});this.child=child;this.log='';
   child.stdout.on('data',chunk=>{
    if(this.child!==child)return;this.buffer=Buffer.concat([this.buffer,chunk]);
    if(this.buffer.length>8_000_000){this.stop(new Error('Language server response exceeded the capture limit'));return;}
    try{for(;;){
     const end=this.buffer.indexOf('\r\n\r\n');if(end<0)break;const match=/Content-Length:\s*(\d+)/i.exec(this.buffer.subarray(0,end).toString());if(!match)throw Error('Invalid language server response header');
     const length=Number(match[1]);if(length>8_000_000)throw Error('Language server response exceeded the capture limit');if(this.buffer.length<end+4+length)break;
     const message=JSON.parse(this.buffer.subarray(end+4,end+4+length).toString());this.buffer=this.buffer.subarray(end+4+length);
     if(message.method==='textDocument/publishDiagnostics'){const params=message.params;if(params?.uri&&(!params.version||params.version===this.documents.get(params.uri)?.version))this.diagnostics.set(params.uri,params.diagnostics??[]);continue;}
     if(message.method&&message.id!==undefined){this.send({jsonrpc:'2.0',id:message.id,result:message.method==='workspace/configuration'?[]:null});continue;}
     const pending=this.pending.get(message.id);if(pending){this.pending.delete(message.id);message.error?pending.reject(new Error(JSON.stringify(message.error))):pending.resolve(message.result);}
    }}catch(error:any){this.stop(error);}
   });
   child.stderr.on('data',bytes=>{this.log=(this.log+bytes.toString()).slice(-3000);});
   child.stdin.on('error',error=>{if(this.child===child)this.stop(error);});child.on('error',error=>{if(this.child===child)this.stop(error);});child.on('exit',()=>{if(this.child===child)this.stop(new Error(this.log||'Language server exited'));});
   const rootUri=pathToFileURL(this.cwd+'/').href;await this.rpc('initialize',{processId:process.pid,rootUri,capabilities:{workspace:{configuration:false},textDocument:{codeLens:{dynamicRegistration:false}}},workspaceFolders:[{uri:rootUri,name:'workflow'}]});this.notify('initialized',{});
  })();
  try{await this.ready;}catch(error){this.stop(error as Error);throw error;}
 }
 diagram(path='main.nf'):Promise<Diagram>{const result=this.queue.then(()=>this.analyze(path));this.queue=result.then(()=>undefined,()=>undefined);return result;}
 private async analyze(path:string):Promise<Diagram>{
  const hash=await sourceHash(this.cwd),timer=setTimeout(()=>this.stop(new Error('Language server timed out')),this.options.timeoutMs??25000);
  const snapshot=new Map<string,string>();let uri:string|undefined;
  const roots=new Set([this.cwd,await realpath(this.cwd).catch(()=>this.cwd)]);
  const localMessage=(message:string)=>{for(const root of roots)message=message.replaceAll(root+'/', '');return message;};
  const errors=():DiagramDiagnostic[]=>{
   const sources=[...new Set([...(uri?[uri]:[]),...snapshot.keys()])];
   return sources.flatMap(source=>(this.diagnostics.get(source)??[]).filter(item=>item.severity===1&&typeof item.message==='string').slice(0,3).map(item=>({
    path:relative(this.cwd,fileURLToPath(source)),...(Number.isSafeInteger(item.range?.start?.line)?{line:item.range.start.line+1}:{}),
    ...(Number.isSafeInteger(item.range?.start?.character)?{column:item.range.start.character+1}:{}),message:localMessage(item.message).slice(0,600),
   }))).slice(0,8);
  };
  try{
   await this.initialize();const candidates=(await files(this.cwd)).filter(file=>file.path.endsWith('.nf')&&file.size<1_000_000).slice(0,800);
   for(const file of candidates)snapshot.set(pathToFileURL(await safePath(this.cwd,file.path)).href,await readFile(await safePath(this.cwd,file.path),'utf8'));
   for(const [uri]of this.documents)if(!snapshot.has(uri)){this.notify('textDocument/didClose',{textDocument:{uri}});this.documents.delete(uri);this.diagnostics.delete(uri);}
   for(const [uri,text]of snapshot){const previous=this.documents.get(uri);if(previous?.text===text)continue;const version=(previous?.version??0)+1;this.diagnostics.delete(uri);this.documents.set(uri,{text,version});if(previous)this.notify('textDocument/didChange',{textDocument:{uri,version},contentChanges:[{text}]});else this.notify('textDocument/didOpen',{textDocument:{uri,languageId:'nextflow',version,text}});}
   uri=pathToFileURL(await safePath(this.cwd,path)).href;
   const lenses=await this.rpc('textDocument/codeLens',{textDocument:{uri}}),lens=(lenses??[]).filter((item:any)=>item.command?.command==='nextflow.previewDag').at(-1);
   if(!lens)throw Error('No analysable workflow found in this file. The saved source may still be incomplete.');
   const result=await this.rpc('workspace/executeCommand',{command:'nextflow.server.previewDag',arguments:lens.command.arguments});if(!result?.result)throw Error(result?.error??'Language server did not produce a diagram');
   const diagnostic=(this.diagnostics.get(uri)??[]).find(item=>item.severity===1);if(diagnostic)throw Error('Editor preview: '+String(diagnostic.message).slice(0,600));
   const links:Diagram['links']={},targets:Array<{node:string;path:string;uri:string;line?:number}>=[];let mermaid=String(result.result);
   mermaid=mermaid.replace(/^\s*click\s+(\S+)\s+href\s+"([^"]+)".*$/gm,(_all,node,url)=>{try{const u=new URL(url);if(u.protocol!=='file:')return '';const local=relative(this.cwd,fileURLToPath(u));if(local.startsWith('..'))return '';const line=Number(u.hash.match(/\d+/)?.[0]);u.hash='';targets.push({node,path:local,uri:u.href,...(line>0?{line}:{})});}catch{}return '';});
   const symbolsByUri=new Map<string,any[]>(),unresolved:string[]=[];
   for(const target of targets){
    if(target.line){links[target.node]={path:target.path,line:target.line};continue;}
    if(!symbolsByUri.has(target.uri)){const raw=await this.rpc('textDocument/documentSymbol',{textDocument:{uri:target.uri}}).catch(()=>[]);const flatten=(symbols:any[]):any[]=>symbols.flatMap(symbol=>[symbol,...flatten(symbol.children??[])]);symbolsByUri.set(target.uri,flatten(raw??[]));}
    const declaration=mermaid.split('\n').map(line=>line.trim()).find(line=>line.startsWith(target.node)&&/^[\s[({]/.test(line.slice(target.node.length))),name=declaration?.slice(target.node.length).replace(/^[\s[({"]+|[\s\])}"]+$/g,'');
    const definitions=symbolsByUri.get(target.uri)!.filter(symbol=>/^(process|workflow) /.test(symbol.name)),processes=definitions.filter(symbol=>symbol.name.startsWith('process '));
    const symbol=definitions.find(symbol=>symbol.name===`process ${name}`||symbol.name===`workflow ${name}`)??(processes.length===1?processes[0]:undefined),start=symbol?.selectionRange?.start??symbol?.range?.start;
    if(start)links[target.node]={path:target.path,line:start.line+1};else unresolved.push(name??target.node);
   }
   if(await sourceHash(this.cwd)!==hash)throw Error('Source changed during diagram analysis; waiting for the latest revision.');
   for(const [uri,text]of snapshot)if(await readFile(fileURLToPath(uri),'utf8')!==text)throw Error('Source changed during diagram analysis; waiting for the latest revision.');
   return{sourceHash:hash,revisionHash:hash,viewPath:path,origin:'language-server',mermaid,stale:false,links,...(unresolved.length?{error:`Source line locations are unavailable for: ${unresolved.join(', ')}.`}:{})};
  }catch(error:any){return{sourceHash:hash,revisionHash:hash,viewPath:path,origin:'language-server',mermaid:'',stale:true,error:error.code==='ENOENT'?'Nextflow language server is unavailable.':localMessage(error.message),diagnostics:errors(),links:{}};}finally{clearTimeout(timer);}
 }
 close(){this.closed=true;this.stop();}
}

/** Headless/legacy callers retain a one-shot lifecycle. */
export async function diagram(cwd:string,path='main.nf'):Promise<Diagram>{const session=new NextflowDiagramSession(cwd);try{return await session.diagram(path);}finally{session.close();}}
