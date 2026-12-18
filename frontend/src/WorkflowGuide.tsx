import {stepLocation} from './workspace-layout';
import {useEffect,useId,useMemo,useRef,useState} from 'react';
import {ArrowRight,ChevronRight,Code2,GitBranch} from 'lucide-react';
import {Background,Controls,ReactFlow,type Edge} from '@xyflow/react';
import type {EditorEvidence,EditorNode,EditorPort,EditorSource} from '../../shared/workflow-editor';
import {branchRoutes,ruleContext,correspondingPorts,diagramMatches,evidenceLabel,matchExplanation,previewMatches,readableLabel,recordMatch,recordedIdentifiers,previewFiles,recordPreview,scopeGuide,selectedGuideScope,stepExplanation,stepTitle,type GuideModel} from './workflow-guide';
import {connectedFocus,graphLayout,linkEndpoints,type DiagramLink} from './workflow-layout';
import {canvasEdges,diagramPort,MeasureDiagramPorts,nodeTypes,edgeTypes,useDiagramNodeMeasurements,type CanvasNode} from './workflow-step';
import './workflow-guide.css';

export function RecordedRow({row,query}:{row:unknown;query:string}){
  const match=matchExplanation(row,query);
  const files=previewFiles(row,query);
  return <div className="guide-record">
    {match&&<small>{match}</small>}
    {Array.isArray(row)&&row[1]==='Record exceeds the preview limit.'&&<small>Only the first field is shown. The rest of the record exceeds the preview limit.</small>}
    {files.length?<><ul aria-label="Files in this record">
      {files.map(({name,matched},index)=><li key={index}>{matched?<><mark>{name.slice(0,query.length)}</mark>{name.slice(query.length)}</>:name}</li>)}
    </ul>
    <details><summary>Record details</summary><pre>{recordPreview(row)}</pre></details></>:<pre>{recordPreview(row)}</pre>}
  </div>;
}
function observationCount(evidence:EditorEvidence['outputs'][number]) {
  const count=evidence.count;
  return evidence.complete?`${count} observed ${count===1?'record':'records'}`:`${count} captured ${count===1?'record':'records'} · partial`;
}
function EvidenceTag({evidence}:{evidence:EditorEvidence}){
  return <span className="guide-evidence-tag">{evidenceLabel(evidence)}</span>;
}
function OutputSample({rows,evidence,query}:{rows:EditorEvidence['outputs'];evidence:EditorEvidence;query:string}){
  return <section className="guide-output-sample">
    <h4>Recorded results</h4>
    <EvidenceTag evidence={evidence}/>
    {evidence.imported&&<p className="guide-note">Earlier verification {evidence.verdict??'unknown'}. These records have not been verified in this workspace.</p>}
    {rows.map(output=>{
      const visible=query?output.rows.filter(row=>recordMatch(row,query)):output.rows;
      return <details key={output.workflow+'.'+output.port} open={query?visible.length>0:rows.length===1}>
        <summary>{readableLabel(output.port)} <small>{query&&visible.length+' matching · '}{observationCount(output)}</small></summary>
        {visible.slice(0,3).map((row,index)=><RecordedRow key={index} row={row} query={query}/>)}
        {query&&visible.length===0&&<p>No match in the displayed records.</p>}
        {visible.length>3&&<p>Showing the first three {query?'matching records':'records'}.</p>}
        {output.count>output.rows.length&&<p>Only the first {output.rows.length} captured records are available here.</p>}
      </details>;
    })}
  </section>;
}
function Ports({title,model,node,ports,direction,onSelect,onSource}:{title:string;model:GuideModel;node:EditorNode;ports:EditorPort[];direction:'in'|'out';onSelect:(node:EditorNode)=>void;onSource:(source:EditorSource)=>void}){
  return ports.length>0&&<section className="guide-port-list">
    <h4>{title}</h4>
    {ports.map(port=>{
      const peers=correspondingPorts(model,node,port,direction);
      return <div key={port.id}>
        <strong>{readableLabel(port.label)}</strong>
        {peers.length>0&&<div className="guide-peer-list">
          {peers.map(({node:other,port:peer})=><button key={other.id+':'+peer.id} onClick={()=>onSelect(other)} title={`${other.symbol} · ${peer.label}`}>
            <span>{direction==='in'?'From':'To'} {stepTitle(other)}</span><ArrowRight size={13}/>
            <small>{readableLabel(peer.label)}</small>
          </button>)}
        </div>}
        {port.expression&&!peers.length&&<small className="guide-expression">{port.expression}</small>}
        {port.contract&&port.contract!==port.expression&&<details><summary>Declared format or rule</summary><code>{port.contract}</code></details>}
        {direction==='in'&&!peers.length&&port.diagnostic?<>
          <small>{port.diagnostic.message}</small>
          <button type="button" onClick={()=>onSource(port.diagnostic!.definition)}>Open source definition</button>
        </>:direction==='in'&&!peers.length&&['delivery','receiver'].includes(port.id)&&<small>Source connection unresolved</small>}
      </div>;
    })}
  </section>;
}
export function InputRows({table,sample}:{table:NonNullable<GuideModel['tables']>[number];sample:string}){
  return <>
    <div className="input-grid"><table aria-label={table.path}><thead><tr>{table.columns.map(field=><th key={field}>{field}</th>)}</tr></thead>
    <tbody>{table.rows.map((row,i)=><tr key={i}>{table.columns.map(field=><td key={field}>{sample&&row[field]===sample?<mark>{row[field]}</mark>:row[field]}</td>)}</tr>)}</tbody></table></div>
    {table.rows.length<table.count&&<small>Showing the first {table.rows.length} rows.</small>}
  </>;
}

