import test from 'node:test';
import assert from 'node:assert/strict';
import {ToolProgress,nativeCliFailure} from '../src/tool-progress.ts';

test('durable equivalent reads retain file/content identity across aliases and paging arguments',()=>{
 const turn=(path:string,args:any={},text='same source')=>({message:{content:[{type:'toolCall',name:'read',id:'one',arguments:{path,...args}}]},toolResults:[{toolCallId:'one',content:[{type:'text',text}],isError:false}]});
 const p=new ToolProgress('/project');assert.equal(p.observe('source',turn('main.nf')),undefined);assert.equal(p.observe('source',turn('/project/main.nf')),undefined);assert.equal(p.observe('source',turn('./main.nf',{offset:1,limit:100}))?.repeats,3);
 const changed=new ToolProgress('/project');for(let i=0;i<4;i++)assert.equal(changed.observe('source',turn('main.nf',{offset:i},'new bytes '+i)),undefined);
 const paths=new ToolProgress('/project');for(let i=0;i<4;i++)assert.equal(paths.observe('source',turn('module'+i+'.nf')),undefined);
 assert.equal(p.observe('changed-source',turn('main.nf')),undefined);
});

test('durable temporary capture names are not progress while programs, inputs, directories and output stay distinct',()=>{
 const turn=(name:string,{directory='/tmp/probes',program='javap -c MergeOp.class',query='ldc|String',output='END\n'}={})=>({message:{content:[{type:'toolCall',name:'bash',id:'one',arguments:{command:`cd ${directory} && ${program} > ${name}.txt; grep -E "${query}" ${name}.txt; echo END`}}]},toolResults:[{toolCallId:'one',content:[{type:'text',text:output}],isError:false}]});
 const p=new ToolProgress('/project');assert.equal(p.observe('source',turn('m1')),undefined);assert.equal(p.observe('source',turn('m2')),undefined);assert.equal(p.observe('source',turn('m3'))?.repeats,3);
 for(const variation of ['directory','program','query','output'] as const){const changed=new ToolProgress('/project');for(let i=0;i<4;i++)assert.equal(changed.observe('source',turn('m'+i,{[variation]:{directory:'/tmp/probes'+i,program:'javap -c Input'+i+'.class',query:'new-pattern'+i,output:'new observation '+i}[variation]})),undefined,variation);}
 for(const directory of ['/project','/tmp/unknown directory']){const unrecognized=new ToolProgress('/project');for(let i=0;i<4;i++)assert.equal(unrecognized.observe('source',turn('m'+i,{directory})),undefined);}
 const legacy=new ToolProgress();for(let i=0;i<4;i++)assert.equal(legacy.observe('source',turn('m'+i)),undefined,'legacy policy is retained');
});

test('exact observation cycles redirect while changed source and evidence do not',()=>{
 const p=new ToolProgress(),turn=(tool='bash',text='same')=>({message:{content:[{type:'toolCall',name:tool,id:'one',arguments:{command:'inspect'}}]},toolResults:[{toolCallId:'one',content:[{type:'text',text}]}]});
 assert.equal(p.observe('source',turn()),undefined);assert.equal(p.observe('source',turn()),undefined);assert.equal(p.observe('source',turn())?.repeats,3);
 assert.equal(p.observe('new-source',turn()),undefined);assert.equal(p.observe('new-source',turn('bash','new evidence')),undefined);
 for(let i=0;i<5;i++)assert.equal(p.observe('edited-source-'+i,turn('edit')),undefined);
});

test('byte-identical writes redirect by unchanged state rather than a total call count',()=>{
 const p=new ToolProgress(),turn={message:{content:[{type:'toolCall',name:'write',id:'one',arguments:{path:'main.nf',content:'workflow {}'}}]},toolResults:[{toolCallId:'one',content:[{type:'text',text:'Wrote source'}]}]};
 assert.equal(p.observe('new',turn),undefined);assert.equal(p.observe('new',turn),undefined);assert.equal(p.observe('new',turn),undefined);assert.equal(p.observe('new',turn)?.repeats,3);
 assert.equal(p.observe('changed',turn),undefined);
});

test('native CLI errors remain visible when a shell pipeline masks the exit status',()=>{
 const turn=(command:string)=>({message:{content:[{type:'toolCall',name:'bash',id:'one',arguments:{command}}]},toolResults:[{toolCallId:'one',content:[{type:'text',text:'Missing workflow output parameter: accepted\n'}],isError:false}]});
 assert.ok(nativeCliFailure(turn('nextflow run main.nf | tail -10')));
 assert.ok(nativeCliFailure(turn('java -jar /tools/nextflow-26.04.6.jar run main.nf | tail -10')));
 assert.equal(nativeCliFailure(turn('grep "Missing workflow" old.log')),undefined);
});

