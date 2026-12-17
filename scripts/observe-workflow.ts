import {observeProject} from '../backend/src/observe.ts';
let input='';for await(const chunk of process.stdin)input+=chunk;
try{const request=JSON.parse(input);console.log(JSON.stringify(await observeProject(request.project,request)));}catch(e:any){console.log(JSON.stringify({status:'BLOCKED',detail:e.message}));process.exitCode=1;}
