import {test} from 'node:test';
import assert from 'node:assert/strict';
import {draftNotices} from '../src/draft-status.ts';
import type {StudioEvent,Message} from '../../shared/types.ts';

const detail='A saved preparation notice.';
function event(id:number,kind:string,data:object):StudioEvent{
 return {id,createdAt:new Date(id).toISOString(),kind,data,sessionId:'a'};
}
const prepare=event(10,'studio_draft_context',{detail,missing:'steps',files:42,localPreviews:0});
const reply=event(13,'assistant',{text:detail});
const message:Message={role:'assistant',text:detail,createdAt:reply.createdAt};

test('a saved preparation failure stays tied to the exact chat turn',()=>{
 const old={...message,createdAt:new Date(4).toISOString()};
 const human:Message={...message,role:'user'};
 const statuses=draftNotices([old,human,message],[prepare,event(12,'first_entry_deferred',{}),reply]);
 assert.equal(statuses.size,1);
 assert.deepEqual(statuses.get(message),{folder:'steps',files:42});
});

test('a quote, later job, incomplete history or ordinary model reply is not a Studio notice',()=>{
 for(const events of [[reply],[prepare],[prepare,event(11,'job',{}),reply],
   [prepare,event(11,'model_call',{}),reply],[prepare,event(13,'assistant',{text:'Quoted '+detail})]]){
  assert.equal(draftNotices([message],events).size,0);
 }
});
