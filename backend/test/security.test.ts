import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,symlink,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {zipSync} from 'fflate';
import {safePath,readText,files,sourceHash,projectHash} from '../src/files.ts';
import {importZip} from '../src/imports.ts';
import {createServer} from '../src/server.ts';
test('project paths cannot traverse, expose internals, or follow links',async()=>{const root=await mkdtemp(join(tmpdir(),'izs-path-'));try{await mkdir(join(root,'work'));await writeFile(join(root,'work','secret'),'hidden');await symlink('/etc',join(root,'outside'));for(const p of ['../secret','/etc/passwd','.git/config','work/secret','outside/passwd','a/../../secret'])await assert.rejects(()=>safePath(root,p));await writeFile(join(root,'main.nf'),'source');assert.equal(await readText(root,'main.nf'),'source');assert.deepEqual((await files(root)).map(f=>f.path),['main.nf']);}finally{await rm(root,{recursive:true,force:true});}});
test('helper edits invalidate workflow evidence while native work artifacts do not',async()=>{
 const root=await mkdtemp(join(tmpdir(),'izs-helper-hash-'));
 try{await mkdir(join(root,'bin'));await mkdir(join(root,'work'));await writeFile(join(root,'main.nf'),'workflow { /* invokes bin helpers */ }');await writeFile(join(root,'bin/count.py'),'print(1)');let before=await sourceHash(root);
  await writeFile(join(root,'bin/count.py'),'print(2)');assert.notEqual(await sourceHash(root),before);before=await sourceHash(root);
  await writeFile(join(root,'bin/emit'),'printf first');assert.notEqual(await sourceHash(root),before);before=await sourceHash(root);
  await writeFile(join(root,'bin/emit'),'printf second');assert.notEqual(await sourceHash(root),before);before=await sourceHash(root);
  await writeFile(join(root,'work/output.json'),'{"generated":true}');assert.equal(await sourceHash(root),before);
  const allFiles=await projectHash(root);await writeFile(join(root,'input.fasta'),'>sequence\nACGT\n');assert.notEqual(await projectHash(root),allFiles);assert.equal(await sourceHash(root),before);
  const withInput=await projectHash(root);await writeFile(join(root,'work/output.json'),'{"generated":"changed"}');assert.equal(await projectHash(root),withInput);
 }finally{await rm(root,{recursive:true,force:true});}
});
test('archive import rejects traversal before exposing a file',async()=>{const root=await mkdtemp(join(tmpdir(),'izs-zip-'));try{const zip=Buffer.from(zipSync({'../escaped.nf':Buffer.from('bad')}));await assert.rejects(()=>importZip(root,zip));assert.deepEqual(await files(root),[]);}finally{await rm(root,{recursive:true,force:true});}});
test('hosted API enforces authentication, CSRF, ownership, and editor bounds',async()=>{const runtime=await mkdtemp(join(tmpdir(),'izs-api-'));const{app,store}=await createServer({runtime});try{
 store.addUser('alice','alice-example-password');store.addUser('bob','bob-example-password');
 assert.equal((await app.inject({url:'/api/projects'})).statusCode,401);
 const login=await app.inject({method:'POST',url:'/api/auth/login',payload:{username:'alice',password:'alice-example-password'}});assert.equal(login.statusCode,200);const cookie=String(login.headers['set-cookie']).split(';')[0],csrf=login.json().csrf;
 assert.equal((await app.inject({method:'POST',url:'/api/projects',headers:{cookie},payload:{name:'P'}})).statusCode,403);
 const response=await app.inject({method:'POST',url:'/api/projects',headers:{cookie,'x-csrf-token':csrf},payload:{name:'P'}});assert.equal(response.statusCode,200);const id=response.json().id;
 const b=await app.inject({method:'POST',url:'/api/auth/login',payload:{username:'bob',password:'bob-example-password'}});const bob=String(b.headers['set-cookie']).split(';')[0];assert.equal((await app.inject({url:`/api/projects/${id}/files`,headers:{cookie:bob}})).statusCode,404);
 assert.equal((await app.inject({url:`/api/projects/${id}/file?path=..%2Fstudio.sqlite`,headers:{cookie}})).statusCode,400);
 assert.equal((await app.inject({url:'/api/projects',headers:{cookie,origin:'https://untrusted.invalid'}})).statusCode,403);
 const save=await app.inject({method:'PUT',url:`/api/projects/${id}/file`,headers:{cookie,'x-csrf-token':csrf},payload:{path:'main.nf',text:'nextflow.enable.dsl=2'}});assert.equal(save.statusCode,200);
 const read=await app.inject({url:`/api/projects/${id}/file?path=main.nf`,headers:{cookie}});assert.equal(read.json().text,'nextflow.enable.dsl=2');
 const profile=await app.inject({method:'PUT',url:`/api/projects/${id}/runtime`,headers:{cookie,'x-csrf-token':csrf},payload:{version:'26.04.6',parser:'v1'}});assert.equal(profile.statusCode,200);assert.equal((await app.inject({url:`/api/projects/${id}/artifacts`,headers:{cookie}})).json().runtime.parser,'v1');
 assert.equal((await app.inject({method:'PUT',url:`/api/projects/${id}/runtime`,headers:{cookie,'x-csrf-token':csrf},payload:{version:'26.04.6',parser:'invalid'}})).statusCode,400);
 }finally{await app.close();await rm(runtime,{recursive:true,force:true});}});
test('queued API jobs persist, execute, and expose completed events',async()=>{const runtime=await mkdtemp(join(tmpdir(),'izs-queue-'));let release!:()=>void;const completed=new Promise<void>(r=>release=r);const{app,store}=await createServer({runtime,launch:async(_request,emit)=>{emit('assistant',{text:'Executed the controlled test'});release();return{calls:1};}});try{store.addUser('owner','owner-example-password');const auth=await app.inject({method:'POST',url:'/api/auth/login',payload:{username:'owner',password:'owner-example-password'}});const headers={cookie:String(auth.headers['set-cookie']).split(';')[0],'x-csrf-token':auth.json().csrf};const p=await app.inject({method:'POST',url:'/api/projects',headers,payload:{name:'Queue test'}});const s=await app.inject({method:'POST',url:`/api/projects/${p.json().id}/sessions`,headers,payload:{}});const result=await app.inject({method:'POST',url:`/api/sessions/${s.json().id}/messages`,headers,payload:{text:'Run the controlled test'}});assert.equal(result.statusCode,200,result.body);await completed;await new Promise(r=>setImmediate(r));const state=await app.inject({url:`/api/sessions/${s.json().id}`,headers});assert.equal(state.json().jobs[0].status,'done');assert.ok(state.json().events.some((e:any)=>e.kind==='assistant'));}finally{await app.close();await rm(runtime,{recursive:true,force:true});}});
