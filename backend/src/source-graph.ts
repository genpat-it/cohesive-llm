import {spawn,type ChildProcessWithoutNullStreams} from 'node:child_process';
import {access,readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {createHash} from 'node:crypto';
import {ROOT} from './config.ts';

export interface GraphNode {id:string;label:string;type:string;file_type:string;source_file:string;source_location?:string;source_sha256?:string;start_byte?:number;end_byte?:number;summary?:string;contract?:string;expression?:string;port_name?:string;[key:string]:any}
export interface GraphEdge {source:string;target:string;relation:string;confidence:string;source_file:string;[key:string]:any}
export interface GraphExtraction {nodes:GraphNode[];edges:GraphEdge[];files:Array<{path:string;sha256:string}>;issues:any[];protocol?:string}
export interface GraphResult {status:string;detail?:string;stats?:any;context?:string;extraction?:GraphExtraction;knowledgeFacts?:any[];[key:string]:any}
export const graphPaths=()=>({python:process.env.GRAPH_PYTHON??resolve(ROOT,'.tools/tree-sitter-python/bin/python'),checkout:process.env.GRAPHIFY_CHECKOUT??resolve(ROOT,'.tools/graphify/checkout'),dependencies:process.env.GRAPH_DEPENDENCIES??resolve(ROOT,'.tools/graphify/python')});
const sha=(data:Buffer)=>createHash('sha256').update(data).digest('hex');

/** A project-local persistent parser/Graphify worker. Model arguments cannot set its root or overlay. */
export class SourceGraph {
 private child?:ChildProcessWithoutNullStreams;
 private serial=0;private buffer='';private stderr='';
 private pending=new Map<number,{resolve:(r:GraphResult)=>void;reject:(e:Error)=>void;timer:ReturnType<typeof setTimeout>}>();
 private pythonVerified=false;private graphVerified=false;
 constructor(private root:string){}
 async query(args:Record<string,any>,signal?:AbortSignal):Promise<GraphResult>{
  if(signal?.aborted)throw new Error('Cancelled');
  try{
   if(!this.pythonVerified){await access(graphPaths().python);this.pythonVerified=true;}
   if(args.structureOnly!==true&&!this.graphVerified){
    const paths=graphPaths(),pin=JSON.parse(await readFile(resolve(ROOT,'environments/nextflow-graph.json'),'utf8'));
    await access(paths.dependencies);
    for(const [file,expected] of [['graphify/build.py',pin.graphify.buildSha256],['graphify/serve.py',pin.graphify.querySha256]])if(sha(await readFile(resolve(paths.checkout,file)))!==expected)throw new Error('Pinned Graphify code differs: '+file);
    this.graphVerified=true;
   }
   this.start();const id=++this.serial;
   const abort=()=>this.close();signal?.addEventListener('abort',abort,{once:true});
   try{return await new Promise<GraphResult>((accept,reject)=>{
    const timer=setTimeout(()=>{this.pending.delete(id);reject(new Error('Graph query exceeded its execution timeout'));this.close();},20000);
    this.pending.set(id,{resolve:accept,reject,timer});
    this.child!.stdin.write(JSON.stringify({...args,entry:args.entry??args.file??'main.nf',id,project:this.root})+'\n');
   });}finally{signal?.removeEventListener('abort',abort);}
  }catch(e:any){if(signal?.aborted)throw new Error('Cancelled');return{status:'BLOCKED',detail:e.message};}
 }
 private start(){
  if(this.child)return;const paths=graphPaths();
  const worker=spawn(paths.python,[resolve(ROOT,'scripts/nextflow_graph.py')],{cwd:this.root,env:{...process.env,PYTHONHASHSEED:'0',PYTHONDONTWRITEBYTECODE:'1',PYTHONPATH:[paths.checkout,paths.dependencies].join(':')},stdio:'pipe'});
  this.child=worker;this.buffer='';this.stderr='';
  worker.stderr.on('data',b=>{this.stderr=(this.stderr+b).slice(-4000);});
  worker.stdout.on('data',b=>{
   if(this.child!==worker)return;this.buffer+=b;
   if(this.buffer.length>12_000_000){this.close();return;}
   while(this.buffer.includes('\n')){
    const end=this.buffer.indexOf('\n'),line=this.buffer.slice(0,end);this.buffer=this.buffer.slice(end+1);
    try{const r=JSON.parse(line),p=this.pending.get(r.id);if(!p)continue;this.pending.delete(r.id);clearTimeout(p.timer);r.error?p.reject(new Error(r.error)):p.resolve(r.result);}catch{this.close();return;}
   }
  });
  const failed=(error:Error)=>{if(this.child!==worker)return;this.child=undefined;for(const p of this.pending.values()){clearTimeout(p.timer);p.reject(error);}this.pending.clear();};
  worker.on('error',failed);worker.on('exit',()=>failed(new Error(this.stderr||'Graph worker exited')));
 }
 close(){const worker=this.child;this.child=undefined;worker?.kill('SIGTERM');for(const p of this.pending.values()){clearTimeout(p.timer);p.reject(new Error('Graph worker closed'));}this.pending.clear();}
}