test('renamed literal Nextflow probes redirect without conflating changed source, inputs or output',()=>{
 const turn=(name:string,body="Channel.of(1, 2).view()",options='',output='1\n2',quoted=true)=>({
  message:{content:[{type:'toolCall',name:'bash',id:'one',arguments:{command:`cd /tmp/probes && cat > ${name}.nf <<${quoted?"'EOF'":'EOF'}\nnextflow.enable.dsl=2\nworkflow { ${body} }\nEOF\nnextflow run ${name}.nf ${options} | tail -4`}}]},
  toolResults:[{toolCallId:'one',content:[{type:'text',text:`N E X T F L O W  ~  version 26.04.6\nLaunching \`${name}.nf\` [random_${name}] - revision: 123456abcd\n${output}\n`}]}]
 });
 const p=new ToolProgress();
 assert.equal(p.observe('source',turn('test11')),undefined);
 assert.equal(p.observe('source',turn('test12')),undefined);
 assert.equal(p.observe('source',turn('test13'))?.repeats,3);
 assert.equal(p.observe('new-source',turn('test14')),undefined);
 const changed=new ToolProgress();
 for(let i=0;i<4;i++)assert.equal(changed.observe('source',turn('test'+i,`Channel.of(${i}).view()`)),undefined);
 const inputs=new ToolProgress();
 for(let i=0;i<4;i++)assert.equal(inputs.observe('source',turn('test'+i,undefined,'-params-file params'+i+'.json')),undefined);
 const evidence=new ToolProgress();
 for(let i=0;i<4;i++)assert.equal(evidence.observe('source',turn('test'+i,undefined,'','different '+i)),undefined);
 const interpolated=new ToolProgress();
 for(let i=0;i<4;i++)assert.equal(interpolated.observe('source',turn('test'+i,undefined,'','same',false)),undefined);
});

test('renamed literal probes with a local JAR variable and empty filtered failure redirect conservatively',()=>{
 const turn=(name:string,{directory='/tmp',body='channel.of(1).view()',params='params.json',runtime='/tools/nextflow-26.04.6.jar',output='(no output)\n\nCommand exited with code 1',quoted=true,launch=true}={})=>({
  message:{content:[{type:'toolCall',name:'bash',id:'one',arguments:{command:`cat > ${directory}/${name}.nf <<${quoted?"'EOF'":'EOF'}\nworkflow { ${body} }\nEOF\nNF=${runtime}\njava -jar $NF run ${directory}/${launch?name:'different'}.nf --params-file ${params} 2>&1 | grep -E "DIAG|Error|error|Exception"`}}]},
  toolResults:[{toolCallId:'one',content:[{type:'text',text:output}],isError:true}]
 });
 const p=new ToolProgress();assert.equal(p.observe('source',turn('diag5')),undefined);assert.equal(p.observe('source',turn('diag6')),undefined);assert.equal(p.observe('source',turn('diag7'))?.repeats,3);
 for(const variation of ['directory','body','params','runtime','output'] as const){
  const changed=new ToolProgress();
  for(let i=0;i<4;i++){
   const value={directory:'/tmp/'+i,body:`channel.of(${i}).view()`,params:`params${i}.json`,runtime:`/tools/nextflow-${i}.jar`,output:'new evidence '+i}[variation];
   assert.equal(changed.observe('source',turn('diag'+i,{[variation]:value})),undefined,variation);
  }
 }
 for(const variant of [{quoted:false},{launch:false},{runtime:'/tools/other.jar'}]){
  const unknown=new ToolProgress();for(let i=0;i<4;i++)assert.equal(unknown.observe('source',turn('diag'+i,variant)),undefined);
 }
 assert.equal(p.observe('changed-source',turn('diag8')),undefined);
});

test('filtered successful literal probes retain identity without a Launching line',()=>{
 const turn=(name:string,{body='channel.of(1).view()',output='H: ArrayBag [[sample, [[R1, R2]]]]\nI: DataflowVariable(value=null)\n',params='',launch=name}={})=>({
  message:{content:[{type:'toolCall',name:'bash',id:'one',arguments:{command:`cd /tmp/probes && cat > ${name}.nf <<'EOF'\nworkflow { ${body} }\nEOF\n/tools/nextflow run '${launch}.nf' ${params} 2>&1 | grep -E "^(H|I):"`}}]},
  toolResults:[{toolCallId:'one',content:[{type:'text',text:output}],isError:false}]
 });
 const p=new ToolProgress('/project');assert.equal(p.observe('source',turn('t11')),undefined);assert.equal(p.observe('source',turn('t12')),undefined);assert.equal(p.observe('source',turn('t13'))?.repeats,3);
 assert.equal(nativeCliFailure(turn('t13')),undefined,'repetition is not an execution failure');
 const legacy=new ToolProgress();for(let i=0;i<4;i++)assert.equal(legacy.observe('source',turn('legacy'+i)),undefined,'restored legacy policy requires its original launch-line/empty-failure evidence');
 for(const variation of ['body','output','params'] as const){
  const changed=new ToolProgress('/project');for(let i=0;i<4;i++)assert.equal(changed.observe('source',turn('t'+i,{[variation]:{body:`channel.of(${i}).view()`,output:'new observation '+i,params:'-params-file p'+i+'.json'}[variation]})),undefined,variation);
 }
 const embedded=new ToolProgress('/project');for(let i=0;i<4;i++)assert.equal(embedded.observe('source',turn('t'+i,{body:`println 'nextflow run t${i}.nf'`,launch:'different'})),undefined,'heredoc text is not a launch');
 assert.equal(p.observe('changed-source',turn('t14')),undefined);
});

test('different successful reads of identical lines are distinct in the existing Studio redirect guard',()=>{
 const progress=new ToolProgress('/tmp',true);
 const turn=(offset:number)=>({message:{content:[{type:'toolCall',name:'read',id:'r',arguments:{path:'labels',offset}}]},
   toolResults:[{toolCallId:'r',isError:false,content:'same'}]});
 for(const offset of [1,2,3,4,5])assert.equal(progress.observe('rev',turn(offset)),undefined);
 assert.equal(progress.observe('rev',turn(5)),undefined);
 assert.equal(progress.observe('rev',turn(5))?.repeats,3);
});
