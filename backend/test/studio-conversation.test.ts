import assert from 'node:assert/strict';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {createStudioServer} from '../studio/server.ts';
import type {WorkerRequest} from '../src/worker.ts';

test('one Studio conversation routes ten scientist turns through the authenticated queue and keeps the selected project', async t => {
  const runtime = await mkdtemp(join(tmpdir(), 'izs-studio-routing-'));
  const launches: WorkerRequest[] = [];
  const priorChecks: unknown[] = [];
  const {app, store} = await createStudioServer({
    runtime,
    // Stub only the worker. Exercise Studio auth, storage, queuing and reconnect.
    launch: async (request, emit) => {
      launches.push(request);
      priorChecks.push(store.artifact(project.id, 'workflow_verification'));
      if (request.options.controllerMode === 'staged') {
        if (launches.length === 3) await writeFile(join(request.cwd, 'main.nf'), "workflow { channel.of('a', 'b').view() }\n");
        emit('workflow_verification', {status: 'PASS', complete: true, stale: false, turn: launches.length});
      }
      emit('assistant', {text: 'Reply ' + launches.length});
      return {calls: 1};
    },
  });
  t.after(async () => { await app.close(); await rm(runtime, {recursive: true, force: true}); });

  const credentials = {username: 'researcher', password: 'researcher-test-password'};
  store.addUser(credentials.username, credentials.password);
  const login = await app.inject({method: 'POST', url: '/api/auth/login', payload: credentials});
  assert.equal(login.json().assistantRouting, true);
  const headers = {cookie: String(login.headers['set-cookie']).split(';')[0], 'x-csrf-token': login.json().csrf};
  assert.equal((await app.inject({url: '/api/auth/me', headers})).json().assistantRouting, true);
  const project = (await app.inject({method: 'POST', url: '/api/projects', headers, payload: {name: 'Study'}})).json();
  const session = (await app.inject({method: 'POST', url: `/api/projects/${project.id}/sessions`, headers, payload: {}})).json();
  const url = `/api/sessions/${session.id}`;
  const send = async (payload: Record<string, unknown>) => {
    const response = await app.inject({method: 'POST', url: url + '/messages', headers, payload});
    assert.equal(response.statusCode, 200, response.body);
    const job = response.json();
    const status = () => store.db.prepare('SELECT status FROM jobs WHERE id=?').get(job.id)?.status;
    for (let i=0; i<500 && ['queued','running'].includes(String(status())); i++) await delay(5);
    assert.equal(status(), 'done', response.body);
    return job;
  };
  const denied = await app.inject({method: 'POST', url: url + '/messages', headers: {cookie: headers.cookie},
    payload: {controllerMode: 'auto', text: 'Write main.nf'}});
  assert.equal(denied.statusCode, 403);
  assert.equal(launches.length, 0);

  const dialogue = [
    ['Which inputs would a report workflow need?', 'discussion'],
    ['The data are sample IDs. Can you explain the options?', 'discussion'],
    ['OK, implement it.', 'coding'],
    ['Why did you use that channel?', 'discussion'],
    ['Change the output format to TSV.', 'coding'],
    ['What would happen if I run the workflow twice?', 'discussion'],
    ['Run the workflow now.', 'coding'],
    ['What did the run show?', 'discussion'],
    ['Please rename the output port to summary.', 'coding'],
    ['Review the changes without editing anything.', 'discussion'],
  ] as const;
  const jobs = [];
  for (const [index, [text, route]] of dialogue.entries()) {
    const before = store.artifact(project.id, 'workflow_verification');
    const selected = index === 3 ? {node: {path: 'main.nf', line: 1}} : {};
    const job = await send({text, controllerMode: 'auto', goal: 'stub', ...selected});
    assert.equal(job.route, route, text);
    assert.ok(job.reason, text);
    jobs.push(job);
    assert.equal(launches.length, index + 1);
    const request = launches[index], options = request.options;
    assert.equal(request.sessionId, session.id);
    assert.equal(request.state, join(runtime, 'agent-state', session.id));
    assert.equal(request.cwd, join(runtime, 'projects', project.id));
    const current=index===3?text+'\nSelected source location: main.nf:1.':text;
    assert.equal(request.scientistRequest, current);
    if (index === 3) assert.match(request.prompt!, /Selected source location: main\.nf:1/);
    if (route === 'discussion') {
      assert.equal(options.controllerMode, 'legacy');
      assert.equal(options.taskMode, 'discussion');
      assert.equal(options.discussionGrounding, 'grounded');
      assert.equal(options.knowledgeMode, 'hybrid');
      assert.equal(options.engineMode, 'durable');
      assert.deepEqual(options.discussionHistory, [...dialogue.slice(0, index).map(([question]) => question),current]);
      assert.equal(options.graphExecution, undefined);
      assert.equal(options.liveUpdates, undefined);
      assert.deepEqual(priorChecks[index], before);
      assert.deepEqual(store.artifact(project.id, 'workflow_verification'), before);
    } else {
      assert.equal(options.controllerMode, 'staged');
      assert.equal(options.graphExecution, 'stub');
      assert.equal(options.firstEntryDraft, true);
      assert.equal(options.requireWorkflowEntry, true);
      assert.equal(options.fixedResponseAllowance, true);
      assert.equal(options.knowledgeMode, 'hybrid');
      assert.equal(options.engineMode, 'durable');
      assert.equal(options.recoveryReasoning, 'preserve');
      assert.equal(options.focusedFileBatch, true);
      assert.equal(options.liveUpdates, true);
      assert.equal(options.taskMode, undefined);
      assert.equal(options.discussionHistory, undefined);
      if (before) assert.equal((priorChecks[index] as {stale: boolean}).stale, true);
    }
  }
  const restored = (await app.inject({url, headers})).json();
  assert.deepEqual(restored.messages.map((m: {text: string}) => m.text),
    dialogue.flatMap(([text], index) => [text, 'Reply ' + (index + 1)]));
  assert.equal(restored.jobs.length, jobs.length);
  for (const expected of jobs) {
    const actual = restored.jobs.find((job: {id: string}) => job.id === expected.id);
    assert.equal(actual.route, expected.route);
    assert.equal(actual.reason, expected.reason);
    assert.equal(actual.payload, undefined);
  }

  // These follow-ups belong to an existing project. Check actual dispatch,
  // including whether the worker must retain the existing root workflow.
  for (const [text, expected, keepEntry] of [
    ["Can you make the run in the separate report a setting I can change? Start with ERR044595 and call the file selected_run.tsv. Keep the full report as it is.", 'coding', true],
    ["We already have FastQC for raw reads and for trimmed reads in our steps folder. Could you import those two checks in a new workflow under modules, and keep the missing-sample report?", 'coding', false],
    ["We maintain both checks in steps. Please import fastqc directly from each of those two files, one as RawQC and the other as TrimmedQC. I don't want a third copy to maintain.", 'coding', false],
    ["What would happen if I imported both steps into the workflow?", 'discussion', false],
    ["Could you import these checks into my module? Do not edit the project or run anything.", 'discussion', false],
  ] as const) {
    const job = await send({text, controllerMode: 'auto'});
    assert.equal(job.route, expected, text);
    const {options} = launches.at(-1)!;
    if (expected === 'discussion') {
      assert.equal(options.taskMode, 'discussion');
      assert.equal(options.liveUpdates, undefined);
    } else {
      assert.equal(options.controllerMode, 'staged');
      assert.equal(options.requireWorkflowEntry, keepEntry, text);
      assert.match(job.reason, /decision tree/i);
    }
  }

  // Explicit choices override automatic inference, including older clients.
  await send({controllerMode: 'discussion', text: 'Build a workflow.'});
  assert.equal(launches.at(-1)?.options.taskMode, 'discussion');
  await send({controllerMode: 'staged', text: 'What inputs does this need?', draftFirst: true});
  assert.equal(launches.at(-1)?.options.controllerMode, 'staged');
  assert.equal(launches.at(-1)?.options.requireWorkflowEntry, true);
  await send({controllerMode: 'legacy', text: 'What inputs does this need?'});
  assert.equal(launches.at(-1)?.options.controllerMode, 'legacy');
  assert.equal(launches.at(-1)?.options.taskMode, undefined);
  await send({controllerMode:'auto',text:'Write a module in `lib/helpers.nf` for the workflow.'});
  assert.equal(launches.at(-1)?.options.requireWorkflowEntry,false);
  for(const source of ['// workflow { }', 'nextflow.enable.dsl = 2\n...', 'workflow REPORT { println "workflow {" }']){
    await writeFile(join(runtime,'projects',project.id,'main.nf'),source);
    await send({controllerMode:'auto',text:'Run the current workflow.'});
    assert.equal(launches.at(-1)?.options.requireWorkflowEntry,false,source);
  }
  await rm(join(runtime,'projects',project.id,'main.nf'));
  await send({controllerMode:'auto',text:'Run the current workflow.'});
  assert.equal(launches.at(-1)?.options.requireWorkflowEntry,false);
  await send({controllerMode:'auto',text:'Build a Nextflow workflow using the project modules.',goal:'functional'});
  assert.equal(launches.at(-1)?.options.requireWorkflowEntry,true);
  assert.equal(launches.at(-1)?.options.graphExecution,'functional');
});

