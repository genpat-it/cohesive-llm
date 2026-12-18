import type {ControllerMode,StudioJob,Session} from '../../shared/types.ts';

export type AssistantMode=ControllerMode|'draft'|'auto'|'discussion';
export type AssistantRoute={jobId:string;route:'coding'|'discussion';reason?:string};

export function initialAssistantMode(auth:{assistantRouting?:boolean;defaultControllerMode?:ControllerMode;newProjectGoal?:'functional'|'stub'}):AssistantMode {
 return auth.assistantRouting===true?'auto':auth.defaultControllerMode??'staged';
}

export function chatRequest(text:string,node:{path:string;line:number}|null,mode:AssistantMode,goal:'functional'|'stub',workflowEntry?:string){
 return {
  text,node,
  ...(workflowEntry&&(mode==='auto'||mode==='staged'||mode==='draft')?{workflowEntry}:{}),
  ...(mode==='discussion'||mode==='legacy'?{}:{goal}),
  controllerMode:mode==='draft'?'staged':mode,
  ...(mode==='draft'?{draftFirst:true}:{})
 };
}

// Only the server can confirm whether a turn has access to workflow tools.
export function assistantRoute(value:unknown):AssistantRoute|null {
 if(!value||typeof value!=='object')return null;
 const {jobId,id,route,reason}=value as Record<string,unknown>;
 const key=jobId??id;
 if(typeof key!=='string'||!key||(route!=='coding'&&route!=='discussion'))return null;
 return {jobId:key,route,...(typeof reason==='string'?{reason}:{})};
}

export function restoredRoute({jobs=[]}:{jobs?:StudioJob[]}){
 // Jobs are newest first. An older discussion badge must never describe
 // a subsequent explicitly selected coding turn, even after a reload.
 return assistantRoute(jobs.find(job=>job.kind==='chat'));
}

// A reloading tab can see an empty project between another tab's session
// lookup and creation. Serialize that pair only, never interactive messages.
export async function openConversations(projectId:string,
 api:(path:string,body?:object)=>Promise<any>,
 locks?:{request:(name:string,work:()=>Promise<Session[]>)=>Promise<Session[]>}):Promise<Session[]> {
 const path='/projects/'+projectId+'/sessions';
 const load=async()=>{
  const {sessions}=await api(path) as {sessions:Session[]};
  return sessions.length?sessions:[await api(path,{}) as Session];
 };
 return locks?locks.request('studio-initial-session:'+projectId,load):load();
}
