import {useEffect,useId,useMemo,useRef,useState,type DragEvent,type FormEvent,type MouseEvent} from 'react';
import {Background,Controls,ReactFlow,type Connection,type Edge,type NodeChange,type ReactFlowInstance} from '@xyflow/react';
import {ArrowDownRight,ArrowLeft,Check,ChevronDown,Code2,GitBranch,ListChecks,Plus,RefreshCw,Search,Undo2,X} from 'lucide-react';
import type {EditorDraft,EditorEvidence,EditorNode,EditorOperation,EditorPort,EditorScalar,EditorSource,OperatorCard,OperatorField,WorkflowEditorModel} from '../../shared/workflow-editor';
import {api} from './api';
import {type CodeLocation,sourceMatches,stepLocation,portraitLayout} from './workspace-layout';
import {linkedOutput,preferredWorkflowEntry,type WorkflowFocus} from './live-state';
import '@xyflow/react/dist/style.css';
import './workflow-diagram-editor.css';

import {canvasEdges as buildCanvasEdges,labels,MeasureDiagramPorts,nodeTypes,edgeTypes,useDiagramNodeMeasurements,type CanvasNode} from './workflow-step';
import {connectedFocus,graphLayout} from './workflow-layout';
import {BranchRules,InputRows,ConnectionGuide,InlineWorkflow,RecordedRow,StepGuide,WorkflowGuide} from './WorkflowGuide';
import {optionSetting,diagramMatches,evidenceLabel,parentGuideScope,recordedIdentifiers,recordMatch,selectedGuideScope,stepTitle} from './workflow-guide';

const transferType='application/x-studio-workflow-item';

function EvidencePanel({data,sample='',onOutput,section=false}:{data:EditorEvidence;sample?:string;onOutput?:(id:string)=>void;section?:boolean}) {
  return <section className="editor-evidence">
    <div className="editor-evidence-title">{section?'Draft check'+(data.mode?' · '+data.mode:''):evidenceLabel(data)}</div>
    <div className="editor-evidence-badges">
      <span>Native <b>{data.native}</b></span><span>Observation <b>{data.observation}</b></span><span>Behavior <b>{data.behavior}</b></span>
    </div>
    {data.finding&&<p>{data.finding}</p>}
    {data.observationDetail&&<p>{data.observationDetail}</p>}
    {data.scope&&<p>{data.scope}</p>}
    {data.outputs.map((output,index)=>{
      const visible=sample?output.rows.filter(row=>recordMatch(row,sample)):output.rows;
      return <details key={`${output.workflow}.${output.port}-${index}`} open={sample?visible.length>0:undefined}>
        <summary>{output.port} <span>{sample&&`${visible.length} matching · `}{output.count} captured {output.count===1?'record':'records'}{output.complete?'':' · partial'}</span></summary>
        <p>{output.workflow}{output.node&&onOutput&&<button type="button" onClick={()=>onOutput(output.node!)}>Show delivery</button>}</p>
        {visible.map((row,position)=><RecordedRow key={position} row={row} query={sample}/>)}
        {output.count>output.rows.length&&<p>Showing the first {output.rows.length} records.</p>}
        {sample&&!visible.length&&<p>This identifier is absent from the displayed records.</p>}
      </details>;
    })}
    {!!data.receipts.length&&<details><summary>Receipt IDs</summary><pre>{data.receipts.join('\n')}</pre></details>}
  </section>;
}

function Field({field,value,onChange}:{field:OperatorField;value:EditorScalar;onChange:(value:EditorScalar)=>void}) {
  if(field.type==='boolean')return <label className="editor-checkbox"><input type="checkbox" checked={value===true} onChange={event=>onChange(event.target.checked)}/>{field.label}</label>;
  return <label>{field.label}{field.type==='choice'
    ?<select value={String(value)} onChange={event=>onChange(event.target.value)}>{field.choices?.map(choice=><option key={choice}>{choice}</option>)}</select>
    :<input type={field.type==='number'?'number':'text'} value={value===null?'null':String(value)} maxLength={2048}
      onChange={event=>onChange(field.type==='number'?(event.target.value===''?null:Number(event.target.value)):event.target.value)}/>}</label>;
}
function literal(text?:string):EditorScalar|undefined {
  if(text===undefined)return;
  if(/^'[^'\\\r\n]*'$|^"[^"\\$\r\n]*"$/.test(text))return text.slice(1,-1);
  if(/^(?:true|false|null|-?\d+(?:\.\d+)?)$/.test(text))return JSON.parse(text);
}
function defaultField(key:string,label:string,value:EditorScalar) {
  return {key,label,type:typeof value==='boolean'?'boolean':typeof value==='number'?'number':'text',initial:value??'null'} satisfies OperatorField;
}
function ScalarForm({field,current,apply,disabled=false}:{field:OperatorField;current:EditorScalar;apply:(value:EditorScalar)=>void;disabled?:boolean}) {
  const [value,setValue]=useState(current);
  useEffect(()=>setValue(current),[current]);
  return <form className="editor-form-line" onSubmit={event=>{event.preventDefault();apply(value);}}>
    <Field field={field} value={value} onChange={setValue}/>
    <button disabled={disabled||value===current}>Review</button>
  </form>;
}

