import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {once} from 'node:events';
const root = 'http://127.0.0.1:8088';
let cookie, csrf;

async function api(path, body, method = body === undefined ? 'GET' : 'POST', status = 200){
 const headers={origin:root};
 if(cookie)headers.cookie=cookie;
 if(csrf)headers['x-csrf-token']=csrf;
 if(body!==undefined)headers['content-type']='application/json';
 const response=await fetch(root+'/api'+path,{method,headers,body:body===undefined?undefined:JSON.stringify(body)});
 const text=await response.text();
 assert.equal(response.status,status,text.slice(0,600));
 if(response.headers.has('set-cookie'))cookie=response.headers.get('set-cookie').split(';')[0];
 return JSON.parse(text);
}
async function wait(path,job){
 for(let count=0;count<110;count++){
  const result=await api(path);
  const latest=result.jobs.find(j=>j.id===job.id);
  if(latest?.status&&!['queued','running'].includes(latest.status)){
   assert.equal(latest.status,'done',JSON.stringify(result.events.slice(-4)).slice(0,1300));
   return result;
  }
  await new Promise(resolve=>setTimeout(resolve,1000));
 }
 throw Error('Timed out waiting for '+job.id);
}

let sawToolResult = false;
const model=createServer(async (req,res)=>{
 try{
  assert.equal(req.url,'/v1/chat/completions');
  let body='';
  for await (const chunk of req)body+=chunk;
  const request=JSON.parse(body);
  assert.equal(request.model,'fixture-chat');
  for(const name of ['chat_template_kwargs','reasoning_effort','thinking_token_budget','top_k','min_p','repetition_penalty'])
   assert.ok(!(name in request),name);
  const observation=request.messages.find(m=>m.role==='tool'&&m.tool_call_id==='studio-read');
  if(observation){
   assert.match(observation.content,/R01/);
   assert.match(observation.content,/R02/);
   sawToolResult=true;
  }else{
   assert.ok(request.tools.some(tool=>tool.function.name==='inspect_sources'));
  }
  res.writeHead(200,{'content-type':'text/event-stream'});
  const send=(delta,reason,usage)=>res.write('data: '+JSON.stringify({
    id:'studio-fixture',object:'chat.completion.chunk',model:'fixture-chat',
    choices:[{index:0,delta,finish_reason:reason}],...(usage?{usage}:{})
   })+'\n\n');
  send(observation?{role:'assistant',content:'S01 has runs R01 and R02.'}:{
    role:'assistant',tool_calls:[{index:0,id:'studio-read',type:'function',
      function:{name:'inspect_sources',arguments:JSON.stringify({path:'samples.csv'})}}]
  },null);
  send({},observation?'stop':'tool_calls',{prompt_tokens:100,completion_tokens:10,total_tokens:110});
  res.end('data: [DONE]\n\n');
 }catch(error){
  if(!res.headersSent)res.writeHead(400,{'content-type':'application/json'});
  res.end(JSON.stringify({error:{message:String(error)}}));
 }
});
model.listen(18005,'0.0.0.0');
await once(model,'listening');

try {
 const health=await api('/health');
 assert.equal(health.worker,'container');
 assert.equal(health.model,'fixture-chat');
 await api('/auth/login',{username:'admin',password:'admin'},'POST',401);
 const login=await api('/auth/login',{username:'docker-smoke',password:process.env.STUDIO_TEST_PASSWORD});
 csrf=login.csrf;
 assert.equal(login.assistantRouting,true);
 console.log('Frontend proxy and SQLite login passed');

 const project=await api('/projects',{name:'Docker release check'});
 const p='/projects/'+project.id;
 for(const path of ['main.nf','samples.csv']){
  await api(p+'/file',{path,text:await readFile('examples/sample-runs/'+path,'utf8')},'PUT');
 }
 const s='/sessions/'+(await api(p+'/sessions',{title:'Docker smoke'})).id;
 const diagram=await api(p+'/workflow-editor');
 assert.ok(diagram.scopes.some(scope=>scope.label.includes('GROUP_RUNS')));
 await wait(s,await api(s+'/validate',{mode:'functional',useProjectInputs:true}));
 const run=(await api(p+'/artifacts')).validation;
 assert.equal(run.status,'PASS',run.stderr);
 assert.match(run.stdout,/Review list: S01 R01,R02/);
 await wait(s,await api(s+'/verify',{goal:'functional',channelObservation:false}));
 const check=(await api(p+'/artifacts')).workflowVerification;
 assert.equal(check.executionStatus,'PASS',JSON.stringify(check).slice(0,1200));
 console.log('Nextflow Run and Verify passed inside Docker');

 const message=await api(s+'/messages',{text:'Please read samples.csv and tell me the exact run IDs for S01. Just explain.',controllerMode:'auto'});
 assert.equal(message.route,'discussion');
 const discussion=await wait(s,message);
 const text=discussion.messages.filter(item=>item.role==='assistant').at(-1)?.text??'';
 assert.match(text,/R01/);
 assert.match(text,/R02/);
 assert.ok(sawToolResult);
 console.log('The Docker worker completed a standard Chat Completions tool call.');
} finally {
 model.closeAllConnections();
 await new Promise(resolve=>model.close(resolve));
}
