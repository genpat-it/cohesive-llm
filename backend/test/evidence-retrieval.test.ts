import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm,symlink} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {ToolEvidence,type EvidenceRevision} from '../src/tool-evidence.ts';
import {selectEvidence} from '../src/evidence-selector.ts';

async function fixture(){
 const root=await mkdtemp(join(tmpdir(),'izs-evidence-retrieval-')),cwd=join(root,'project'),state=join(root,'state');await mkdir(cwd);
 const revision:EvidenceRevision={sourceHash:'source',projectHash:'project',progressHash:'progress',inputHash:'input',version:'26.04.6',parser:'v1',dependencies:['main.nf']};
 const ledger=new ToolEvidence(state,cwd,async()=>structuredClone(revision));await ledger.initialize();return{root,cwd,state,ledger};
}
const content=(value:unknown)=>({content:[{type:'text',text:JSON.stringify(value)}],details:value});

test('a plain lookup of an evidence page points to the original page bounds',async()=>{
 const f=await fixture();try{
  await f.ledger.start('first','read',{path:'main.nf'},'mock');
  const original=await f.ledger.finish('first','read',content('original public text'),false,'mock');
  const args={id:original.id,part:'answer' as const,offset:2,maxChars:4};
  await f.ledger.start('second','read_tool_evidence',args,'mock');
  const lookup=await f.ledger.finish('second','read_tool_evidence',content(await f.ledger.read(args)),false,'mock');
  const result=await f.ledger.read({id:lookup.id,part:'answer'});
  assert.ok('retrieval' in result);
  assert.deepEqual(result.retrieval,{tool:'read_tool_evidence',...args});
  const audit=await f.ledger.read({id:lookup.id,part:'record'});
  assert.ok('text' in audit&&audit.text.includes('second'));
 }finally{await rm(f.root,{recursive:true,force:true});}
});

test('evidence search honors whole serialized bounds and record cursors across every match',async()=>{
 const f=await fixture();try{
  const ids:string[]=[];
  for(let i=0;i<42;i++){await f.ledger.start('call-'+i,'verify_workflow',{parameters:{input:'x'.repeat(2000)},index:i},'mock');const entry=await f.ledger.finish('call-'+i,'verify_workflow',content({status:i%2?'PASS':'FAIL',detail:'observed '+i+' '+('"\\'.repeat(2000))}),false,'mock');ids.push(entry.id);}
  for(const maxChars of [512,3000,6000,12000]){
   let offset=0;const found:string[]=[];
   for(let page=0;page<100;page++){
    const result=f.ledger.references({query:'verify_workflow',offset,maxChars});assert.ok(JSON.stringify(result).length<=maxChars,JSON.stringify({maxChars,size:JSON.stringify(result).length}));assert.equal(result.totalRecords,42);assert.equal(result.totalMatches,42);assert.equal(result.offset,offset);assert.equal(result.omitted,42-result.records.length);
    found.push(...result.records.map((record:any)=>record.id));if(result.nextOffset===null)break;assert.ok(result.nextOffset>offset,'cursor must always advance');offset=result.nextOffset;
   }
   assert.deepEqual(found,[...ids].reverse());
  }
  assert.ok(JSON.stringify(await f.ledger.read({})).length<=6000);assert.ok(JSON.stringify(await f.ledger.read({maxChars:99000})).length<=12000);
  const empty:any=await f.ledger.read({query:'absent-query',maxChars:512});assert.equal(empty.status,'EMPTY');assert.equal(empty.totalMatches,0);assert.equal(empty.nextOffset,null);
  const name='tool_'+('x'.repeat(200));await f.ledger.start('long-metadata',name,{},'mock');await f.ledger.finish('long-metadata',name,content({status:'q'.repeat(300),mode:'m'.repeat(300)}),false,'mock');const small=f.ledger.references({query:name,maxChars:512});assert.ok(JSON.stringify(small).length<=512);assert.equal(small.records.length,1);assert.equal(small.nextOffset,null);
  await assert.rejects(()=>f.ledger.read({maxChars:511}),/512/);await assert.rejects(()=>f.ledger.read({offset:-1}),/Invalid evidence page/);
 }finally{await rm(f.root,{recursive:true,force:true});}
});