function choices(model:WorkflowEditorModel,node:EditorNode) {
  return model.nodes.filter(producer=>producer.scope===node.scope&&producer.id!==node.id&&(node.kind==='output'||producer.source.end<=node.source.start))
    .flatMap(producer=>producer.outputs.filter(port=>port.expression).map(port=>({node:producer,port})));
}
type Peer = ReturnType<typeof choices>[number];
function StreamPicker({items,value,change,label}:{items:Peer[];value:string;change:(value:string)=>void;label:string}) {
  return <label>{label}<select value={value} onChange={event=>change(event.target.value)}>
    <option value="">Choose an output</option>
    {items.map(({node,port},index)=><option value={index} key={node.id+':'+port.id}>{node.label} · {port.label} ({port.expression})</option>)}
  </select></label>;
}
function OperatorForm({operator,peers,apply,disabled}:{operator:OperatorCard;peers:Peer[];apply:(fields:Record<string,EditorScalar>,other?:{node:string;port:string})=>void;disabled:boolean}) {
  const [fields,setFields]=useState<Record<string,EditorScalar>>(Object.fromEntries(operator.fields.map(field=>[field.key,field.initial])));
  const [peer,setPeer]=useState('');
  const needsPeer=operator.fields.some(field=>field.key==='inputs');
  return <form className="editor-control-fields" onSubmit={event=>{
    event.preventDefault();
    const picked=peer===''?undefined:peers[Number(peer)];
    apply(fields,picked?{node:picked.node.id,port:picked.port.id}:undefined);
  }}>
    {needsPeer&&<StreamPicker items={peers} value={peer} change={setPeer} label="Right or additional stream"/>}
    {operator.fields.filter(field=>field.key!=='inputs').map(field=><Field key={field.key} field={field} value={fields[field.key]} onChange={value=>setFields(old=>({...old,[field.key]:value}))}/>)}
    <button className="editor-primary" disabled={disabled||needsPeer&&!peer}>Review {operator.name}</button>
  </form>;
}
function OperatorHelp({operator}:{operator:OperatorCard}) {
  return <div className="editor-help"><p>{operator.description}</p>
    {operator.input&&<div className="editor-example"><div><span>Example input</span><code>{operator.input}</code></div><div><span>Example output</span><code>{operator.output}</code></div></div>}
    <a href={operator.documentation} target="_blank" rel="noreferrer">Nextflow reference ↗</a>
    {operator.name==='cross'&&<CrossWalkthrough/>}
  </div>;
}
function CrossWalkthrough() {
  const [useRunId,setUseRunId]=useState(false);
  const datasets=['DS999992','DS999993'];
  const methods=['fastp','trimmomatic'];
  const records=methods.map(method=>datasets.map(dataset=>({dataset,id:`261012-${dataset.slice(2)}-1PP_trimming-${method}`})));
  const key=(row:{dataset:string;id:string})=>useRunId?row.id:row.dataset;
  const right=new Set(records[1].map(key));
  const matches=records[0].map(key).filter(value=>right.has(value));
  return <details className="editor-cross-example"><summary>Try a saved two-method comparison</summary>
    <p>These are keys from a saved 26.04.6 stub verification. This comparison uses those recorded keys.</p>
    <label>Match by<select value={useRunId?'run':'dataset'} onChange={event=>setUseRunId(event.target.value==='run')}>
      <option value="dataset">Dataset ID</option><option value="run">Full execution ID</option></select></label>
    <p role="status">{matches.length} shared {matches.length===1?'key':'keys'}{matches.length?` · ${matches.join(', ')}`:''}</p>
    {records.map((rows,index)=><div key={methods[index]}><strong>{index===0?'Left':'Right'} · {methods[index]} complete_files</strong>
      <pre>{rows.map(row=>`${row.dataset} · ${row.id} · 3 recorded files`).join('\n')}</pre></div>)}
  </details>;
}
function ConnectionForm({node,port,model,apply,disabled}:{node:EditorNode;port:EditorPort;model:WorkflowEditorModel;apply:(operation:EditorOperation)=>void;disabled:boolean}) {
  const [chosen,setChosen]=useState('');
  const options=choices(model,node);
  return <form className="editor-form-line" onSubmit={event=>{
    event.preventDefault();const choice=options[Number(chosen)];
    if(chosen&&choice)apply({kind:'connect',node:node.id,input:port.id,from:choice.node.id,port:choice.port.id});
  }}>
    <StreamPicker items={options} value={chosen} change={setChosen} label={`Connect ${port.label}`}/>
    <button disabled={disabled||!chosen}>Review</button>
  </form>;
}

type DiagramEditorProps={
  initialFocus?:WorkflowFocus;onFocusUsed?:()=>void;
  wide?:boolean;split?:boolean; locate?:CodeLocation;onPeek?:(location:EditorSource)=>void;
  onSaving?:(active:boolean)=>void;
  project:string;entries:string[];changedKey:string;disabled:boolean;
  onSource:(source:EditorSource)=>void;onSaved:()=>void|Promise<void>;onVerify:(entry:string)=>void;
};
export default function WorkflowDiagramEditor(props:DiagramEditorProps){
  const [chosen,setChosen]=useState<string>();
  const entry=preferredWorkflowEntry(props.entries,chosen);
  return <EntryEditor key={entry} {...props} entry={entry} setEntry={setChosen}/>;
}

