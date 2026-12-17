import {createHash} from 'node:crypto';
import {readText,safePath} from './files.ts';
import {SourceGraph,type GraphNode} from './source-graph.ts';
import type {DiscussionFrame} from './discussion-grounding.ts';

const digest=(text:string)=>createHash('sha256').update(text).digest('hex');
type Pin={path:string;sha256:string};
type Evidence={status:string;path:string;owner:string;scope:string;links:string[];omitted:number};
type Snapshot={pins:Pin[];packet:Evidence;fingerprint:string};
const allowed=(path:string)=>path.length<=320&&path.includes('/')&&path.endsWith('.nf')&&
 path.split('/').every(part=>part&&!part.startsWith('.')&&!part.includes('\\'));
const limit=1500;
const clip=(text:string,n=128)=>text.length>n?text.slice(0,n-1)+'…':text;

/** Read-only, turn-local public graph. Never build a project graph, scan unrelated
 * libraries, infer absence, or treat a callee's ports as its caller's exports. */
export class DiscussionGraph {
 private cache?:Snapshot;
 private client?:SourceGraph;
 private inspected?:Pin;
 private hit?:{path:string;symbol:string;line:number;text:string};
 constructor(private root:string,private question:string,private signal?:AbortSignal){}
 close(){this.client?.close();this.client=undefined;}

