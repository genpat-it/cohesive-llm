import test from 'node:test';
import assert from 'node:assert/strict';
import type {EditorEvidence,EditorNode,EditorSource} from '../../shared/workflow-editor.ts';
import {graphLayout} from '../../frontend/src/workflow-layout.ts';
import {branchRoutes,ruleContext,optionSetting,currentSampleNodes,diagramMatches,matchExplanation,previewFiles,previewMatches,evidenceLabel,guideScope,parentGuideScope,recordedIdentifiers,recordMatch,recordPreview,scopeGuide,selectedGuideScope,stepExplanation,stepTitle,type GuideModel} from '../../frontend/src/workflow-guide.ts';
import {diagramOperators} from '../src/diagram-operators.ts';

const source:EditorSource={path:'main.nf',line:1,start:0,end:1,sha256:'source'};
const createNode=(id:string,kind:EditorNode['kind'],scope='main',extras:Partial<EditorNode>={}):EditorNode=>
  ({id,label:id,symbol:id,kind,scope,source,inputs:[],outputs:[],...extras});
const createModel=(nodes:EditorNode[]):GuideModel=>({
  entry:'main.nf',root:'main',nodes,edges:[],operators:diagramOperators,
  scopes:['main','work'].map(id=>({id,label:id,source,components:[]})),
});

test('unwraps one analysis call while retaining the other entry points and called outputs',()=>{
  const shell=createModel([
    createNode('map','operator'),createNode('WORK','component','main',{expand:'work'}),
    createNode('records','output','work'),
  ]);
  assert.equal(guideScope(shell),'work');
  assert.equal(selectedGuideScope(shell),'work');
  assert.equal(selectedGuideScope(shell,'missing'),'work');
  assert.equal(selectedGuideScope(shell,'main'),'main');
  assert.equal(parentGuideScope(shell,'work'),'main');
  assert.equal(parentGuideScope(shell,'main','work'),undefined);
  shell.nodes.push(createNode('other_method','component'));
  assert.equal(guideScope(shell),'main');
  assert.equal(selectedGuideScope(shell,'work'),'work');
  assert.equal(scopeGuide(shell,'main').outputs[0].id,'records');
  shell.nodes.push(createNode('exposed_result','output'));
  assert.deepEqual(scopeGuide(shell,'main').outputs.map(port=>port.id),['exposed_result']);
});

test('explains exact source comparisons, preserves complex code and distinguishes delivery order from task order',()=>{
  const model=createModel([]);
  const filter=createNode('filter','operator','work',{sourceRule:{body:'{ riscd, files, ds -> ds == primary_dataset }'}});
  assert.equal(stepExplanation(model,filter).description,'Keeps the entire record when field 3 (ds) equals primary dataset.');
  filter.sourceRule={body:'{ row -> arbitraryFn(row) }'};
  assert.equal(stepExplanation(model,filter).rule,'{ row -> arbitraryFn(row) }');
  assert.match(stepExplanation(model,filter).description,/rule is true/);
  const keyed=createNode('join','operator','work',{sourceRule:{arguments:[{name:'by',expression:'[0, 1]'},{name:'failOnMismatch',expression:'true'}]}});
  assert.match(stepExplanation(model,keyed).description,/rejects unmatched keys.*field 1, field 2 in that order/);
  assert.match(stepExplanation(model,createNode('concat','operator')).description,/Upstream tools can run independently/);
  assert.equal(stepTitle(createNode('custom','component','work',{symbol:'fastp'})),'Custom');
  const definition={...source,path:'izs/steps/step_1PP_trimming__fastp.nf'};
  assert.equal(stepTitle(createNode('my_trimmer','component','work',{definition,declarationName:'step_1PP_trimming__fastp'})),'Trim reads with fastp');
  assert.equal(stepTitle(createNode('fastqc','component','work',{definition})),'Check reads with FastQC');
  assert.equal(stepTitle(createNode('sample_reads_check','component','work',{definition})),'Sample reads check');
});

test('separates dataset filename matches from actual record identifiers',()=>{
  const row=['run-123',{__path:'/tmp/DS999992-lane01_R1.fastq.gz'}];
  assert.equal(recordMatch(row,'DS999992'),'filename');
  assert.equal(recordMatch(row,'DS99999'),undefined);
  assert.equal(recordMatch(row,'run-123'),'exact');
  assert.equal(recordMatch([...row,{ds:'DS999992'}],'DS999992'),'exact');
});

