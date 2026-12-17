import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer} from '../src/server.ts';
import {sourceHash,projectHash} from '../src/files.ts';

test('owned-project graph evidence persists and becomes stale when non-source inputs or runtime change',async()=>{
 const runtime=await mkdtemp(join(tmpdir(),'izs-knowledge-api-'));let finished!:()=>void;const done=new Promise<void>(r=>finished=r);
 const {app,store}=await createServer({runtime,launch:async(request,emit)=>{
  await writeFile(join(request.cwd,'main.nf'),'workflow {}');await writeFile(join(request.cwd,'input.txt'),'original input');
  emit('knowledge_completion',{status:'PASS',sourceHash:await sourceHash(request.cwd),projectHash:await projectHash(request.cwd),version:request.options.version,parser:request.options.parser,mode:'functional',detail:'Current execution and named output coverage',counterexamples:[],scope:'Execution coverage only'});finished();return{calls:1};
 }});
 try{
  store.addUser('owner','owner-example-password');store.addUser('other','other-example-password');
  const auth=await app.inject({method:'POST',url:'/api/auth/login',payload:{username:'owner',password:'owner-example-password'}}),headers={cookie:String(auth.headers['set-cookie']).split(';')[0],'x-csrf-token':auth.json().csrf};
  const p=(await app.inject({method:'POST',url:'/api/projects',headers,payload:{name:'Graph evidence'}})).json();
  const s=(await app.inject({method:'POST',url:`/api/projects/${p.id}/sessions`,headers,payload:{}})).json();
  await app.inject({method:'POST',url:`/api/sessions/${s.id}/messages`,headers,payload:{text:'Run a controlled workflow'}});await done;await new Promise(r=>setImmediate(r));
  const get=()=>app.inject({url:`/api/projects/${p.id}/artifacts`,headers});assert.equal((await get()).json().knowledge.status,'PASS');
  const data=await app.inject({method:'PUT',url:`/api/projects/${p.id}/file`,headers,payload:{path:'input.txt',text:'changed input'}});assert.equal(data.statusCode,200);
  const stale=(await get()).json().knowledge;assert.equal(stale.status,'BLOCKED');assert.equal(stale.stale,true);
  const other=await app.inject({method:'POST',url:'/api/auth/login',payload:{username:'other',password:'other-example-password'}});
  assert.equal((await app.inject({url:`/api/projects/${p.id}/artifacts`,headers:{cookie:String(other.headers['set-cookie']).split(';')[0]}})).statusCode,404);
 }finally{await app.close();await rm(runtime,{recursive:true,force:true});}
});
