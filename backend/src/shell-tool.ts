import {lstat,mkdir} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {relative,resolve} from 'node:path';
import {Type} from 'typebox';
import {createHash} from 'node:crypto';
import {nativeDiagnostic} from './repair-context.ts';
import {decideRepairProbe,type RepairFocus,type VisibleRepairFacts,type ProbeRedirect} from './repair-probes.ts';
import {createBashToolDefinition,createLocalBashOperations,type BashOperations} from '@earendil-works/pi-coding-agent';
import {ROOT,config} from './config.ts';
import {readNativeCaptures,nativeCaptureView,type NativeCapture} from './native-capture.ts';
import {createWorkflowContext} from './workflow-context.ts';
import {stagedView} from './staged-tools.ts';
import type {SyntaxParser,Validation} from '../../shared/types.ts';
import {safePath} from './files.ts';

/** Qualify a simple read-only log lookup only when its project-local root
 * is still absent. An empty shell pipeline by itself proves no absence. */
export async function unavailableLogSearch(command:string,cwd:string){
 const token="(?:[A-Za-z0-9_./-]+|'[A-Za-z0-9_./ -]+'|\"[A-Za-z0-9_./ -]+\")";
 const match=new RegExp(`^\\s*(?:cd\\s+(${token})\\s*&&\\s*)?find\\s+(${token})\\s+-name\\s+(['"]?)(\\.?(?:nextflow)\\.log)\\3(?:\\s+-type\\s+f)?(?:\\s+-newer\\s+${token})?\\s*2>/dev/null(?:\\s*\\|\\s*head\\s+(?:-n\\s+)?-?\\d+)?\\s*$`).exec(command);
 if(!match)return;
 const unquote=(part:string)=>part.replace(/^['"]|['"]$/g,'');
 const directory=match[1]?resolve(cwd,unquote(match[1])):cwd;
 const root=relative(cwd,resolve(directory,unquote(match[2])));
 if(!root||root.startsWith('..'))return;
 try{await lstat(await safePath(cwd,root));}
 catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return {root,filename:match[4]};}
}

export interface StagedShellOptions {
 state:string;version:string;parser:SyntaxParser;
 onProbeDecision?:(decision:Record<string,unknown>)=>void|Promise<void>;
 onNative?:(capture:NativeCapture)=>void|Promise<void>;
 onRepair?:(validation:Validation,capture:NativeCapture)=>unknown|Promise<unknown>;
 lookupAdvice?:(command:string)=>unknown;
 repairFocus?:()=>RepairFocus|undefined;repairIdentity?:()=>string|undefined|Promise<string|undefined>;visibleFacts?:()=>VisibleRepairFacts;onProbeRedirect?:(decision:ProbeRedirect)=>void|Promise<void>;
}
export function shellTool(cwd:string,operations:BashOperations=createLocalBashOperations(),options?:StagedShellOptions){
 const wrapped:BashOperations={exec:(command,directory,execution)=>operations.exec(command,directory,{...execution,timeout:execution.timeout??120})};
 const tool=createBashToolDefinition(cwd,{operations:wrapped});
 tool.description+=' Commands default to a 120-second execution timeout; specify timeout explicitly for a justified longer command. This does not limit model calls.';
 if(!options)return tool;
 tool.parameters=Type.Object({...tool.parameters.properties,investigationQuestion:Type.Optional(Type.String({description:'Optional exact fact question or question ID being investigated; unknown/new questions execute normally.'})),evidenceIds:Type.Optional(Type.Array(Type.String({description:'Optional IDs of facts/evidence already shown for this investigation.'})))}) as typeof tool.parameters;
 const diagnosticHistory=new Map<string,{id:string;count:number}>();
 const prior=new Map<string,{id:string;repair:unknown}>();
 tool.execute=async(id,args,signal,onUpdate,context)=>{
  const investigation=args as typeof args&{investigationQuestion?:string;evidenceIds?:string[]};
  const decision=await decideRepairProbe({command:args.command,cwd:context?.cwd??cwd,investigationQuestion:investigation.investigationQuestion,evidenceIds:investigation.evidenceIds,focus:options.repairFocus?.(),visible:options.visibleFacts?.(),version:options.version,parser:options.parser,resolveExecutionIdentity:options.repairIdentity});
  await options.onProbeDecision?.({toolCallId:id,execute:decision.execute,reason:decision.execute?decision.reason:'Proven visible read-only fact',questionProvided:!!investigation.investigationQuestion?.trim(),evidenceIdsProvided:investigation.evidenceIds?.length??0});
  if(!decision.execute){await options.onProbeRedirect?.(decision);return{content:[{type:'text',text:JSON.stringify(decision)}],details:{executed:false,status:'NOT_EXECUTED',probeRedirect:decision}};}
  const captureRoot=resolve(options.state,'native-bash',randomUUID());await mkdir(captureRoot,{recursive:true});
  const active=createBashToolDefinition(cwd,{operations:wrapped,spawnHook:spawn=>({...spawn,env:{...spawn.env,PATH:[resolve(ROOT,'scripts'),spawn.env.PATH].join(':'),NEXTFLOW_VERSION:options.version,NXF_SYNTAX_PARSER:options.parser,IZS_NATIVE_CAPTURE_DIR:captureRoot,IZS_NATIVE_CAPTURE_NODE:process.execPath,IZS_NATIVE_LOCAL_ONLY:config.localWorker?'1':undefined}})});
  let result:any,error:unknown;
  try{result=await active.execute(id,args,signal,onUpdate,context);}catch(cause){error=cause;}
  const captures=await readNativeCaptures(captureRoot),repairs:unknown[]=[];
  for(const capture of captures){
   const previous=capture.probeIdentity?prior.get(capture.probeIdentity):undefined;capture.repeated=!!previous;capture.priorCaptureId=previous?.id;
   const diagnostic=nativeDiagnostic(capture.validation),source=capture.entrySourceSha256;
   let recurringDiagnostic:any;
   if(diagnostic&&source){
    const key=createHash('sha256').update(JSON.stringify([source,capture.version,capture.parser,diagnostic.fingerprint])).digest('hex'),old=diagnosticHistory.get(key);
    diagnosticHistory.set(key,{id:capture.id,count:(old?.count??0)+1});
    if(old)recurringDiagnostic={fingerprint:diagnostic.fingerprint,previousCaptureId:old.id,occurrences:old.count+1,scope:'Same entry bytes and diagnostic observed again; input/runtime equality may be unresolved. Command executed normally; no cache hit or scientific verdict is inferred.',nextAction:'Use the applicable source/receiver contract for the affected expression. A further probe should resolve a remaining question, not rediscover an already visible fact.'};
    if(diagnosticHistory.size>128)diagnosticHistory.delete(diagnosticHistory.keys().next().value!);
   }
   await options.onNative?.(capture);
   if(capture.validation.status==='FAIL'){
    let repair=previous?.repair;
    if(!repair){if(options.onRepair)repair=await options.onRepair(capture.validation,capture);else{
     const sourceContext=createWorkflowContext({cwd:capture.cwd,state:options.state,publicSources:config.publicSources,version:capture.version,parser:capture.parser});
     try{repair=await sourceContext.repair(capture.validation,[],signal);}finally{sourceContext.close();}
    }}
    if(previous)repair={priorRepair:repair,priorCaptureId:previous.id,unresolved:true,nextAction:'The same native program/input/runtime/diagnostic state recurred. Reuse the retained observations and make a concrete project repair; another renamed unchanged probe does not provide new evidence. Changed programs, inputs, runtime or diagnostics remain distinct. No call-count limit was applied.'};
    if(recurringDiagnostic)repair={...(repair as any),recurringDiagnostic};
    repairs.push(repair);if(capture.probeIdentity&&!previous)prior.set(capture.probeIdentity,{id:capture.id,repair});
   }
  }
  if(error){if(signal?.aborted||!captures.some(capture=>capture.validation.status==='FAIL'))throw error;result={content:[{type:'text',text:error instanceof Error?error.message:String(error)}],isError:true,details:{}};}
  if(!captures.length){const advice=options.lookupAdvice?.(args.command);return advice?{...result,content:[...result.content,{type:'text',text:JSON.stringify(advice)}],details:{...result.details,sourceLookupAdvice:advice}}:result;}
  return{...result,content:[...result.content,{type:'text',text:JSON.stringify({nativeCaptures:[...captures.filter(capture=>capture.validation.status==='FAIL'),...captures.filter(capture=>capture.validation.status!=='FAIL')].slice(0,2).map(nativeCaptureView),nativeRunCount:captures.length,omittedCaptures:Math.max(0,captures.length-2),...(repairs.length?{repairs:repairs.slice(0,2).map(stagedView)}:{})})}],details:{...result.details,nativeCaptures:captures,repairs}};
 };
 return tool;
}
