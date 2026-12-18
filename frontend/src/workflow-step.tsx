import {useEffect,useState} from 'react';
import {BezierEdge,Handle,MarkerType,type EdgeProps,Position,useReactFlow,useStore,useUpdateNodeInternals,type Edge,type Node,type NodeChange,type NodeProps} from '@xyflow/react';
import {ChevronDown,ChevronUp} from 'lucide-react';
import type {EditorNode,EditorPort} from '../../shared/workflow-editor';
import {isListCall,readableLabel,stepTitle} from './workflow-guide';
import {linkEndpoints,type DiagramLink} from './workflow-layout';

export type CanvasNode = Node<{
  step:EditorNode; vertical?:boolean; editing:boolean; match:boolean; hit?:string; related:boolean; active:boolean; muted?:boolean;
  expanded?:boolean; onExpand?:(node:EditorNode)=>void;
},'workflow-step'>;
export const labels:Record<EditorNode['kind'],string> = {input:'Input',component:'Component',operator:'Operator',binding:'Binding',output:'Delivery',condition:'Condition',code:'Source'};
const position = (index:number) => 57+index*21;
const portLabel = (label:string) => label.length>28?label.slice(0,27)+'…':label;

function DiagramStep({data}:NodeProps<CanvasNode>) {
  const {step,vertical,editing,match,related,active,muted,expanded,onExpand}=data;
  const rows=Math.max(step.inputs.length,step.outputs.length,1);
  const anchor=(index:number,total:number)=>vertical?{left:100*(index+.5)/total+'%'}:{top:position(index)};
  const listCall=isListCall(step);
  const title=editing&&!listCall?step.label:stepTitle(step);
  const strip=(ports:EditorPort[],direction:'in'|'out')=>ports.length>0&&<div className="editor-vertical-ports">
    {ports.map(port=>{
      const text=listCall?(direction==='out'?port.expression??port.label:'List'):port.label;
      return <span key={port.id} title={port.contract??text}>{text}</span>;
    })}
  </div>;
  return <div className={`editor-step ${step.kind}${active?' step-active':''}${match?' step-observed':''}${related?' step-source-path':''}${muted?' step-muted':''}`}>
    {vertical&&strip(step.inputs,'in')}
    <div className="editor-step-kind"><span/>{listCall?'Source expression':labels[step.kind]}{data.hit?<small className="editor-match-label">{data.hit}</small>:step.expand&&<small>Subworkflow</small>}</div>
    <div className="editor-step-title" title={title}>{title}</div>
    {step.inputs.map((port,index)=><Handle key={port.id} type="target" position={vertical?Position.Top:Position.Left} id={port.id} isConnectable={editing} style={anchor(index,step.inputs.length)}/>)}
    {step.outputs.map((port,index)=><Handle key={port.id} type="source" position={vertical?Position.Bottom:Position.Right} id={port.id} isConnectable={editing&&!!port.expression} style={anchor(index,step.outputs.length)}/>)}
    {!vertical&&<div className="editor-step-ports" style={{height:rows*21}}>
      {step.inputs.map((port,index)=><div className="editor-input-port" key={port.id} style={{top:index*21}} title={port.contract??port.label}>
        <span>{portLabel(port.label)}</span>
      </div>)}
      {step.outputs.map((port,index)=><div className="editor-output-port" key={port.id} style={{top:index*21}} title={port.contract??port.label}>
        <span>{portLabel(port.label)}</span>
      </div>)}
    </div>}
    {onExpand&&<button type="button" className="nodrag nopan editor-step-expand"
      aria-label={`${expanded?'Collapse':'Expand'} ${title}`} aria-expanded={!!expanded}
      onClick={event=>{event.stopPropagation();onExpand(step);}}>
      {expanded?<ChevronUp size={13}/>:<ChevronDown size={13}/>}
      {expanded?'Collapse':'Expand'}
    </button>}
    {vertical&&strip(step.outputs,'out')}
  </div>;
}
export const nodeTypes={'workflow-step':DiagramStep};

