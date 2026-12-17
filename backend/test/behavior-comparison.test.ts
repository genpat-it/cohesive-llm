import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir,mkdtemp,writeFile,rm,readFile} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {canonicalObservations} from '../src/reference-comparison.ts';
import {compareBehavior,datasetIdentity,validateBehavioralContract,type BehavioralContract} from '../src/behavior-comparison.ts';
import {config,ROOT} from '../src/config.ts';

const contract:BehavioralContract={version:1,id:'required-behavior-v1'};
const data=(endpoints:Record<string,any[]>)=>({endpoints});

test('required behavior accepts extras, aliases and extra metadata without rewriting the strict score',async()=>{
 const reference=data({results:[{sample:'A',count:2}]}),candidate=data({deliveries:[{sample:'A',count:2,provenance:'measured'}],audit:['useful extra']});
 const result=await compareBehavior(reference,candidate,contract);
 assert.equal(result.status,'PASS');assert.equal(result.strictReference,'FAIL');assert.equal(result.checks[0].candidate,'deliveries');
 assert.deepEqual(result.extraOutputs.map(o=>[o.name,o.accepted,o.benefit]),[['audit',true,'UNASSESSED']]);
 assert.equal((await compareBehavior(reference,candidate,{...contract,allowExtraOutputs:false})).status,'FAIL');
 assert.equal((await compareBehavior(reference,candidate,{...contract,allowOutputAliases:false})).status,'FAIL');
 // An extra output must not hide an incorrect output already bound to the role.
 assert.equal((await compareBehavior(reference,data({...candidate.endpoints,results:[]}),contract)).status,'FAIL');
});

test('aliases respect reserved named roles even when different artifact kinds have identical stub bytes',async()=>{
 const file=(name:string)=>({type:'Path',name,bytes:0,sha256:'empty'});
 const ref=data({archives:[file('report.zip')],html:[file('report.html')]});
 const renamed=data({zip:[file('report.zip')],html:[file('report.html')],audit:['extra']});
 const result=await compareBehavior(ref,renamed,contract);
 assert.equal(result.status,'PASS');assert.equal(result.checks[0].candidate,'zip');
 assert.equal((await compareBehavior(data({archives:ref.endpoints.archives}),renamed,contract)).status,'PASS');
 const duplicated=await compareBehavior(data({archives:ref.endpoints.archives}),data({...renamed.endpoints,otherZip:[file('other.zip')]}),contract);
 assert.equal(duplicated.status,'PASS');assert.equal(duplicated.checks[0].equivalentCandidates?.length,2);
 assert.equal((await compareBehavior(ref,data({archives:[file('wrong.html')],html:[file('report.html')]}),contract)).status,'BLOCKED');
});

test('whole-output assignment preserves distinct required roles without greedy false alarms',async()=>{
 const c:BehavioralContract={version:1,id:'overlapping-roles',outputs:[{role:'approximate',reference:'a',rule:{kind:'number',absoluteTolerance:0.1}},{role:'exact',reference:'b',rule:{kind:'number'}}]};
 const ref=data({a:[0.05],b:[0]});
 assert.equal((await compareBehavior(ref,data({first:[0],second:[0.1]}),c)).status,'PASS');
 assert.equal((await compareBehavior(ref,data({only:[0]}),c)).status,'FAIL');
});

test('declared semantic roles accept tuple/object layout and numeric differences but retain ownership and multiplicity',async()=>{
 const c:BehavioralContract={version:1,id:'delivery-roles-v1',outputs:[{role:'delivery',reference:'results',candidate:'deliveries',rule:{kind:'record',fields:[
  {role:'sample',reference:[0],candidate:['sample'],rule:{kind:'literal'}},
  {role:'mates',reference:[1],candidate:['files'],rule:{kind:'array',item:{kind:'literal'}}},
  {role:'measurement',reference:[2],candidate:['score'],rule:{kind:'number',absoluteTolerance:0.001}}
 ]}}]};
 const ref=data({results:[['A',['A_R1','A_R2'],10],['B',['B_R1','B_R2'],20]]});
 const rows=[{sample:'B',files:['B_R1','B_R2'],score:20.0001},{sample:'A',files:['A_R1','A_R2'],score:9.9999,notes:'extra'}];
 assert.equal((await compareBehavior(ref,data({deliveries:rows}),c)).status,'PASS');
 const wrongMates=structuredClone(rows);wrongMates[0].files.reverse();
 assert.equal((await compareBehavior(ref,data({deliveries:wrongMates}),c)).status,'FAIL');
 const mispaired=structuredClone(rows);[mispaired[0].files,mispaired[1].files]=[mispaired[1].files,mispaired[0].files];
 assert.equal((await compareBehavior(ref,data({deliveries:mispaired}),c)).status,'FAIL');
 assert.equal((await compareBehavior(ref,data({deliveries:[rows[0],rows[0]]}),c)).status,'FAIL');
 assert.equal((await compareBehavior(ref,data({deliveries:[rows[0]]}),c)).status,'FAIL');
 const badNumber=structuredClone(rows);badNumber[0].score=21;
 assert.equal((await compareBehavior(ref,data({deliveries:badNumber}),c)).status,'FAIL');
});