export function BranchRules({model,node,onSource,selected}:{model:GuideModel;node:EditorNode;
  onSource:(source:EditorSource)=>void;selected?:string;
}){
  const routes=branchRoutes(model,node);
  if(!routes.length)return null;
  return <section className="guide-rules" aria-label="Branch rules">
    <h4>First matching route</h4>
    {routes.map(({label,condition,setting})=><div key={label}>
      <p>{condition} → {label===selected?<mark>{label}</mark>:<strong>{label}</strong>}</p>
      {setting?.source&&<div className="guide-links">
        <button onClick={()=>onSource(setting.source!)}><Code2 size={14}/> Saved default · {setting.key} · line {setting.source.line}</button>
      </div>}
    </div>)}
    {routes.some(r=>r.setting)&&<p className="guide-note">Run settings can override these defaults.</p>}
  </section>;
}

export function StepGuide({model,node,onSelect,onSource,onScope,onDiagram,onExpand,expanded,query=''}:{
  model:GuideModel;node:EditorNode;onSelect:(node:EditorNode)=>void;onSource:(source:EditorSource)=>void;
  onScope?:(scope:string)=>void;onDiagram?:(node:EditorNode)=>void;query?:string;
  onExpand?:(node:EditorNode)=>void;expanded?:boolean;
}){
  const explanation=stepExplanation(model,node);
  const context=ruleContext(model,node);
  const rules=node.kind==='input'?model.nodes.filter(n=>n.scope===node.scope&&(ruleContext(model,n)?.input?.id===node.id||branchRoutes(model,n).some(r=>r.input?.id===node.id))):[];
  const location=node.operatorSource??node.source;
  const evidence=model.evidence;
  const rows=evidence?.outputs.filter(output=>output.node===node.id)??[];
  return <section className="guide-detail" aria-label="Step explanation">
    <header>
      <h3>{stepTitle(node)}</h3>
      <p>{explanation.description}</p>
    </header>
    <BranchRules model={model} node={node} onSource={onSource}/>
    {context?.input&&<section className="guide-rules">
      <h4>Setting used in this rule</h4>
      <dl><div><dt>{context.input.label}</dt><dd>{context.setting&&<code>{JSON.stringify(context.setting.value)}</code>}</dd></div></dl>
      <div className="guide-links">
        {context.setting?.source&&<button onClick={()=>onSource(context.setting!.source!)}>Saved in {context.setting.source.path} · {context.setting.key}</button>}
        <button onClick={()=>onSelect(context.input!)}>Show input</button>
      </div>
    </section>}
    {context?.table&&<section className="guide-rules">
      <h4>Input rows</h4>
      <small>{context.table.path}</small>
      <InputRows table={context.table} sample={query}/>
    </section>}
    {rules.length>0&&<section className="guide-rules">
      <h4>Used in a selection rule</h4>
      <div className="guide-links">{rules.map(rule=><button key={rule.id} onClick={()=>onSelect(rule)}>
        {stepTitle(rule)} · line {(rule.operatorSource??rule.source).line}
      </button>)}</div>
    </section>}
    <Ports title={node.kind==='output'?'Delivery source':'Receives'} model={model} node={node} ports={node.inputs} direction="in" onSelect={onSelect} onSource={onSource}/>
    {(explanation.options.length>0||explanation.rule)&&<section className="guide-rules">
      <h4>{node.symbol==='branch'||node.symbol==='filter'?'Selection rule':'How this step is configured'}</h4>
      {explanation.options.length>0&&<dl>
        {explanation.options.map((option,index)=><div key={option.name+index}><dt>{option.label}</dt><dd><code>{option.expression}</code></dd></div>)}
      </dl>}
      {explanation.rule&&<details><summary>{node.symbol==='branch'||node.symbol==='filter'?'Read the source rule':'Read the transformation'}</summary><pre>{explanation.rule}</pre></details>}
    </section>}
    <Ports title="Passes on" model={model} node={node}
      ports={node.kind==='output'?[]:node.outputs} direction="out" onSelect={onSelect} onSource={onSource}/>
    {node.kind==='component'&&node.outputs.length===0&&<p className="guide-note">This component exposes no named output here. Open its definition to check how it publishes reports.</p>}
    {rows.length>0&&evidence?<OutputSample rows={rows} evidence={evidence} query={query}/>:<p className="guide-note">{node.kind==='output'?'No observation is available for this output.':'This step is shown from the saved code. No records were captured here.'}</p>}
    {explanation.example&&<details className="guide-illustration">
      <summary>Illustration with example data</summary>
      <p>{explanation.example.configured?'Uses the saved grouping rule on example numbers.':'This example illustrates the operator. Its settings may differ from the saved workflow.'}</p>
      <dl><div><dt>Input</dt><dd>{explanation.example.input}</dd></div><div><dt>Output</dt><dd>{explanation.example.output}</dd></div></dl>
    </details>}
    <div className="guide-links">
      {onExpand&&(node.expand||node.kind==='operator')&&<button aria-expanded={!!expanded} onClick={()=>onExpand(node)}>
        {expanded?'Collapse details':node.expand?'Expand subworkflow here':'Expand operation here'} <ChevronRight size={14}/>
      </button>}
      {!onExpand&&onScope&&node.expand&&<button onClick={()=>onScope(node.expand!)}>Open subworkflow <ChevronRight size={14}/></button>}
      {onDiagram&&<button onClick={()=>onDiagram(node)}><GitBranch size={14}/> Show on diagram</button>}
      <button onClick={()=>onSource(location)}><Code2 size={14}/> Open source · line {location.line}</button>
      {node.definition&&<button onClick={()=>onSource(node.definition!)}>Open definition</button>}
    </div>
    <small className="guide-source">{node.symbol} · {location.path}</small>
  </section>;
}
export function ConnectionGuide({model,link,onSelect,onSource}:{model:GuideModel;link:DiagramLink;
  onSelect:(step:EditorNode)=>void;onSource:(source:EditorSource)=>void;
}){
  const {producer,consumer,output,input}=linkEndpoints(link,model.nodes);
  if(!producer||!consumer)return null;
  return <section className="guide-detail connection-guide" aria-label="Connection details">
    <header><h3>Follow this connection</h3></header>
    <div className="connection-endpoints">
      <div>
        <small>From · produces</small>
        <button onClick={()=>onSelect(producer)}>{stepTitle(producer)}</button>
        <p>{diagramPort(output,'Output')}</p>
        {output?.contract&&output.contract!==output.label&&<details><summary>Output contract</summary><code>{output.contract}</code></details>}
      </div>
      <ArrowRight size={18} aria-hidden="true"/>
      <div>
        <small>To · receives</small>
        <button onClick={()=>onSelect(consumer)}>{stepTitle(consumer)}</button>
        <p>{diagramPort(input,'Input')}</p>
        {input?.expression&&<details><summary>Input expression</summary><code>{input.expression}</code></details>}
      </div>
    </div>
    <BranchRules model={model} node={producer} selected={output?.label} onSource={onSource}/>
    {link.via.length>0&&<div className="guide-links connection-via">
      <small>Projections along this connection</small>
      {link.via.map(step=>{
        const location=step.operatorSource??step.source;
        return <button key={step.id} onClick={()=>onSource(location)}>{stepTitle(step)} · line {location.line}</button>;
      })}
    </div>}
    <small className="guide-note">Declared data connection. Task timing comes from a run.</small>
  </section>;
}

