import {config} from '../backend/src/config.ts';
import {readNextflowDoc,searchNextflowDocs} from '../backend/src/documentation.ts';
const [action,...args]=process.argv.slice(2),version=process.env.NEXTFLOW_VERSION??config.nextflow;
try{
 const result=action==='search'?await searchNextflowDocs(version,args.join(' '),undefined,process.env.NXF_SYNTAX_PARSER==='v2'?'v2':'v1'):action==='read'?await readNextflowDoc(version,args[0],args[1]?Number(args[1]):1,undefined,undefined,process.env.NXF_SYNTAX_PARSER==='v2'?'v2':'v1'):{status:'BLOCKED',detail:'Usage: nextflow-docs search QUERY | nextflow-docs read PATH [START_LINE]'};
 console.log(JSON.stringify(result));if(result.status!=='PASS')process.exitCode=1;
}catch(e:any){console.log(JSON.stringify({status:'BLOCKED',detail:e.message}));process.exitCode=1;}