test('metadata history and bounded projection retain exact tool identity while full JSON remains immutable',async()=>{
 const f=await fixture();try{
  const value={status:'FAIL',blockingIssue:{kind:'instrumentation',detail:'Owned observation directory is unavailable'},repair:{diagnostic:{message:'FIRST FATAL',path:'main.nf',line:7,column:9},nextAction:'Fix the recorded cause'},log:'bulk'.repeat(10000)};
  await f.ledger.start('same-provider-id','read_tool_evidence',{query:'verify'},'mock');const original={role:'toolResult',toolName:'read_tool_evidence',toolCallId:'same-provider-id',isError:false,...content(value)};
  const entry=await f.ledger.finish('same-provider-id','read_tool_evidence',original,false,'mock');
  const refs=f.ledger.historyReferences({limit:1});assert.equal(refs.records[0].contentHash,entry.contentHash);assert.equal(refs.records[0].toolCallId,'same-provider-id');assert.equal(refs.records[0].before.sourceHash,'source');refs.records[0].before.sourceHash='mutated copy';assert.equal(f.ledger.historyReferences().records[0].before.sourceHash,'source');
  const projected=f.ledger.project([original],2000)[0];assert.ok(projected.content[0].text.length<=2000);const parsed=JSON.parse(projected.content[0].text);assert.equal(parsed.evidenceId,entry.id);assert.match(projected.content[0].text,/FIRST FATAL/);assert.match(projected.content[0].text,/instrumentation/);assert.equal(original.content[0].text,JSON.stringify(value));
  assert.deepEqual(parsed.retrieval,{tool:'read_tool_evidence',id:entry.id,part:'answer'});
  const answer=await f.ledger.read({id:parsed.retrieval.id,part:parsed.retrieval.part,maxChars:250});assert.ok('text' in answer);assert.match(answer.text,/FIRST FATAL/);
  let raw='',offset=0;for(;;){const part:any=await f.ledger.read({id:entry.id,offset,maxChars:47});raw+=part.text;if(part.nextOffset===null)break;offset=part.nextOffset;}
  assert.deepEqual(JSON.parse(raw).result.details,value);
  const selected:any=await f.ledger.read({id:entry.id,selector:{pointer:'/result/details/repair/diagnostic',fields:['message','path','line','column']},maxChars:512});assert.ok(JSON.stringify(selected).length<=512);assert.equal(selected.status,'OBSERVED');assert.deepEqual(selected.items,[value.repair.diagnostic]);
  const missing:any=await f.ledger.read({id:entry.id,selector:{pointer:'/result/details/absent'}});assert.equal(missing.status,'EMPTY');
  await writeFile(join(f.state,'scientist-requests.json'),JSON.stringify(['Preserve the exact request']));const selectedRequirements:any=await f.ledger.read({part:'requirements',selector:{pointer:'/0'}});assert.equal(selectedRequirements.status,'OBSERVED');assert.deepEqual(selectedRequirements.items,['Preserve the exact request']);
  await assert.rejects(()=>f.ledger.read({selector:{fields:['status']}}),/Select an evidence id/);
  const stored=await readFile(join(f.state,entry.artifact),'utf8');await rm(join(f.state,entry.artifact));const external=join(f.root,'external.json');await writeFile(external,stored);await symlink(external,join(f.state,entry.artifact));await assert.rejects(()=>f.ledger.read({id:entry.id}),/Symbolic links/);
 }finally{await rm(f.root,{recursive:true,force:true});}
});

test('selectors read JSONL and quoted tables with strict matches, explicit emptiness and bounded pages',()=>{
 const jsonl='{"sample":"A","count":1}\n{"sample":"B","count":2}\n';
 assert.deepEqual(selectEvidence(jsonl,{match:{field:'sample',equals:'B'},fields:['sample','count']}).items,[{sample:'B',count:2}]);
 const csv='sample,note\nA,"first, quoted"\nB,"second\nline"\n';
 assert.deepEqual(selectEvidence(csv,{match:{field:'sample',equals:'B'},fields:['note']}).items,[{note:'second\nline'}]);
 assert.deepEqual(selectEvidence('sample\tcount\nA\t2\n',{fields:['sample','count']}).items,[{sample:'A',count:'2'}]);
 assert.equal(selectEvidence(jsonl,{match:{field:'count',equals:'2'}}).status,'EMPTY','no type coercion supplies observed values');
 assert.equal(selectEvidence('not a supported structured artifact',{}).status,'UNSUPPORTED');assert.equal(selectEvidence('[]',{}).status,'EMPTY');assert.equal(selectEvidence(jsonl,{fields:['absent']}).status,'UNSUPPORTED');
 assert.deepEqual(selectEvidence('{"a/b":{"~key":[{"sample":"A"}]}}',{pointer:'/a~1b/~0key',fields:['sample']}).items,[{sample:'A'}]);
 const nested=JSON.stringify({text:jsonl});assert.deepEqual(selectEvidence(nested,{pointer:'/text',match:{field:'sample',equals:'A'},fields:['count']}).items,[{count:1}]);
 const rows=Array.from({length:25},(_,i)=>({sample:'sample-'+i,note:'"\\'.repeat(15)}));let offset=0;const received:any[]=[];
 for(let i=0;i<25;i++){const page=selectEvidence(JSON.stringify(rows),{},offset,512);assert.ok(JSON.stringify(page).length<=512);received.push(...page.items);if(page.nextOffset===null)break;assert.ok(page.nextOffset>offset);offset=page.nextOffset;}
 assert.deepEqual(received,rows);
 const large=selectEvidence(JSON.stringify([{message:'x'.repeat(10000)}]),{},0,512);assert.equal(large.status,'BLOCKED');assert.equal(large.items.length,0);assert.equal(large.omitted,1);assert.ok(JSON.stringify(large).length<=512);
 assert.throws(()=>selectEvidence('{}',{pointer:'/broken~2escape'}),/JSON pointer/);assert.throws(()=>selectEvidence('{}',{match:{field:'count',equals:{} as any}}),/scalar/);
});

