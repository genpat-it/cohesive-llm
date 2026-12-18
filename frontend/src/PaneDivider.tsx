import {useEffect,useRef,useState,type CSSProperties,type PointerEvent} from 'react';
import {initialSizes,handleWidth,minimumWidths,minDesktop,moveDivider,sizeWorkspace,type WorkspaceSizes} from './workspace-layout';

export function useWorkspaceLayout(){
  const [width,setWidth]=useState(window.innerWidth);
  const [sizes,setSizes]=useState<WorkspaceSizes>(initialSizes);
  const [enabled,setEnabled]=useState(true);
  useEffect(()=>{
    const update=()=>setWidth(window.innerWidth);
    window.addEventListener('resize',update);
    return ()=>window.removeEventListener('resize',update);
  },[]);
  const pixels=sizeWorkspace(width,sizes);
  const style={'--chat-width':pixels.chat+'px','--code-width':pixels.code+'px','--divider-width':handleWidth+'px'} as CSSProperties;
  return {enabled,setEnabled,desktop:width>=minDesktop,style,divider:{width,sizes,setSizes}};
}

type Props=ReturnType<typeof useWorkspaceLayout>['divider']&{pane:'chat'|'code'};
export function Divider({width,sizes,setSizes,pane}:Props){
  const gesture=useRef<{x:number;sizes:WorkspaceSizes}|null>(null);
  const begin=(e:PointerEvent<HTMLDivElement>)=>{
    if(e.button!==0)return;
    e.currentTarget.setPointerCapture(e.pointerId);
    gesture.current={x:e.clientX,sizes};
  };
  const drag=(e:PointerEvent<HTMLDivElement>)=>{
    if(!gesture.current||!e.currentTarget.hasPointerCapture(e.pointerId))return;
    setSizes(moveDivider(width,gesture.current.sizes,pane,e.clientX-gesture.current.x));
  };
  const {chat,code,diagram}=sizeWorkspace(width,sizes);
  const max=pane==='chat'?chat+code-minimumWidths.code:code+diagram-minimumWidths.diagram;
  return <div className={'studio-divider resize-'+pane} role="separator" aria-orientation="vertical" tabIndex={0}
    aria-label={pane==='chat'?'Resize chat and code':'Resize code and workflow'}
    aria-valuemin={minimumWidths[pane]} aria-valuemax={max} aria-valuenow={pane==='chat'?chat:code}
    title="Drag or use arrow keys to resize. Double-click to reset."
    onPointerDown={begin} onPointerMove={drag} onLostPointerCapture={()=>{gesture.current=null;}}
    onDoubleClick={()=>setSizes(initialSizes)}
    onKeyDown={e=>{
      const delta=({ArrowLeft:-24,ArrowRight:24,Home:-width,End:width})[e.key as 'ArrowLeft'|'ArrowRight'|'Home'|'End'];
      if(e.key==='Enter')setSizes(initialSizes);
      else if(delta!==undefined)setSizes(moveDivider(width,sizes,pane,delta));
      else return;
      e.preventDefault();
    }}/>;
}