export function InlineWorkflow({model,owner,ancestors,onSource,onClose,onSelect,onPeek,query=''}:{onPeek?:(location:EditorSource)=>void;model:GuideModel;owner:EditorNode;query?:string;
  ancestors:string[];onSource:(source:EditorSource)=>void;onClose:()=>void;onSelect:(step:EditorNode)=>void;
}){
  const [picked,setPicked]=useState('');
  const [edgeId,setEdgeId]=useState('');
  const [expanded,setExpanded]=useState('');
  const [detail,setDetail]=useState(false);
  const flowId=useId();
  const {dimensions,remember:rememberDimensions}=useDiagramNodeMeasurements();
  const scope=owner.expand;
  const cycle=!!scope&&ancestors.includes(scope);
  const graph=useMemo(()=>{
    const steps=scope&&!cycle?model.nodes.filter(node=>node.scope===scope):[];
    return graphLayout(steps,model.edges,detail);
  },[model,scope,cycle,detail]);
  const focus=connectedFocus(graph.links,picked,edgeId);
  const {hits,matched,related}=useMemo(()=>diagramMatches(model,query,graph),[model,query,graph]);
  const choose=(step:EditorNode)=>{setPicked(step.id);setEdgeId('');setDetail(true);};
  const toggle=(step:EditorNode)=>{choose(step);setExpanded(previous=>previous===step.id?'':step.id);};
  const child=graph.layout.find(item=>item.node.id===expanded)?.node;
  const selection=graph.layout.find(item=>item.node.id===picked)?.node;
  const connection=graph.links.find(link=>link.id===edgeId);
  const region=useRef<HTMLElement>(null);
  useEffect(()=>{
    const panel=region.current;
    if(!panel)return;
    const frame=requestAnimationFrame(()=>{
      if(panel.getBoundingClientRect().top>window.innerHeight-180)panel.scrollIntoView({block:'center'});
    });
    return()=>cancelAnimationFrame(frame);
  },[]);
  const inside=`Inside ${stepTitle(owner)}`;
  const nodes:CanvasNode[]=graph.layout.map(({node,position})=>({
    id:node.id,type:'workflow-step',position,ariaLabel:stepTitle(node),measured:dimensions[node.id],
    data:{step:node,editing:false,active:picked===node.id,hit:hits.get(node.id),match:matched.has(node.id),related:related.has(node.id),muted:focus.active&&!focus.nodes.has(node.id),
      expanded:expanded===node.id,onExpand:node.expand||node.kind==='operator'?toggle:undefined},
  }));
  return <section ref={region} className="inline-workflow" aria-label={inside}>
    <header className="inline-workflow-header">
      <div><h3>{inside}</h3>{scope&&<p>Inputs and results shown here belong to this subworkflow.</p>}</div>
      <button onClick={onClose}>Collapse</button>
    </header>
    {cycle?<p className="guide-note">This call returns to a workflow already expanded above.</p>:scope&&nodes.length>0?<>
      <div className="inline-workflow-tools">
        <button aria-pressed={detail} onClick={()=>{setDetail(previous=>!previous);setPicked('');setEdgeId('');}}>Show all projections</button>
        <button disabled={!focus.active} onClick={()=>{setPicked('');setEdgeId('');}}>Clear focus</button>
      </div>
      <div className="inline-workflow-canvas editor-canvas">
        {/* Refit this canvas when expanding a child reveals hidden projections.
            Keep the caller's zoom and position when the same cards remain visible. */}
        <ReactFlow<CanvasNode,Edge> key={scope+':'+nodes.length} id={flowId} nodes={nodes} edges={canvasEdges(graph.links,model.nodes,focus,edgeId,related)}
          nodeTypes={nodeTypes} edgeTypes={edgeTypes} fitView fitViewOptions={{padding:.16,maxZoom:1}} minZoom={.055} maxZoom={2}
          nodesDraggable={false} nodesConnectable={false} zoomOnScroll={false}
          onNodesChange={rememberDimensions}
          onNodeClick={(_event,step)=>{setPicked(step.id);setEdgeId('');onPeek?.(stepLocation(step.data.step));}}
          onEdgeClick={(_event,edge)=>{setEdgeId(edge.id);setPicked('');}}
          onEdgesChange={changes=>{for(const change of changes)if(change.type==='select'&&change.selected){setEdgeId(change.id);setPicked('');}}}
          onPaneClick={()=>{setPicked('');setEdgeId('');}}>
          <MeasureDiagramPorts layout={graph.layout}/><Background gap={20} color="#c6d9d4"/><Controls showInteractive={false}/>
        </ReactFlow>
      </div>
      {connection&&<ConnectionGuide model={model} link={connection} onSelect={choose} onSource={onSource}/>}
      {selection&&!child&&<StepGuide model={model} node={selection} query={query} onSelect={choose} onSource={onSource} onExpand={toggle}/>}
      {child&&<InlineWorkflow onPeek={onPeek} key={child.id} model={model} owner={child} query={query} ancestors={[...ancestors,scope]} onSource={onSource}
        onClose={()=>setExpanded('')} onSelect={step=>{choose(step);setExpanded('');}}/>}
    </>:<StepGuide model={model} node={owner} query={query} onSelect={onSelect} onSource={onSource}/>}
  </section>;
}