test('unexplained different values are uncertain, not a literal-reference scientific failure or an unproved pass',async()=>{
 const result=await compareBehavior(data({result:[10]}),data({result:[12]}),contract,{sourceHash:'s',projectHash:'p',mode:'stub',graph:{sourceHash:'s',projectHash:'p',detail:'same graph topology'}});
 assert.equal(result.strictReference,'FAIL');assert.equal(result.status,'BLOCKED');
 assert.match(result.checks[0].detail,/approved equivalence rule/);
 assert.equal(result.graphEvidence?.authority,'Supporting source/dataflow evidence; never an equivalence verdict');
 assert.throws(()=>validateBehavioralContract({version:1,id:'bad',outputs:[{role:'x',reference:'x',rule:{kind:'number',absoluteTolerance:-1}}]}),/tolerance/);
});

test('numeric multiset matching does not greedily lose an available one-to-one assignment',async()=>{
 const c:BehavioralContract={version:1,id:'numeric',outputs:[{role:'n',reference:'n',rule:{kind:'number',absoluteTolerance:0.1}}]};
 assert.equal((await compareBehavior(data({n:[0,0.1]}),data({n:[0.05,-0.05]}),c)).status,'PASS');
 assert.equal((await compareBehavior(data({n:[0,0.1]}),data({n:[0.05,-0.05]}),{...c,outputs:[{...c.outputs![0],ordered:true}]})).status,'FAIL');
});

test('renamed ordered streams retain actual arrival instead of passing a sorted alias',async()=>{
 const observation=(output:string,values:any[])=>({status:'OBSERVED',directory:'/unused',execution:{status:'PASS'},observations:[{output,values}]});
 const ref=await canonicalObservations(observation('results',['A','B']),['results']);
 const reversed=await canonicalObservations(observation('renamed',['B','A']));
 const c:BehavioralContract={version:1,id:'ordered',outputs:[{role:'ordered delivery',reference:'results',ordered:true,rule:{kind:'literal'}}]};
 assert.equal((await compareBehavior(ref,reversed,c)).status,'FAIL');
 assert.equal((await compareBehavior(ref,await canonicalObservations(observation('renamed',['A','B'])),c)).status,'PASS');
 const old={...reversed,arrivalEndpoints:undefined};
 assert.equal((await compareBehavior(ref,old,c)).status,'BLOCKED');
});

test('a failed reusable-boundary obligation still fails even when extras and main outputs match; stale evidence cannot pass',async()=>{
 const a=data({inventory:[['A','B']]}),b=data({...a.endpoints,trimmed:['extra']});
 const identity={sourceHash:'source',projectHash:'project',mode:'stub'};
 const check={...identity,id:'raw-input-module',status:'FAIL' as const,detail:'Two raw inputs emitted zero inventories'};
 const failed=await compareBehavior(a,b,contract,{...identity,checks:[check]});
 assert.equal(failed.outputStatus,'PASS');assert.equal(failed.status,'FAIL');assert.equal(failed.extraOutputs[0].accepted,true);
 const stale=await compareBehavior(a,b,contract,{...identity,checks:[{...check,status:'PASS',sourceHash:'old'}]});
 assert.equal(stale.status,'BLOCKED');assert.equal(stale.obligations[0].status,'BLOCKED');
});

test('dataset identities accept source-supported receipt encodings without erasing execution-ID roles',async()=>{
 assert.equal(datasetIdentity('DS42'),'DS42');assert.equal(datasetIdentity('261012-42-1PP_trimming-fastp'),'DS42');
 assert.equal(datasetIdentity('271101-42-1PP_trimming-other'),'DS42');
 assert.notEqual(datasetIdentity('261012-43-1PP_trimming-fastp'),'DS42');
 assert.throws(()=>datasetIdentity('unknown'));assert.throws(()=>datasetIdentity(['DS42']));
 const literal:BehavioralContract={version:1,id:'execution',outputs:[{role:'execution',reference:'execution',rule:{kind:'literal'}}]};
 assert.equal((await compareBehavior(data({execution:['261012-42-1PP_trimming-fastp']}),data({execution:['DS42']}),literal)).status,'FAIL');
});

