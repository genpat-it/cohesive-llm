import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,readdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {NextflowDiagramSession} from '../src/lsp.ts';
import {LiveDiagrams,structuralDraft} from '../src/live-diagrams.ts';
import {sourceHash} from '../src/files.ts';
import type {Diagram} from '../../shared/types.ts';
import type {GraphExtraction} from '../src/source-graph.ts';
const pause=(ms:number)=>new Promise(resolve=>setTimeout(resolve,ms));
async function until(check:()=>boolean|Promise<boolean>){const deadline=Date.now()+4000;while(!await check()){if(Date.now()>deadline)throw Error('Live analysis did not settle');await pause(5);}}

test('persistent official-protocol session opens once, sends changed source, and rejects source diagnostics',async()=>{
 const root=await mkdtemp(join(tmpdir(),'izs-lsp-live-')),script=join(root,'mock.cjs'),log=join(root,'requests.jsonl');
 await writeFile(join(root,'main.nf'),'workflow FIRST {}\n');
 await writeFile(script,String.raw`const fs=require('node:fs');let input=Buffer.alloc(0),text='';const log=process.argv[2];const record=m=>fs.appendFileSync(log,JSON.stringify(m)+'\n');const send=m=>{const b=Buffer.from(JSON.stringify(m));process.stdout.write('Content-Length: '+b.length+'\r\n\r\n');process.stdout.write(b);};process.stdin.on('data',b=>{input=Buffer.concat([input,b]);for(;;){const end=input.indexOf('\r\n\r\n');if(end<0)return;const length=Number(/Content-Length:\s*(\d+)/i.exec(input.subarray(0,end).toString())[1]);if(input.length<end+4+length)return;const m=JSON.parse(input.subarray(end+4,end+4+length));input=input.subarray(end+4+length);record({method:m.method});if(m.method==='textDocument/didOpen'||m.method==='textDocument/didChange'){text=m.params.textDocument.text??m.params.contentChanges[0].text;send({jsonrpc:'2.0',method:'textDocument/publishDiagnostics',params:{uri:m.params.textDocument.uri,version:m.params.textDocument.version,diagnostics:text.includes('BROKEN')?[{severity:1,message:'Incomplete source'}]:[]}});}if(m.id!==undefined){let result=null;if(m.method==='initialize')result={capabilities:{}};if(m.method==='textDocument/codeLens')result=[{command:{command:'nextflow.previewDag',arguments:[]}}];if(m.method==='workspace/executeCommand')result={result:'flowchart LR\nA["'+(text.includes('SECOND')?'SECOND':'FIRST')+'"]'};send({jsonrpc:'2.0',id:m.id,result});}}});process.on('SIGTERM',()=>{record({method:'closed'});process.exit(0);});`);
 const session=new NextflowDiagramSession(root,{command:{exe:process.execPath,args:[script,log]}});
 try{
  const first=await session.diagram();assert.equal(first.stale,false,JSON.stringify(first));assert.match(first.mermaid,/FIRST/);
  await writeFile(join(root,'main.nf'),'workflow SECOND {}\n');const second=await session.diagram();assert.match(second.mermaid,/SECOND/);assert.notEqual(second.sourceHash,first.sourceHash);
  await session.diagram();await writeFile(join(root,'main.nf'),'workflow BROKEN {\n');const invalid=await session.diagram();assert.equal(invalid.stale,true);assert.equal(invalid.mermaid,'');assert.match(invalid.error!,/Incomplete source/);
  const calls=(await readFile(log,'utf8')).trim().split('\n').map(row=>JSON.parse(row).method);assert.equal(calls.filter(method=>method==='initialize').length,1);assert.equal(calls.filter(method=>method==='textDocument/didOpen').length,1);assert.equal(calls.filter(method=>method==='textDocument/didChange').length,2);
  session.close();await until(async()=>(await readFile(log,'utf8')).includes('closed'));
 }finally{session.close();await rm(root,{recursive:true,force:true});}
});

test('live analyses coalesce while inference is independent and never publish an older source revision',async()=>{
 const root=await mkdtemp(join(tmpdir(),'izs-diagram-order-'));await writeFile(join(root,'main.nf'),'workflow FIRST {}\n');
 const published:Diagram[]=[];let release!:(value:Diagram)=>void,started=0,concurrent=0,maximum=0,closed=0,created=0;
 const live=new LiveDiagrams({workspace:()=>root,previous:()=>published.at(-1)??null,publish:(_id,result)=>published.push(result),debounceMs:10,idleMs:30,session:()=>{created++;return{diagram:async()=>{started++;concurrent++;maximum=Math.max(maximum,concurrent);const hash=await sourceHash(root);const value=started===1?await new Promise<Diagram>(resolve=>release=resolve):{sourceHash:hash,revisionHash:hash,origin:'language-server' as const,mermaid:'flowchart LR\nB["SECOND"]',links:{},stale:false};concurrent--;return value;},close:()=>{closed++;}};}});
 try{
  assert.equal(created,0);const firstHash=await sourceHash(root);live.request({projectId:'p',sessionId:'s'});await until(()=>!!release);
  await writeFile(join(root,'main.nf'),'workflow SECOND {}\n');live.request({projectId:'p',sessionId:'s'});live.request({projectId:'p',sessionId:'s'});
  release({sourceHash:firstHash,revisionHash:firstHash,origin:'language-server',mermaid:'flowchart LR\nA["FIRST"]',links:{},stale:false});
  await until(()=>published.length===1);assert.equal(published[0].sourceHash,await sourceHash(root));assert.match(published[0].mermaid,/SECOND/);assert.equal(started,2);assert.equal(maximum,1);assert.equal(created,1);
  await until(()=>closed===1);
 }finally{live.close();await rm(root,{recursive:true,force:true});}
});