test('record search includes both deliveries but a filename alone cannot highlight a current sample',()=>{
  const pair=[['run-a',{__path:'/private/study/DS777_left.txt'}],['run-b',{__path:'C:\\study\\DS777_right.txt'}]];
  const evidence:EditorEvidence={
    freshness:'current',mode:'stub',native:'PASS',observation:'OBSERVED',scope:'',behavior:'PASS',receipts:[],
    outputs:[
      {node:'joined',workflow:'work',port:'joined',count:1,complete:true,rows:[pair]},
      {node:'direct',workflow:'work',port:'direct',count:1,complete:true,rows:[[{meta:{dataset_id:'DS777'}},'other']]},
    ],
  };
  assert.deepEqual(recordedIdentifiers(evidence),['run-a','DS777','run-b']);
  assert.equal(recordMatch(pair,'DS777'),'filename');
  assert.equal(recordMatch(pair,'DS77'),undefined);
  assert.equal(recordMatch(pair,'run-b'),'exact');
  assert.deepEqual(JSON.parse(recordPreview(pair)),[['run-a',{file:'DS777_left.txt'}],['run-b',{file:'DS777_right.txt'}]]);
  assert.deepEqual([...currentSampleNodes(evidence,'DS777')],['direct']);
  assert.deepEqual([...currentSampleNodes(evidence,'run-b')],[]);
  assert.deepEqual([...currentSampleNodes(evidence,'run-a')],[]);
  evidence.freshness='earlier';
  assert.equal(currentSampleNodes(evidence,'DS777').size,0);
  assert.equal(evidenceLabel(evidence),'Earlier or unqualified evidence · stub');
  evidence.imported=true;
  assert.equal(evidenceLabel(evidence),'Imported · earlier stub run');
  assert.equal(currentSampleNodes(evidence,'run-a').size,0);
  assert.equal(evidenceLabel({...evidence,mode:'functional'}),'Imported · earlier workflow run');
});

test('preview placeholders cannot become selectable or confirmed identifiers',()=>{
  const rows=['Record exceeds the preview limit.','[path omitted]'];
  const evidence:EditorEvidence={
    freshness:'current',native:'PASS',observation:'OBSERVED',scope:'',behavior:'PASS',receipts:[],
    outputs:[{node:'preview',workflow:'work',port:'preview',count:rows.length,complete:true,rows}],
  };
  assert.deepEqual(recordedIdentifiers(evidence),[]);
  for(const query of rows){
    assert.equal(recordMatch(rows,query),undefined);
    assert.equal(currentSampleNodes(evidence,query).size,0);
  }
});

test('the diagram marks matching filenames without attributing another file or a current path to the query',()=>{
  const row=[['run-a',{__path:'/old/work/DS12-left.txt'}],['run-b',{__path:'DS123-right.txt'}]];
  const evidence:EditorEvidence={freshness:'earlier',imported:true,native:'PASS',observation:'OBSERVED',scope:'',behavior:'UNVERIFIED',receipts:[],
    outputs:[{node:'out',workflow:'w',port:'joined',count:1,complete:true,rows:[row]}]};
  assert.deepEqual(previewFiles(row,'DS12'),[{name:'DS12-left.txt',matched:true},{name:'DS123-right.txt',matched:false}]);
  assert.equal(previewMatches(evidence,'DS12').get('out'),'Earlier filename');
  assert.equal(previewMatches(evidence,'run-b').get('out'),'Earlier value');
  assert.equal(previewMatches(evidence,'DS1').size,0);
  assert.equal(currentSampleNodes(evidence,'DS12').size,0);
});

test('only explicit primary sample fields qualify current deliveries, independent of lookup hints',()=>{
  const values:unknown[]=[17,['17','other'],{id:'17'},[{}, {dataset:'17'}],{nested:{sample:'17'}},{sampleId:'17'},[{meta:{dataset_id:17}},'other']];
  const evidence:EditorEvidence={freshness:'current',native:'PASS',observation:'OBSERVED',scope:'',behavior:'PASS',receipts:[],
    outputs:values.map((row,index)=>({node:String(index),workflow:'work',port:'out'+index,count:1,complete:true,rows:[row]}))};
  for(const row of values)assert.equal(recordMatch(row,'17'),'exact');
  assert.equal(matchExplanation(values[0],'17'),'Match in a record value or key');
  assert.equal(matchExplanation(values[4],'17'),'Match in a record value or key');
  assert.equal(matchExplanation(values[5],'17'),'Match in a sample or dataset field');
  assert.deepEqual([...currentSampleNodes(evidence,'17')],['5','6']);
  assert.equal(currentSampleNodes({...evidence,imported:true},'17').size,0);
  assert.equal(currentSampleNodes({...evidence,native:'FAIL'},'17').size,0);
  assert.equal(currentSampleNodes({...evidence,observation:'BLOCKED'},'17').size,0);
});