// Keep the full label clear of the arrowhead on short, nearly level wires.
// Use the measured handles so the offset follows dragging and nested views.
function DiagramWire({id:_id,...edge}:EdgeProps) {
  const rise=edge.sourceY-edge.targetY;
  if(!edge.label||Math.abs(rise)>=48||Math.abs(edge.targetX-edge.sourceX)>=120)return <BezierEdge {...edge}/>;
  const transform=rise>0?'translateY(25px)':'translateY(-25px)';
  return <BezierEdge {...edge} labelStyle={{...edge.labelStyle,transform}} labelBgStyle={{...edge.labelBgStyle,transform}}/>;
}
export const edgeTypes={default:DiagramWire};

export function useDiagramNodeMeasurements() {
  const [dimensions,setDimensions]=useState<Record<string,CanvasNode['measured']>>({});
  function remember(changes:NodeChange<CanvasNode>[]) {
    // Controlled nodes are recreated when focus changes. Keep the measurements
    // so React Flow retains its port bounds instead of waiting for another resize.
    const measured=changes.flatMap(change=>change.type==='dimensions'&&change.dimensions?[[change.id,change.dimensions] as const]:[]);
    if(measured.length)setDimensions(previous=>({...previous,...Object.fromEntries(measured)}));
  }
  return {dimensions,remember};
}

export function MeasureDiagramPorts({layout}:{layout:ReadonlyArray<{node:EditorNode}>}) {
  const measure=useUpdateNodeInternals();
  const element=useStore(state=>state.domNode);
  const {fitView}=useReactFlow();
  useEffect(()=>{
    if(!element)return;
    let pending:number|undefined;
    // An inline expansion shortens the parent viewport without changing its width.
    let width=element.clientWidth,height=element.clientHeight;
    const observer=new ResizeObserver(()=>{
      if(width===element.clientWidth&&height===element.clientHeight)return;
      width=element.clientWidth;
      height=element.clientHeight;
      window.clearTimeout(pending);
      if(!width||!height)return;
      pending=window.setTimeout(()=>{
        if(element.clientWidth>0&&element.clientHeight>0)void fitView({padding:.16,maxZoom:1});
      },110);
    });
    observer.observe(element);
    return ()=>{observer.disconnect();window.clearTimeout(pending);};
  },[element,fitView]);
  useEffect(()=>{
    // Measure the mounted ports as a batch. The first resize notification can
    // be missed when switching scopes or opening a nested canvas.
    const frame=requestAnimationFrame(()=>measure(layout.map(({node})=>node.id)));
    return ()=>cancelAnimationFrame(frame);
  },[layout,measure]);
  return null;
}

export function diagramPort(port:EditorPort|undefined,fallback:string) {
  if(!port)return fallback;
  if(port.label==='Output'&&port.expression&&/^[A-Za-z_]\w*$/.test(port.expression))return readableLabel(port.expression);
  return readableLabel(port.label);
}

export function canvasEdges(links:DiagramLink[],nodes:EditorNode[],
  focus:{active:boolean;edges:Set<string>},selected:string,observed:Set<string>=new Set()):Edge[]{
  return links.map(link=>{
    const {producer,consumer,output,input}=linkEndpoints(link,nodes);
    const from=diagramPort(output,'Output'),to=diagramPort(input,'Input');
    const active=focus.edges.has(link.id),relevant=observed.has(link.from)&&observed.has(link.to);
    const via=link.via.length===1?'Through 1 projection':`Through ${link.via.length} projections`;
    const path=selected===link.id?'selected-wire':active?'focused-wire':focus.active?'background-wire':relevant?'source-path-wire':'';
    const color=active?'#165e59':relevant?'#178379':focus.active?'#b9ccca':'#577473';
    return {
      id:link.id,source:link.from,target:link.to,sourceHandle:link.out,targetHandle:link.in,type:'default',
      className:path,interactionWidth:24,zIndex:active?2:0,
      markerEnd:{type:MarkerType.ArrowClosed,color,width:17,height:17},
      label:selected===link.id?(link.via.length?via:from==='Output'?to:from):undefined,
      labelBgPadding:[5,3],labelBgBorderRadius:4,labelBgStyle:{fill:'#f7fbfa'},
      ariaLabel:`${producer?stepTitle(producer):'Source'}, ${from}, sends data to ${consumer?stepTitle(consumer):'consumer'}, ${to}${link.via.length?`, ${via.toLowerCase()}`:''}`,
    };
  });
}
