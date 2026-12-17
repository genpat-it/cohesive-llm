import { resolve } from 'node:path';
import {pathToFileURL} from 'node:url';
import { config } from './config.ts';
import { Store } from './store.ts';
import {execute,type WorkerRequest} from './worker.ts';

/** Local caller/harness entrypoint. Public HTTP clients cannot admit independent
 * checks. Supplying both independentChecks and trustIndependentChecks:true is an
 * explicit assertion by this caller that these expectations are independent of
 * the coding model; ordinary checks remain exploratory. No inference is used. */
export async function verifyWorkflowPacket(input:unknown,run:typeof execute=execute){
 const packet=input as Record<string,any>;
 if(!packet||typeof packet!=='object'||Array.isArray(packet)||typeof packet.project!=='string'||!packet.project.trim())throw Error('verify-workflow needs a project path in its JSON stdin object');
 if(packet.trustedChecks!==undefined)throw Error('Use independentChecks with explicit trustIndependentChecks:true');
 if(packet.independentChecks!==undefined&&(!Array.isArray(packet.independentChecks)||packet.trustIndependentChecks!==true))throw Error('independentChecks require an array and explicit trustIndependentChecks:true from the local caller/harness');
 if(packet.checks!==undefined&&!Array.isArray(packet.checks))throw Error('checks must be an array of exploratory artifact checks');
 if(packet.forceRun!==undefined&&typeof packet.forceRun!=='boolean')throw Error('forceRun must be boolean');
 if(packet.parser!==undefined&&!['v1','v2'].includes(packet.parser))throw Error('parser must be v1 or v2');
 if(packet.version!==undefined&&!['26.04.6','26.10.5'].includes(packet.version))throw Error('Select an installed pinned Nextflow version');
 const cwd=resolve(packet.project),request:WorkerRequest={kind:'verify',cwd,state:resolve(packet.state??resolve(cwd,'.izs','workflow-cli')),sessionId:'verify-workflow-cli',options:{version:packet.version,parser:packet.parser,goal:packet.goal,entry:packet.entry,paramsFile:packet.paramsFile,parameters:packet.parameters,compileOnly:packet.compileOnly,channelObservation:packet.channelObservation,checks:packet.checks,forceRun:packet.forceRun,scientistRequest:packet.scientistRequest,requirements:packet.requirements,independentChecks:packet.independentChecks,trustIndependentChecks:packet.trustIndependentChecks}};
 return run(request,()=>{});
}
const [action,...args]=process.argv.slice(2);const flag=(name:string)=>{const i=args.indexOf('--'+name);return i>=0?args[i+1]:undefined;};const has=(name:string)=>args.includes('--'+name);
async function main(){
 if(action==='verify-workflow'){
  if(has('help'))return{usage:'npm run verify-workflow -- < request.json',scope:'Native execution and scoped artifact checks without model calls. checks are exploratory.',independentChecks:'Only an explicit local caller/harness may supply independentChecks with trustIndependentChecks:true. These expectations must be independent of the coding model. The public HTTP API rejects these fields.',example:{project:'/absolute/path/to/project',version:'26.04.6',parser:'v1',goal:'functional',checks:[{id:'sample-counts',kind:'fasta-summary',path:'results/summary.tsv',samplesheet:'inputs/samples.tsv'}]}};
  let input='';for await(const chunk of process.stdin)input+=chunk;return verifyWorkflowPacket(JSON.parse(input));
 }
 if(action==='admin'){const username=flag('username');if(!username)throw new Error('Usage: npm run admin -- --username USER (password supplied on stdin)');let password='';for await(const chunk of process.stdin)password+=chunk;const s=new Store(resolve(config.runtime,'studio.sqlite'));try{s.openAccountMode(false);const id=s.addUser(username,password.trim());return{id,username};}finally{s.close();}}
 throw new Error('Commands: admin and verify-workflow (JSON stdin; --help)');
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){try{console.log(JSON.stringify(await main(),null,2));}catch(e:any){console.error(JSON.stringify({error:e.message}));process.exitCode=1;}}
