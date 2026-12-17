import assert from 'node:assert/strict';
import {mkdir,mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import test from 'node:test';
import {DiscussionEvidence} from '../src/discussion-evidence.ts';
import {DiscussionGrounding,type DiscussionFrame,type DiscussionSource} from '../src/discussion-grounding.ts';
import {discussionInterfaceFinding} from '../src/discussion-interface-check.ts';
import {projectDiscussion,reviewDiscussion} from '../src/discussion-projection.ts';

const path='lib/modules/local/render/main.nf',sha256='b'.repeat(64);
const owner='RENDER';
type Declaration=Extract<DiscussionSource,{kind:'declarations'}>;
const frame=(definition:Declaration['owners'][number],lines:{owner:string;line:number;text:string;binding?:true}[])=>{
 const packet:Declaration={kind:'declarations',path,sha256,scope:'local',omitted:0,parse:'ANALYSED',
  omittedNamedWorkflows:0,owners:[definition]};
 const frame:DiscussionFrame={scope:'synthetic',guardEvidence:undefined,scientistState:[],scientistScope:[],catalogCandidates:[],
  libraries:['lib'],additionalLibraries:0,incompleteLibraries:[],moduleLookup:'INDEXED_PATHS',sourceBinding:undefined,sourceSelector:undefined,
  boundComponent:{kind:'module',name:'render',path},sourceFacts:[packet],lookupFacts:[]};
 return {...frame,excerpts:{source:path,lines},packet};
};
const input=()=>frame({symbol:owner,kind:'process_definition',startLine:1,sections:[
 {kind:'input_section',startLine:2,text:'input:\n  tuple val(meta), path(items)\n  path directory\n  val(appendix)'},
 {kind:'output_section',startLine:6,text:'output:\n  path "*.extra", optional: true, emit: appendix'}
]},[
 {owner,line:9,text:'def extra = appendix ? "--add ${prefix}.extra" : ""'},
 {owner,line:11,text:'base=`find -L ${directory} -name "*.ref"`'},
 {owner,line:12,text:'render --items ${items} ${extra}'},
]);
const workflow=(emit='result')=>frame({symbol:'DISPLAY',kind:'workflow_definition',startLine:1,sections:[
 {kind:'emit_section',startLine:7,text:'emit:\n  '+emit,ports:['result']}
]},[
 {owner:'DISPLAY',line:5,text:'result = RENDER(data).selected',binding:true},
 {owner:'DISPLAY',line:6,text:'collect(RENDER.out.complete)'}
]);
const check=(reply:string,visible=input(),request='Describe the component.')=>discussionInterfaceFinding(reply,visible,[request]);

test('a workflow export can differ from another use of the same process output',()=>{
 const claim='The workflow emits a single port called `result` (line 8), which is `RENDER.out.complete` — the full set.';
 const wrong=check(claim,workflow());
 assert.equal(wrong?.code,'SOURCE_CONTRACT');
 assert.deepEqual(wrong?.authority,{path,sha256,line:5});
 assert.match(wrong?.expected??'',/result = RENDER\(data\)\.selected/);
 assert.deepEqual(check(claim,workflow('result = RENDER.out.selected'))?.authority,{path,sha256,line:8});
 assert.equal(check(claim.replace('complete','selected'),workflow()),undefined);
 assert.equal(check('The process emits `RENDER.out.complete`.',workflow()),undefined);
 assert.equal(check(claim,workflow('result = converted')),undefined);
 assert.equal(check(claim,workflow('result = RENDER.out.selected.map { it }')),undefined);
 const uncertain=workflow();
 delete uncertain.excerpts.lines[0].binding;
 assert.equal(check(claim,uncertain),undefined,'a main excerpt alone cannot exclude conditional binding or reassignment');
 uncertain.packet.omittedNamedWorkflows=1;
 uncertain.excerpts.lines[0].binding=true;
 assert.equal(check(claim,uncertain),undefined);
});

test('a value selecting a literal argument is distinct from the file supplied to that flag',()=>{
 const claim='- **Input control (`appendix`, the `val`):** the caller-provided file that, if present, is fed to `render` as `--add ${prefix}.extra`.';
 const wrong=check(claim);
 assert.equal(wrong?.code,'SOURCE_CONTRACT');
 assert.deepEqual(wrong?.authority,{path,sha256,line:9});
 assert.match(wrong?.expected??'',/appendix \? "--add \$\{prefix\}\.extra"/);
 assert.doesNotMatch(wrong?.expected??'',/boolean/i,'a val and a truthiness test alone do not prove a boolean type');
 assert.equal(check(claim.replace('Input control','Output')),undefined);
 assert.equal(check(claim.replace('--add','--other')),undefined);
 assert.equal(check('The `appendix` input is a file passed as `--add $prefix.extra`.')?.code,'SOURCE_CONTRACT');
 assert.equal(check('The `appendix` input is a file passed to `--add`.')?.code,'SOURCE_CONTRACT');
 assert.equal(check('The `appendix` input is a file passed as `--add $other.extra`.'),undefined);
 assert.equal(check('The `appendix` input is a file passed to `other` as `--add`.'),undefined);
 assert.equal(check('The input `appendix` is a file.'),undefined,'val can carry a filename');
 const unused=input();
 unused.excerpts.lines.pop();
 assert.equal(check(claim,unused),undefined,'a variable assignment alone does not establish a command argument');
 for(const text of ['render --items ${items} # ${extra}','echo render ${extra}',"render 'quoted ${extra} text'"]){
  const quoted=input();
  quoted.excerpts.lines[2].text=text;
  assert.equal(check(claim,quoted),undefined);
 }
 for(const text of ['def prefix = appendix','appendix = true','extra = ""']){
  const uncertain=input();
  uncertain.excerpts.lines.splice(1,0,{owner,line:10,text});
  assert.equal(check(claim,uncertain),undefined);
 }
 const inline=input();
 inline.excerpts.lines[0].text='def extra = appendix ? "-f=$dest" : ""';
 assert.equal(check('**Input `appendix`:** the file supplied via `-f=$dest`.',inline)?.code,'SOURCE_CONTRACT');
 const direct=input();
 direct.excerpts.lines[0].text='def extra = appendix ? "--add ${appendix}" : ""';
 assert.equal(check(claim.replace('${prefix}.extra','${appendix}'),direct),undefined);
 direct.excerpts.lines=[];
 assert.equal(check(claim,direct),undefined);
});

test('polarity belongs to the exact flag and local command use',()=>{
 assert.equal(check('When `appendix` is off, `--add` is passed.')?.code,'SOURCE_CONTRACT');
 assert.equal(check('When `appendix` is on, `--add` is omitted.')?.code,'SOURCE_CONTRACT');
 assert.equal(check('When `appendix` is on, `--add` is included.'),undefined);
 assert.equal(check('When `appendix` is "off", `--add` is passed.'),undefined,'a literal string is not a predicate');
 assert.equal(check('When `appendix` is false, `--other` is included.'),undefined);
 const inverse=input();
 inverse.excerpts.lines[0].text="def extra = appendix ? '' : '--quiet'";
 assert.equal(check('When `appendix` is true, `--quiet` is passed.',inverse)?.code,'SOURCE_CONTRACT');
 assert.equal(check('When `appendix` is false, `--quiet` is passed.',inverse),undefined);
 inverse.excerpts.lines[2].text='render --quiet ${extra}';
 assert.equal(check('When `appendix` is true, `--quiet` is passed.',inverse),undefined);
});

test('a declared path used in the script contradicts exclusive input and access denials',()=>{
 const only='The `RENDER` stage operates only on the source items it’s handed.';
 const denial='The `RENDER` process has no access to the `directory`.';
 for(const claim of [only,denial]){
  const wrong=check(claim);
  assert.equal(wrong?.code,'SOURCE_CONTRACT');
  assert.deepEqual(wrong?.authority,{path,sha256,line:11});
  assert.match(wrong?.expected??'',/path directory/);
  assert.match(wrong?.expected??'',/find -L \$\{directory\}/);
  assert.equal(check(claim.replace('RENDER','OTHER')),undefined);
 }
 assert.equal(check('The `RENDER` process has no access to the original files.'),undefined);
 assert.equal(check('The `RENDER` process has no access to the index.'),undefined,'no guessed synonyms');
 assert.equal(check('The `RENDER` stage only summarizes the items.'),undefined);
 assert.equal(check('The `RENDER` stage receives only directory and items.'),undefined);
 const incomplete=input();
 incomplete.excerpts.lines[1].owner='OTHER';
 assert.equal(check(only,incomplete),undefined);
 assert.equal(check(denial,incomplete),undefined);
});

test('only delivered, owner-matched lines qualify from actual synthetic source projection',async t=>{
 const home=await mkdtemp(join(tmpdir(),'discussion-interface-'));
 t.after(()=>rm(home,{recursive:true,force:true}));
 const source=[
  'process RENDER {','  input:','  path items','  path directory','  val(appendix)','  output:',
  '  path "all", emit: complete','  path "chosen", emit: selected','  script:',
  '  def extra = appendix ? "--add ${prefix}.extra" : ""','  """',
  '  base=`find -L ${directory} -name "*.ref"`','  render \\\\','      --items ${items} \\\\','      ${extra} \\\\','      --write all',
  '  """','}'
 ];
 const question=['Explain '+path+'.'];
 await mkdir(join(home,dirname(path)),{recursive:true});
 async function project(lines:string[]){
  await writeFile(join(home,path),lines.join('\n')+'\n');
  const grounding=new DiscussionGrounding(home,home,question);
  const frame=await grounding.frame();
  const excerpts=new DiscussionEvidence(question[0]).packet(frame.boundComponent?.path,grounding.snippets.get(path),new Set());
  const {packet,visible}=projectDiscussion(frame,excerpts,undefined);
  assert.ok(packet.selectedLines?.lines.length);
  return (reply:string)=>reviewDiscussion(reply,visible,question);
 }
 const component=await project(source);
 assert.equal(component('The `RENDER` stage receives only `items`.')?.code,'SOURCE_CONTRACT');
 assert.equal(component('The `appendix` input is a file passed as `--add`.')?.code,'SOURCE_CONTRACT');
 const main=['workflow DISPLAY {',' take: data',' main:',' result = RENDER(data).selected',' collect(RENDER.out.complete)'];
 const claim='The workflow exports `result` from `RENDER.out.complete`.';
 const wrapper=await project([...source,...main,' emit: result','}']);
 assert.equal(wrapper(claim)?.code,'SOURCE_CONTRACT');
 const ambiguous=await project([...source,...main,' result = RENDER.out.complete',' emit: result','}']);
 assert.equal(ambiguous(claim),undefined);
});

test('skip unsupported source scope, uncertain ownership, hypotheses, quotes and examples',()=>{
 const claim='The `RENDER` process has no access to the `directory`.';
 for(const example of [`If disabled, ${claim}`,`> ${claim}`,`Example:\n${claim}`,`Earlier draft:\n\n${claim}`,
  `~~~\n${claim}\n~~~`,`\`\`\`text\n${claim}\n\`\`\``,claim.slice(0,-1)+'?'])assert.equal(check(example),undefined);
 assert.equal(check(claim,input(),'Imagine a different implementation.'),undefined);
 const partial=input();
 partial.packet.parse='PARTIAL';
 assert.equal(check(claim,partial),undefined);
 const wrong=input();
 wrong.excerpts.source='other.nf';
 assert.equal(check(claim,wrong),undefined);
 const ambiguous=input();
 ambiguous.packet.owners.push({...ambiguous.packet.owners[0]});
 assert.equal(check(claim,ambiguous),undefined);
 const omitted=input();
 omitted.packet.owners[0].sections[0].excerptOmitted=true;
 assert.equal(check(claim,omitted),undefined);
});

test('a sole direct input with a Groovy truthiness default is not a null comparison',()=>{
 const f=input();
 const line={owner,line:10,text:'def setting = appendix ?: "brief"'};
 f.excerpts.lines=[line];
 const bad='The default brief applies only if the caller passes null.';
 assert.equal(check(bad,f)?.authority&&check(bad,f)?.code,'SOURCE_CONTRACT');
 assert.equal(check('The default brief applies if the value is null.',f),undefined);
 assert.equal(check('The default brief applies only if the caller passes null or false.',f),undefined);
 assert.equal(check(bad.replace('brief','short'),f),undefined);
 line.text='def setting = appendix == null ? "brief" : appendix';
 assert.equal(check(bad,f),undefined);
});
