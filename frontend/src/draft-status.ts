import type {Message,StudioEvent} from '../../shared/types';

// A preparation failure is stored as a chat message for history. Only label
// it as Studio's notice when the controller recorded the matching event.
export function draftNotices(messages:Message[],events:StudioEvent[]){
 const notices=new Map<Message,{folder:string;files:number}>();
 let pending:StudioEvent|undefined;
 for(const event of events){
  if(event.kind==='studio_draft_context'){pending=event;continue;}
  if(event.kind==='job'||event.kind==='model_call'){pending=undefined;continue;}
  if(!pending||event.kind!=='assistant')continue;
  const start=pending;
  pending=undefined;
  const data=start.data as {missing?:string;files?:number;detail?:string}|null;
  if(!data?.missing||!data.files||!data.detail||data.detail!==(event.data as {text?:string}|null)?.text)continue;
  // The server saves the chat row between the preparation and reply events.
  const message=messages.find(m=>m.role==='assistant'&&m.text===data.detail&&
   m.createdAt>=start.createdAt&&m.createdAt<=event.createdAt);
  if(message)notices.set(message,{folder:data.missing,files:data.files});
 }
 return notices;
}
