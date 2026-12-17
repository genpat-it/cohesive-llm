import {access,mkdir} from 'node:fs/promises';
import {resolve} from 'node:path';
import {ROOT,config} from './config.ts';
import {files} from './files.ts';
import {command} from './process.ts';
export async function runNfTests(cwd:string,options:{version?:string;signal?:AbortSignal;testPath?:string}={}){
 const jar=resolve(ROOT,'.tools/nf-test.jar');try{await access(jar);}catch{return{status:'BLOCKED',detail:'nf-test is not installed. Run scripts/install-tools.py.'};}
 const tests=(await files(cwd)).filter(f=>f.path.endsWith('.nf.test'));if(!tests.length)return{status:'BLOCKED',detail:'This project has no nf-test tests.'};
 const evidence=resolve(cwd,'.izs/nf-test');await mkdir(evidence,{recursive:true});
 const r=await command(process.env.JAVA_BIN??'java',['-Xmx1g','-jar',jar,'test','--ci',`--junitxml=${resolve(evidence,'results.xml')}`,...(options.testPath?[options.testPath]:tests.map(t=>t.path))],{cwd,signal:options.signal,timeout:120000,env:{...process.env,PATH:resolve(ROOT,'scripts')+':'+process.env.PATH,NXF_VER:options.version??config.nextflow,NXF_HOME:process.env.NXF_HOME??resolve(ROOT,'.runtime/nextflow'),NXF_OFFLINE:'true',NFT_JAVA_ARGS:'-Xmx1g'}});
 return{status:r.timedOut||r.truncated?'BLOCKED':r.code===0?'PASS':'FAIL',runner:'nf-test 0.9.5',stdout:r.stdout,stderr:r.stderr,exitCode:r.code};
}
