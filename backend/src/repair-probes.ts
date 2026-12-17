import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {basename,resolve} from 'node:path';
import type {LocatedInvocation,SourceFunctionContract} from './repair-location.ts';
import type {RepairRetrieval} from './repair-retrieval.ts';

export interface RepairSourceRef {path:string;root?:string;sha256:string;startLine?:number;endLine?:number;version?:string;reference?:boolean}
export interface RepairFact {
 id:string;subject:string;statement:string;authority:'pinned_documentation'|'source'|'native_observation';
 probeClasses?:string[];questions:string[];evidenceIds:string[];sourceRefs:RepairSourceRef[];example?:{code:string;sourceRef?:RepairSourceRef;files?:Record<string,string>};
}
export interface RepairFocus {
 id:string;version:string;parser:string;executionIdentity?:string;source?:{path:string;root?:string;sha256:string;line?:number;column?:number;expression:string;declaration?:string;symbol?:string};
 facts:RepairFact[];evidenceIds:string[];unresolvedQuestion:string;
 diagnostic?:{message:string;cause?:string;receiptId:string};
 hypothesis?:{status:'HYPOTHESIS';path:string;expression:string;symbol:string;receiptId:string};
 nextAction?:string;investigationAdvisory?:string;
 contracts?:SourceFunctionContract[];
 repairSource?:RepairRetrieval;
 invocation?:Omit<LocatedInvocation,'call'>;
 argumentCall?:{path:string;sha256:string;line:number;text:string};
}
export interface VisibleRepairFacts {factIds:string[];evidenceIds:string[]}
export interface ProbeRedirect {
 execute:false;executed:false;focusId:string;factIds:string[];facts:RepairFact[];sourceRefs:RepairSourceRef[];evidenceIds:string[];
 investigationQuestion:string;unresolvedQuestion:string;nextAction:string;
}
export type ProbeDecision={execute:true;reason:string}|ProbeRedirect;
const normal=(text:string)=>text.toLowerCase().replace(/[^a-z0-9_.]+/g,' ').trim();
const digest=(text:string)=>createHash('sha256').update(text).digest('hex');
/** Literal argv only. No substitutions, pipes, redirects, assignments or compound commands. */
function literalArgs(command:string):string[]|undefined{
 if(/[\n\r;&|<>`$(){}*?\[\]~]/.test(command))return;
 const args:string[]=[];let token='',quote='',started=false;
 for(const char of command.trim()){
  if(quote){if(char===quote)quote='';else{if(char==='\\')return;token+=char;}started=true;continue;}
  if(char==='"'||char==="'"){quote=char;started=true;continue;}if(char==='\\'||char==='#')return;
  if(/\s/.test(char)){if(started){args.push(token);token='';started=false;}}else{token+=char;started=true;}
 }
 if(quote)return;if(started)args.push(token);return args;
}
function readOnlyRelated(args:string[],fact:RepairFact,cwd:string){
 const name=basename(args[0]??'');
 if(args[0]!==name&&!['/bin/','/usr/bin/'].some(directory=>args[0]===directory+name))return false;
 const rest=args.slice(1),knownPath=(path:string)=>fact.sourceRefs.some(ref=>resolve(ref.root??cwd,ref.path)===resolve(cwd,path));
 if(name==='nextflow-docs')return rest[0]==='search'&&rest.length===2&&normal(rest[1])===normal(fact.subject)||rest[0]==='read'&&(rest.length===2||rest.length===3)&&fact.sourceRefs.some(ref=>ref.path===rest[1]&&(!rest[2]||/^\d+$/.test(rest[2])&&Number(rest[2])>=(ref.startLine??1)&&Number(rest[2])<=(ref.endLine??Infinity)));
 if(name==='javap'){
  // A language/documentation fact cannot establish coverage of a JVM class dump.
  if(fact.authority!=='native_observation'||!fact.probeClasses?.length)return false;
  if(!rest.length||rest.some(arg=>arg.startsWith('-')&&!['-classpath','-cp','-public','-protected','-private','-p','-c','-s','-v','-verbose','-constants'].includes(arg)))return false;
  let classes=0;for(let i=0;i<rest.length;i++){if(['-classpath','-cp'].includes(rest[i])){if(!rest[++i])return false;}else if(!rest[i].startsWith('-')){if(!fact.probeClasses.includes(rest[i]))return false;classes++;}}return classes>0;
 }
 if(name==='cat'||name==='head'){
  const paths:string[]=[];for(let i=0;i<rest.length;i++){if(rest[i]==='-n'&&name==='head'){if(!/^\d+$/.test(rest[++i]??''))return false;}else if(rest[i]==='-n'||rest[i]==='--')continue;else if(rest[i].startsWith('-'))return false;else paths.push(rest[i]);}return paths.length>0&&paths.every(knownPath);
 }
 if(name==='rg'||name==='grep'){
  const words=rest.filter(arg=>!['-n','-i','-F','--fixed-strings','--line-number','--ignore-case','--'].includes(arg));
  if(words.some(arg=>arg.startsWith('-'))||words.length<2)return false;
  return normal(words[0])===normal(fact.subject)&&words.slice(1).every(knownPath);
 }
 return false;
}
/** A redirect requires an explicit, already visible, exact supported question.
 * This never caches or executes a command and never interprets arbitrary shell. */
export async function decideRepairProbe(options:{command:string;cwd:string;investigationQuestion?:string;evidenceIds?:string[];focus?:RepairFocus;visible?:VisibleRepairFacts;version?:string;parser?:string;executionIdentity?:string;resolveExecutionIdentity?:()=>string|undefined|Promise<string|undefined>}):Promise<ProbeDecision>{
 const {focus,visible}=options;if(!focus||!visible||!options.investigationQuestion?.trim())return{execute:true,reason:'No explicit covered investigation question'};
 if(options.version&&options.version!==focus.version||options.parser&&options.parser!==focus.parser)return{execute:true,reason:'Repair focus belongs to a different runtime'};
 const args=literalArgs(options.command);if(!args?.length)return{execute:true,reason:'Command is not a proven literal read-only investigation'};
 const supplied=new Set(options.evidenceIds??[]),seenFacts=new Set(visible.factIds),seenEvidence=new Set(visible.evidenceIds),question=normal(options.investigationQuestion);
 for(const fact of focus.facts){
  if(!seenFacts.has(fact.id)||!fact.questions.some(q=>normal(q)===question)||!fact.evidenceIds.length||!fact.evidenceIds.every(id=>supplied.has(id)&&seenEvidence.has(id))||!readOnlyRelated(args,fact,options.cwd))continue;
  if(focus.source)try{if(digest(await readFile(resolve(focus.source.root??options.cwd,focus.source.path),'utf8'))!==focus.source.sha256)return{execute:true,reason:'Affected source changed since the repair focus'};}catch{return{execute:true,reason:'Affected source freshness is unavailable'};}
  const identity=options.executionIdentity??await options.resolveExecutionIdentity?.();if(!focus.executionIdentity||!identity||focus.executionIdentity!==identity)return{execute:true,reason:'Current program/input/runtime identity is not proven identical'};
  let current=true;for(const ref of fact.sourceRefs)try{if(digest(await readFile(resolve(ref.root??options.cwd,ref.path),'utf8'))!==ref.sha256)current=false;}catch{current=false;}
  if(!current||!fact.sourceRefs.length)continue;
  return{execute:false,executed:false,focusId:focus.id,factIds:[fact.id],facts:[fact],sourceRefs:fact.sourceRefs,evidenceIds:fact.evidenceIds,investigationQuestion:options.investigationQuestion,unresolvedQuestion:focus.unresolvedQuestion,nextAction:'This exact read-only question is covered by the cited visible fact. Apply it to the affected project expression; use a new explicit question when the remaining issue is different. No command was executed or rewritten.'};
 }
 return{execute:true,reason:'The question, source freshness, visibility or command scope is not proven covered'};
}
