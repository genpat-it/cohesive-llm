import type {Diagram,StudioJob,FileEntry} from '../../shared/types.ts';

/** Coalesce source notifications and reject late HTTP completions. */
export class LiveSourceState {
 private generation=0;private serial=0;private timer?:ReturnType<typeof setTimeout>;hash='';
 changed(hash:string,refresh:()=>void){this.hash=hash;this.generation++;clearTimeout(this.timer);this.timer=setTimeout(()=>{this.timer=undefined;refresh();},500);}
 begin(){return{generation:this.generation,serial:++this.serial};}
 accepts(ticket:{generation:number;serial:number}){return ticket.generation===this.generation&&ticket.serial===this.serial;}
 reset(){clearTimeout(this.timer);this.timer=undefined;this.generation++;this.serial++;this.hash='';}
}
export function currentDiagram(diagram:Diagram|null,hash:string){return !diagram||!hash||(diagram.revisionHash??diagram.sourceHash)===hash;}
export function preferredLiveFile(files:FileEntry[],current:string,manual:boolean){return !manual&&files.some(file=>file.path==='main.nf')?'main.nf':files.some(file=>file.path===current)?current:files.find(file=>file.path.endsWith('.nf'))?.path??files[0]?.path;}
// An undefined baseline means the editor has never loaded a file. An
// existing, empty file still needs the ordinary text conflict check.
export async function saveProjectSource(
 api:(path:string,body?:object,method?:string)=>Promise<any>,
 project:string,path:string,text:string,saved:string|undefined,current:()=>boolean,
){
 const url=`/projects/${project}/file`;
 const unchanged=saved===undefined
  ?path==='main.nf'&&(await api(url+'s')).files.length===0
  :(await api(url+'?path='+encodeURIComponent(path))).text===saved;
 if(!current())return false;
 if(!unchanged)throw new Error('The saved file has changed. Copy your edits before reloading the project.');
 await api(url,{path,text},'PUT');
 return current();
}
/** Modules can arrive before the first workflow draft. Respect an explicit choice. */
export function preferredWorkflowEntry(entries:string[],chosen?:string){
 if(chosen&&entries.includes(chosen))return chosen;
 return entries.includes('main.nf')?'main.nf':entries[0]??'';
}
export function activeJob(jobs:StudioJob[]){return jobs.find(job=>job.kind!=='diagram'&&['queued','running'].includes(job.status))??null;}
export function inProgressNotice(job:StudioJob|null,now=Date.now()){
 const started=Date.parse(job?.startedAt??job?.createdAt??'');
 return job?.controllerMode==='staged'&&job.status==='running'&&Number.isFinite(started)&&now-started>=120000?'Your workflow is still in progress. Saved code and diagrams update as work continues. You can stop the operation at any time.':undefined;
}

/** The request can change while its project files and last receipt stay identical. */
export function editorRefreshKey(source:string,runtime:{version:string;parser:string},
 check:{stale?:boolean;receiptIds?:string[]}|null,epoch:number){
 return JSON.stringify([source,runtime.version,runtime.parser,check?.receiptIds?.at(-1),check?.stale,epoch]);
}

export function validationRequest(mode:string,fromDiagram=false){
 return fromDiagram||mode==='functional'||mode==='stub'?{mode,useProjectInputs:true}:{mode};
}

// A link selects an output within the signed-in project list. It cannot
// supply a file path, a check result, or an instruction to run.
export type WorkflowFocus={revision:string;output:string;sample:string};
export function linkedWorkflow<T extends {id:string}>(projects:T[],hash:string){
 const params=new URLSearchParams(hash.replace(/^#/,''));
 const id=params.get('workflow');
 if(!id)return;
 const project=projects.find(item=>item.id===id);
 const revision=params.get('revision')??'',output=params.get('output')??'',sample=params.get('sample')??'';
 if(!project||!/^[a-f0-9]{64}$/.test(revision)||!/^nf_[a-f0-9]{24}$/.test(output)||sample.length>128)
  throw new Error('This workflow link is invalid or unavailable in this account. Choose a project from Projects.');
 return {project,focus:{revision,output,sample}};
}

export function linkedOutput<N extends {kind:string;id:string}>(model:{revision:string;nodes:N[]},focus:WorkflowFocus){
 if(model.revision!==focus.revision)return;
 return model.nodes.find(node=>node.kind==='output'&&node.id===focus.output);
}