test('focused ledger view keeps latest failure references visible despite a large runtime manifest',async()=>{
 const f=await fixture();try{
  await f.ledger.start('critical-check','verify_workflow',{},'mock');const entry=await f.ledger.finish('critical-check','verify_workflow',content({status:'FAIL',detail:'FIRST FATAL current check'}),false,'mock');
  const revision=f.ledger.historyReferences().records[0].after;revision.executionRuntime={protocol:'execution-runtime-v1',measured:true,binaries:{java:{path:'/mock/java',sha256:'java-hash',version:'mock-version'.repeat(30000)}},configuration:{largeManifest:'manifest'.repeat(30000)},unknowns:['unresolved public runtime']};
  const focused=f.ledger.view(revision,3000,'functional',true);assert.ok(JSON.stringify(focused).length<=3000);assert.equal(focused.entries[0].id,entry.id);assert.equal(focused.entries[0].reportedStatus,'FAIL');assert.equal(focused.entries[0].validity,'CURRENT');assert.equal(focused.revision.runtimeIdentity.length,64);assert.ok(!JSON.stringify(focused).includes('largeManifest'));
  assert.ok(JSON.stringify(f.ledger.view(revision)).includes('largeManifest'),'legacy default keeps its established projection');
 }finally{await rm(f.root,{recursive:true,force:true});}
});

test('explicit text pointers preserve Unicode boundaries and reject incompatible selectors',()=>{
 const source=JSON.stringify({payload:'🌐'.repeat(250),empty:'',other:7});
 assert.throws(()=>selectEvidence(source,{pointer:'/payload',text:true},1,512),/surrogate pair/);
 assert.throws(()=>selectEvidence(source,{pointer:'/payload',text:true,fields:['name']}),/without row filters/);
 assert.equal(selectEvidence(source,{pointer:'/other',text:true}).status,'BLOCKED');
 assert.equal(selectEvidence(source,{pointer:'/empty',text:true}).status,'EMPTY');
 let joined='',offset=0;
 do{
  const page=selectEvidence(source,{pointer:'/payload',text:true},offset,512);
  assert.equal(page.status,'OBSERVED');assert.ok(Buffer.byteLength(JSON.stringify(page))<=512);
  assert.ok(page.text.length>0&&page.text.length%2===0);joined+=page.text;
  if(page.nextOffset===null)break;
  assert.ok(page.nextOffset>offset);offset=page.nextOffset;
 }while(true);
 assert.equal(joined,'🌐'.repeat(250));
});

test('a reserved evidence ID resolves the original batch when a provider tool-call ID repeats after resume',async()=>{
 const f=await fixture();try{
  const ids:string[]=[];
  for(const session of ['before','after']){
   await f.ledger.start('repeated-call','workflow_context',{},session);
   const id=f.ledger.reserveId('repeated-call');
   const entry=await f.ledger.finish('repeated-call','workflow_context',content({value:session,retrieval:{id}}),false,session);
   assert.equal(entry.id,id);ids.push(id);
  }
  assert.notEqual(ids[0],ids[1]);
  await f.ledger.initialize();
  for(const [index,expected] of ['before','after'].entries()){
   const page:any=await f.ledger.read({id:ids[index],part:'record',selector:{pointer:'/result/details/value',text:true}});
   assert.equal(page.text,expected);
  }
 }finally{await rm(f.root,{recursive:true,force:true});}
});
