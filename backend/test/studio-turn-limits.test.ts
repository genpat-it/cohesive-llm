import {strict as assert} from 'node:assert';
import test from 'node:test';
import {ToolProgress} from '../src/tool-progress.ts';
import {draftContext,StudioProgress} from '../studio/turn-limits.ts';

test('Project counts are local, previews are distinct, and project paths do not leak',()=>{
 const paths=['main.nf','steps/one.nf','steps/two.nf','notes.txt'];
 const missing=draftContext(paths,[{path:'main.nf'}],'Use existing steps in this project');
 assert.equal(missing.sourceFiles,3);
 assert.equal(missing.localPreviews,1);
 assert.equal('missing' in missing&&missing.missing,'steps');
 assert.doesNotMatch(JSON.stringify(missing),/one.nf|two.nf/);
 for(const text of ['Explain these steps','Do not use steps','Using steps from an external library','Create new steps','Use steps to format text'])
  assert.ok(!('missing' in draftContext(paths,[],text)),text);
 assert.ok(!('missing' in draftContext(paths,[{path:'steps/one.nf'}],'Reuse local steps')));
 assert.ok(!('missing' in draftContext(['main.nf'],[],'Use steps')));
 for(const text of ['Reuse project modules','Use modules from this project','Use existing modules for the report','Do not use steps, use modules.'])
  assert.equal('missing' in draftContext(['modules/report.nf'],[],text),true,text);
});

const observe=(guard:StudioProgress,tool:string,summary:string,args:object={},data:object={},before='a',after=before,isError=false)=>
 guard.observe({tool,isError,contentHash:summary,summary,before:{progressHash:before},after:{progressHash:after}},args,data);

test('distinct locations and new source bytes remain progress after 32 tools',()=>{
 const guard=new StudioProgress();
 for(let offset=1;offset<=50;offset++){
  observe(guard,'read','same',{path:'notes.txt',offset});
  assert.equal(guard.stop?.reason,undefined);
 }
 for(let n=0;n<10;n++){
  observe(guard,'read','revision '+n,{path:'notes.txt',offset:1});
  assert.equal(guard.stop?.reason,undefined);
 }
});

test('duplicate shell output has no separate pause before the general idle limit',()=>{
 const guard=new StudioProgress('/project',()=>0);
 for(let n=0;n<6;n++){
  assert.equal(guard.defer('bash'),undefined);
  observe(guard,'bash','done in '+(n+10)+'ms');
  assert.equal(guard.stop?.reason,n===5?'no_progress':undefined);
 }
});

test('novel shell output resets idle but does not extend the shell investigation window',()=>{
 let clock=0;
 const guard=new StudioProgress('/project',()=>clock);
 guard.defer('bash');
 for(let i=0;i<5;i++)observe(guard,'bash','same');
 clock=59999;
 assert.equal(guard.defer('bash'),undefined);
 observe(guard,'bash','fresh');
 observe(guard,'bash','fresh');
 assert.equal(guard.stop?.reason,undefined);
 clock++;
 assert.equal(guard.defer('bash')?.reason,'shell_only');
 assert.equal(guard.stop?.reason,undefined);
 assert.equal(guard.defer('bash')?.reason,'shell_only');
 assert.equal(guard.stop?.reason,'shell_only');
});

test('time alone never ends a turn. A shell-only stream is paused until new evidence arrives',()=>{
 let clock=0;
 const guard=new StudioProgress('/project',()=>clock);
 guard.defer('bash');
 observe(guard,'bash','new output');
 clock+=60001;
 assert.equal(guard.stop?.reason,undefined);
 assert.equal(guard.defer('bash')?.reason,'shell_only');
 assert.equal(guard.defer('edit'),undefined);
 observe(guard,'edit','saved',{}, {},'a','b');
 assert.equal(guard.defer('bash'),undefined);
});

test('only meaningful verification changes can break a cycle, never receipt IDs',()=>{
 const guard=new StudioProgress();
 const check=(id:number,value:string)=>observe(guard,'verify_workflow','receipt '+id,{},
   {execution:{mode:'test',id,elapsedMs:id},status:'FAIL',checks:[{kind:'table',id,observed:value}]});
 for(let i=0;i<5;i++)check(i,'A');
 assert.equal(guard.stop?.reason,undefined);
 check(5,'B');
 assert.equal(guard.stop?.reason,undefined);
 for(let i=6;i<11;i++)check(i,i%2?'A':'B');
 assert.equal(guard.stop?.reason,'no_progress');
});

test('failed actions, no-op writes, empty pages and cycling revisions do not earn progress',()=>{
 const guard=new StudioProgress();
 observe(guard,'edit','saved',{}, {},'a','b');
 observe(guard,'edit','undo',{}, {},'b','a');
 observe(guard,'write','same');
 observe(guard,'read_tool_evidence','nothing',{}, {text:''});
 observe(guard,'read','error',{}, {},'a','a',true);
 observe(guard,'edit','saved',{}, {},'a','b');
 assert.equal(guard.stop?.reason,'no_progress');
 // A late actual change in the same tool batch wins.
 observe(guard,'edit','saved',{}, {},'b','c');
 assert.equal(guard.stop?.reason,undefined);
});

test('different successful reads of identical lines are distinct in the existing Studio redirect guard',()=>{
 const progress=new ToolProgress('/tmp',true);
 const turn=(offset:number)=>({message:{content:[{type:'toolCall',name:'read',id:'r',arguments:{path:'labels',offset}}]},
   toolResults:[{toolCallId:'r',isError:false,content:'same'}]});
 for(const offset of [1,2,3,4,5])assert.equal(progress.observe('rev',turn(offset)),undefined);
 assert.equal(progress.observe('rev',turn(5))?.repeats,2);
});

test('reading an existing page under an equivalent path or new evidence ID never refreshes progress',()=>{
 const guard=new StudioProgress('/project');
 for(let i=0;i<5;i++){
  observe(guard,'read','fixed',{path:i%2?'file.txt':'/project/file.txt'});
  observe(guard,'read_tool_evidence','same',{part:'answer'}, {id:String(i),text:'same answer',offset:0});
 }
 assert.equal(guard.stop?.reason,'no_progress');
});
