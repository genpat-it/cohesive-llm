import test from 'node:test';
import assert from 'node:assert/strict';
import {assistantRoute,chatRequest,initialAssistantMode,openConversations,restoredRoute} from '../../frontend/src/assistant-routing.ts';
import type {Session} from '../../shared/types.ts';

test('Studio negotiates Auto, respects manual checks, and restores only the latest chat route',()=>{
  assert.equal(initialAssistantMode({assistantRouting:true}),'auto');
  assert.equal(initialAssistantMode({defaultControllerMode:'legacy'}),'legacy');
  assert.equal(initialAssistantMode({}),'staged');
  assert.deepEqual(chatRequest('Hi',null,'discussion','functional'),{text:'Hi',node:null,controllerMode:'discussion'});
  assert.deepEqual(chatRequest('Hi',null,'auto','stub'),{text:'Hi',node:null,controllerMode:'auto',goal:'stub'});
  assert.deepEqual(chatRequest('Hi',null,'draft','stub'),{text:'Hi',node:null,controllerMode:'staged',draftFirst:true,goal:'stub'});
  const current={kind:'chat',status:'done',createdAt:'',id:'chat',route:'discussion',reason:'Question'};
  assert.deepEqual(restoredRoute({jobs:[{...current,kind:'diagram'},current]}),assistantRoute(current));
  assert.equal(restoredRoute({jobs:[{kind:'chat',id:'old-client',status:'done',createdAt:''},current]}),null);
  assert.equal(assistantRoute({id:'job',route:'unknown'}),null);
});

test('three tabs opening an empty project share the initial conversation',async()=>{
  const sessions:Session[]=[];
  let queue=Promise.resolve();
  const locks={request(key:string,work:()=>Promise<Session[]>){
    assert.equal(key,'studio-initial-session:example');
    const pending=queue.then(work);queue=pending.then(()=>{});return pending;
  }};
  const api=async(path:string,body?:object)=>{
    assert.equal(path,'/projects/example/sessions');
    if(!body)return {sessions:sessions.slice()};
    const session={id:'s'+sessions.length,projectId:'example',title:'New conversation',createdAt:''};
    sessions.push(session);return session;
  };
  const views=await Promise.all([1,2,3].map(()=>openConversations('example',api,locks)));
  assert.equal(sessions.length,1);
  assert.deepEqual(views.map(view=>view[0].id),['s0','s0','s0']);
  assert.deepEqual(await openConversations('example',api),sessions);
});
