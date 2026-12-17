import {appendFile,mkdir,realpath} from 'node:fs/promises';
import {resolve} from 'node:path';
import {ROOT,config} from '../src/config.ts';
import {localSandbox} from '../src/local-sandbox.ts';
import {command} from '../src/process.ts';
import {nextflowScratchEnvironment} from '../src/nextflow.ts';
import type {SyntaxParser,Validation} from '../../shared/types.ts';

/** Use the existing native executor with an application-owned directory and no outbound network. */
export async function isolatedNextflow(cwd:string,state:string,options:{version:string;parser:SyntaxParser;mode:'preview'|'functional'|'stub';entry?:string;paramsFile?:string;parameters?:Record<string,unknown>;privateScoringCopy?:boolean},signal?:AbortSignal):Promise<Validation>{
 await mkdir(state,{recursive:true});
 const owned=await realpath(state);
 const {privateScoringCopy,...validation}=options;
 const sandbox=await localSandbox(cwd,owned,config.publicSources,undefined,undefined,true,privateScoringCopy);
 await appendFile(sandbox.path,'\n(deny network-outbound)\n');
 const env:NodeJS.ProcessEnv={HOST:'127.0.0.1',IZS_LOCAL_WORKER:'1',IZS_ISOLATED_STUDY_WORKER:'1',NXF_OFFLINE:'true',HOME:owned,...nextflowScratchEnvironment(sandbox.scratch),
  NXF_HOME:resolve(owned,'nextflow'),PATH:[resolve(ROOT,'scripts'),resolve(ROOT,'.tools/bin'),resolve(ROOT,'.tools/bio/bin'),process.env.PATH].join(':')};
 for(const key of ['JAVA_HOME','JAVA_BIN','LANG','LC_ALL'])if(process.env[key])env[key]=process.env[key];
 const request={kind:'validate',cwd,state:owned,sessionId:'isolated-nextflow',options:{entry:'main.nf',...validation,timeout:60_000}};
 const result=await command('/usr/bin/sandbox-exec',['-f',sandbox.path,process.execPath,'--import','tsx',resolve(ROOT,'backend/src/worker.ts')],
  {cwd:ROOT,env,stdin:JSON.stringify(request),timeout:70_000,signal});
 const event=result.stdout.split('\n').filter(line=>line.startsWith('IZS_EVENT ')).map(line=>JSON.parse(line.slice(10))).find(event=>event.kind==='result');
 if(!event||result.code!==0)throw Error('Isolated Nextflow validation did not finish: '+(result.stderr||result.stdout).trim().slice(-600));
 return event.data;
}
