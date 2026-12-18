import { runAgent } from './agent.ts';
import { validate } from './nextflow.ts';
import { diagram } from './lsp.ts';
import { checkSpec,witnessProject } from './witness.ts';
import { mkdir } from 'node:fs/promises';
import { config } from './config.ts';
import {knowledgeMode} from './knowledge-mode.ts';
import {controllerMode} from './controller-mode.ts';
import {WorkflowIntentLedger} from './workflow-intent.ts';
import {WorkflowVerifier} from './workflow-verification.ts';
import {files} from './files.ts';
import type {ObserverFixturePin} from './observe.ts';
export interface WorkerRequest { kind:'chat'|'validate'|'diagram'|'witness'|'verify'; prompt?:string;scientistRequest?:string; cwd:string;state:string;sessionId:string;options?:any;observerFixturePins?:readonly ObserverFixturePin[] }
export async function execute(request:WorkerRequest,emit:(kind:string,data:unknown)=>void,signal?:AbortSignal){
 await mkdir(request.state,{recursive:true});
 if(request.kind==='chat'){
  const options={cwd:request.cwd,state:request.state,prompt:request.prompt!,emit,signal,...request.options,controllerMode:controllerMode(request.options?.controllerMode??config.controllerMode),scientistRequest:request.scientistRequest??request.options?.scientistRequest??request.prompt!};
  return runAgent({...options,pinnedFixtures:request.observerFixturePins,knowledgeMode:knowledgeMode(request.options??{},process.env,'hybrid')});
 }
 if(request.kind==='verify'){
  const options=request.options??{},goal=options.goal??'functional';
  if(goal!=='stub'&&goal!=='functional')throw Error('Verification goal must be stub or functional');
  if(options.independentChecks!==undefined&&options.trustIndependentChecks!==true)throw Error('independentChecks require the explicit trusted caller field trustIndependentChecks:true');
  const ledger=new WorkflowIntentLedger({state:request.state,publicSources:config.publicSources,entry:options.entry});
  if(options.scientistRequest!==undefined)await ledger.appendRequest(options.scientistRequest);
  if(options.requirements!==undefined)await ledger.recordRequirements(options.requirements);
  const intent=await ledger.read();emit('workflow_requirements',options.entry?{...intent,entry:options.entry}:intent);
  emit('controller_progress',{mode:'staged',entry:options.entry??'main.nf',stage:'verify',detail:'Checking the saved workflow with native execution and scoped artifact checks.'});
  const paramsFile=options.paramsFile??((await files(request.cwd)).some(file=>file.path==='params.json')?'params.json':undefined);
  const verifier=new WorkflowVerifier({cwd:request.cwd,state:request.state,version:options.version??config.nextflow,parser:options.parser??config.parser,goal,paramsFile,entry:options.entry,signal,emit,pinnedFixtures:request.observerFixturePins,execute:async native=>{emit('native_launch',{mode:native.options?.mode,cwd:native.cwd});const result=await validate(native.cwd,native.options?.mode,{...native.options,signal});emit('validation',result);return result;},trustedChecks:options.trustIndependentChecks===true?options.independentChecks:undefined});
  const result=await verifier.verify({intent,compileOnly:options.compileOnly,channelObservation:options.channelObservation,parameters:options.parameters,checks:options.checks,forceRun:options.forceRun});
  emit('controller_progress',{mode:'staged',entry:options.entry??'main.nf',stage:'complete',detail:result.complete?'The independently bound obligations passed.':'Verification finished with the scope and remaining obligations shown in the result.'});return result;
 }
 if(request.kind==='validate'){const result=await validate(request.cwd,request.options?.mode??'lint',{...request.options,signal});emit('validation',result);return result;}
 if(request.kind==='diagram'){const result=await diagram(request.cwd,request.options?.path??'main.nf');emit('diagram',result);return result;}
 const spec=checkSpec(request.options?.specification);const result=await witnessProject(request.cwd,spec,{...request.options,signal});emit('witness',result);return result;
}
if(process.argv[1]?.endsWith('/worker.ts')){
 let input='';for await(const chunk of process.stdin)input+=chunk;
 const abort=new AbortController();process.on('SIGTERM',()=>abort.abort());process.on('SIGINT',()=>abort.abort());
 const emit=(kind:string,data:unknown)=>process.stdout.write('IZS_EVENT '+JSON.stringify({kind,data})+'\n');
 try{const result=await execute(JSON.parse(input),emit,abort.signal);emit('result',result);}catch(e:any){emit('error',{message:e.message});process.exitCode=1;}
}