function EntryEditor({project,entries,changedKey,disabled,onSource,onSaved,onVerify,onSaving,onPeek,locate,split=false,wide=false,initialFocus,onFocusUsed,entry,setEntry}:
  DiagramEditorProps&{entry:string;setEntry:(path:string)=>void}){

  // The key changes immediately when a different revision or request arrives.
  // Never render the preceding records while their replacement is loading.
  const [refreshCount,setRefreshCount]=useState(0);
  const refresh=()=>setRefreshCount(count=>count+1);
  const snapshotKey=JSON.stringify([project,entry,changedKey,refreshCount]);
  const [snapshot,setSnapshot]=useState<{key:string;model:WorkflowEditorModel}>();
  const model=snapshot?.key===snapshotKey?snapshot.model:undefined;
  const [editRequested,setEditing]=useState(false);
  const [overview,setOverview]=useState(false);
  const [detail,setDetail]=useState(false);
  const [scope,setScope]=useState('');
  const [parents,setParents]=useState<string[]>([]);
  const [selected,setSelected]=useState('');
  const [selectedEdge,setSelectedEdge]=useState('');
  const [expanded,setExpanded]=useState('');
  const flowId=useId();
  const flow=useRef<ReactFlowInstance<CanvasNode,Edge>|null>(null);
  const {dimensions,remember:rememberDimensions}=useDiagramNodeMeasurements();
  const [query,setQuery]=useState('');
  const sampleList=useId();
  const canSearch=model?.evidence?.outputs.some(output=>output.rows.length>0);
  const sample=canSearch?query.trim():'';
  const [catalog,setCatalog]=useState(false);
  const [catalogTerm,setCatalogTerm]=useState('');
  const [operator,setOperator]=useState('');
  const [target,setTarget]=useState<'insert'|'replace'>('insert');
  const [draft,setDraft]=useState<EditorDraft>();
  const [localBusy,setLocalBusy]=useState('');
  const [loading,setLoading]=useState(false);
  const [error,setError]=useState('');
  // A Code save or assistant edit can supersede the last diagram edit.
  const [message,setMessage]=useState<{text:string;revision?:string}>();
  const notice=message&&message.revision===model?.revision?message.text:'';
  const setNotice=(text:string,revision=model?.revision)=>setMessage(text?{text,revision}:undefined);
  const [offsets,setOffsets]=useState<Record<string,{x:number;y:number}>>({});
  const [goal,setGoal]=useState<'stub'|'functional'>('stub');
  const [component,setComponent]=useState('');
  const [attach,setAttach]=useState('');
  const [panel,setPanel]=useState<'selection'|'settings'|'evidence'|'palette'>('selection');
  const historyFile=useRef<HTMLInputElement>(null);
  const inspectorBody=useRef<HTMLDivElement>(null);
  useEffect(()=>{if(inspectorBody.current)inspectorBody.current.scrollTop=0;},[panel,selected,selectedEdge,scope]);
  const base=`/projects/${project}/workflow-editor`;
  const draftKey=`workflow-editor-draft:${project}:${entry}`;
  useEffect(()=>{
    if(!entry)return;
    let active=true;
    setLoading(true);
    setError('');
    setSnapshot(undefined);
    void api<WorkflowEditorModel>(base+'?entry='+encodeURIComponent(entry)).then(data=>{
      if(!active)return;
      setMessage(previous=>previous?.revision===data.revision?previous:undefined);
      setSnapshot({key:snapshotKey,model:data});
      setScope(previous=>selectedGuideScope(data,previous)??'');
    }).catch(cause=>{
      if(active)setError('Could not refresh the diagram. '+(cause as Error).message);
    }).finally(()=>{if(active)setLoading(false);});
    return()=>{active=false;};
  },[base,entry,snapshotKey]);
  useEffect(()=>{
    try{const item=localStorage.getItem('workflow-editor-layout:'+project+':'+entry);if(item)setOffsets(JSON.parse(item));else setOffsets({});}
    catch{setOffsets({});}
  },[project,entry]);
  useEffect(()=>{
    let active=true;
    try{
      const saved=localStorage.getItem(draftKey);
      if(saved)void api<EditorDraft>(base+'/drafts/'+encodeURIComponent(saved)).then(result=>{
        if(active){setDraft(result);setEditing(true);}
      }).catch(()=>{if(active)localStorage.removeItem(draftKey);});
    }catch{/* Draft review still works without browser storage. */}
    return()=>{active=false;};
  },[draftKey,base]);
  function rememberDraft(next:EditorDraft|undefined){
    setDraft(next);
    try {if(next)localStorage.setItem(draftKey,next.id);else localStorage.removeItem(draftKey);}catch{/* Ignore unavailable browser storage. */}
  }
  function savePosition(id:string,position:{x:number;y:number}) {
    const next={...offsets,[id]:position};
    setOffsets(next);
    try{localStorage.setItem('workflow-editor-layout:'+project+':'+entry,JSON.stringify(next));}catch{/* Layout remains available for the open view. */}
  }
  const node=model?.nodes.find(node=>node.id===selected&&node.scope===scope);
  const edge=model?.edges.find(edge=>edge.id===selectedEdge);
  const producer=model?.nodes.find(node=>node.id===edge?.from);
  const consumer=model?.nodes.find(node=>node.id===edge?.to);
  const currentScope=model?.scopes.find(item=>item.id===scope);
  const parentScope=model&&parentGuideScope(model,scope,parents.at(-1));
  const editing=editRequested&&!currentScope?.readOnlyReason;
  const operatorCard=model?.operators.find(item=>item.name===operator);
  const currentCard=model?.operators.find(item=>item.name===node?.symbol);
  const available=!disabled&&!localBusy&&!loading;
  const ready=!!model&&available;
  const hasLocalCheck=!!model?.evidence&&!model.evidence.imported;
  const focusNode=(id:string)=>{
    const target=model?.nodes.find(node=>node.id===id);
    if(target?.id!==expanded)setExpanded('');
    if(target?.symbol==='map'&&!editing)setDetail(true);
    if(target&&target.scope!==scope){setParents([...parents,scope]);setScope(target.scope);}
    setSelected(id);setSelectedEdge('');setOperator('');setComponent('');setPanel('selection');
  };
  useEffect(()=>{
    if(!model||!initialFocus||loading)return;
    const target=linkedOutput(model,initialFocus);
    if(!target)setNotice('This link points to a different workflow revision or output. Showing the saved workflow.');
    else{
      focusNode(target.id);
      if(initialFocus.sample&&canSearch)setQuery(initialFocus.sample);
      if(initialFocus.sample&&!canSearch)setNotice('No recorded samples are available for this revision.');
    }
    onFocusUsed?.();
  },[model,loading,initialFocus]);
  // Source coordinates are those of the saved revision. Never guess which of
  // several operators on a single line the user intended to inspect.
  const located=useRef<CodeLocation|undefined>(undefined);
  const [reveal,setReveal]=useState<CodeLocation>();
  useEffect(()=>{
    if(!locate||!model||loading||located.current===locate)return;
    located.current=locate;
    const matches=sourceMatches(model.nodes,locate);
    if(!matches.length&&model.settings?.some(({source})=>source?.path===locate.path&&source.line===locate.line)){
      setNotice('');setOverview(false);setPanel('settings');return;
    }
    if(matches.length!==1){
      setNotice(matches.length?'Several steps share this line. Select the step in the diagram.':'No step starts on this line in the selected workflow.');
      return;
    }
    setNotice('');setOverview(false);setDetail(true);
    focusNode(matches[0].id);
    setReveal(locate);
  },[locate,model,loading]);
  const focusEdge=(id:string)=>{setExpanded('');setNotice('');setSelectedEdge(id);setSelected('');setOperator('');setComponent('');setPanel('selection');};
  const layout=useMemo(()=>graphLayout(model?.nodes.filter(node=>node.scope===scope)??[],
    model?.edges??[],detail||editing),[model,scope,detail,editing]);
  const portrait=useMemo(()=>split&&!editing?portraitLayout(layout.layout,layout.links):undefined,[split,editing,layout]);
  const visibleEdge=layout.links.find(link=>link.id===selectedEdge);
  const visibleFocus=connectedFocus(layout.links,node?.id??'',selectedEdge);
  useEffect(()=>{
    if(!reveal||!node||!model)return;
    const frame=requestAnimationFrame(()=>{
      void flow.current?.fitView({nodes:[...visibleFocus.nodes].map(id=>({id})),padding:.16,minZoom:.16,maxZoom:1.15,duration:160});
      setReveal(undefined);
    });
    return ()=>cancelAnimationFrame(frame);
  },[reveal,node,model]);
  const opened=layout.layout.find(item=>item.node.id===expanded)?.node;
  const toggleInside=(step:EditorNode)=>{focusNode(step.id);setExpanded(previous=>previous===step.id?'':step.id);};
  const clearFocus=()=>{setSelected('');setSelectedEdge('');setOperator('');setPanel('selection');};
  const keys=useMemo(()=>recordedIdentifiers(model?.evidence),[model]);
  const {matched,hits,related,caption}=useMemo(()=>diagramMatches(model,sample,layout),[model,sample,layout]);
  const canvasNodes:CanvasNode[]=layout.layout.map(({node,position})=>({id:node.id,type:'workflow-step',position:portrait?.get(node.id)??offsets[node.id]??position,measured:dimensions[node.id],
    data:{step:node,vertical:!!portrait,editing:editing&&ready,match:matched.has(node.id),hit:hits.get(node.id),related:related.has(node.id),active:selected===node.id,
      muted:!editing&&visibleFocus.active&&!visibleFocus.nodes.has(node.id),expanded:opened?.id===node.id,
      onExpand:!editing&&(node.expand||node.kind==='operator')?toggleInside:undefined},
    ariaLabel:editing?`${labels[node.kind]} ${node.label}`:stepTitle(node)}));
  const canvasEdges=buildCanvasEdges(layout.links,model?.nodes??[],visibleFocus,selectedEdge,related);
  async function act(action:string,task:()=>Promise<void>){
    setError('');setNotice('');setLocalBusy(action);
    try{await task();}catch(cause){setError((cause as Error).message);}finally{setLocalBusy('');}
  }
  function loadRecords(file:File){
    if(!ready)return;
    void act('Loading saved records',async()=>{
      if(file.size>2_000_000)throw new Error('Choose a verification JSON file up to 2 MB.');
      const text=await file.text();
      let record:unknown;
      try{record=JSON.parse(text);}
      catch{throw new Error('Choose one saved verification as a JSON object.');}
      if(!record||typeof record!=='object'||Array.isArray(record))throw new Error('Choose one saved verification as a JSON object.');
      await api(base+'/history?entry='+encodeURIComponent(entry),record);
      refresh();
    });
  }
  function propose(operation:EditorOperation){
    if(!model||!ready)return;
    void act('Preparing draft',async()=>rememberDraft(await api<EditorDraft>(base+'/drafts',{entry,revision:model.revision,operation})));
  }
  function connect(connection:Connection){
    if(connection.sourceHandle&&connection.targetHandle)propose({kind:'connect',node:connection.target,input:connection.targetHandle,from:connection.source,port:connection.sourceHandle});
  }
  function drop(event:DragEvent<HTMLDivElement>){
    if(!editing||!ready||!event.dataTransfer.types.includes(transferType))return;
    const id=(event.target as Element).closest('.react-flow__edge')?.getAttribute('data-id');
    if(!id||!model?.edges.some(edge=>edge.id===id&&edge.editable))return;
    event.preventDefault();
    const item=event.dataTransfer.getData(transferType);
    focusEdge(id);setTarget('insert');
    if(item.startsWith('operator:'))setOperator(item.slice(9));
    if(item.startsWith('component:'))setComponent(item.slice(10));
  }
  function submitOperator(fields:Record<string,EditorScalar>,other?:{node:string;port:string}){
    if(target==='insert'&&edge)propose({kind:'insertOperator',edge:edge.id,operator,fields,other});
    if(target==='replace'&&node)propose({kind:'operator',node:node.id,operator,fields,other});
  }
  function chooseOperator(name:string){
    setOperator(name);
    setTarget(node?'replace':'insert');
    if(node||edge)setPanel('selection');
  }
  function showScope(id:string,forward=true){
    if(forward)setParents(id===model?.root?[]:[...parents,scope]);
    setScope(id);setSelected('');setSelectedEdge('');setExpanded('');setOperator('');setComponent('');setPanel(sample?'evidence':'selection');
  }
  function applyDraft(action:'apply'|'undo'){
    const id=action==='apply'?draft?.id:model?.undo;
    if(!id)return;
    onSaving?.(true);
    void act(action==='apply'?'Saving revision':'Restoring revision',async()=>{
      const result=await api<{revision?:string}>(base+`/drafts/${id}/${action}`,{});
      rememberDraft(undefined);setSelected('');setSelectedEdge('');setOperator('');
      await onSaved();refresh();
      if(result.revision)setNotice(action==='apply'?'Revision saved. Verify the saved workflow to check its outputs.':'Previous source revision restored.',result.revision);
    }).finally(()=>onSaving?.(false));
  }
  function checkDraft(event:FormEvent){
    event.preventDefault();
    if(!draft)return;
    void act('Checking draft',async()=>rememberDraft(await api<EditorDraft>(base+`/drafts/${draft.id}/check`,{goal})));
  }
  const operatorTarget=node??consumer;
  const staleDraft=!!draft&&!!model&&draft.revision!==model.revision;
  const pickComponent=(id:string)=>{setComponent(id);if(edge)setPanel('selection');};
  return <div className="workflow-editor">
    <div className="editor-toolbar">
      <label className="editor-entry"><span>Workflow file</span><select value={entry} onChange={event=>setEntry(event.target.value)} disabled={!!localBusy}>{entries.map(file=><option key={file}>{file}</option>)}</select></label>
      <div className="editor-toolbar-actions">
        <button aria-pressed={overview&&!editing} onClick={()=>{setEditing(false);setOverview(true);}}>Overview</button>
        <button aria-pressed={!overview&&!editing} onClick={()=>{setEditing(false);setOverview(false);if(sample)setPanel('evidence');}}>Diagram</button>
        <button aria-pressed={editing} disabled={!model||!!currentScope?.readOnlyReason} onClick={()=>{
          if(visibleEdge?.via.length){clearFocus();setNotice('Select one of the expanded connections to edit.');}
          setEditing(true);setDetail(true);setOverview(false);
        }}>Edit draft</button>
        <button title="Refresh from saved files" aria-label="Refresh from saved files" onClick={refresh} disabled={loading||!!localBusy}><RefreshCw size={15}/></button>
        {model?.undo&&<button onClick={()=>applyDraft('undo')} disabled={!available}><Undo2 size={15}/>Undo</button>}
        <button onClick={()=>onVerify(entry)} disabled={!entry||!available}><ListChecks size={14}/>Verify saved workflow</button>
      </div>
    </div>
    {(!overview||editing)&&<div className="editor-scope-row">
      {parentScope&&<button onClick={()=>{showScope(parentScope,false);setParents(parents.slice(0,-1));}}><ArrowLeft size={14}/>Parent</button>}
      {currentScope&&<label>Subworkflow<select value={scope} onChange={event=>showScope(event.target.value)}>
        {model?.scopes.map(item=><option key={item.id} value={item.id}>{item.label}</option>)}
      </select></label>}
      {model&&<span>Nextflow {model.runtime.version} · parser {model.runtime.parser}{model.typing==='typed'?' · static types':''}</span>}
      {!editing&&!!model?.nodes.length&&<button onClick={()=>{setDetail(!detail);clearFocus();}}>{detail?'Collapse projections':'Show all projections'}</button>}
      {!editing&&visibleFocus.active&&<button onClick={()=>void flow.current?.fitView({nodes:[...visibleFocus.nodes].map(id=>({id})),padding:.16,minZoom:.16,maxZoom:1.15,duration:200})}>Fit selection</button>}
      {!editing&&<button disabled={!visibleFocus.active} onClick={clearFocus}>Clear focus</button>}
      {!editing&&<small>Click an arrow to see what passes between steps.</small>}
      {canSearch&&<label className="editor-sample"><Search size={14}/>
        <input type="search" list={sampleList} aria-label="Find a recorded sample" placeholder="Sample, run ID or filename" value={query}
          onChange={event=>{setQuery(event.target.value);setPanel('evidence');}}/>
        <datalist id={sampleList}>{keys.map(key=><option key={key} value={key}/>)}</datalist>
      </label>}
    </div>}
    {error&&<div className="editor-notice editor-error" role="alert">{error}<button aria-label="Dismiss error" onClick={()=>setError('')}><X size={15}/></button></div>}
    {(notice||localBusy||loading)&&<div className="editor-notice" role="status">{localBusy|| (loading?'Reading saved workflow…':notice)}</div>}
    {disabled&&editing&&<p className="editor-notice">Save changes in Code or wait for the active run before applying visual edits.</p>}
    {currentScope?.readOnlyReason&&(!overview||editRequested)&&<p className="editor-notice">{currentScope.readOnlyReason}</p>}
    {model&&model.issues.length>0&&<details className="editor-issues"><summary>Source inspection · {model.issues.length} {model.issues.length===1?'issue':'issues'}</summary>
      <ul>{model.issues.slice(0,30).map((issue,i)=><li key={i}>{issue}</li>)}</ul></details>}
    {!!model?.sourceNotes?.length&&<details className="editor-issues editor-source-notes"><summary>Legacy syntax · {model.sourceNotes.length} notes</summary>
      <ul>{model.sourceNotes.map(note=><li key={note}>{note}</li>)}</ul></details>}
    {overview&&!editing&&model&&<WorkflowGuide onPeek={onPeek} model={model} scope={scope} onScope={showScope} selectedId={selected}
      search={{value:query,onChange:setQuery}}
      onSource={onSource} onDiagram={step=>{setOverview(false);setDetail(true);focusNode(step.id);}}/>}
    {(!overview||editing)&&<div className="editor-workarea">
      <div className="editor-canvas-stack"><div className="editor-canvas editor-parent-canvas" onDragOver={event=>{if(editing&&event.dataTransfer.types.includes(transferType))event.preventDefault();}} onDrop={drop}>
        {canvasNodes.length>0?<ReactFlow<CanvasNode>
          onInit={instance=>{flow.current=instance;}} id={flowId} key={`${scope}:${detail||editing}:${wide}:${!!portrait}`} nodes={canvasNodes} edges={canvasEdges} nodeTypes={nodeTypes} edgeTypes={edgeTypes} fitView fitViewOptions={{padding:portrait ? .09 : .18,maxZoom:1}}
          nodesDraggable={editing&&ready} nodesConnectable={editing&&ready} deleteKeyCode={null} minZoom={.12} maxZoom={2}
          onNodeClick={(_event:MouseEvent,step:CanvasNode)=>{focusNode(step.id);onPeek?.(stepLocation(step.data.step));}} onEdgeClick={(_event:MouseEvent,link:Edge)=>focusEdge(link.id)}
          onPaneClick={()=>{if(!editing)clearFocus();}}
          onEdgesChange={changes=>{for(const change of changes)if(change.type==='select'&&change.selected)focusEdge(change.id);}}
          onNodesChange={(changes:NodeChange<CanvasNode>[])=>{rememberDimensions(changes);for(const change of changes){
            if(change.type==='position'&&change.position){
              if(change.dragging)setOffsets(previous=>({...previous,[change.id]:change.position!}));
              else savePosition(change.id,change.position);
            }
            if(change.type==='select'&&change.selected)focusNode(change.id);
          }}}
          onNodeDragStop={(_event:MouseEvent,step:CanvasNode)=>savePosition(step.id,step.position)} onConnect={connect}
        ><MeasureDiagramPorts layout={layout.layout}/><Background gap={22} color="#c5d6d5"/><Controls showInteractive={false}/></ReactFlow>:
          <div className="editor-canvas-empty"><GitBranch size={28}/><strong>{loading?'Reading workflow':'No resolved steps in this view'}</strong>
            <p>Open a Nextflow file or select a subworkflow to inspect its declared ports.</p></div>}
        {caption&&<div className="editor-canvas-caption">{caption}</div>}
      </div>
      {!editing&&model&&opened&&<InlineWorkflow key={opened.id} onPeek={onPeek} model={model} owner={opened} query={sample}
        ancestors={[scope]} onSource={onSource} onClose={()=>setExpanded('')} onSelect={step=>{focusNode(step.id);setExpanded('');}}/>}
      </div>
      <aside className="editor-inspector" aria-label="Workflow inspector">
        <div className="editor-inspector-tabs">{(['selection','settings','evidence','palette'] as const).map(item=><button key={item} aria-pressed={panel===item} onClick={()=>setPanel(item)}>
          {{selection:'Inspect',settings:'Inputs',evidence:'Evidence',palette:'Palette'}[item]}
        </button>)}</div>
        <div ref={inspectorBody} className="editor-inspector-body">
        {panel==='settings'&&<><h3>Inputs and settings</h3>
          {model?.settings.map(setting=><section className="editor-inspector-item" key={setting.key}><strong>{setting.key}</strong>
            <small>{setting.origin}</small>{setting.description&&<p>{setting.description}</p>}{setting.scope&&<p>{setting.scope}</p>}
            {setting.value!==undefined&&<code>{JSON.stringify(setting.value)}</code>}
            {setting.previewIds&&<div className="input-identifiers">{setting.previewIds.length?setting.previewIds.map((id,i)=><code key={i}>{id===sample?<mark>{id}</mark>:id}</code>):<small>No IDs selected.</small>}</div>}
            {editing&&setting.editable&&setting.value!==undefined&&(setting.choices?.length
              ?<form className="editor-form-line" onSubmit={event=>{event.preventDefault();propose({kind:'setting',key:setting.key,value:setting.choices![Number(new FormData(event.currentTarget).get('choice'))]});}}>
                <label>Allowed value<select name="choice" defaultValue={String(setting.choices.indexOf(setting.value))}>{setting.choices.map((choice,index)=><option key={index} value={index}>{JSON.stringify(choice)}</option>)}</select></label>
                <button disabled={!ready}>Review</button></form>
              :<ScalarForm field={defaultField(setting.key,'Project value',setting.value)} current={setting.value} disabled={!ready} apply={value=>propose({kind:'setting',key:setting.key,value})}/>)}
            {setting.source&&<button onClick={()=>onSource(setting.source!)}><Code2 size={14}/>Open source</button>}
          </section>)}
          {model?.tables.map(table=><section className="editor-inspector-item" key={table.node}>
            <strong>{table.path}</strong><small>Input table · {table.count} rows{table.key?` · identity column ${table.key}`:''}</small>
            <details open={table.rows.length<=5||undefined}><summary>Preview input records</summary>
              <InputRows table={table} sample={sample}/>
            </details>
            <button type="button" onClick={()=>focusNode(table.node)}>Show table reader</button>
          </section>)}
          {!model?.settings.length&&<p>Choose an input card to inspect where its data comes from.</p>}</>}
        {panel==='evidence'&&<>
          {model?.evidence?<EvidencePanel data={model.evidence} sample={sample} onOutput={focusNode}/>:<p>Run a workflow check to capture named delivery records.</p>}
          <div className="editor-inspector-item">
            <input ref={historyFile} hidden type="file" accept=".json,application/json" onChange={event=>{
              const file=event.target.files?.[0];event.target.value='';
              if(file)loadRecords(file);
            }}/>
            <button type="button" disabled={!ready||hasLocalCheck} onClick={()=>historyFile.current?.click()}>Load saved records</button>
            <small>{hasLocalCheck?'Saved records cannot replace a check from this workspace.':'Choose one verification JSON for this saved workflow, up to 2 MB. Earlier records cannot confirm a current run.'}</small>
          </div>
        </>}
        {panel==='palette'&&<>
          <h3>Tools and operators</h3>
          <label className="editor-search"><Search size={15}/><input aria-label="Search tools and operators" value={catalogTerm} onChange={event=>setCatalogTerm(event.target.value)} placeholder="Find a tool or operator"/></label>
          {!edge&&!node&&editing&&<p>Select a connection before inserting a tool or operator. You can also drag from the palette onto a connection.</p>}
          {currentScope?.components.filter(tool=>`${tool.label} ${tool.family}`.toLowerCase().includes(catalogTerm.toLowerCase())).map(tool=><button className="editor-palette-item" key={tool.id}
            draggable={editing} onDragStart={event=>event.dataTransfer.setData(transferType,'component:'+tool.id)}
            onClick={()=>{if(!editing){onSource(tool.source);return;}pickComponent(tool.id);}}>
              <span>{tool.label}</span><small>{tool.family}</small></button>)}
          {editing&&currentScope&&entries.some(file=>file!==currentScope.source.path)&&<details>
            <summary>Import a component from this project</summary>
            <form className="editor-control-fields" onSubmit={event=>{
              event.preventDefault();const form=new FormData(event.currentTarget);
              propose({kind:'importComponent',scope,path:String(form.get('module')),symbol:String(form.get('declaration')).trim(),alias:String(form.get('alias')).trim()||undefined});
            }}>
              <label>Project file<select name="module" required defaultValue=""><option value="">Choose a Nextflow file</option>
                {entries.filter(file=>file!==currentScope.source.path).map(file=><option key={file}>{file}</option>)}</select></label>
              <label>Process or workflow name<input name="declaration" required pattern="[A-Za-z_][A-Za-z_0-9]*"/></label>
              <label>Local alias (optional)<input name="alias" pattern="[A-Za-z_][A-Za-z_0-9]*"/></label>
              <button disabled={!ready}>Review import</button>
            </form>
          </details>}
          <button className="editor-palette-toggle" onClick={()=>setCatalog(!catalog)} aria-expanded={catalog}><ChevronDown size={15}/>Operator reference</button>
          {(catalog||catalogTerm)&&model?.operators.filter(card=>`${card.name} ${card.label} ${card.family}`.toLowerCase().includes(catalogTerm.toLowerCase())).map(card=><button className="editor-palette-item" key={card.name} aria-pressed={operator===card.name}
            draggable={editing&&card.guided} onDragStart={event=>event.dataTransfer.setData(transferType,'operator:'+card.name)} onClick={()=>chooseOperator(card.name)}><span>{card.label} <code>{card.name}</code></span><small>{card.guided?card.family:'Code'}</small></button>)}
          {operatorCard&&<OperatorHelp operator={operatorCard}/>}
        </>}
        {panel==='selection'&&node&&!editing&&model&&<StepGuide model={model} node={node} query={sample}
          onSelect={step=>focusNode(step.id)} onExpand={toggleInside} expanded={opened?.id===node.id} onSource={onSource}/>}
        {panel==='selection'&&node&&editing&&<>
          <div className="editor-detail-kind">{labels[node.kind]}</div><h3>{node.label}</h3>
          {node.symbol!==node.label&&<code>{node.symbol}</code>}
          <div className="editor-inspector-actions">
            {node.expand&&<button onClick={()=>showScope(node.expand!)}>Open subworkflow <ArrowDownRight size={14}/></button>}
            <button onClick={()=>onSource(node.operatorSource??node.source)}><Code2 size={14}/>Open code</button>
            {node.definition&&<button onClick={()=>onSource(node.definition!)}>Open definition</button>}
          </div>
          {model&&<BranchRules model={model} node={node} onSource={onSource}/>}
          {currentCard&&<OperatorHelp operator={currentCard}/>}
          {node.detail&&<details><summary>Source expression</summary><pre>{node.detail}</pre></details>}
          {!!node.logic?.length&&<details><summary>Logic inside this step</summary>
            {node.logic.map(step=><button key={step.source.start} onClick={()=>onSource(step.source)}><Code2 size={14}/>{step.symbol} · line {step.source.line}</button>)}
          </details>}
          {!!node.inputs.length&&<h4>Incoming</h4>}
          {node.inputs.map(port=>{
            const value=literal(port.expression);
            const wire=model?.edges.find(edge=>edge.to===node.id&&edge.in===port.id);
            const upstream=wire&&model?.nodes.find(candidate=>candidate.id===wire.from);
            const output=upstream?.outputs.find(candidate=>candidate.id===wire?.out);
            const streamInput=port.id==='delivery'||port.id==='receiver'||port.id.startsWith('bundle-');
            return <section className="editor-inspector-item" key={port.id}><strong>{port.label}</strong>
              {port.contract&&<code>{port.contract}</code>}{port.expression&&<small>{port.expression}</small>}
              {port.carrier&&port.carrier!=='unknown'&&<small>{port.carrier==='value'?'Reusable value':'Stream of records'}</small>}
              {upstream&&output&&<button type="button" onClick={()=>focusNode(upstream.id)}>
                Show producer · {upstream.label} · {output.label}
              </button>}
              {!wire&&port.diagnostic?<>
                <small>{port.diagnostic.message}</small>
                <button type="button" onClick={()=>onSource(port.diagnostic!.definition)}>Open source definition</button>
              </>:!wire&&streamInput&&port.expression&&value===undefined&&<small>No producer resolved in source. Open code to inspect the expression.</small>}
              {editing&&value!==undefined&&(['input','operator','condition','component'].includes(node.kind)||port.id==='destination')&&
                <ScalarForm field={defaultField(port.id,port.label,value)} current={value} disabled={!ready} apply={value=>propose({kind:'literal',node:node.id,input:port.id,value})}/>}
              {editing&&node.kind!=='input'&&node.kind!=='condition'&&node.kind!=='binding'&&port.id!=='destination'&&!port.id.startsWith('predicate-')&&
                (node.editable||node.kind==='output')&&<ConnectionForm node={node} port={port} model={model!} apply={propose} disabled={!ready}/>}
            </section>;
          })}
          {!!node.outputs.length&&<h4>Outgoing</h4>}
          {node.outputs.map(port=><section className="editor-inspector-item" key={port.id}><strong>{port.label}</strong>{port.contract&&<code>{port.contract}</code>}{port.expression&&<small>{port.expression}</small>}</section>)}
          {editing&&node.options?.map(key=>{
            const option=currentCard?.options.find(field=>field.key===key);
            if(!option)return null;
            const saved=optionSetting(node,key);
            if(saved.unknown)return <p key={key}>{option.label} · Inspect this expression in Code.</p>;
            const initial=saved.value??option.initial;
            return <form key={node.id+key+model?.revision} className="editor-form-line" onSubmit={event=>{
              event.preventDefault();
              const value=new FormData(event.currentTarget).get(key);
              propose({kind:'option',node:node.id,key,value:option.type==='number'?Number(value):option.type==='boolean'?value==='true':String(value)});
            }}><label>{saved.value===undefined?'Add ':''}{option.label}{option.type==='boolean'?<select name={key} defaultValue={String(initial)}><option>true</option><option>false</option></select>:
              <input name={key} type={option.type==='number'?'number':'text'} defaultValue={String(initial)} required/>}</label><button disabled={!ready}>Review</button></form>;
          })}
          {editing&&node.template&&<button onClick={()=>{setOperator(node.symbol);setTarget('replace');}}>Configure {node.symbol}</button>}
          {editing&&node.kind==='component'&&node.editable&&<section className="editor-inspector-item">
            <label>Replacement component<select value={component} onChange={event=>setComponent(event.target.value)}><option value="">Choose a component</option>
              {currentScope?.components.filter(tool=>tool.symbol!==node.symbol).map(tool=><option key={tool.id} value={tool.id}>{tool.label}</option>)}</select></label>
            <div className="editor-inspector-actions"><button disabled={!ready||!component} onClick={()=>propose({kind:'component',node:node.id,component})}>Review replacement</button>
              <button disabled={!ready} onClick={()=>propose({kind:'component',node:node.id})}>Review removal</button></div>
          </section>}
          {editing&&node.outputs.some(port=>port.expression)&&<details><summary>Add a downstream component</summary>
            <label>Source output<select value={attach} onChange={event=>setAttach(event.target.value)}><option value="">Choose output</option>
              {node.outputs.filter(port=>port.expression).map(port=><option key={port.id} value={port.id}>{port.label}</option>)}</select></label>
            <label>Component<select value={component} onChange={event=>setComponent(event.target.value)}><option value="">Choose a component</option>
              {currentScope?.components.filter(tool=>tool.input&&tool.output).map(tool=><option key={tool.id} value={tool.id}>{tool.label}</option>)}</select></label>
            <button disabled={!ready||!component||!attach} onClick={()=>propose({kind:'addComponent',scope,component,from:node.id,port:attach})}><Plus size={14}/>Review addition</button>
          </details>}
        </>}
        {panel==='selection'&&!editing&&model&&visibleEdge&&<ConnectionGuide model={model} link={visibleEdge}
          onSelect={step=>focusNode(step.id)} onSource={onSource}/>}
        {panel==='selection'&&editing&&edge&&producer&&consumer&&<>
          <div className="editor-detail-kind">Declared connection</div><h3>{producer.label} to {consumer.label}</h3>
          <p>{producer.outputs.find(port=>port.id===edge.out)?.contract??producer.outputs.find(port=>port.id===edge.out)?.label} → {consumer.inputs.find(port=>port.id===edge.in)?.label}</p>
          <button onClick={()=>onSource(consumer.operatorSource??consumer.source)}><Code2 size={14}/>Open consumer</button>
          {editing&&edge.editable&&<>
            <ConnectionForm node={consumer} port={consumer.inputs.find(port=>port.id===edge.in)!} model={model!} apply={propose} disabled={!ready}/>
            <label>Insert operator<select value={operator} onChange={event=>{setOperator(event.target.value);setTarget('insert');}}>
              <option value="">Choose an operator</option>{model?.operators.filter(card=>card.guided).map(card=><option key={card.name} value={card.name}>{card.name} · {card.label}</option>)}</select></label>
            <label>Insert component<select value={component} onChange={event=>setComponent(event.target.value)}>
              <option value="">Choose a component</option>{currentScope?.components.filter(tool=>tool.input&&tool.output).map(tool=><option key={tool.id} value={tool.id}>{tool.label}</option>)}</select></label>
            {component&&<button onClick={()=>propose({kind:'insertComponent',edge:edge.id,component})} disabled={!ready}>Review insertion</button>}
          </>}
        </>}
        {panel==='selection'&&!node&&!visibleEdge&&<>
          <h3>Follow the data</h3><p>Select a step or connector to see its input, output, and source. Expand a subworkflow to inspect how its records move.</p>
          {!!canvasNodes.length&&<label>Step<select value="" onChange={event=>focusNode(event.target.value)}><option value="">Choose a step</option>{canvasNodes.map(item=><option key={item.id} value={item.id}>{item.data.step.label}</option>)}</select></label>}
          {!!layout.links.length&&<label>Connection<select value="" onChange={event=>focusEdge(event.target.value)}><option value="">Choose a connection</option>{layout.links.filter(link=>!editing||link.editable).map(link=><option value={link.id} key={link.id}>{model?.nodes.find(item=>item.id===link.from)?.label} → {model?.nodes.find(item=>item.id===link.to)?.label} · {model?.nodes.find(item=>item.id===link.to)?.inputs.find(port=>port.id===link.in)?.label}</option>)}</select></label>}
          <button onClick={()=>setPanel('palette')}>Browse operators</button>
        </>}
        {panel==='selection'&&operatorCard&&editing&&operatorTarget&&operatorCard.guided&&(target==='insert'&&edge?.editable||target==='replace'&&node?.template)&&
          <section className="editor-inspector-item" key={operatorCard.name+operatorTarget.id}><h4>{target==='insert'?'Insert':'Configure'} {operatorCard.name}</h4>
            <OperatorHelp operator={operatorCard}/><OperatorForm operator={operatorCard} peers={choices(model!,operatorTarget)} disabled={!ready} apply={submitOperator}/>
          </section>}
        </div>
      </aside>
    </div>}
    {model&&draft&&<div className="editor-review" role="region" aria-label="Review diagram draft">
      <div className="editor-review-head"><div><div className="editor-detail-kind">Review draft</div><h3>{draft.summary}</h3><span>{draft.source.path}:{draft.source.line}</span></div>
        <button onClick={()=>rememberDraft(undefined)} aria-label="Close draft" disabled={!!localBusy}><X size={18}/></button></div>
      <div className="editor-diff"><div><span>Saved source</span><pre>{draft.before||'∅'}</pre></div><div><span>Proposed source</span><pre>{draft.after||'∅'}</pre></div></div>
      <p>{draft.affected.length?`Declared downstream deliveries: ${draft.affected.map(item=>item.label).join(', ')}.`:'No named downstream delivery was resolved for this edit.'}</p>
      {staleDraft&&<p role="status">The draft belongs to an earlier revision. Create a fresh draft from the current source.</p>}
      {draft.check&&<EvidencePanel data={draft.check} section/>}
      <div className="editor-review-actions">
        <form onSubmit={checkDraft}><label>Check mode<select value={goal} onChange={event=>setGoal(event.target.value as typeof goal)} disabled={!!localBusy}>
          <option value="stub">Stub check</option><option value="functional">Functional check</option></select></label>
          <button disabled={!ready||staleDraft}>Check draft</button></form>
        {localBusy==='Checking draft'&&<button onClick={()=>void api(base+'/cancel',{}).catch(error=>setError(error.message))}>Cancel check</button>}
        <button className="editor-primary" disabled={!ready||staleDraft||draft.check?.verdict==='FAIL'||draft.check?.native==='FAIL'||draft.check?.behavior==='FAIL'} onClick={()=>applyDraft('apply')}><Check size={16}/>Apply</button>
      </div>
    </div>}
  </div>;
}