test('lab filenames are searchable by a delimited prefix without substring or directory matches',()=>{
  const file={__path:'/hidden/folder/Batch.2-A04_L003_R1_001.fastq.gz'};
  const evidence:EditorEvidence={freshness:'current',mode:'functional',native:'PASS',observation:'OBSERVED',scope:'',behavior:'PASS',receipts:[],
    outputs:[{node:'out',workflow:'work',port:'out',count:1,complete:true,rows:[file]}]};
  assert.deepEqual(recordedIdentifiers(evidence),['Batch.2-A04']);
  assert.equal(recordMatch(file,'Batch.2-A04'),'filename');
  assert.equal(recordMatch(file,'Batch.2-A0'),undefined);
  assert.equal(recordMatch(file,'folder'),undefined);
  assert.equal(recordMatch(file,'A04'),undefined);
  assert.equal(matchExplanation(file,'Batch.2-A04'),'Match in a delivered filename');
  assert.equal(currentSampleNodes(evidence,'Batch.2-A04').size,0);
  assert.equal(previewMatches(evidence,'Batch.2-A04').get('out'),'Filename match');
});

test('search cues stay in their scope and never attribute a delivery to its parent call',()=>{
  const call=createNode('call','component','main',{expand:'work'});
  const step=createNode('step','component','work');
  const output=createNode('result','output','work');
  const elsewhere=createNode('elsewhere','component','other');
  const model=createModel([call,step,output,elsewhere]);
  model.edges=[{id:'declared',from:'step',out:'out',to:'result',in:'in',editable:true}];
  model.evidence={freshness:'current',native:'PASS',observation:'OBSERVED',scope:'',behavior:'PASS',receipts:[],
    outputs:[{node:output.id,workflow:'work',port:'result',count:1,complete:true,rows:[{sample:'Lab_3'}]}]};
  const scope=(nodes:EditorNode[])=>diagramMatches(model,'Lab_3',graphLayout(nodes,model.edges,false));
  const parent=scope([call]);
  assert.equal(parent.hits.get('call'),'Match inside');
  assert.equal(parent.matched.size,0);
  assert.equal(parent.related.size,0);
  assert.match(parent.caption,/inside a called workflow/);
  const local=scope([step,output]);
  assert.deepEqual([...local.matched],['result']);
  assert.deepEqual([...local.related],['result','step']);
  assert.equal(local.hits.get('result'),'Sample field');
  assert.match(local.caption,/Outlined outputs/);
  assert.match(scope([elsewhere]).caption,/another section/);
  model.evidence.freshness='earlier';
  const historical=scope([step,output]);
  assert.equal(historical.hits.get('result'),'Earlier sample');
  assert.equal(historical.related.size,0);
  assert.match(historical.caption,/Earlier matches/);
  model.evidence.outputs[0].node=undefined;
  assert.match(scope([step,output]).caption,/could not be located/);
  model.evidence.outputs[0].rows=[];
  assert.match(scope([step,output]).caption,/No match/);
});

test('editing starts at the saved option, distinguishes a missing option and rejects ambiguous values',()=>{
 const op=createNode('op','operator','main',{sourceRule:{arguments:[{name:'remainder',expression:'true'},{name:'size',expression:'3'},{name:'by',expression:'params.field'}]}});
 assert.deepEqual(optionSetting(op,'size'),{value:3});
 assert.deepEqual(optionSetting(op,'remainder'),{value:true});
 assert.deepEqual(optionSetting(op,'missing'),{});
 assert.deepEqual(optionSetting(op,'by'),{unknown:true});
 assert.deepEqual(optionSetting({...op,symbol:'cross',sourceRule:{body:'{ rec -> rec[2] }'}},'matchField'),{value:2});
});
test('a table field comparison states the field and the setting without inventing a selected value',()=>{
 const step=createNode('filter','operator','main',{sourceRule:{body:'{ row -> row.batch == selected_batch }'}});
 assert.match(stepExplanation(createModel([step]),step).description,/batch field matches selected_batch/);
});
test('a nested historical delivery is discoverable two levels up with no current sample attribution',()=>{
 const top=createNode('parent','component','main',{expand:'work'});
 const child=createNode('sub','component','work',{expand:'nested'});
 const out=createNode('out','output','nested');
 const model=createModel([top,child,out]);
 model.evidence={freshness:'earlier',imported:true,outputs:[{node:'out',rows:[['LAB-2',4]]}]} as EditorEvidence;
 const focus=diagramMatches(model,'LAB-2',graphLayout([top],[],false));
 assert.equal(focus.hits.get('parent'),'Match inside');assert.equal(focus.matched.size,0);
});