 // Only successful inspect_sources responses with a retained reference interface
 // qualify. A catalog search hit or text inside a source is not an owner.
 remember(response:string){
  try{
   const r=JSON.parse(response),pin=r.retainedInterface;
   if(r.sourceRoot!=='references')return;
   if(Array.isArray(r.matches)){
    this.hit=undefined;
    if(!r.partial&&!r.page?.offset&&!r.page?.nextOffset){
     const declarations=r.matches.filter((m:any)=>typeof m.path==='string'&&allowed(m.path)&&
      Number.isInteger(m.line)&&/^\s*(?:process|workflow)\s+\w+\s*\{/.test(m.text));
     if(declarations.length===1){
      const m=declarations[0];
      this.hit={path:m.path,line:m.line,text:m.text.trim(),symbol:m.text.trim().split(/\s+/)[1].split('{')[0]};
     }
    }
   }
   if(pin&&typeof pin.path==='string'&&pin.path===r.path&&allowed(pin.path)&&/^[a-f0-9]{64}$/.test(pin.sha256))
    this.inspected={path:pin.path,sha256:pin.sha256};
  }catch{/* Partial tool pages cannot establish ownership. */}
 }

 async packet(frame:DiscussionFrame){
  const started=Date.now();
  const hit=!this.inspected&&!frame.boundComponent?this.hit:undefined;
  const path=this.inspected?.path??frame.boundComponent?.path??hit?.path;
  const mode=this.inspected?'inspected':hit?'hit':'bound';
  const skip=(status:string)=>({audit:{status,mode,path,elapsedMs:Date.now()-started},packet:undefined});
  if(!path||!allowed(path))return skip('NO_BOUND_SOURCE');
  try{
   const fact=frame.sourceFacts.find(item=>item.path===path);
   const pin=this.inspected?.sha256??fact?.sha256;
   const source=await readText(this.root,path,160000);
   if(hit&&source.split(/\r?\n/)[hit.line-1]?.trim()!==hit.text)return skip('STALE');
   const sha=digest(source);
   if(pin&&pin!==sha||fact&&fact.sha256!==sha)return skip('STALE');
   const reused=this.cache?.packet.path===path;
   const snapshot=reused?this.cache:await this.extract(path,sha,frame.boundComponent?.path===path?frame.boundComponent.name:undefined);
   if(!snapshot||hit&&snapshot.packet.owner!==hit.symbol)return skip('NO_VERIFIED_LINKS');
   // Public sources are pinned by the evaluator. Also reject stale imports
   // locally, including when a second request follows a tool result.
   for(const file of snapshot.pins){
    if(file.sha256!==(file.path===path?sha:digest(await readText(this.root,file.path,2_000_000)))){
     this.cache=undefined;return skip('STALE');
    }
   }
   this.cache=snapshot;
   const packet={...snapshot.packet,scope:(mode==='inspected'?'Inspected file only. ':hit?'Search hit only. ':'')+snapshot.packet.scope};
   const text=JSON.stringify(packet);
   return {packet,audit:{status:packet.status,mode,path,owner:packet.owner,sourceSha256:sha,fingerprint:snapshot.fingerprint,
    sha256:digest(text),links:packet.links.length,characters:text.length,reused,elapsedMs:Date.now()-started}};
  }catch{
   if(this.signal?.aborted)throw Error('Cancelled');
   return skip('UNAVAILABLE');
  }finally{this.close();}
 }

 private async extract(path:string,sha:string,name?:string):Promise<Snapshot|undefined>{
  const library=path.split('/')[0],entry=path.slice(library.length+1);
  const graph=this.client=new SourceGraph(await safePath(this.root,library));
  const args={entry,file:entry,retrievalGoal:'dataflow',depth:3,budget:550,export:true};
  // Index once to resolve the actual public declaration. An unnamed wrapper
  // used to run a file isn't the named workflow that the scientist asked about.
  const structure=await graph.query({...args,structureOnly:true,editor:true,parser:'v1'},this.signal);
  const tree=structure.extraction;
  if(!tree)return;
  const defs=tree.nodes.filter(n=>n.source_file===entry&&n.source_sha256===sha);
  const workflows=defs.filter(n=>n.type==='workflow_definition'&&!n.label.startsWith('<'));
  const owners=workflows.length?workflows:defs.filter(n=>n.type==='process_definition');
  const choices=owners.length===1?owners:owners.filter(n=>n.label===name);
  if(choices.length!==1)return;
  const owner=choices[0];
  const query=await graph.query({...args,symbol:owner.label},this.signal);
  const g=query.extraction;
  if(!g||!query.relationships||query.declarations?.[0]?.id!==owner.id||!['INDEXED','PARTIAL'].includes(query.status))return;
  const issues=new Set([...g.issues,...tree.issues].filter(i=>i.kind==='partial_parse').map(i=>i.file));
  if(issues.has(entry))return;
  const hashes=new Map(g.files.map(f=>[f.path,f.sha256]));
  if(hashes.get(entry)!==sha||g.files.length!==tree.files.length||tree.files.some(f=>hashes.get(f.path)!==f.sha256))return;
  const pins=g.files.map(f=>({...f,path:library+'/'+f.path}));
  if(pins.some(f=>!allowed(f.path)))return;
  const nodes=new Map(g.nodes.map(n=>[n.id,n]));
  const key=(e:{source:string;target:string;relation:string})=>[e.source,e.relation,e.target].join(':');
  const reached=new Set(query.relationships.map(key));
  const edges=g.edges.filter(e=>reached.has(key(e))&&e.confidence==='EXTRACTED'&&!issues.has(e.source_file));
  const links:{text:string;rank:number}[]=[];
  const words=new Set(this.question.toLowerCase().split(/[^a-z0-9]+/).filter(w=>w.length>=4));
  const add=(text:string,base:number)=>{
   const rank=base+Number(text.toLowerCase().split(/[^a-z0-9]+/).some(w=>words.has(w)))*3;
   links.push({text,rank});
  };
  const at=(n:GraphNode)=>n.source_location?.split('-')[0]??'';
  const guards=(n:GraphNode)=>tree.nodes.filter(c=>c.type==='editor_condition'&&c.editor_owner===n.id&&c.source_sha256===n.source_sha256);
  const guardText=(n:GraphNode)=>clip(String(n.summary??'').trim().split('{')[0].trim().replace(/\s+/g,' '),96);
  for(const guard of guards(owner))if(guardText(guard))add(at(guard)+' condition: '+guardText(guard),5);
  for(const e of edges.filter(e=>e.source===owner.id)){
   const n=nodes.get(e.target);
   if(!n||n.source_file!==entry)continue;
   if(e.relation==='takes'||e.relation==='emits'){
    const literal=(n.contract??n.port_name??n.label).trim().replace(/\s+/g,' ');
    const binding=edges.find(link=>link.target===n.id&&link.relation==='exports_binding');
    const from=binding&&edges.filter(link=>link.target===binding.source&&link.relation==='reads_port')
     .map(link=>nodes.get(link.source)).filter((p):p is GraphNode=>!!p&&!issues.has(p.source_file));
    const via=from?.length?' reads '+clip(from.map(p=>p.label).join(', '),100):'';
    add(at(n)+' '+e.relation+' '+clip(literal)+via,via?9:4);
   }
   if(e.relation!=='contains_call')continue;
   const targets=edges.filter(link=>link.source===n.id&&link.relation==='calls');
   const child=targets.length===1?nodes.get(targets[0].target):undefined;
   if(!child||issues.has(child.source_file)||child.source_sha256!==hashes.get(child.source_file))continue;
   const location=child.source_file===entry?at(child):library+'/'+child.source_file+' '+at(child);
   const call=clip(n.expression??n.summary??n.label,110);
   const conditions=guards(child).filter(c=>guardText(c)).slice(0,2).map(c=>at(c)+' '+guardText(c));
   add(at(n)+' '+call+' → '+child.label+' ('+location+')'+(conditions.length?' contains '+conditions.join(', '):''),conditions.length?7:5);
  }
  const packet:Evidence={status:query.status,path,owner:owner.label,
   scope:'Selected static source links. Callee conditions can limit work. Internal ports are not caller exports unless explicitly linked. No runtime or absence inference.',
   links:[],omitted:links.length};
  for(const link of links.sort((a,b)=>b.rank-a.rank)){
   packet.links.push(link.text);
   if(JSON.stringify(packet).length>limit-30)packet.links.pop();else packet.omitted--;
  }
  if(packet.links.length)return {packet,pins,fingerprint:query.stats.fingerprint};
 }
}
