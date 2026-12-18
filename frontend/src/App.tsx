import ChatMarkdown from './ChatMarkdown';
import {draftNotices} from './draft-status';
import {Divider,useWorkspaceLayout} from './PaneDivider';
import type {CodeLocation} from './workspace-layout';
import {Columns3,LocateFixed} from 'lucide-react';
import {useEffect,useRef,useState,lazy,Suspense} from 'react';
import {Activity,ArrowDownToLine,ArrowRight,ArrowUp,Check,CheckCircle2,ChevronDown,ChevronRight,Code2,FileCode2,Folder,GitBranch,Import,Loader2,LogOut,MessageSquare,MoreHorizontal,PanelLeftClose,Maximize2,Minimize2,Play,Plus,Search,ShieldCheck,Square,Terminal,Upload,X,AlertCircle,Sparkles,FlaskConical,LockKeyhole,Save} from 'lucide-react';
import {api,setCsrf,endpoint,download} from './api';
import GraphEvidence from './GraphEvidence';
import WorkflowVerification from './WorkflowVerification';
import {verificationStatus} from './verification-status';
import {linkedWorkflow,type WorkflowFocus,LiveSourceState,activeJob,inProgressNotice,preferredLiveFile,saveProjectSource,editorRefreshKey,validationRequest,verificationRequest,workflowTarget,matchesEntry} from './live-state';
import type {Project,Session,Message,StudioEvent,FileEntry,Validation,Witness,KnowledgeCheck,ControllerProgress,WorkflowRequirements,WorkflowVerificationView,StudioJob} from '../../shared/types';
import {assistantRoute,chatRequest,initialAssistantMode,openConversations,restoredRoute,type AssistantMode,type AssistantRoute} from './assistant-routing';
const Editor=lazy(()=>import('./Editor'));
const WorkflowDiagramEditor=lazy(()=>import('./WorkflowDiagramEditor'));
const DiffEditor=lazy(()=>import('./Editor').then(m=>({default:m.DiffEditor})));
const suggestions=[{title:'Build a workflow',description:'Turn a scientific goal into a new analysis.',prompt:'I have paired-end bacterial sequencing reads. Help me create a workflow to check read quality, assemble the genomes, and produce one summary report per sample.'},{title:'Adapt an analysis',description:'Change a step while keeping the rest intact.',prompt:'Help me adapt the workflow in this project. First explain its current inputs, analysis steps, and outputs so I can describe the change.'},{title:'Check the dataflow',description:'Look for missing samples or mixed groups.',prompt:'Review this project for silent workflow errors, including dropped samples, incorrect sample pairing, group mixing, and missing requested outputs.'}];
export default function App(){
 const[user,setUser]=useState<{id:string;username:string}|null>(null),[loading,setLoading]=useState(true),[error,setError]=useState('');
 const[projects,setProjects]=useState<Project[]>([]),[project,setProject]=useState<Project|null>(null),[sessions,setSessions]=useState<Session[]>([]),[session,setSession]=useState<Session|null>(null);
 const[messages,setMessages]=useState<Message[]>([]),[events,setEvents]=useState<StudioEvent[]>([]),[eventAfter,setEventAfter]=useState(0),[prompt,setPrompt]=useState(''),[busy,setBusy]=useState(false),[stream,setStream]=useState('');
 const[fileList,setFileList]=useState<FileEntry[]>([]),[selectedFile,setSelectedFile]=useState('main.nf'),[source,setSource]=useState(''),[saved,setSaved]=useState<string>(),[before,setBefore]=useState('');
 const[runtimeProfile,setRuntimeProfile]=useState({version:'26.10.5',parser:'v2'});
 const [entryChoice,setEntryChoice]=useState<string>(),entryRef=useRef<string|undefined>(undefined);
 const [lastValidation,setValidation]=useState<Validation|null>(null),[lastWitness,setWitness]=useState<Witness[]>([]);
 const[lastKnowledge,setKnowledgeCheck]=useState<KnowledgeCheck|null>(null);
 const[assistantMode,setAssistantMode]=useState<AssistantMode>('staged'),[lastProgress,setControllerProgress]=useState<(ControllerProgress&{entry?:string})|null>(null),[lastRequirements,setWorkflowRequirements]=useState<(WorkflowRequirements&{entry?:string})|null>(null),[lastVerification,setWorkflowVerification]=useState<WorkflowVerificationView|null>(null),[verifyGoal,setVerifyGoal]=useState<'functional'|'stub'>('functional');
 const[routing,setRouting]=useState(false),[route,setRoute]=useState<AssistantRoute|null>(null);
 const sessionRef=useRef(session?.id),sending=useRef(false);sessionRef.current=session?.id;
 function configureAssistant(auth:Parameters<typeof initialAssistantMode>[0]){
  setVerifyGoal(auth.newProjectGoal??'functional');setRouting(auth.assistantRouting===true);setAssistantMode(initialAssistantMode(auth));setRoute(null);
 }
 const[job,setJob]=useState<StudioJob|null>(null),[clock,setClock]=useState(Date.now());
 const layout=useWorkspaceLayout();
 const [focusKey,setFocusKey]=useState(0);
 const [locate,setLocate]=useState<CodeLocation>();
 const locateRef=useRef<(()=>void)|undefined>(undefined);
 const [saving,setSaving]=useState(false);
 const [diagramSaving,setDiagramSaving]=useState(false);
 const[tab,setTab]=useState('workflow'),[sidebarPreference,setSidebar]=useState<boolean>(),[activity,setActivity]=useState(false),[selectedNode,setSelectedNode]=useState<{path:string;line:number}|null>(null);
 const[modal,setModal]=useState<'project'|'import'|null>(null),[name,setName]=useState(''),[gitUrl,setGitUrl]=useState(''),[search,setSearch]=useState('');
 const[wide,setWide]=useState(false);
 const[drawer,setDrawer]=useState(false);
 const[showChat,setShowChat]=useState(false);
 const[editorEpoch,setEditorEpoch]=useState(0);
 const[initialFocus,setInitialFocus]=useState<WorkflowFocus>();
 const projectMenu=useRef<HTMLButtonElement>(null),composer=useRef<HTMLTextAreaElement>(null);
 function focusChat(){setShowChat(true);requestAnimationFrame(()=>composer.current?.focus());}
 function closeDrawer(){setDrawer(false);requestAnimationFrame(()=>projectMenu.current?.focus());}
 useEffect(()=>{
  if(!drawer)return;
  const close=(e:KeyboardEvent)=>{if(e.key==='Escape')closeDrawer();};
  const media=window.matchMedia('(max-width: 1000px)');
  const resize=()=>{if(!media.matches)setDrawer(false);};
  media.addEventListener('change',resize);
  window.addEventListener('keydown',close);
  return()=>{media.removeEventListener('change',resize);window.removeEventListener('keydown',close);};
 },[drawer]);
 const entries=fileList.map(file=>file.path).filter(path=>path.endsWith('.nf'));
 const {entry,pending,chatEntry}=workflowTarget(entries,entryChoice,busy);
 const hasWorkflow=!!project&&!!entry&&!pending;
 const sidebar=sidebarPreference??(!layout.desktop||!hasWorkflow);
 const expanded=wide&&tab==='workflow'&&hasWorkflow;
 const split=layout.desktop&&layout.enabled&&!sidebar&&!expanded&&tab==='workflow'&&hasWorkflow;
 const dirty=source!==(saved??'');
 const writing=busy||saving||diagramSaving;
 function openSplit(){setWide(false);setSidebar(false);layout.setEnabled(true);setTab('workflow');}
 function discardAllowed(){return !dirtyFile.current||window.confirm('Discard unsaved editor changes?');}
 useEffect(()=>{
   if(!dirty)return;
   const prevent=(e:BeforeUnloadEvent)=>{e.preventDefault();e.returnValue=true;};
   window.addEventListener('beforeunload',prevent);
   return ()=>window.removeEventListener('beforeunload',prevent);
 },[dirty]);
 useEffect(()=>{
  if(!expanded)return;
  const close=(e:KeyboardEvent)=>{if(e.key==='Escape'&&!e.defaultPrevented&&!modal)setWide(false);};
  window.addEventListener('keydown',close);
  return()=>window.removeEventListener('keydown',close);
 },[expanded,modal]);
 const[loginName,setLoginName]=useState(''),[password,setPassword]=useState(''),[submitting,setSubmitting]=useState(false);
 const bottom=useRef<HTMLDivElement>(null),upload=useRef<HTMLInputElement>(null),fileRef=useRef(selectedFile);fileRef.current=selectedFile;
 const dirtyFile=useRef(false);dirtyFile.current=dirty;
 const live=useRef(new LiveSourceState()),projectRef=useRef<string|undefined>(project?.id),jobEpoch=useRef(0),artifactEpoch=useRef(0),manualFile=useRef(false);projectRef.current=project?.id;
 // The artifacts API holds the latest project result, which may have come
 // from a different workflow. Only display evidence for the selected entry.
 const validation=lastValidation&&matchesEntry(entry,lastValidation)&&(!live.current.hash||lastValidation.sourceHash===live.current.hash)?lastValidation:null;
 const workflowVerification=lastVerification&&matchesEntry(entry,lastVerification)?lastVerification:null;
 const workflowRequirements=lastRequirements&&matchesEntry(entry,lastRequirements)?lastRequirements:null;
 const controllerProgress=lastProgress&&matchesEntry(entry||'main.nf',lastProgress)?lastProgress:null;
 const knowledgeCheck=entry==='main.nf'?lastKnowledge:null;
 const witness=entry==='main.nf'?lastWitness:[];
 function followWorkflow(path?:string){
  if(entryRef.current===path)return false;
  entryRef.current=path;setEntryChoice(path);sourceTicket.current++;
  manualFile.current=false;setLocate(undefined);setSelectedNode(null);setBefore('');
  return true;
 }
 function chooseWorkflow(path:string){
  if(!project||writing||dirtyFile.current||!entries.includes(path))return;
  followWorkflow(path);
  void guard(()=>refreshFiles(project));
 }
 const guard=async(fn:()=>Promise<void>)=>{setError('');try{await fn();}catch(e:any){setError(e.message);}};
 async function refreshProjects(){const data=await api('/projects');setProjects(data.projects);return data.projects as Project[];}
 async function refreshFiles(p:Project,load=true,readArtifacts=true,opening=false){
  if(projectRef.current!==p.id)return;
  const ticket=live.current.begin(),epoch=artifactEpoch.current,data=await api(`/projects/${p.id}/files`),path=preferredLiveFile(data.files,fileRef.current,manualFile.current,entryRef.current);
  const content=path&&load?await api(`/projects/${p.id}/file?path=${encodeURIComponent(path)}`):undefined;
  if(projectRef.current!==p.id||!live.current.accepts(ticket))return;
  live.current.hash=data.sourceHash??live.current.hash;
  setFileList(data.files);
  // A reconnect or a file event may finish while the scientist is typing in Code.
  if(content&&!dirtyFile.current&&(!manualFile.current||fileRef.current===path||!data.files.some((f:FileEntry)=>f.path===fileRef.current))){
   fileRef.current=path;setSelectedFile(path);setSource(content.text);setSaved(content.text);
  }
  if(!readArtifacts)return;
  const a=await api(`/projects/${p.id}/artifacts`);if(projectRef.current!==p.id||!live.current.accepts(ticket))return;
  if(data.sourceHash&&a.sourceHash&&data.sourceHash!==a.sourceHash){live.current.changed(a.sourceHash,()=>void guard(()=>refreshFiles(p,load)));return;}
  live.current.hash=a.sourceHash??data.sourceHash??live.current.hash;
  if(opening)setVerifyGoal(a.defaultGoal==='stub'?'stub':'functional');
  if(epoch===artifactEpoch.current){setValidation(a.validation);setWitness(a.witness??[]);setKnowledgeCheck(a.knowledge??null);setControllerProgress(a.controllerProgress??null);setWorkflowRequirements(a.workflowRequirements??null);setWorkflowVerification(a.workflowVerification??null);setRuntimeProfile(a.runtime??{version:'26.10.5',parser:'v2'});}
 }
 async function chooseSession(s:Session,owner=project){
  if(!owner)return;
  const data=await api(`/sessions/${s.id}`);
  if(projectRef.current!==owner.id)return;
  setEventAfter(data.lastEventId);sessionRef.current=s.id;setSession(s);setRoute(restoredRoute(data));setEvents(data.events);setStream('');setSelectedNode(null);setMessages(data.messages);
  const current=activeJob(data.jobs);setJob(current);setBusy(!!current);
  if(followWorkflow(data.workflowEntry))await refreshFiles(owner);
 }
 async function openWorkspace(){
  const ps=await refreshProjects();
  const link=linkedWorkflow(ps,window.location.hash);
  if(link){
   window.history.replaceState(null,'',window.location.pathname+window.location.search);
   await chooseProject(link.project,link.focus);
  }else if(ps.length)await chooseProject(ps[0]);
  else setShowChat(true);
 }
 function clearEditor(){
   followWorkflow();sourceTicket.current++;
   setSelectedFile('main.nf');setSource('');setSaved(undefined);setBefore('');
   setSelectedNode(null);setLocate(undefined);setDiagramSaving(false);
 }
 async function chooseProject(p:Project,focus?:WorkflowFocus){if(!discardAllowed())return;clearEditor();live.current.reset();setVerifyGoal('functional');setDrawer(false);setShowChat(false);setWide(!!focus);setInitialFocus(focus);setBusy(false);setMessages([]);setSessions([]);setEvents([]);setStream('');setTab('workflow');setFileList([]);manualFile.current=false;projectRef.current=p.id;setProject(p);sessionRef.current=undefined;setSession(null);setRoute(null);setJob(null);setKnowledgeCheck(null);setWorkflowVerification(null);setControllerProgress(null);setWorkflowRequirements(null);setWitness([]);setValidation(null);await refreshFiles(p,true,true,true);if(projectRef.current!==p.id)return;const conversations=await openConversations(p.id,api,navigator.locks);
  if(projectRef.current!==p.id)return;
  setSessions(conversations);await chooseSession(conversations[0],p);}
 useEffect(()=>{
  let active=true;
  void(async()=>{
   try{
    const auth=await api('/auth/me');
    if(!active)return;
    setUser(auth.user);setCsrf(auth.csrf);configureAssistant(auth);
    await guard(openWorkspace);
   }catch{/* An unsigned browser opens the login form. */}
   finally{if(active)setLoading(false);}
  })();
  return()=>{active=false;};
 },[]);
 // A background chat should not occupy an HTTP/1 connection indefinitely.
 // Reconnect at the latest event seen in this session, then refresh persisted state.
 const [visible,setVisible]=useState(()=>!document.hidden&&document.hasFocus());
 const lastEvent=useRef({sessionId:'',id:0});
 useEffect(()=>{
  const visibility=()=>setVisible(!document.hidden&&document.hasFocus());
  const interact=()=>setVisible(true);
  document.addEventListener('visibilitychange',visibility);
  window.addEventListener('focus',visibility);
  window.addEventListener('blur',visibility);
  window.addEventListener('pointerdown',interact);
  visibility();
  return()=>{
   document.removeEventListener('visibilitychange',visibility);
   window.removeEventListener('focus',visibility);
   window.removeEventListener('blur',visibility);
   window.removeEventListener('pointerdown',interact);
  };
 },[]);
 useEffect(()=>{
  if(!session||!project||(!visible&&!busy))return;
  const s=session,p=project;
  const after=lastEvent.current.sessionId===s.id?Math.max(lastEvent.current.id,eventAfter):eventAfter;
  const es=new EventSource(endpoint(`/sessions/${s.id}/events?after=${after}`),{withCredentials:true});
  es.onmessage=event=>{
   if(projectRef.current!==p.id||sessionRef.current!==s.id)return;const e=JSON.parse(event.data) as StudioEvent,data=e.data as any;setEvents(events=>[...events.slice(-199),e]);
   lastEvent.current={sessionId:s.id,id:e.id};
   if(['validation','witness','knowledge_completion','controller_progress','workflow_requirements','workflow_verification'].includes(e.kind))artifactEpoch.current++;
   if(['workflow_requirements','workflow_verification','files_changed'].includes(e.kind))setEditorEpoch(epoch=>epoch+1);
   if(e.kind==='files_changed'){setLocate(undefined);setSelectedNode(null);live.current.changed(data.sourceHash,()=>void guard(()=>refreshFiles(p,true,false)));}
   // Pi can stream a series of short explanations separated by tool calls.
   // Preserve the block boundary instead of joining the next answer to the last word.
   if(e.kind==='model_call')setStream(text=>text&&!text.endsWith('\n\n')?text+'\n\n':text);
   if(e.kind==='first_entry_contract'&&data.phase==='REQUESTED'){
    const path=data.path??entryRef.current??'main.nf';
    followWorkflow(path);
    setControllerProgress({mode:'staged',stage:'implement',entry:path,detail:'Writing the first '+path+' draft…'});
   }
   if(e.kind==='draft_saved'&&data.path){
    followWorkflow(data.path);
    live.current.changed(data.sourceHash??live.current.hash,()=>void guard(()=>refreshFiles(p,true,false)));
   }
   if(e.kind==='studio_partial_handoff'&&data.detail){
    setControllerProgress({mode:'staged',stage:'blocked',entry:data.entry??entryRef.current,detail:data.detail});
   }
   if(e.kind==='text_delta')setStream(text=>text+data.text);
   if(e.kind==='assistant'){setStream('');void api(`/sessions/${s.id}`).then(result=>{if(projectRef.current===p.id&&sessionRef.current===s.id)setMessages(result.messages);});}
   if(e.kind==='validation')setValidation(data);if(e.kind==='witness')setWitness(data);if(e.kind==='knowledge_completion')setKnowledgeCheck(data);if(e.kind==='controller_progress')setControllerProgress(data);
   if(e.kind==='workflow_requirements'){
    setWorkflowRequirements(data);
    setWorkflowVerification(prev=>prev?{...prev,status:'BLOCKED',complete:false,stale:true}:prev);
   }
   if(e.kind==='workflow_verification')setWorkflowVerification(data);
   if(e.kind==='job'&&data.kind!=='diagram'&&!data.analysis){
    const epoch=++jobEpoch.current;
    if(['running','queued'].includes(data.status)){
     if(data.kind==='chat'){
      if(data.workflowEntry)followWorkflow(data.workflowEntry);
      setRoute(previous=>assistantRoute(data)??(previous?.jobId===data.id?previous:null));
     }
     setBusy(true);setJob(previous=>({...previous,...data,createdAt:previous&&previous.id===data.id?previous.createdAt:e.createdAt}));
    }else{
     setBusy(false);setJob(null);setStream('');
     if(data.message)setError(data.message);
     void guard(async()=>{
      // A stopped draft may have no file. Restore the last saved entry
      // before applying a later edit to an existing workflow.
      if(data.kind==='chat'&&data.workflowEntry){
       const saved=await api(`/sessions/${s.id}`);
       if(epoch!==jobEpoch.current||projectRef.current!==p.id||sessionRef.current!==s.id)return;
       if(entryRef.current===data.workflowEntry)followWorkflow(saved.workflowEntry);
      }
      await refreshFiles(p);
     });
    }
   }
  };
  es.onopen=()=>{
   const epoch=jobEpoch.current;
   void guard(async()=>{
    const data=await api(`/sessions/${s.id}`);
    if(projectRef.current!==p.id||sessionRef.current!==s.id||epoch!==jobEpoch.current)return;
    const current=activeJob(data.jobs);
    if(current?.kind==='chat'&&data.workflowEntry)followWorkflow(data.workflowEntry);
    setRoute(restoredRoute(data));setJob(current);setBusy(!!current);setMessages(data.messages);
    await refreshFiles(p);
   });
  };
  es.onerror=()=>{};return()=>{es.close();};
 },[session?.id,project?.id,eventAfter,visible||busy]);
 useEffect(()=>()=>live.current.reset(),[]);
 useEffect(()=>{if(!busy)return;const timer=setInterval(()=>setClock(Date.now()),1000);return()=>clearInterval(timer);},[busy]);
 useEffect(()=>{bottom.current?.scrollIntoView({behavior:'smooth'});},[messages,stream]);
 async function login(event:React.FormEvent){event.preventDefault();setSubmitting(true);await guard(async()=>{const d=await api('/auth/login',{username:loginName,password});setCsrf(d.csrf);setUser(d.user);configureAssistant(d);setPassword('');await openWorkspace();});setSubmitting(false);}
 async function newProject(event:React.FormEvent){event.preventDefault();await guard(async()=>{const p=await api('/projects',{name:name||'Untitled workflow'});setModal(null);setName('');await refreshProjects();await chooseProject(p);});}
 async function send(event?:React.FormEvent){
  event?.preventDefault();
  if(!prompt.trim()||writing||sending.current)return;
  if(dirty&&assistantMode!=='discussion'){setError('Save your code first or choose read-only discussion.');return;}
  sending.current=true;
  await guard(async()=>{
   let p=project,s=session;
   if(!p){
    p=await api('/projects',{name:prompt.slice(0,48)});await refreshProjects();setProject(p);projectRef.current=p!.id;
    const conversations=await openConversations(p!.id,api,navigator.locks);s=conversations[0];setSessions(conversations);sessionRef.current=s.id;setSession(s);
   }
   if(!s)return;
   const epoch=jobEpoch.current,artifacts=artifactEpoch.current;
   const result=await api('/sessions/'+s.id+'/messages',chatRequest(prompt,selectedNode,assistantMode,verifyGoal,routing?chatEntry:undefined));
   if(sessionRef.current!==s.id)return;
   const selected=assistantRoute(result),routed=assistantMode==='auto'||assistantMode==='discussion';
   setRoute(selected);setMessages(ms=>[...ms,{role:'user',text:prompt,createdAt:new Date().toISOString()}]);
   setPrompt('');setSelectedNode(null);
   if(epoch===jobEpoch.current)setBusy(true);
   if(routed&&(!selected||(assistantMode==='discussion'&&selected.route!=='discussion'))){
    setError('The server did not confirm the requested assistant mode. Check activity before sending another message.');
    return;
   }
   if(assistantMode==='discussion'||selected?.route==='discussion')return;
   if(result.workflowEntry&&(epoch===jobEpoch.current||entryRef.current===result.workflowEntry))followWorkflow(result.workflowEntry);
   setBefore(result.workflowEntry&&result.workflowEntry!==selectedFile?'':source);setLocate(undefined);setEditorEpoch(epoch=>epoch+1);setTab('workflow');
   if(artifacts===artifactEpoch.current){
    setControllerProgress(null);
    if(workflowVerification)setWorkflowVerification({...workflowVerification,status:'BLOCKED',complete:false,stale:true});
   }
  });
  sending.current=false;
 }
 const sourceTicket=useRef(0);
 function showLocation(location:CodeLocation|undefined){
   setSelectedNode(location?{path:location.path,line:location.line}:null);
   setFocusKey(previous=>previous+1);
   if(location&&!split){setWide(false);setShowChat(false);setTab('code');}
 }
 async function selectFile(path:string,location?:CodeLocation,passive=false){
  if(!project||saving||diagramSaving)return;
  const ticket=++sourceTicket.current;
  setLocate(undefined);
  if(location&&dirtyFile.current){
    if(!passive)setError('Save your changes before opening a location in the saved source.');
    return;
  }
  if(path===selectedFile){showLocation(location);return;}
  if(!discardAllowed())return;
  const version=live.current.hash;
  await guard(async()=>{
   const {text}=await api('/projects/'+project.id+'/file?path='+encodeURIComponent(path));
   if(ticket!==sourceTicket.current||projectRef.current!==project.id||version!==live.current.hash)return;
   manualFile.current=true;setSelectedFile(path);setSource(text);setSaved(text);
   showLocation(location);
  });
 }
 function changeSource(value:string|undefined){
   sourceTicket.current++;
   setLocate(undefined);setSelectedNode(null);
   setSource(value??'');
 }
 function locateInDiagram(line:number){
   if(!split||dirty||writing)return;
   setSelectedNode(null);setLocate({line,path:selectedFile});
 }
 async function save(){
   if(!project||writing||!dirty)return;
   setSaving(true);
   try{
    await guard(async()=>{
     const ticket=++sourceTicket.current;
     const current=()=>projectRef.current===project.id&&sourceTicket.current===ticket;
     if(!await saveProjectSource(api,project.id,selectedFile,source,saved,current))return;
     setSaved(source);setEditorEpoch(epoch=>epoch+1);
     if(knowledgeCheck)setKnowledgeCheck({...knowledgeCheck,status:'BLOCKED',stale:true,detail:'Source changed after this check. Run the workflow again to obtain current evidence.'});
     if(workflowVerification)setWorkflowVerification({...workflowVerification,status:'BLOCKED',complete:false,stale:true,detail:'Saved source changed. Verify the current workflow for fresh evidence.'});
    });
   }finally{setSaving(false);}
 }
 async function changeRuntime(profile:{version:string;parser:string}){if(!project)return;await guard(async()=>{setRuntimeProfile(await api(`/projects/${project.id}/runtime`,profile,'PUT'));await refreshFiles(project,false);});}
 async function runCheck(mode:string){if(!session||!hasWorkflow)return;await guard(async()=>{setTab('checks');await api(`/sessions/${session.id}/validate`,validationRequest(mode,false,entry));setBusy(true);});}
 async function verifyWorkflow(forceRun=false,fromDiagram=false){if(!session||!hasWorkflow)return;await guard(async()=>{await api(`/sessions/${session.id}/verify`,verificationRequest(verifyGoal,forceRun,entry,fromDiagram));setBusy(true);setTab('checks');});}
 async function importRepository(event:React.FormEvent){event.preventDefault();if(!project)return;setSubmitting(true);await guard(async()=>{await api(`/projects/${project.id}/import`,{url:gitUrl});setModal(null);setGitUrl('');await refreshFiles(project);setTab('workflow');setShowChat(false);});setSubmitting(false);}
 async function importArchive(file:File){if(!project)return;await guard(async()=>{await api(`/projects/${project.id}/import`,file);await refreshFiles(project);setTab('workflow');setShowChat(false);});}
 const tools=events.filter(e=>e.kind==='tool_start'||e.kind==='tool_end'||e.kind==='model_call'||e.kind==='usage'||e.kind==='job'||['studio_partial_handoff','studio_draft_context','studio_draft_inspection','studio_tool_deferred','controller_progress','controller_issue','controller_outcome','first_entry_contract','draft_saved','probe_redirect','context_audit'].includes(e.kind)||e.kind.startsWith('workflow_')||e.kind.startsWith('knowledge_'));
 const notices=draftNotices(messages,events);
 const activeRoute=route&&(!job||route.jobId===job.id)?route:null;
 const discussing=activeRoute?.route==='discussion';
 const currentTool=[...events].reverse().find(e=>e.kind==='tool_start');
 const checkStatus=workflowVerification&&verificationStatus(workflowVerification,controllerProgress?.stage==='blocked');
 const checkHint=dirty?'Saved revision only':checkStatus?.title??(validation?'Nextflow '+validation.mode+' · '+validation.status+'. Request coverage unknown.':'');
 const passed=!dirty&&checkStatus?.tone==='pass';
 const ongoing=discussing?undefined:inProgressNotice(job,clock);
 if(loading)return <div className="loading-screen"><Loader2 className="spin"/>Opening Workflow Studio</div>;
 if(!user)return <div className="login-page"><div className="login-story"><div className="login-brand"><img src="/logo.jpg" alt="IZS Teramo"/><span>WORKFLOW STUDIO</span></div><div><span className="eyebrow light">FROM QUESTION TO ANALYSIS</span><h1>Your science.<br/>A clearer workflow.</h1><p>Describe the analysis you have in mind.<br/>Build, inspect, and refine it in one place.</p><div className="login-features"><span><GitBranch size={18}/>Understand every step</span><span><ShieldCheck size={18}/>Keep your model self-hosted</span><span><FlaskConical size={18}/>Check what the workflow actually does</span></div></div><small>Istituto Zooprofilattico Sperimentale · Teramo</small></div><main className="login-main"><form onSubmit={login} className="login-card"><div className="login-lock"><LockKeyhole size={23}/></div><h2>Welcome back</h2><p>Sign in to your research workspace.</p><label>Username<input autoComplete="username" value={loginName} onChange={e=>setLoginName(e.target.value)} required autoFocus/></label><label>Password<input type="password" autoComplete="current-password" value={password} onChange={e=>setPassword(e.target.value)} required/></label>{error&&<div className="error-inline">{error}</div>}<button className="primary login-submit" disabled={submitting}>{submitting?<Loader2 className="spin" size={17}/>:<>Sign in <ArrowRight size={17}/></>}</button><span className="login-note">Accounts are provided by your workspace administrator.</span></form><div className="login-footer">IZS Workflow Studio <span>Research edition · v2</span></div></main></div>;
 return <div className={'app'+(!sidebar?' sidebar-hidden':'')+(expanded?' workspace-expanded':'')+(drawer?' drawer-open':'')+(showChat&&!expanded?' chat-open':'')}>
 {drawer&&<button className="drawer-backdrop" aria-label="Close projects" onClick={closeDrawer}/>}
 <aside id="project-navigation" className="sidebar" aria-label="Projects and conversations">
 {drawer&&<button className="drawer-close" aria-label="Close project list" autoFocus onClick={closeDrawer}><X size={16}/></button>}<div className="brand"><img src="/logo.jpg" alt="IZS Teramo"/><div><strong>Workflow Studio</strong><span>IZS · RESEARCH WORKSPACE</span></div></div><button className="new-project" onClick={()=>{setDrawer(false);setModal('project');}}><Plus size={17}/>New project<span>⌘ N</span></button><div className="sidebar-search"><Search size={15}/><input placeholder="Find a project" value={search} onChange={e=>setSearch(e.target.value)}/></div><div className="sidebar-label">PROJECTS<span>{projects.length}</span></div><nav className="project-list">{projects.filter(p=>p.name.toLowerCase().includes(search.toLowerCase())).map(p=><button key={p.id} className={project?.id===p.id?'project active':'project'} onClick={()=>void guard(()=>chooseProject(p))}><Folder size={16}/><span>{p.name}</span>{project?.id===p.id&&<span className="active-marker"/>}</button>)}{!projects.length&&<p className="sidebar-hint">Create your first project to start a workflow.</p>}</nav>{sessions.length>0&&<><div className="sidebar-label">CONVERSATIONS<button title="New conversation" onClick={()=>void guard(async()=>{const s=await api(`/projects/${project!.id}/sessions`,{});setSessions(ss=>[s,...ss]);setDrawer(false);setShowChat(true);await chooseSession(s);})}><Plus size={14}/></button></div><nav className="session-list">{sessions.map((s,i)=><button key={s.id} onClick={()=>{setDrawer(false);setShowChat(true);void guard(()=>chooseSession(s));}} className={session?.id===s.id?'selected':''}><MessageSquare size={14}/><span>{i===0?'Current conversation':s.title}</span></button>)}</nav></>}
 <div className="sidebar-bottom"><div className="private-model"><span className="mini-dot green"/><div><strong>Self-hosted Qwen</strong><span>Private inference</span></div><ShieldCheck size={17}/></div><div className="user-row"><div className="avatar">{user.username.slice(0,2).toUpperCase()}</div><div><strong>{user.username}</strong><span>Research workspace</span></div><button title="Sign out" onClick={()=>void guard(async()=>{if(!discardAllowed())return;await api('/auth/logout',{});clearEditor();setPrompt('');live.current.reset();projectRef.current=undefined;setUser(null);setDrawer(false);setShowChat(false);setProject(null);setProjects([]);setSessions([]);setMessages([]);setEvents([]);setFileList([]);setInitialFocus(undefined);setSession(null);})}><LogOut size={16}/></button></div></div></aside>
 <div className="main-shell" inert={drawer}><header className="topbar"><div className="breadcrumbs"><button ref={projectMenu} className="project-menu" aria-label="Projects" title="Projects" aria-controls="project-navigation" aria-expanded={drawer} onClick={()=>setDrawer(true)}><PanelLeftClose size={18}/></button><button className="desktop-sidebar-toggle" title={expanded?"Restore workspace":"Toggle sidebar"} onClick={()=>expanded?setWide(false):setSidebar(!sidebar)}><PanelLeftClose size={17}/></button><span>{sidebar?'Workspace':'Workflow Studio'}</span><ChevronRight size={14}/><strong>{project?.name??'New workflow'}</strong></div><div className="top-actions">
 <button className="mobile-pane" onClick={()=>{setWide(false);setShowChat(expanded||!showChat);}}>{showChat&&!expanded?<><GitBranch size={15}/>Workspace</>:<><MessageSquare size={15}/>Chat</>}</button>
 <span className="research-badge"><FlaskConical size={13}/>Research edition</span><button title="Export project" disabled={!project} onClick={()=>void guard(()=>download(project!.id))}><ArrowDownToLine size={15}/><span>Export project</span></button></div></header>
 {error&&<div className="error-banner"><AlertCircle size={16}/><span>{error}</span><button onClick={()=>setError('')} aria-label="Dismiss error"><X size={15}/></button></div>}
 <main className={split?'studio three-pane':'studio'} style={split?layout.style:undefined}><Suspense fallback={<div className="loading-screen"><span>Opening editor…</span></div>}><section className="conversation"><div className="section-heading"><div><span className="section-icon"><MessageSquare size={16}/></span><h2>Assistant</h2></div><span className="small-muted" aria-live="polite">{activeRoute?<span className="assistant-route" title={activeRoute.reason}>{busy?'':'Last · '}{discussing?'Discuss · read only':'Workflow'}</span>:<>Qwen<ChevronDown size={12}/></>}</span></div><div className="conversation-scroll">{!messages.length?<div className="welcome"><div className="assistant-emblem"><Sparkles size={24} strokeWidth={1.6}/></div><span className="eyebrow">LET’S BUILD YOUR ANALYSIS</span><h1>Start with<br/>a scientific question.</h1><p>Describe your inputs and the results you need.<br/>We’ll work out the workflow together.</p><div className="suggestions">{suggestions.map((s,i)=><button key={s.title} onClick={()=>setPrompt(s.prompt)}><span className="suggestion-icon">{i===0?<GitBranch size={18}/>:i===1?<Code2 size={18}/>:<ShieldCheck size={18}/>}</span><div><strong>{s.title}</strong><span>{s.description}</span></div><ArrowRight size={15}/></button>)}</div><div className="welcome-note"><LockKeyhole size={13}/>Your requests stay with your self-hosted model.</div></div>:<div className="messages">{messages.map((m,i)=>{
 const notice=notices.get(m);
 if(notice)return <article key={i} className="message assistant">
  <div className="message-author"><AlertCircle size={16}/><strong>Studio · Draft blocked</strong></div>
  <div className="message-text chat-markdown">
   <p>Studio found {notice.files} Nextflow {notice.files===1?'file':'files'} in <code>{notice.folder}/</code> but prepared no code from that folder for the assistant.</p>
   <p>This request ended before the coding model ran. No workflow was written or checked.</p>
  </div>
 </article>;
 return <article key={i} className={'message '+m.role}><div className="message-author">{m.role==='assistant'?<span className="assistant-avatar"><Sparkles size={12}/></span>:<span className="person-avatar">{user.username[0].toUpperCase()}</span>}<strong>{m.role==='assistant'?'Workflow assistant':user.username}</strong></div>{m.role==='assistant'?<ChatMarkdown text={m.text}/>:<div className="message-text">{m.text}</div>}</article>;
})}{stream&&<article className="message assistant"><div className="message-author"><span className="assistant-avatar"><Sparkles size={12}/></span><strong>Workflow assistant</strong></div><ChatMarkdown text={stream} streaming/></article>}</div>}{busy&&<div className="working"><Loader2 size={13} className="spin"/><span>{discussing?'Reviewing your question…':controllerProgress?.detail??(currentTool?String((currentTool.data as any).name).replaceAll('_',' '):'Working on your request…')}</span><button onClick={()=>setActivity(true)}>View activity <ChevronRight size={12}/></button></div>}{ongoing&&<div className="long-running" role="status">{ongoing}</div>}<div ref={bottom}/></div>
 <div className="composer-area"><label className="controller-selector">Assistant mode<select aria-label="Assistant mode" value={assistantMode} disabled={busy} onChange={e=>setAssistantMode(e.target.value as AssistantMode)}>{routing&&<><option value="auto">Auto</option><option value="discussion">Discuss (read only)</option></>}<option value="staged">Workflow assistant</option><option value="draft">Draft workflow first</option><option value="legacy">Legacy assistant</option></select></label>
 {assistantMode!=='legacy'&&assistantMode!=='discussion'&&<label className="controller-selector">{assistantMode==='auto'?'Check when coding':'Check during chat'}<select aria-label={assistantMode==='auto'?'Check when coding':'Check during chat'} value={verifyGoal} disabled={busy} onChange={event=>setVerifyGoal(event.target.value as 'functional'|'stub')}>
  <option value="functional">Project tools</option><option value="stub">Source stubs</option>
 </select></label>}{selectedNode&&<div className="node-chip"><GitBranch size={13}/><span>{selectedNode.path}:{selectedNode.line}</span><button title="Clear selection" onClick={()=>setSelectedNode(null)}><X size={12}/></button></div>}<form className="composer" onSubmit={e=>void send(e)}><textarea ref={composer} aria-label="Describe your analysis" placeholder={assistantMode==='auto'?'Ask a question or request a workflow change…':assistantMode==='discussion'?'Ask about your project or the library…':'Describe the analysis you want to build…'} value={prompt} onChange={e=>setPrompt(e.target.value)} onKeyDown={e=>{if(e.key==='Enter'&&!e.shiftKey){e.preventDefault();void send();}}}/><div className="composer-tools"><button type="button" title="Import a project" disabled={!project||busy} onClick={()=>setModal('import')}><Plus size={17}/></button>{assistantMode==='auto'?<span className="assistant-hint">{verifyGoal==='stub'?'Auto can edit. Source stubs can produce placeholders. Choose Project tools for real outputs.':'Auto can edit and run workflows. Choose Discuss for read-only answers.'}</span>:assistantMode==='discussion'?<span className="assistant-hint">Read only · No edits or runs</span>:<span>Scientific intent → Nextflow DSL2</span>}{busy?<button type="button" className="send stop" title="Stop operation" onClick={()=>void guard(async()=>{await api(`/sessions/${session!.id}/cancel`,{});})}><Square size={14}/></button>:<button className="send" disabled={!prompt.trim()||saving||diagramSaving||(dirty&&assistantMode!=='discussion')} title="Send request"><ArrowUp size={18}/></button>}</div></form><div className="composer-note">{dirty?'Changes are unsaved. Save before requesting an edit or a run.':'Review results before using a workflow for scientific analysis.'}</div></div></section>
 {split&&<Divider pane="chat" {...layout.divider}/>}
 <section className="workspace">
 <div className="workspace-toolbar">
  <div className="workspace-tabs">
   {layout.desktop&&hasWorkflow&&<button className={split?'active':''} aria-pressed={split} title="Show chat, code and workflow together" onClick={openSplit}><Columns3 size={15}/>Split</button>}
   <button className={tab==='workflow'&&!split?'active':''} onClick={()=>{layout.setEnabled(false);setTab('workflow');}}><GitBranch size={15}/>Workflow</button>
   <button className={tab==='code'?'active':''} onClick={()=>{setWide(false);setTab('code');}}><Code2 size={15}/>Code</button>
   <button className={tab==='changes'?'active':''} onClick={()=>{setWide(false);setTab('changes');}}><Activity size={15}/>Changes</button>
   <button className={tab==='checks'?'active':''} onClick={()=>{setWide(false);setTab('checks');}}><ShieldCheck size={15}/>Checks{(workflowVerification||validation)&&<span className={'status-count '+(passed?'ok':'warn')} title={checkHint} aria-label={checkHint}>{passed?<Check size={10}/>:<span>!</span>}</span>}</button>
  </div>
  {tab==='workflow'&&hasWorkflow&&<button className="workspace-size" title={expanded?'Restore workspace (Esc)':'Expand workspace'} aria-label={expanded?'Restore workspace':'Expand workspace'} onClick={()=>setWide(!wide)}>
   {expanded?<Minimize2 size={15}/>:<Maximize2 size={15}/>}<span>{expanded?'Restore workspace':'Expand workspace'}</span>
  </button>}
  <button title="Agent activity" onClick={()=>setActivity(a=>!a)} className={activity?'icon-active':''}><Terminal size={16}/></button>
 </div>
 {tab==='workflow'&&!hasWorkflow&&<section className="workflow-start">
  {busy?<Loader2 className="spin" size={26}/>:<GitBranch size={26}/>}
  <h2>{busy&&discussing?'Read-only discussion':busy?entry?'Waiting for '+entry:'Waiting for the first workflow file':'No workflow saved yet'}</h2>
  <p role="status">{busy&&discussing?'Your answer will appear in chat. Your project files will stay unchanged.':busy?controllerProgress?.detail||'The diagram will appear as soon as a workflow file is saved.':fileList.length?'The project contains files. Ask the assistant to build a workflow from them.':'Describe your request in chat or bring an existing workflow into this workspace.'}</p>
  <div>
   <button onClick={focusChat}><MessageSquare size={15}/>{busy?'Follow in chat':'Open chat'}</button>
   {fileList.length>0&&<button onClick={()=>setTab('code')}><FileCode2 size={15}/>View files</button>}
   {project&&!busy&&!fileList.length&&<button onClick={()=>setModal('import')}><Import size={15}/>Import project</button>}
   {busy&&<button onClick={()=>setActivity(true)}><Terminal size={15}/>View activity</button>}
  </div>
 </section>}
 {(split||tab==='code'||tab==='changes')&&<section aria-label="Source editor" className="editor-layout">
   {!split&&<div className="file-tree">
    <div className="tree-heading">PROJECT FILES<button title="Import project" disabled={!project||writing} onClick={()=>setModal('import')}><Import size={13}/></button></div>
    {fileList.map(f=><button className={selectedFile===f.path?'selected':''} key={f.path} onClick={()=>void selectFile(f.path)}><FileCode2 size={13}/><span>{f.path}</span></button>)}
    {!fileList.length&&<p>No source files yet.</p>}
   </div>}
   <div className="full-editor">
    <div className="file-heading">
     <span><FileCode2 size={15}/>{split?
      <select aria-label="Source file" value={selectedFile} disabled={saving||diagramSaving} onChange={e=>void selectFile(e.target.value)}>
       {fileList.map(f=><option key={f.path} value={f.path}>{f.path}</option>)}
      </select>:selectedFile}</span>
     {split&&<button className="locate-step" title="Find the step at the cursor in the saved workflow" aria-label="Show line in diagram" disabled={writing||dirty} onClick={()=>locateRef.current?.()}><LocateFixed size={15}/>Locate</button>}
     <button className="save-source" onClick={()=>void save()} disabled={!project||writing||!dirty}><Save size={14}/>{saving?'Saving…':'Save'}</button>
    </div>
    <div className="source-canvas">
     {tab==='changes'?<DiffEditor height="100%" original={before} modified={source} language="groovy" options={{readOnly:true,minimap:{enabled:false},fontSize:12,automaticLayout:true}}/>:
      <Editor key={project?.id+':'+selectedFile} focusLine={selectedNode?.path===selectedFile?selectedNode.line:undefined} focusKey={focusKey}
       height="100%" value={source} onChange={changeSource} locateRef={locateRef} onLocate={split&&!dirty&&!writing?locateInDiagram:undefined}
       language={selectedFile.endsWith('.json')?'json':'groovy'}
       options={{readOnly:writing,minimap:{enabled:false},fontSize:split?13:12,automaticLayout:true,scrollBeyondLastLine:false,padding:{top:16},wordWrap:split?'on':'off',lineNumbersMinChars:3,renderLineHighlight:'gutter'}}/>}
    </div>
    {split&&<div className={'source-status'+(dirty?' unsaved':'')} role="status">
      <span>{dirty?'Unsaved changes':saving?'Saving…':'Saved'}</span>
      {dirty?'Diagram shows the saved file':selectedNode?.path===selectedFile?'Linked to line '+selectedNode.line:'Select code to find a step'}
    </div>}
   </div>
 </section>}
 {split&&<Divider pane="code" {...layout.divider}/>}
 {hasWorkflow&&project&&
  <div className="workflow-pane" hidden={tab!=='workflow'}>
  <WorkflowDiagramEditor split={split} wide={wide} initialFocus={initialFocus} onFocusUsed={()=>setInitialFocus(undefined)} key={project.id} project={project.id} entries={entries} entry={entry} setEntry={chooseWorkflow}
   changedKey={editorRefreshKey(live.current.hash,runtimeProfile,workflowVerification,editorEpoch)}
   disabled={busy||dirty||saving}
   locate={split&&!dirty?locate:undefined}
   onPeek={split&&!dirty&&!writing?location=>void selectFile(location.path,location,true):undefined}
   onSource={location=>void selectFile(location.path,location)}
   onSaving={setDiagramSaving}
   onSaved={()=>{setSelectedNode(null);setLocate(undefined);return guard(()=>refreshFiles(project));}}
   onVerify={()=>void verifyWorkflow(false,true)}/></div>}
 {tab==='checks'&&<div className="checks"><div className="checks-intro"><span className="section-icon"><ShieldCheck size={22}/></span><h2>Check the workflow</h2>
  {hasWorkflow&&<label className="check-target">Workflow file
   <select aria-label="Workflow to check" value={entry} disabled={writing||dirty} onChange={event=>chooseWorkflow(event.target.value)}>
    {entries.map(path=><option key={path}>{path}</option>)}
   </select>
  </label>}
  <p>Inspect syntax, preview the steps, or run with project inputs.<br/>Execution output and behavioral checks show their own evidence.</p></div><div className="runtime-profile"><label>Nextflow version<select aria-label="Nextflow version" value={runtimeProfile.version} disabled={busy||!project} onChange={e=>void changeRuntime({...runtimeProfile,version:e.target.value})}><option value="26.10.5">26.10.5 · current syntax</option><option value="26.04.6">26.04.6 · workflow study</option></select></label><label>Workflow compatibility<select aria-label="Workflow compatibility" value={runtimeProfile.parser} disabled={busy||!project} onChange={e=>void changeRuntime({...runtimeProfile,parser:e.target.value})}><option value="v2">Current DSL2 syntax</option><option value="v1">Legacy DSL2 libraries</option></select></label></div>{runtimeProfile.parser==='v1'&&<p className="runtime-note">Legacy mode supports older Groovy-based workflows. Check the source notes in Workflow for syntax the editor could only partially read.</p>}<div className="check-actions">{[['lint','Syntax','Parse and analyse the source'],['preview','Preview','Construct the workflow graph'],['stub','Stub run','Run source-owned test stubs'],['functional','Run workflow','Execute using project inputs']].map(([mode,title,description])=><button key={mode} disabled={writing||dirty||!session||!hasWorkflow} onClick={()=>void runCheck(mode)}><Play size={15}/><strong>{title}</strong><span>{description}</span></button>)}</div><WorkflowVerification check={workflowVerification} requirements={workflowRequirements} progress={controllerProgress} busy={busy} goal={verifyGoal} onGoal={setVerifyGoal} onVerify={forceRun=>void verifyWorkflow(forceRun)} available={!writing&&!dirty&&!!session&&hasWorkflow}/><GraphEvidence check={knowledgeCheck} onSource={(path,line)=>void selectFile(path,{path,line})}/>{validation&&<div className="result-card"><div><span className={'verdict '+validation.status.toLowerCase()}>{validation.status}</span><strong>{validation.mode} · Nextflow {validation.version}{validation.parser==='v1'?' · legacy DSL2':validation.parser==='v2'?' · current DSL2':''}</strong><small>{(validation.elapsedMs/1000).toFixed(1)}s</small></div>{validation.findings.map((f,i)=><p key={i}>{f.detail}</p>)}{(validation.stderr||validation.stdout)&&<details><summary>Execution output</summary><pre>{validation.stdout+'\n'+validation.stderr}</pre></details>}</div>}{witness.map((w,i)=><div className="result-card" key={i}><div><span className={'verdict '+w.status.toLowerCase()}>{w.status}</span><strong>{w.relation.replaceAll('_',' ')}</strong></div><p>{w.detail}</p><small>{w.runs} controlled executions · {w.evidenceScope}</small>{w.status==='FAIL'&&<details><summary>Counterexample</summary><pre>{JSON.stringify({samples:w.samples,baseline:w.baseline,followup:w.followup},null,2)}</pre></details>}</div>)}{!validation&&!knowledgeCheck&&!workflowVerification&&!witness.length&&<div className="check-empty">{pending?'Waiting for the new workflow file.':'No current checks to show for this workflow.'}</div>}</div>}
 <footer className="workspace-footer"><span><span className={'mini-dot '+(busy?'amber':'green')}/>{busy?'Operation in progress':'Ready'}{project&&<span className="footer-divider">·</span>}{project&&<span>{fileList.length} files</span>}</span><span>{dirty?'Saved revision only':checkStatus?.title??'Nextflow DSL2'}</span></footer></section>
 {activity&&<aside className="activity-panel"><div className="section-heading"><h2><Terminal size={15}/>Agent activity</h2><button title="Close activity" onClick={()=>setActivity(false)}><X size={16}/></button></div><p className="activity-note">Actual model calls, tools, and execution events.</p>{tools.map(e=><details key={e.id} className="activity-event"><summary><span className={'event-dot '+(e.kind==='tool_end'?'complete':'')}/><span>{e.kind==='tool_start'?(e.data as any).name:e.kind.replaceAll('_',' ')}</span><small>{new Date(e.createdAt).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'})}</small></summary><pre>{JSON.stringify(e.data,null,2)}</pre></details>)}{!tools.length&&<p className="activity-note">Activity will appear when you send a request.</p>}</aside>}
 </Suspense></main></div><input ref={upload} type="file" accept=".zip" hidden onChange={e=>{const f=e.target.files?.[0];if(f)void importArchive(f);e.target.value='';}}/>
 {modal&&<div className="modal-backdrop" onMouseDown={()=>setModal(null)}><section role="dialog" aria-modal="true" aria-label={modal==='project'?'Create project':'Import project'} className="modal" onMouseDown={e=>e.stopPropagation()}><button className="modal-close" title="Close dialog" onClick={()=>setModal(null)}><X size={18}/></button><span className="section-icon">{modal==='project'?<Folder size={23}/>:<Import size={23}/>}</span><h2>{modal==='project'?'A new analysis starts here':'Bring your workflow'}</h2><p>{modal==='project'?'Give your project a name. You can describe the science next.':'Import into an empty project from a public repository or ZIP archive.'}</p>{modal==='project'?<form onSubmit={e=>void newProject(e)}><label>Project name<input autoFocus placeholder="e.g. Outbreak genome analysis" value={name} onChange={e=>setName(e.target.value)} required maxLength={100}/></label><button className="primary">Create project<ArrowRight size={16}/></button></form>:<><form onSubmit={e=>void importRepository(e)}><label>Repository URL<input autoFocus type="url" placeholder="https://github.com/organisation/workflow" value={gitUrl} onChange={e=>setGitUrl(e.target.value)} required/></label><button className="primary" disabled={submitting}>{submitting?<Loader2 className="spin" size={16}/>:<>Import repository<ArrowRight size={16}/></>}</button></form><div className="modal-or">or</div><button className="archive-button" onClick={()=>{setModal(null);upload.current?.click();}}><Upload size={16}/>Upload a ZIP archive</button></>}</section></div>}</div>;
}