test('a configured buffer illustrates the actual batch width and partial group policy',()=>{
  function explain(size:string,remainder:string,skip=false){
    const args=[{name:'size',expression:size},{name:'remainder',expression:remainder}];
    if(skip)args.push({name:'skip',expression:'1'});
    const op=createNode('buffer','operator','main',{sourceRule:{arguments:args}});
    return stepExplanation(createModel([op]),op);
  }
  assert.match(explain('3','true').description,/sets of 3 and keeps/);
  assert.equal(explain('3','true').example?.output,'[[1,2,3],[4]]');
  assert.equal(explain('2','true').example?.output,'[[1,2],[3,4]]');
  assert.equal(explain('3','false').example?.output,'[[1,2,3]]');
  assert.equal(explain('3','params.keep').example,undefined);
  assert.equal(explain('params.size','true').example,undefined);
  assert.equal(explain('3','false',true).example,undefined);
  assert.equal(explain('10000000','true').example,undefined);
});

test('field rules link to one declared input and its actual caller, never assuming a same-named setting',()=>{
  const input=createNode('cohort','input','work');
  const table=createNode('splitCsv','operator','work');
  const op=createNode('filter','operator','work',{sourceRule:{body:'{ item -> item.group == cohort }'}});
  const call=createNode('call','component','main',{expand:'work',inputs:[{id:'arg',label:'cohort',expression:'params.batch'}]});
  const model=createModel([call,input,table,op]);
  model.settings=[{key:'batch',value:'A',origin:'saved',editable:true,source:{...source,path:'params.json'}}];
  model.tables=[{node:table.id,path:'groups.csv',columns:['group'],count:1,rows:[{group:'A'}]}];
  model.edges=[{id:'link',from:table.id,to:op.id,in:'receiver',out:'self',editable:false}];
  assert.equal(ruleContext(model,op)?.table?.rows[0].group,'A');
  assert.equal(ruleContext(model,op)?.setting?.value,'A');
  assert.equal(ruleContext(model,op)?.input,input);
  model.nodes.push({...call,id:'another'});
  assert.equal(ruleContext(model,op)?.setting,undefined);
  model.nodes.pop();
  call.inputs[0].expression='choose(params.batch)';
  assert.equal(ruleContext(model,op)?.setting,undefined);
  model.edges=[];
  assert.equal(ruleContext(model,op)?.table,undefined);
  op.sourceRule={body:'{ cohort -> cohort.group == cohort }'};
  assert.equal(ruleContext(model,op)?.input,undefined);
});

test('branch routes resolve saved defaults through declared inputs and a single wired caller alias',()=>{
  const primary=createNode('primary_id','input','work');
  const reserve=createNode('reserve_id','input','work');
  const alias=createNode('choice','binding','main',{inputs:[{id:'value',label:'Defined by',expression:'params.backup'}],
    outputs:[{id:'self',label:'Value',expression:'choice'}]});
  const call=createNode('desk','component','main',{expand:'work',inputs:[
    {id:'input-1',label:'primary_id',expression:'params.primary_id'},
    {id:'input-2',label:'reserve_id',expression:'choice'}]});
  const body='{\n primary: it[0] == primary_id\n reserve: it[0] == reserve_id\n unexpected: true\n}';
  const branch=createNode('branch','operator','work',{sourceRule:{body},outputs:['primary','reserve','unexpected'].map(label=>({id:label,label}))});
  const m=createModel([primary,reserve,branch,alias,call]);
  m.settings=[['primary_id','DS999992'],['backup','DS999994'],['reserve_id','not-the-argument']].map(([key,value])=>({
    key,value,source,origin:'Default in workflow source',editable:true}));
  const wire={id:'link',from:alias.id,to:call.id,in:'input-2',out:'self',editable:false};
  m.edges=[wire];
  const routes=()=>branchRoutes(m,branch);
  assert.deepEqual(routes().map(r=>[r.label,r.condition]),[
    ['primary','First field equals "DS999992"'],['reserve','First field equals "DS999994"'],['unexpected','Otherwise']]);
  assert.equal(routes()[1].setting?.source,source);
  assert.equal(routes()[1].input,reserve);
  m.edges=[];
  assert.equal(routes()[1].setting,undefined);
  m.edges=[wire,{...wire,id:'ambiguous'}];
  assert.equal(routes()[1].setting,undefined);
  m.edges=[wire];
  alias.inputs[0].expression='choose(params.backup)';
  assert.equal(routes()[1].setting,undefined);
  alias.inputs[0].expression='params.backup';
  m.settings[1].editable=false;
  assert.equal(routes()[1].setting,undefined);
  m.settings[1].editable=true;
  m.nodes.push({...call,id:'another'});
  assert.equal(routes()[0].setting,undefined);
  assert.equal(routes()[1].setting,undefined);
  m.nodes.pop();
  m.nodes.splice(m.nodes.indexOf(reserve),1);
  assert.equal(routes()[1].setting,undefined);
  for(const unsupported of ['it[0] != reserve_id','it[0] == reserve_id && allowed(it)','other[0] == reserve_id','true','it[0] == reserve_id\n return it[1]']){
    branch.sourceRule={body:body.replace('it[0] == reserve_id',unsupported)};
    assert.deepEqual(routes(),[]);
  }
});