test('route and cancellation belong to their own conversation even when another project drains the queue',async t=>{
  const runtime=await mkdtemp(join(tmpdir(),'studio-two-projects-'));
  const calls:WorkerRequest[]=[];
  const {app,store}=await createStudioServer({runtime,launch:async(request,emit,signal)=>{
    calls.push(request);
    if(calls.length===1){
      await new Promise<void>(resolve=>signal!.addEventListener('abort',()=>resolve(),{once:true}));
      throw Error('Cancelled');
    }
    emit('assistant',{text:'Answer'});
    return {calls:1};
  }});
  t.after(async()=>{await app.close();await rm(runtime,{recursive:true,force:true});});
  const credentials={username:'reader',password:'unique test password'};
  const owner=store.addUser(credentials.username,credentials.password);
  const auth=await app.inject({method:'POST',url:'/api/auth/login',payload:credentials});
  const headers={cookie:String(auth.headers['set-cookie']).split(';')[0],'x-csrf-token':auth.json().csrf};
  const first=store.addSession(store.addProject(owner,'first').id);
  const second=store.addSession(store.addProject(owner,'second').id);
  const post=(id:string,text:string,extra:object={})=>app.inject({method:'POST',url:'/api/sessions/'+id+'/messages',headers,
    payload:{text,controllerMode:'auto',...extra}});
  const action=await post(first.id,'Create a workflow to count cards.');
  assert.equal(action.json().route,'coding');
  assert.equal((await post(first.id,'What happened?')).statusCode,400);
  for(const injection of [{trustedChecks:[]},{goal:'unknown'},{node:{path:'../private'}},{draftFirst:true}]){
    assert.equal((await post(second.id,'Run the workflow.',injection)).statusCode,400);
  }
  const question='What are the prerequisites?';
  const ask=await post(second.id,question,{taskMode:'coding',options:{controllerMode:'staged'}});
  assert.equal(ask.json().route,'discussion');
  assert.equal(calls.length,1);
  await app.inject({method:'POST',url:'/api/sessions/'+first.id+'/cancel',headers,payload:{}});
  for(let i=0;i<100&&calls.length<2;i++)await delay(5);
  assert.equal(calls.length,2);
  assert.notEqual(calls[0].state,calls[1].state);
  assert.deepEqual(calls[1].options.discussionHistory,[question]);
  assert.equal(calls[1].options.taskMode,'discussion');
  const lifecycle=(session:string)=>store.events(session,0)
    .filter(event=>event.kind==='job').map(event=>[(event.data as any).status,(event.data as any).route]);
  assert.deepEqual(lifecycle(first.id),['queued','running','cancelled'].map(status=>[status,'coding']));
  assert.deepEqual(lifecycle(second.id),['queued','running','done'].map(status=>[status,'discussion']));
});