test('invalid edits retain the last official graph, while a first draft contains only extracted nodes and explicit edges',async()=>{
 const root=await mkdtemp(join(tmpdir(),'izs-diagram-draft-'));await writeFile(join(root,'main.nf'),'workflow {}\n');let previous:Diagram|null=null,invalid=false,queries=0;
 const live=new LiveDiagrams({workspace:()=>root,previous:()=>previous,publish:(_id,result)=>{previous=result;},debounceMs:5,session:()=>({diagram:async()=>({sourceHash:await sourceHash(root),mermaid:invalid?'':'flowchart LR\nA["ACTUAL"]',stale:invalid,origin:'language-server',links:{},error:invalid?'Incomplete source':undefined}),close:()=>{}}),graph:()=>({query:async()=>{queries++;return{};},close:()=>{}})});
 try{
  live.request({projectId:'p',sessionId:'s'});await until(()=>!!previous);const valid=previous as unknown as Diagram;
  invalid=true;await writeFile(join(root,'main.nf'),'workflow {\n');live.request({projectId:'p',sessionId:'s'});await until(()=>!!previous?.stale);
  assert.equal(previous!.mermaid,valid.mermaid);assert.equal(previous!.sourceHash,valid.sourceHash);assert.equal(previous!.revisionHash,await sourceHash(root));assert.equal(queries,0);
  const extraction={nodes:[{id:'owner',type:'workflow_definition',label:'DECLARED',source_file:'main.nf',source_location:'L1-L3'},{id:'call',type:'call',label:'ACTUAL_CALL',source_file:'main.nf',source_location:'L2-L2'}],edges:[{source:'owner',target:'call',relation:'contains_call',confidence:'EXTRACTED'},{source:'call',target:'missing',relation:'calls',confidence:'EXTRACTED'},{source:'call',target:'owner',relation:'source_dependency',confidence:'INFERRED'}],files:[],issues:[]} as unknown as GraphExtraction;
  const draft=structuralDraft(extraction,'hash','Official source is incomplete');assert.equal(draft.origin,'structural-draft');assert.equal(draft.partial,true);assert.match(draft.mermaid,/ACTUAL_CALL/);assert.equal(draft.mermaid.split('\n').filter(line=>line.includes('-->')).length,1);assert.ok(!draft.mermaid.includes('missing'));assert.match(draft.error!,/execution has not been validated/);
  const first:Diagram[]=[];const draftLive=new LiveDiagrams({workspace:()=>root,previous:()=>null,publish:(_id,result)=>first.push(result),debounceMs:5,session:()=>({diagram:async()=>({sourceHash:await sourceHash(root),mermaid:'',stale:true,links:{}}),close:()=>{}}),graph:()=>({query:async()=>({extraction}),close:()=>{}})});
  try{draftLive.request({projectId:'new',sessionId:'s'});await until(()=>first.length===1);assert.equal(first[0].origin,'structural-draft');assert.equal(first[0].partial,true);}finally{draftLive.close();}
 }finally{live.close();await rm(root,{recursive:true,force:true});}
});

test('application close cancels in-flight analysis without starting a late structural worker',async()=>{
 const root=await mkdtemp(join(tmpdir(),'izs-live-close-'));await writeFile(join(root,'main.nf'),'workflow {\n');let release!:(diagram:Diagram)=>void,closed=0,graphs=0,published=0;
 const live=new LiveDiagrams({workspace:()=>root,previous:()=>null,publish:()=>published++,debounceMs:5,session:()=>({diagram:()=>new Promise(resolve=>release=resolve),close:()=>{closed++;release?.({sourceHash:'old',mermaid:'',stale:true,links:{}});}}),graph:()=>{graphs++;return{query:async()=>({}),close:()=>{}};}});
 try{live.request({projectId:'p',sessionId:'s'});await until(()=>!!release);live.close();await until(()=>closed>=2);assert.equal(graphs,0);assert.equal(published,0);}finally{live.close();await rm(root,{recursive:true,force:true});}
});

test('native official session updates process names without restarting',{skip:process.env.RUN_NATIVE!=='1',timeout:60000},async()=>{
 const home=await mkdtemp(join(tmpdir(),'izs-native-live-lsp-')),root=join(home,'project');await mkdir(root);const session=new NextflowDiagramSession(root,{state:join(home,'state')});
 const source=(name:string)=>`process ${name} {\n output:\n stdout\n script:\n "echo output"\n}\nworkflow { ${name}() }\n`;
 try{await writeFile(join(root,'main.nf'),source('FIRST'));const first=await session.diagram();assert.equal(first.stale,false,JSON.stringify(first));assert.match(first.mermaid,/FIRST/);await writeFile(join(root,'main.nf'),source('SECOND'));const second=await session.diagram();assert.equal(second.stale,false,JSON.stringify(second));assert.match(second.mermaid,/SECOND/);assert.ok(!second.mermaid.includes('FIRST'));assert.deepEqual(await readdir(root),['main.nf']);}finally{session.close();await rm(home,{recursive:true,force:true});}
});
