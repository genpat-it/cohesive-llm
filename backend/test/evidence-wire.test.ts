import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Type} from 'typebox';
import {createAgentSession,DefaultResourceLoader,ModelRuntime,SessionManager,SettingsManager} from '@earendil-works/pi-coding-agent';
import {ToolEvidence,type EvidenceRevision} from '../src/tool-evidence.ts';

test('actual Pi wire keeps compact listings bounded, exact tuple selection intact and new cases isolated',{timeout:15000},async()=>{
 const root=await mkdtemp(join(tmpdir(),'izs-evidence-wire-')),cwd=join(root,'case-A'),state=join(root,'state-A');await mkdir(cwd);
 const revision:EvidenceRevision={sourceHash:'source',projectHash:'project',progressHash:'progress',inputHash:'input',version:'26.04.6',parser:'v1',dependencies:[]};
 const ledger=new ToolEvidence(state,cwd,async()=>revision);await ledger.initialize();
 for(let i=0;i<30;i++){await ledger.start('prior-'+i,'verify_workflow',{index:i},'controlled');await ledger.finish('prior-'+i,'verify_workflow',{content:[{type:'text',text:'A prior observed result '+i+' '+('escaped " \\ '.repeat(300))}],details:{status:'BLOCKED'}},false,'controlled');}
 const tuple={sample:'sample-B',original:['original-RISCD',['R1.fastq','R2.fastq']],processed:['processed-RISCD',['filtered-R1.fastq','filtered-R2.fastq']]};
 await ledger.start('tuple-source','observe_nextflow',{},'controlled');const target=await ledger.finish('tuple-source','observe_nextflow',{content:[{type:'text',text:JSON.stringify({records:[tuple]})}],details:{status:'OBSERVED',records:[tuple]}},false,'controlled');
 const packets:any[]=[];
 const tool=(id:string,args:unknown)=>({role:'assistant',tool_calls:[{index:0,id,type:'function',function:{name:'read_tool_evidence',arguments:JSON.stringify(args)}}]});
 const mockFetch:typeof fetch=async(_input,init)=>{
  const packet=JSON.parse(String(init?.body));packets.push(packet);
  const delta:any=packets.length===1?tool('search',{query:'verify_workflow',maxChars:3000}):packets.length===2?tool('raw-id',{id:target.id,maxChars:12000}):packets.length===3?tool('selected-id',{id:target.id,selector:{pointer:'/result/details/records',fields:['sample','original','processed'],match:{field:'sample',equals:'sample-B'}},maxChars:1200}):{role:'assistant',content:'Finished the controlled evidence read.'};
  return new Response('data: '+JSON.stringify({choices:[{index:0,delta,finish_reason:null}]})+'\n\n'+'data: '+JSON.stringify({choices:[{index:0,delta:{},finish_reason:delta.tool_calls?'tool_calls':'stop'}],usage:{prompt_tokens:100,completion_tokens:2}})+'\n\n'+'data: [DONE]\n\n',{status:200,headers:{'content-type':'text/event-stream'}});
 };
 const runtime=await ModelRuntime.create({authPath:join(root,'auth.json'),modelsPath:null,allowModelNetwork:false,refreshOnCreate:false});
 runtime.registerProvider('controlled-evidence',{baseUrl:'http://controlled.invalid/v1',api:'openai-completions',apiKey:'controlled',models:[{id:'controlled-evidence-model',name:'controlled-evidence-model',reasoning:false,input:['text'],cost:{input:0,output:0,cacheRead:0,cacheWrite:0},contextWindow:65536,maxTokens:4096}]});
 const original=runtime.streamSimple.bind(runtime);runtime.streamSimple=((model:any,context:any,options:any)=>original(model,context,{...options,fetch:mockFetch})) as typeof runtime.streamSimple;
 const model=runtime.getModel('controlled-evidence','controlled-evidence-model');assert.ok(model);const sessions:any[]=[];
 const open=async(project:string,agentDir:string)=>{
  const settings=SettingsManager.inMemory({compaction:{enabled:false},retry:{enabled:false,maxRetries:0},providerRetry:{maxRetries:0}} as any);
  const loader=new DefaultResourceLoader({cwd:project,agentDir,settingsManager:settings,systemPrompt:'Use observed evidence without claiming scientific certification.',noExtensions:true,noSkills:true,noPromptTemplates:true,noThemes:true,noContextFiles:true});await loader.reload();
  const {session}=await createAgentSession({cwd:project,agentDir,model,modelRuntime:runtime,thinkingLevel:'off',resourceLoader:loader,settingsManager:settings,sessionManager:SessionManager.create(project,join(agentDir,'sessions')),customTools:[{name:'read_tool_evidence',label:'Read controlled evidence',description:'Read observed immutable evidence with bounded listings or exact selectors.',parameters:Type.Object({id:Type.Optional(Type.String()),query:Type.Optional(Type.String()),offset:Type.Optional(Type.Integer()),maxChars:Type.Optional(Type.Integer()),selector:Type.Optional(Type.Object({pointer:Type.Optional(Type.String()),fields:Type.Optional(Type.Array(Type.String())),match:Type.Optional(Type.Object({field:Type.String(),equals:Type.String()}))}))}),execute:async(_id,args:any)=>{const result=await ledger.read(args);return{content:[{type:'text',text:JSON.stringify(result)}],details:result};}}]});
  session.setActiveToolsByName(['read_tool_evidence']);sessions.push(session);return session;
 };
 try{
  const a=await open(cwd,state);await a.prompt('CASE_A_ONLY_MARKER: inspect existing observed tuple sample-B.');assert.equal(packets.length,4);
  const search=packets[1].messages.find((message:any)=>message.role==='tool'&&message.tool_call_id==='search');assert.ok(search);assert.ok(search.content.length<=3000);const listed=JSON.parse(search.content);assert.equal(listed.totalMatches,30);assert.ok(listed.records.length<30);assert.ok(listed.nextOffset>0);
  const raw=JSON.parse(packets[2].messages.find((message:any)=>message.role==='tool'&&message.tool_call_id==='raw-id').content);assert.equal(raw.nextOffset,null);assert.deepEqual(JSON.parse(raw.text).result.details.records,[tuple]);
  const selected=JSON.parse(packets[3].messages.find((message:any)=>message.role==='tool'&&message.tool_call_id==='selected-id').content);assert.equal(selected.status,'OBSERVED');assert.deepEqual(selected.items,[tuple]);assert.equal(selected.sha256,target.sha256);
  const nextCwd=join(root,'case-B'),nextState=join(root,'state-B');await mkdir(nextCwd);const b=await open(nextCwd,nextState);await b.prompt('CASE_B_ONLY_MARKER: start a separate public task.');assert.equal(packets.length,5);assert.ok(JSON.stringify(packets[4].messages).includes('CASE_B_ONLY_MARKER'));assert.ok(!JSON.stringify(packets[4].messages).includes('CASE_A_ONLY_MARKER'));assert.ok(!JSON.stringify(packets[4].messages).includes('original-RISCD'));
 }finally{for(const session of sessions)session.dispose();await rm(root,{recursive:true,force:true});}
});
