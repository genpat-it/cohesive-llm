import type {SessionManager} from '@earendil-works/pi-coding-agent';

/** Only between completed scientist turns. Keep the immutable Pi entries,
 * visible answer, tool calls and paired results. Never edit a pending batch,
 * signed content, previously edited answers, or a compaction checkpoint. */
export function projectCompletedDiscussion(manager:SessionManager){
 const branch=manager.getBranch();
 const last=branch.findLast(e=>e.type==='message');
 if(last?.type!=='message'||last.message.role!=='assistant'||last.message.stopReason!=='stop'
  ||last.message.content.some(c=>c.type==='toolCall')||!last.message.content.some(c=>c.type==='text'&&c.text.trim()))return;
 const edited=new Set(branch.flatMap(e=>e.type==='context_edit'?[e.targetId]:[]));
 let count=0,characters=0;
 for(const entry of branch.slice(branch.findLastIndex(e=>e.type==='compaction')+1)){
  if(entry.type!=='message'||entry.message.role!=='assistant'||edited.has(entry.id))continue;
  const message=entry.message;
  if(message.stopReason!=='stop'&&message.stopReason!=='toolUse')continue;
  const content=message.content.filter(p=>p.type!=='thinking');
  if(!content.length||content.length===message.content.length)continue;
  const prior=message.content.filter(p=>p.type==='thinking');
  if(prior.some(p=>p.redacted||p.thinkingSignature&&p.thinkingSignature!=='reasoning'&&p.thinkingSignature!=='reasoning_content'))continue;
  manager.appendContextEdit(entry.id,{content});
  count++;characters+=prior.reduce((n,p)=>n+p.thinking.length,0);
 }
 return count?{count,characters}:undefined;
}
