import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdir,mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {runAgent} from '../src/agent.ts';
import {config} from '../src/config.ts';
import {DiscussionEvidence} from '../src/discussion-evidence.ts';
import {DiscussionGrounding} from '../src/discussion-grounding.ts';

const digest=(s:string)=>createHash('sha256').update(s).digest('hex');
test('discussion retains real commands and wiring without exporting stub suggestions',async t=>{
 const home=await mkdtemp(join(tmpdir(),'discussion-script-'));
 t.after(()=>rm(home,{recursive:true,force:true}));
 const file='lab/exporter/main.nf';
 await mkdir(join(home,'lab/exporter'),{recursive:true});
 await writeFile(join(home,file),`process REPORT {
  input:
  path input
  output:
  path 'result', emit: report
  script:
  """
  generate --from ${'\$'}input > result
  """
  stub:
  """
  dummy --fake > result
  """
}
workflow EXPOSE {
 take: data
 main:
 REPORT(data)
 emit: summary = REPORT.out.report
}
`);
 const g=new DiscussionGrounding(home,home,['Explain '+file]);
 const f=await g.frame();
 const page=new DiscussionEvidence('Explain this component.').packet(f.boundComponent?.path,g.snippets.get(file),new Set());
 assert.ok(page);
 assert.ok(page.lines.some(row=>row.text.includes('generate --from')&&row.owner==='REPORT'&&row.line===8));
 assert.ok(page.lines.some(row=>row.text==='REPORT(data)'));
 assert.doesNotMatch(JSON.stringify(page),/dummy|--fake/);
});

test('recent helper conditions survive recovery without repeating a fully visible page',()=>{
 const history=new DiscussionEvidence('Compare the transformations.');
 const text=JSON.stringify({sourceRoot:'references',path:'x/templates/task.py',source:'if apply_transform:\n  apply()\nif partial',partial:true});
 history.remember('a',text);
 history.remember('b',text);
 assert.deepEqual(history.protectedIds(),['b']);
 assert.equal(history.packet('x/main.nf',undefined,new Set([digest(text)])),undefined);
 assert.deepEqual(history.packet('x/main.nf',undefined,new Set())?.conditions,[{path:'x/templates/task.py',id:'b',guards:['if apply_transform:']}]);
});

test('actual Pi requests keep evidence, retire older errors and preserve the cursor',async t=>{
 const home=await mkdtemp(join(tmpdir(),'discussion-memory-'));
 const cwd=join(home,'project'),root=join(home,'public');
 const before={modelUrl:config.modelUrl,publicSources:config.publicSources};
 t.after(async()=>{Object.assign(config,before);await rm(home,{recursive:true,force:true});});
 await mkdir(cwd);
 await mkdir(join(root,'lab'),{recursive:true});
 const source='if retained_condition:\n    retained_action()\n'+'verified text '.repeat(400);
 await writeFile(join(root,'lab/target.py'),source);
 for(let i=0;i<4;i++)await writeFile(join(root,'lab',i+'.md'),'evidence '.repeat(110));
 Object.assign(config,{modelUrl:'http://mock.invalid/v1',publicSources:root});
 const requests:any[]=[],events:any[]=[];
 const paths=['lab/'+'missing'.repeat(26),'lab/target.py','lab/0.md','lab/1.md','lab/2.md','lab/3.md'];
 t.mock.method(globalThis,'fetch',async (_url:unknown,init:RequestInit)=>{
  const index=requests.push(JSON.parse(String(init.body)))-1;
  const path=paths[index];
  const delta=path?{role:'assistant',tool_calls:[{index:0,id:'read-'+index,type:'function',function:{name:'inspect_sources',
   arguments:JSON.stringify({path,maxChars:index===2?600:12000})}}]}:{role:'assistant',content:'The action is conditional.'};
  const chunk=(delta:unknown,finish_reason:string|null)=>'data: '+JSON.stringify({id:'chatcmpl-mock',choices:[{index:0,delta,finish_reason}]})+'\n\n';
  return new Response(chunk(delta,null)+chunk({},path?'tool_calls':'stop')+'data: [DONE]\n\n',{headers:{'content-type':'text/event-stream'}});
 });
 await runAgent({cwd,state:join(home,'state'),controllerMode:'legacy',taskMode:'discussion',engineMode:'durable',
  reasoning:'off',knowledgeMode:'off',prompt:'Which transformations are conditional?',emit:(kind,data)=>events.push({kind,data})});
 const tool=(index:number,id:string)=>requests.at(index).messages.find((m:any)=>m.role==='tool'&&m.tool_call_id===id)?.content;
 assert.match(tool(1,'read-0'),/missing/);
 assert.equal(JSON.parse(tool(-1,'read-0')).status,'LOOKUP_ERROR');
 const firstTool=requests[0].tools.find((item:any)=>item.function.name==='inspect_sources');
 assert.equal(firstTool.function.parameters.properties.maxChars.minimum,1);
 const small=JSON.parse(tool(3,'read-2'));
 assert.ok(small.source?.length && small.page?.nextOffset===small.source.length);
 const page=JSON.parse(tool(2,'read-1'));
 assert.equal(page.source,source.slice(0,page.page.nextOffset));
 assert.ok(page.source.length>2800);
 assert.equal(tool(-1,'read-1'),tool(2,'read-1'));
 const trace=events.filter(e=>e.kind==='discussion_grounding').at(-1).data;
 assert.ok(trace.toolPages.some((p:any)=>p.sha256===digest(tool(-1,'read-1'))));
 assert.deepEqual(requests[0].tools.map((t:any)=>t.function.name).sort(),['inspect_sources','read_tool_evidence']);
});
