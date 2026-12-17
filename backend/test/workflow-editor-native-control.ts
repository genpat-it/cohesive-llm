import assert from 'node:assert/strict';
import {mkdir,mkdtemp,realpath,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {diagramCatalog,diagramOperators,operatorSuffix} from '../src/diagram-operators.ts';
import {isolatedNextflow} from './isolated-nextflow.ts';
import type {SyntaxParser} from '../../shared/types.ts';
import {observeProject} from '../src/observe.ts';

export async function voluntaryBuildControl(version:string,parser:SyntaxParser) {
  const state=await realpath(await mkdtemp(join(tmpdir(),'studio-native-operator-')));
  const cwd=join(state,'project');
  await mkdir(cwd);
  try{
    await writeFile(join(cwd,'records.csv'),'id,value\nA,3\n');
    await writeFile(join(cwd,'sequence.fa'),'>sampleA\nACG\n');
    await writeFile(join(cwd,'reads.fq'),'@id\nAC\n+\nII\n');
    const fixtures:Record<string,{input:string;peer?:string;fields?:Record<string,string|number|boolean>;result?:string[]}> = {
      map:{input:"channel.of(['A',3], ['B',8])",result:['A','B']},
      filter:{input:"channel.of('A','B','A')",result:['A','A']},
      flatMap:{input:"channel.of(['R1','R2'], ['R3'])",result:['R1','R2','R3']},
      flatten:{input:"channel.of([['A'],'B'],'C')",result:['A','B','C']},
      unique:{input:"channel.of('A','B','A')",result:['A','B']},
      branch:{input:"channel.of('A','B')"},
      multiMap:{input:"channel.of(['A',3],['B',8])"},
      first:{input:"channel.of('B','A')",result:['B']},
      last:{input:"channel.of('B','A')",result:['A']},
      until:{input:"channel.of('B','A','C')",result:['B']},
      buffer:{input:'channel.of(1,2,3)',result:['[1, 2]']},
      collate:{input:'channel.of(1,2,3)',result:['[1, 2]','[3]']},
      join:{input:"channel.of(['A',1],['B',3])",peer:"channel.of(['A',2],['C',4])",result:['[A, 1, 2]']},
      cross:{input:"channel.of(['L','A',1],['L','B',3])",peer:"channel.of(['R','A',2],['R','C',4])",fields:{matchField:'1'},result:['[[L, A, 1], [R, A, 2]]']},
      combine:{input:"channel.of(['A',1],['B',3])",peer:"channel.of(['A',2],['A',4])",result:['[A, 1, 2]','[A, 1, 4]']},
      concat:{input:"channel.of('A','B')",peer:"channel.of('C')",result:['A','B','C']},
      mix:{input:"channel.of('A','B')",peer:"channel.of('C')"},
      merge:{input:"channel.of('A','B')",peer:'channel.of(1)',result:['[A, 1]']},
      groupTuple:{input:"channel.of(['A','R1'],['A','R2'])",result:['[A, [R1, R2]]']},
      transpose:{input:"channel.of(['A',[1, 2],[8]])",result:['[A, 1, 8]']},
      collect:{input:"channel.of(['A',1],['B',2])",result:['[[A, 1], [B, 2]]']},
      reduce:{input:'channel.of(1,2,3)',result:['6']},
      splitCsv:{input:"channel.fromPath('records.csv')",result:['[id:A, value:3]']},
      splitFasta:{input:"channel.fromPath('sequence.fa')",result:['sampleA:ACG']},
      splitFastq:{input:"channel.fromPath('reads.fq')"},
      collectFile:{input:"channel.of('A','B')"},
    };
    const plan=['workflow {'];
    for(const card of diagramOperators){
      const data=fixtures[card.name];
      const symbol='test_'+card.name;
      if(data.peer)plan.push(`  ${symbol}_right = ${data.peer}`);
      plan.push(`  ${symbol} = ${data.input}${operatorSuffix(card,data.fields??{},data.peer?symbol+'_right':undefined)}`);
      if(card.name==='branch'||card.name==='multiMap'){
        for(const label of card.name==='branch'?['selected','other']:['keys','values'])
          plan.push(`  ${symbol}.${label}.view { item -> "STUDIO ${card.name}_${label} \$item" }`);
      }else if(card.name==='collectFile')plan.push(`  ${symbol}.view { item -> "STUDIO ${card.name} \${item.getText().readLines().sort().join(',')}" }`);
      else if(card.name==='splitFasta')plan.push(`  ${symbol}.view { item -> "STUDIO ${card.name} \${item.id}:\${item.seqString}" }`);
      else plan.push(`  ${symbol}.view { item -> "STUDIO ${card.name} \$item" }`);
    }
    plan.push(`  channel.of('sample').multiMap {
    original: it
    transformed: it.toUpperCase()
  }.mix().view { item -> "STUDIO bundleMix $item" }`);
    plan.push(`  channel.of(1,2).map { v -> v == 2 ? null : v }.view { v -> "STUDIO legacyNull $v" }`);
    plan.push(`  channel.of('X').filter { v -> v == 'Y' }.view { v -> "STUDIO emptyFilter $v" }`);
    plan.push('}');
    await writeFile(join(cwd,'main.nf'),plan.join('\n')+'\n');
    const native=await isolatedNextflow(cwd,join(state,'native'),{version,parser,mode:'functional'});
    assert.equal(native.status,'PASS',[native.stderr,native.stdout,JSON.stringify(native.findings)].join('\n'));
    const output=new Map<string,string[]>();
    for(const line of native.stdout.split('\n')){
      const match=line.match(/^STUDIO (\w+) (.*)$/);
      if(!match)continue;
      if(!output.has(match[1]))output.set(match[1],[]);
      output.get(match[1])!.push(match[2]);
    }
    for(const [name,stated] of Object.entries(fixtures)){
      if(name==='branch'){
        assert.deepEqual(output.get('branch_selected'),['A']);assert.deepEqual(output.get('branch_other'),['B']);
      }else if(name==='multiMap'){
        assert.deepEqual(output.get('multiMap_keys'),['A','B']);assert.deepEqual(output.get('multiMap_values'),['3','8']);
      }else if(name==='mix')assert.deepEqual(output.get(name)?.slice().sort(),['A','B','C']);
      else if(name==='collectFile')assert.deepEqual(output.get(name),['A,B']);
      else if(name==='combine')assert.deepEqual(output.get(name)?.slice().sort(),stated.result);
      else if(stated.result)assert.deepEqual(output.get(name),stated.result,name+'\n'+native.stdout);
      else assert.ok(output.get(name)?.length,name+'\n'+native.stdout);
    }
    assert.deepEqual(output.get('legacyNull'),['1']);
    assert.deepEqual(output.get('bundleMix')?.slice().sort(),['SAMPLE','sample']);
    assert.equal(output.has('emptyFilter'),false);
    const observable=`workflow DELIVERY {
  take:
  samples
  main:
  selected = samples.filter { item -> item > 25 }
  firstSelected = selected.first()
  unavailable = samples.filter { item -> item > 100 }.first()
  emit:
  retained = selected
  first = firstSelected
  absent = unavailable
}
workflow {
  DELIVERY(channel.of(10,20,33))
}
`;
    await writeFile(join(cwd,'main.nf'),observable);
    const evidence=await observeProject(cwd,{entry:'main.nf',version,parser,trace:true,evidenceRoot:join(state,'observation'),
      execute:(request,signal)=>isolatedNextflow(request.cwd,request.state,request.options,signal)});
    assert.equal(evidence.status,'OBSERVED',JSON.stringify(evidence.execution?.findings??evidence.blockingIssue));
    assert.deepEqual(Object.fromEntries(evidence.observations.map((port:{output:string;values:unknown[]})=>[port.output,port.values])),{retained:[33],first:[33],absent:[]});
    if(parser==='v1'){
      await writeFile(join(cwd,'legacy-emit.nf'),`workflow DELIVERY {
  take: items
  emit:
  rows
  rows = items.map { item -> [item] }
}
workflow {
  DELIVERY(channel.of('sample'))
  DELIVERY.out.rows.view { row -> "STUDIO legacyEmit $row" }
}
`);
      const legacy=await isolatedNextflow(cwd,join(state,'legacy'),{entry:'legacy-emit.nf',version,parser,mode:'functional'});
      assert.equal(legacy.status,'PASS',[legacy.stdout,legacy.stderr].join('\n'));
      assert.match(legacy.stdout,/STUDIO legacyEmit \[sample\]/);
    }
    if(parser==='v2'){
      const typed=await diagramCatalog(version,true);
      const field=operatorSuffix(typed.find(item=>item.name==='map')!,{field:'score'});
      const select=operatorSuffix(typed.find(item=>item.name==='filter')!,{field:'',comparison:'>=',value:'4'});
      await writeFile(join(cwd,'typed.nf'),`nextflow.enable.types = true
workflow {
  rows = channel.of(record(id: 'A', score: 3), record(id: 'B', score: 8))
  rows${field}${select}.view { v -> "STUDIO typedFields $v" }
  channel.of(1,2).map { v -> v == 2 ? null : v }.view { v -> "STUDIO typedNull $v" }
}
`);
      const observed=await isolatedNextflow(cwd,join(state,'typed'),{version,parser,entry:'typed.nf',mode:'functional'});
      assert.equal(observed.status,'PASS',[observed.stderr,observed.stdout,JSON.stringify(observed.findings)].join('\n'));
      assert.match(observed.stdout,/^STUDIO typedFields 8$/m);
      assert.match(observed.stdout,/^STUDIO typedNull null$/m);
    }
  }finally{await rm(state,{recursive:true,force:true});}
}