test('declared supplemental members retain every required member and never authorize extra samples by default',async()=>{
 const c:BehavioralContract={version:1,id:'paired-plus-supplement',outputs:[{role:'files',reference:'files',rule:{kind:'array',item:{kind:'literal'},allowAdditionalItems:true}}]};
 assert.equal((await compareBehavior(data({files:[['R1','R2']]}),data({files:[['R1','R2','unpaired']]}),c)).status,'PASS');
 assert.equal((await compareBehavior(data({files:[['R1','R2']]}),data({files:[['R2','R1','unpaired']]}),c)).status,'FAIL');
 assert.equal((await compareBehavior(data({files:[['R1','R2']]}),data({files:[['R1','unpaired']]}),c)).status,'FAIL');
 assert.equal((await compareBehavior(data({files:[['R1','R2']]}),data({files:[['R1','R2'],['other sample']]}),c)).status,'FAIL');
});

test('semantic artifact codecs recognize different serialization and names while preserving scientific content',async()=>{
 const root=await mkdtemp(join(tmpdir(),'izs-behavior-'));
 async function observed(name:string,text:string){const path=join(root,'project',name);await mkdir(join(root,'project'),{recursive:true});await writeFile(path,text);return canonicalObservations({status:'OBSERVED',directory:root,execution:{status:'PASS'},observations:[{output:'sequences',values:[{__path:path}]}]});}
 try{
  const ref=await observed('original.fa','>A\nACGT\nNN\n>B\nTT\n');
  const same=await observed('different-name.fasta','>B\nTT\n>A\nACGTNN\n');
  const c:BehavioralContract={version:1,id:'sequence-content',outputs:[{role:'sequences',reference:'sequences',rule:{kind:'artifact',format:'fasta',order:'multiset'}}]};
  const result=await compareBehavior(ref,same,c);assert.equal(result.strictReference,'FAIL');assert.equal(result.status,'PASS');
  await writeFile(join(root,'project','different-name.fasta'),'>B\nTT\n>A\nCHANGED\n');
  assert.equal((await compareBehavior(ref,same,c)).status,'BLOCKED');
  await writeFile(join(root,'project','different-name.fasta'),'>B\nTT\n>A\nACGTNN\n');
  assert.equal((await compareBehavior(ref,same,{...c,outputs:[{...c.outputs![0],rule:{...c.outputs![0].rule!,order:'ordered'}}]})).status,'FAIL');
  assert.equal((await compareBehavior(ref,await observed('wrong.fa','>A\nACGTNA\n>B\nTT\n'),c)).status,'FAIL');
  assert.equal((await compareBehavior(ref,await observed('duplicated.fa','>A\nACGTNN\n>A\nACGTNN\n'),c)).status,'FAIL');
  const byteRef=await observed('one.fa','>A\nACGT\n'),renamed=await observed('two.fa','>A\nACGT\n');
  assert.equal((await compareBehavior(byteRef,renamed,contract)).status,'PASS');
  assert.equal((await compareBehavior(byteRef,renamed,{version:1,id:'filename-contract',outputs:[{role:'sequences',reference:'sequences',rule:{kind:'literal'}}]})).status,'FAIL');
 }finally{await rm(root,{recursive:true,force:true});}
});

test('a malformed declared reference field blocks comparison without blaming a conforming candidate',async()=>{
 const contract:BehavioralContract={version:1,id:'typed-records',outputs:[{role:'delivery',reference:'rows',
  rule:{kind:'record',preserveUnselected:true,fields:[
   {role:'label',reference:[0],candidate:[0],rule:{kind:'string'}},
   {role:'files',reference:[1],candidate:[1],rule:{kind:'array',item:{kind:'string'}}},
  ]}}]};
 const good=data({rows:[['A',['file.txt']]]});
 const swapped=data({rows:[[['file.txt'],'A']]});
 const blocked=await compareBehavior(swapped,good,contract);
 assert.equal(blocked.status,'BLOCKED');
 assert.match(blocked.checks[0].detail,/Reference view could not establish the declared role/);
 assert.equal((await compareBehavior(good,swapped,contract)).status,'FAIL');
 assert.equal((await compareBehavior(good,good,contract)).status,'PASS');
});
