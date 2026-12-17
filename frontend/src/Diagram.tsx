import {useEffect,useRef,useState} from 'react';
import {GitBranch,Maximize2,Minus,Plus,AlertCircle} from 'lucide-react';
import type {Diagram as DiagramData} from '../../shared/types';
export default function Diagram({diagram,onNode,onPreview,previewDisabled,onCheckResult}:{diagram:DiagramData|null;onNode:(node:{path:string;line:number})=>void;onPreview?:()=>void;previewDisabled?:boolean;onCheckResult?:()=>void}){
 const container=useRef<HTMLDivElement>(null);const[error,setError]=useState('');const[zoom,setZoom]=useState(1);
 useEffect(()=>{let cancelled=false;container.current?.replaceChildren();setError('');if(!diagram?.mermaid)return;void(async()=>{try{const{default:mermaid}=await import('mermaid');mermaid.initialize({startOnLoad:false,securityLevel:'strict',theme:'base',themeVariables:{fontFamily:'Inter, Arial, sans-serif',primaryColor:'#edf6fa',primaryTextColor:'#244456',primaryBorderColor:'#87b4c9',lineColor:'#94aebc',secondaryColor:'#f5f8fa',tertiaryColor:'#fff'}});const{svg}=await mermaid.render('workflow-'+Math.random().toString(36).slice(2),diagram.mermaid);if(!cancelled&&container.current)container.current.innerHTML=svg;}catch(e:any){if(!cancelled)setError(e.message);}})();return()=>{cancelled=true;};},[diagram?.mermaid]);
 const stale=diagram?.stale&&!!diagram.mermaid,run=diagram?.run,partial=diagram?.origin==='structural-draft';
 const title=stale?'Earlier diagram':run?(run.mode==='preview'?'Nextflow input preview':run.mode==='stub'?'Diagram from a Nextflow test run':'Diagram from a Nextflow run'):partial?'Partial source outline':'Workflow diagram';
 const explanation=stale?'The workflow, its inputs, or settings have changed. This diagram shows the earlier version.':run?
  (run.mode==='preview'?'Nextflow followed the saved inputs to build this diagram without running analysis tasks.':run.mode==='stub'?'The arrows show how data moved for the test inputs. See Checks for output results.':'The arrows show how data moved for the inputs used in this run. See Checks for output results.'):
  partial?'The editor could show some steps and source connections. A Nextflow preview can show the flow for your saved inputs.':diagram?.mermaid?'Arrows show connections between steps in the source. Select a linked step to open its code.':undefined;
 const details=diagram?.error||diagram?.diagnostics?.length||run;
 const steps=run&&!stale?[...new Map(Object.values(diagram?.links??{}).filter(link=>link.label).map(link=>[`${link.label}:${link.path}:${link.line}`,link])).values()]:[];
 return <div className="diagram-view"><div className="diagram-caption"><span><span className={'mini-dot '+(stale||partial?'amber':diagram?.mermaid?'green':'')}/>{title}</span>{diagram?.mermaid&&<div className="zoom-controls"><button title="Zoom out" onClick={()=>setZoom(z=>Math.max(.4,z-.1))}><Minus size={13}/></button><span>{Math.round(zoom*100)}%</span><button title="Zoom in" onClick={()=>setZoom(z=>Math.min(2,z+.1))}><Plus size={13}/></button><button title="Reset zoom" onClick={()=>setZoom(1)}><Maximize2 size={13}/></button></div>}</div>
 {explanation&&<p className="diagram-explanation">{explanation}</p>}
 {diagram?.mermaid?<div className="diagram-scroll"><div ref={container} className="diagram-svg" style={{transform:`scale(${zoom})`}} onClick={event=>{if(stale)return;const g=(event.target as Element).closest('g.node');if(!g)return;const id=g.getAttribute('data-id')??g.id.replace(/^flowchart-/,'').replace(/-\d+$/,'');const link=diagram.links[id];if(link)onNode(link);}}/></div>:<div className="diagram-empty"><div className="empty-orbit"><GitBranch size={34} strokeWidth={1.3}/></div><h3>{diagram?'Preview unavailable':'Your workflow will appear here'}</h3><p>{diagram?'Try a Nextflow preview using the saved workflow and inputs.':'Save a workflow to see its steps and connections.'}</p></div>}
 {!!steps.length&&<div className="diagram-step-links" aria-label="Step source links"><span>Open step source</span>{steps.map(link=><button key={link.path+':'+link.line+':'+link.label} onClick={()=>onNode(link)}>{link.label}</button>)}</div>}
 {!stale&&!!diagram?.interfaces?.length&&<div className="diagram-ports"><strong>Inputs and outputs in the saved code</strong>{diagram.interfaces.map(({name,inputs,outputs})=><dl key={name}><dt>{name}</dt>
  {!!inputs.length&&<dd>Inputs <code>{inputs.join(', ')}</code></dd>}{!!outputs.length&&<dd>Outputs <code>{outputs.join(', ')}</code></dd>}
 </dl>)}</div>}
 {onPreview&&diagram&&(partial||stale||!diagram.mermaid)&&<div className="diagram-preview-action"><button onClick={onPreview} disabled={previewDisabled}>Preview with Nextflow</button></div>}
 {onCheckResult&&<div className="diagram-preview-action"><span>Nextflow could not build an input preview. </span><button onClick={onCheckResult}>View check result</button></div>}
 {error&&<div className="diagram-notice"><AlertCircle size={14}/><span>{error}</span></div>}
 {details&&<details className="diagram-details"><summary>Diagram details</summary>{run&&<><p>Nextflow {run.version}{run.parser==='v1'?' · legacy DSL2':''} · {run.entry}</p><p>Unlabelled circles represent intermediate operations. The editor preview uses strict Nextflow syntax.</p></>}
  {diagram?.error&&<p>{diagram.error}</p>}{!!diagram?.diagnostics?.length&&<ul>{diagram.diagnostics.map(({path,line,message},index)=><li key={index}>{line?<button onClick={()=>onNode({path,line})}>{path}:{line}</button>:path} {message}</li>)}</ul>}
 </details>}
 </div>;
}
