import {NextflowDiagramSession} from './lsp.ts';
import {SourceGraph,type GraphExtraction} from './source-graph.ts';
import {sourceHash} from './files.ts';
import {safePath} from './files.ts';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import type {Diagram} from '../../shared/types.ts';
import {linkRunDiagram} from './run-diagram.ts';

export const liveDiagramDebounceMs=2000;
const escape=(text:string)=>text.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/[\r\n]/g,' ');

/** Draw only actual extracted nodes and explicit, non-inferred source edges.
 * This is a partial source view, never an inferred executable workflow. */
export function structuralDraft(extraction:GraphExtraction|undefined,hash:string,error:string):Diagram{
 const nodes=(extraction?.nodes??[]).filter(node=>node.type.endsWith('_definition')||['call','binding','take','emit'].includes(node.type)).slice(0,80),ids=new Map(nodes.map((node,index)=>[node.id,'draft_'+index])),links:Diagram['links']={};
 const lines=['flowchart LR'];
 for(const node of nodes){const id=ids.get(node.id)!;lines.push(`${id}["${escape(node.label.slice(0,100))}"]`);const line=Number(node.source_location?.match(/L(\d+)/)?.[1]);if(line>0&&node.source_file&&!node.source_file.startsWith('..'))links[id]={path:node.source_file,line};}
 const relations=new Set(['contains_call','calls','syntactic_receiver','source_dependency','occurs_in_value_expression','reads_port','exports_binding','defines_binding','takes','emits']);
 for(const edge of extraction?.edges??[])if(ids.has(edge.source)&&ids.has(edge.target)&&relations.has(edge.relation)&&edge.confidence==='EXTRACTED')lines.push(`${ids.get(edge.source)} -->|${edge.relation.replaceAll('_',' ')}| ${ids.get(edge.target)}`);
 return{sourceHash:hash,revisionHash:hash,origin:'structural-draft',partial:true,stale:false,mermaid:nodes.length?lines.join('\n'):'',links,error:`${error} Partial source structure only; unresolved relationships are omitted and execution has not been validated.`};
}

interface DiagramSession {diagram:(path?:string)=>Promise<Diagram>;close:()=>void}
interface GraphSession {query:(args:Record<string,any>)=>Promise<{extraction?:GraphExtraction;detail?:string}>;close:()=>void}
interface Request {projectId:string;sessionId:string;path?:string;jobId?:string}
interface State {request:Request;generation:number;timer?:ReturnType<typeof setTimeout>;idle?:ReturnType<typeof setTimeout>;running:boolean;pending:boolean;session?:DiagramSession;graph?:GraphSession;jobs:Map<string,string>}

/** Independent read-only analysis, coalesced per project. Inference jobs never
 * wait for it. The application explicitly owns session lifetime. */
export class LiveDiagrams {
 private states=new Map<string,State>();private closed=false;
 constructor(private options:{workspace:(projectId:string)=>string;state?:(projectId:string)=>string;previous:(projectId:string)=>Diagram|null;runDiagram?:(projectId:string,path:string,sourceHash:string,sessionId:string)=>Promise<Diagram|undefined>;publish:(projectId:string,diagram:Diagram)=>void;started?:(jobs:Map<string,string>)=>void;finished?:(jobs:Map<string,string>)=>void;cancelled?:(jobs:Map<string,string>)=>void;session?:(cwd:string)=>DiagramSession;graph?:(cwd:string)=>GraphSession;debounceMs?:number;idleMs?:number}){}
 request(request:Request){
  if(this.closed)return;
  let state=this.states.get(request.projectId);if(!state){state={request,generation:0,running:false,pending:false,jobs:new Map()};this.states.set(request.projectId,state);}
  state.request={...request,path:request.path??'main.nf'};state.generation++;state.pending=true;
  if(request.jobId)state.jobs.set(request.jobId,request.sessionId);clearTimeout(state.timer);clearTimeout(state.idle);
  state.timer=setTimeout(()=>{state!.timer=undefined;void this.run(state!);},this.options.debounceMs??liveDiagramDebounceMs);state.timer.unref();
 }
 private async run(state:State){
  if(this.closed||state.running||!state.pending)return;
  state.running=true;state.pending=false;const generation=state.generation,request=state.request,cwd=this.options.workspace(request.projectId);this.options.started?.(new Map(state.jobs));
  try{
   const hash=await sourceHash(cwd);if(this.closed)return;state.session??=this.options.session?.(cwd)??new NextflowDiagramSession(cwd,{state:this.options.state?.(request.projectId)});
   let result=await state.session.diagram(request.path);
   if(this.closed)return;
   if(!result.mermaid||result.stale){
    const previous=this.options.previous(request.projectId),diagnostics=result.diagnostics,path=request.path??'main.nf';
    const run=await this.options.runDiagram?.(request.projectId,path,hash,request.sessionId);
    if(this.closed)return;
    if(!run&&previous?.mermaid&&previous.origin!=='structural-draft'&&(previous.viewPath??'main.nf')===path)result={...previous,stale:true,revisionHash:hash,error:result.error,diagnostics};
    else{
     state.graph??=this.options.graph?.(cwd)??new SourceGraph(cwd);
     const extracted=await state.graph.query({entry:request.path??'main.nf',structureOnly:true,export:true});
     for(const file of extracted.extraction?.files??[])if(createHash('sha256').update(await readFile(await safePath(cwd,file.path))).digest('hex')!==file.sha256){state.pending=true;return;}
     result=run?{...linkRunDiagram(run,extracted.extraction),error:result.error,diagnostics}:
      {...structuralDraft(extracted.extraction,hash,result.error??extracted.detail??'Official diagram is unavailable.'),diagnostics};
    }
   }
   const current=await sourceHash(cwd);
   if(this.closed)return;
   // A result can describe only the snapshot requested. New source or a newer
   // request supersedes it even when the old analysis finished successfully.
   if(generation!==state.generation||hash!==current||(result.revisionHash??result.sourceHash)!==hash){state.pending=true;return;}
   this.options.publish(request.projectId,{...result,revisionHash:hash,viewPath:request.path??'main.nf'});this.options.finished?.(new Map(state.jobs));state.jobs.clear();
  }catch(error:any){
   if(!this.closed){const hash=await sourceHash(cwd).catch(()=>''),previous=this.options.previous(request.projectId);if(generation===state.generation){this.options.publish(request.projectId,{...(previous??{sourceHash:hash,mermaid:'',links:{}}),revisionHash:hash,stale:true,error:error.message});this.options.finished?.(new Map(state.jobs));state.jobs.clear();}}
  }finally{
   state.running=false;if(this.closed){state.session?.close();state.graph?.close();return;}
   if(state.pending){if(!state.timer){state.timer=setTimeout(()=>{state.timer=undefined;void this.run(state);},this.options.debounceMs??liveDiagramDebounceMs);state.timer.unref();}}
   else{state.idle=setTimeout(()=>{if(!state.running&&!state.pending){state.session?.close();state.graph?.close();this.states.delete(request.projectId);}},this.options.idleMs??300000);state.idle.unref();}
  }
 }
 cancelSession(sessionId:string){for(const state of this.states.values()){const jobs=new Map([...state.jobs].filter(([,owner])=>owner===sessionId));for(const id of jobs.keys())state.jobs.delete(id);this.options.cancelled?.(jobs);}}
 close(){this.closed=true;for(const state of this.states.values()){clearTimeout(state.timer);clearTimeout(state.idle);state.session?.close();state.graph?.close();this.options.cancelled?.(new Map(state.jobs));}this.states.clear();}
}
