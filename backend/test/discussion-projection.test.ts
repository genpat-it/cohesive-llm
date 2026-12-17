import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdir,mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {runAgent} from '../src/agent.ts';
import {config} from '../src/config.ts';
import {DiscussionEvidence,executionExcerpts} from '../src/discussion-evidence.ts';
import {DiscussionGrounding} from '../src/discussion-grounding.ts';
import {projectDiscussion,reviewDiscussion} from '../src/discussion-projection.ts';
const hash=(text:string)=>createHash('sha256').update(text).digest('hex');

test('only exact overlapping public text still present on the wire can become a suffix',()=>{
 const source='0123456789'.repeat(220),reader=new DiscussionEvidence('Which columns?');
 const page=(offset:number)=>({sourceRoot:'references',path:'docs/in.csv',source:source.slice(offset,offset+800),
  partial:true,page:{offset,offsetUnit:'characters' as const,nextOffset:offset+800,totalCharacters:source.length,scope:'public'}});
 const prior=JSON.stringify(page(0));
 reader.remember('seen',prior);
 assert.equal(reader.pageDelta(page(1)),undefined);
 reader.packet(undefined,undefined,new Set([hash(prior)]));
 const projected=reader.pageDelta(page(1));
 assert.equal(projected?.source,source[800]);
 assert.equal(projected?.page.offset,800);
 assert.match(projected!.page.scope,/offset=801/);
 assert.equal(projected?.alreadyVisible.id,'seen');
 for(const different of [page(800),page(0),{...page(1),path:'docs/other.csv'},
   {...page(1),source:'X'+page(1).source.slice(1)},{...page(1),sourceRoot:'project'}])
  assert.equal(reader.pageDelta(different),undefined);
 reader.packet(undefined,undefined,new Set());
 assert.equal(reader.pageDelta(page(1)),undefined);
});

test('a swallowed script can provide an inspection lead but never a binding or a stub command',()=>{
 const text=['output:',"path 'card'",'script:','"""','build -i ${items}','"""','stub:','"""','fake -i ${items}','"""'].join('\n');
 const tree={definitions:[{name:'CARDS',type:'process_definition',hasError:false,
  sections:[{type:'output_section',startByte:0,endByte:Buffer.byteLength(text),startLine:7,hasError:false}]}],
  sourceSha256:hash(text)};
 const parsed=executionExcerpts(text,tree);
 assert.deepEqual(parsed.spans,[]);
 assert.deepEqual(parsed.leads,[{owner:'CARDS',line:11,kind:'script',text:'build -i ${items}'}]);
 assert.doesNotMatch(JSON.stringify(parsed),/fake/);
});

test('a bound source that changes cannot support a stale discussion correction',async t=>{
 const cwd=await mkdtemp(join(tmpdir(),'discussion-stale-'));
 t.after(()=>rm(cwd,{recursive:true,force:true}));
 const file='lib/steps/step_demo__cards.nf',q='Explain '+file;
 await mkdir(join(cwd,'lib/steps'),{recursive:true});
 await writeFile(join(cwd,file),'workflow Cards {\n take: x\n main: y = x\n emit: y\n}\n');
 const g=new DiscussionGrounding(cwd,cwd,[q]);
 const frame=await g.frame();
 assert.ok(frame.sourceFacts.length);
 const old=projectDiscussion(frame,undefined,undefined);
 assert.ok(JSON.stringify(old.packet).length<JSON.stringify(frame).length);
 await writeFile(join(cwd,file),'workflow Cards {\n take: x\n main: report = x\n emit: report\n}\n');
 const current=projectDiscussion(await g.frame(),undefined,undefined);
 assert.equal(current.packet.sourceFacts.length,0);
 assert.equal(reviewDiscussion('Public output port: `report`.',current.visible,[q]),undefined);
});

test('Pi transmits one anchored correction and retains the graph, original page and new character',async t=>{
 const home=await mkdtemp(join(tmpdir(),'discussion-pi-v9-'));
 const old={modelUrl:config.modelUrl,publicSources:config.publicSources};
 t.after(async()=>{Object.assign(config,old);await rm(home,{recursive:true,force:true});});
 const cwd=join(home,'project'),root=join(home,'public'),path='lib/steps/step_demo__cards.nf';
 await mkdir(cwd);await mkdir(join(root,'lib/steps'),{recursive:true});
 const source=[
  'process RENDER {',' input:', ' path items',' output:'," path 'all', emit: all", " path 'some', emit: selected",
  ' script:', ' """',' build -i ${items}', ' """','}', 'workflow CARDS {',' take: items',' main:',
  ' report = RENDER(items).selected',' emit: report','}', '// '+ 'abcdefghijklmnopqrstuvwxyz'.repeat(160),
 ].join('\n');
 await writeFile(join(root,path),source);
 Object.assign(config,{modelUrl:'http://mock.invalid/v1',publicSources:root});
 const prompt='Explain '+path+'.',requests:any[]=[],events:any[]=[];
 t.mock.method(globalThis,'fetch',async(_url:unknown,init:RequestInit)=>{
  const n=requests.push(JSON.parse(String(init.body)));
  const delta=n<=2?{role:'assistant',tool_calls:[{index:0,id:'p'+n,type:'function',function:{name:'inspect_sources',
   arguments:JSON.stringify({reference:true,path,offset:n-1,maxChars:1800})}}]}:
   {role:'assistant',content:n===3?'The workflow exports `report` from `RENDER.out.all`.':'The workflow exports `report` from `RENDER.out.selected`.'};
  const chunk=(delta:unknown,finish_reason:string|null)=>'data: '+JSON.stringify({id:'chatcmpl-mock',choices:[{index:0,delta,finish_reason}]})+'\n\n';
  return new Response(chunk(delta,null)+chunk({},n<=2?'tool_calls':'stop')+'data: [DONE]\n\n',{headers:{'content-type':'text/event-stream'}});
 });
 const result=await runAgent({cwd,state:join(home,'state'),controllerMode:'legacy',taskMode:'discussion',
  engineMode:'durable',knowledgeMode:'hybrid',reasoning:'off',prompt,emit:(kind,data)=>events.push({kind,data})});
 assert.equal(requests.length,4);
 const tool=(id:string)=>JSON.parse(requests[2].messages.find((m:any)=>m.tool_call_id===id).content);
 assert.equal(tool('p1').source+tool('p2').source,source.slice(0,tool('p2').page.nextOffset));
 assert.ok(tool('p2').alreadyVisible.id);
 const drafts=events.filter(e=>e.kind==='discussion_draft');
 assert.equal(drafts.length,1);
 const system=requests[3].messages[0].content;
 assert.ok(system.includes(drafts[0].data.id));
 assert.match(system,/SOURCE_CONTRACT/);
 assert.match(system,/report = RENDER\(items\).selected/);
 assert.match(system,/referenceGraph/);
 assert.match(result.text,/RENDER.out.selected/);
 assert.deepEqual(events.filter(e=>e.kind==='assistant').map(e=>e.data.text),[result.text]);
 assert.ok(!events.some(e=>e.kind==='native_launch'||e.kind==='validation'));
});
