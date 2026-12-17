import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdir,mkdtemp,rm,symlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import test,{type TestContext} from 'node:test';
import {DiscussionGrounding} from '../src/discussion-grounding.ts';

const source='process COUNT {\n input:\n path dataset\n output:\n path "result", emit: summary\n script:\n template "run.py"\n}\n';
const hash=(text:string)=>createHash('sha256').update(text).digest('hex');
const path='pipe/modules/local/count/main.nf';
const request="Explain the counting component in the library's pipe sources.";
async function setup(t:TestContext){
 const workspace=await mkdtemp(join(tmpdir(),'discussion-binding-'));
 t.after(()=>rm(workspace,{recursive:true,force:true}));
 const root=join(workspace,'public'),project=join(workspace,'project');
 await mkdir(project);
 async function save(file:string,text:string){
  await mkdir(dirname(file),{recursive:true});
  await writeFile(file,text);
 }
 async function bind(alias='legacy/'+path,sha=hash(source),question=request){
  await save(join(project,'public-inputs.json'),JSON.stringify({
   request:question,public_context:{catalog_record:{source_file:alias,source_sha256:sha,
    description:'NEVER_SHOW_CARD_TEXT',output_channels:['invented_port']}},
  }));
 }
 await save(join(root,'alpha',path),source);
 await save(join(root,'alpha/pipe/main.nf'),'workflow {}\n');
 await bind();
 return {project,root,save,bind,ground:(requests=[request])=>new DiscussionGrounding(project,root,requests)};
}

test('a pinned declaration outranks the containing pipeline and supplies a usable public selector',async t=>{
 const {ground,save,project}=await setup(t);
 const g=ground(),frame=await g.frame();
 assert.equal(frame.boundComponent?.path,'alpha/'+path);
 assert.deepEqual(frame.sourceSelector,{reference:true,path:'alpha/'+path});
 assert.equal(frame.sourceFacts[0].sha256,hash(source));
 assert.match(JSON.stringify(frame.sourceFacts),/summary/);
 assert.match(frame.sourceBinding??'',/Template unavailable/);
 assert.doesNotMatch(JSON.stringify(frame),/NEVER_SHOW_CARD_TEXT|invented_port/);
 assert.ok(JSON.stringify(frame).length<=3600);
 const alias='legacy/'+path;
 for(const args of [{path:alias},{path:alias,reference:true},{path:'references/'+alias}]){
  const result=await g.inspect(args);
  assert.ok('path' in result&&result.path==='alpha/'+path);
 }
 await save(join(project,alias),'project copy');
 await assert.rejects(g.inspect({path:alias}),/explicitly/);
 const projectResult=await g.inspect({path:alias,reference:false});
 assert.ok('source' in projectResult&&projectResult.source==='project copy');
 await assert.rejects(g.inspect({path:alias,library:'notalpha',reference:true}));
});

test('ignore old requests and honor a changed subject even when the same card is attached',async t=>{
 const {ground,save,bind,root}=await setup(t);
 const alternate='alpha/other/main.nf',change='Explain the other pipeline.';
 await save(join(root,alternate),'workflow {}\n');
 assert.equal((await ground([request,change]).frame()).boundComponent?.path,alternate);
 await bind(undefined,undefined,change);
 assert.equal((await ground([request,change]).frame()).boundComponent?.path,alternate);
});

test('a later search can inspect other components without evicting the verified declaration',async t=>{
 const {ground,save,root}=await setup(t);
 const g=ground();
 await g.frame();
 for(let i=0;i<6;i++){
  const other='alpha/method'+i+'/main.nf';
  await save(join(root,other),source.replace('COUNT','OTHER'+i));
  await g.inspect({path:other,reference:true});
 }
 const frame=await g.frame();
 assert.equal(frame.sourceFacts[0]?.path,'alpha/'+path);
 assert.ok(g.snippets.has('alpha/'+path));
 assert.ok(JSON.stringify(frame).length<=3600);
});

test('invalid pins, hidden files, symlinks, and source changes do not authorize a declaration',async t=>{
 const {ground,save,bind,root}=await setup(t);
 await symlink(join(root,'alpha',path),join(root,'alpha/pipe/link.nf'));
 await save(join(root,'alpha/.hidden/data.nf'),source);
 for(const alias of ['legacy/../alpha/'+path,'alpha/.hidden/data.nf','alpha/pipe/link.nf','/alpha/'+path]){
  await bind(alias);assert.equal((await ground().frame()).boundComponent,undefined);
 }
 await bind('alpha/'+path,hash('other bytes'));
 await save(join(root,'beta',path),'other bytes');
 assert.equal((await ground().frame()).boundComponent,undefined,'never cross an explicit library boundary');
 await bind();
 const g=ground();
 assert.equal((await g.frame()).boundComponent?.path,'alpha/'+path);
 await save(join(root,'alpha',path),source+'\n');
 const stale=await g.frame();
 assert.equal(stale.boundComponent,undefined);
 assert.equal(stale.sourceFacts.length,0);
 await assert.rejects(g.inspect({path:'legacy/'+path,reference:true}),/changed/);
});

test('the same wrapper does not establish a common template across libraries',async t=>{
 const {ground,save,root}=await setup(t);
 const helper='pipe/modules/local/count/templates/run.py';
 await save(join(root,'beta',path),source);
 await save(join(root,'beta',helper),'if enabled:\n    first()\n');
 const selected=await ground().frame();
 assert.equal(selected.boundComponent?.path,'beta/'+path);
 assert.match(JSON.stringify(selected.sourceFacts),/first\(\)/);
 assert.match(selected.sourceBinding??'',/Only some owners/);
 await save(join(root,'alpha',helper),'if enabled:\n    second()\n');
 const ambiguous=await ground().frame();
 assert.equal(ambiguous.boundComponent,undefined);
 assert.match(ambiguous.sourceBinding??'',/different templates/);
 assert.equal(ambiguous.sourceFacts.length,0);
});

test('excluded roles are not positive matches when no current public locator exists',async t=>{
 const {ground,save,root}=await setup(t);
 const first='alpha/steps/step_1_mapping__matchx.nf',second='alpha/steps/step_2_filtering__matchx.nf';
 await save(join(root,first),source);
 await save(join(root,second),source);
 for(const phrase of ['not its filtering workflow','rather than the filtering workflow','excluding the filtering step']){
  const frame=await ground(["Explain the library’s MatchX workflow, "+phrase+'.']).frame();
  assert.equal(frame.boundComponent,undefined);
  assert.equal(frame.catalogCandidates.length,2);
 }
 const named=await ground(["Explain the library’s MatchX filtering workflow, not its mapping workflow."]).frame();
 assert.equal(named.boundComponent?.path,second);
});