export function WorkflowGuide({model,scope,name,purpose,onScope,onSource,onDiagram,search,selectedId,onPeek}:{
  onPeek?:(location:EditorSource)=>void;
  model:GuideModel;scope?:string;name?:string;purpose?:string;onScope:(scope:string)=>void;onSource:(source:EditorSource)=>void;
  onDiagram?:(node:EditorNode)=>void;selectedId?:string;
  search?:{value:string;onChange:(query:string)=>void};
}){
  const current=selectedGuideScope(model,scope);
  const sections=useMemo(()=>scopeGuide(model,current),[model,current]);
  const [picked,setPicked]=useState<string>();
  const [expanded,setExpanded]=useState<string>();
  // The standalone gallery owns its query. Studio shares it with the diagram.
  const [localQuery,setLocalQuery]=useState('');
  const query=search?.value??localQuery;
  const setQuery=search?.onChange??setLocalQuery;
  useEffect(()=>{setPicked(undefined);setExpanded(undefined);},[current,model]);
  const node=model.nodes.find(item=>item.id===(picked??selectedId));
  const selected=node??sections.primary[0]??sections.inputs[0]??sections.outputs[0]??sections.additional[0];
  const evidence=model.evidence;
  const identifier=query.trim();
  const suggestions=useId();
  const matches=useMemo(()=>previewMatches(evidence,identifier),[evidence,identifier]);
  const keys=useMemo(()=>recordedIdentifiers(evidence),[evidence]);
  const select=(item:EditorNode)=>{setPicked(item.id);setExpanded(undefined);onPeek?.(stepLocation(item));};
  const rowsByNode=new Map(evidence?.outputs.filter(output=>output.node).map(output=>[output.node,output])??[]);
  const renderStages=(items:EditorNode[],label:string)=>items.length>0&&<section aria-label={label} className="guide-stages">
    <h3>{label}</h3>
    <div className="guide-stage-grid">{items.map(item=>{
      const recorded=rowsByNode.get(item.id);
      const match=matches.get(item.id);
      return <button key={item.id} className="guide-stage" aria-pressed={selected?.id===item.id} onClick={()=>select(item)}>
        <strong>{stepTitle(item)}</strong>
        <span>{recorded?observationCount(recorded):stepExplanation(model,item).description}</span>
        {item.scope!==current&&<small>Named output in a called workflow</small>}
        {match&&<small>{match}</small>}
      </button>;
    })}</div>
  </section>;
  return <section className="analysis-guide">
    <header className="guide-overview-header">
      <div>
        <h2>{name??'Analysis overview'}</h2>
        {purpose&&<p>{purpose}</p>}
      </div>
      {evidence&&<EvidenceTag evidence={evidence}/>}
    </header>
    <div className="guide-scope">
      <label>Workflow section<select value={current??''} onChange={event=>onScope(event.target.value)}>
        {model.scopes.map(item=><option key={item.id} value={item.id}>{readableLabel(item.label)}</option>)}
      </select></label>
      {evidence?.outputs.some(output=>output.rows.length>0)&&<label>Find an ID in recorded outputs<input type="search" list={suggestions} value={query} onChange={event=>setQuery(event.target.value)} placeholder="Sample, run ID or filename"/>
        <datalist id={suggestions}>{keys.map(key=><option key={key} value={key}/>)}</datalist></label>}
    </div>
    {selected?<div className="guide-body">
      <div className="guide-route">
        {renderStages(sections.inputs,'Inputs')}
        {renderStages(sections.primary,'Analysis steps')}
        {renderStages(sections.outputs,'Results')}
        {!sections.outputs.length&&<p className="guide-note">No named workflow results are declared in this section.</p>}
        {sections.additional.length>0&&<details className="guide-supporting"><summary>Other operations and source steps ({sections.additional.length})</summary>
          {renderStages(sections.additional,'Supporting steps')}
        </details>}
      </div>
      <div className="guide-selected">
        <StepGuide model={model} node={selected} onSelect={select} onSource={onSource} onScope={onScope}
          onDiagram={onDiagram} query={identifier} expanded={expanded===selected.id}
          onExpand={selected.expand?step=>setExpanded(previous=>previous===step.id?undefined:step.id):undefined}/>
        {expanded===selected.id&&<InlineWorkflow onPeek={onPeek} key={selected.id} model={model} owner={selected} query={identifier}
          ancestors={current?[current]:[]} onSource={onSource} onClose={()=>setExpanded(undefined)} onSelect={select}/>}
      </div>
    </div>:<p className="guide-note">Source inspection did not resolve any steps in this section. Open the workflow in Code.</p>}
  </section>;
}
