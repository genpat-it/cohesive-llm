import type {EditorNode,EditorSource} from '../../shared/workflow-editor';

export type WorkspaceSizes={chat:number;code:number};
export const initialSizes:WorkspaceSizes={chat:24,code:33};
export const minDesktop=1360;
export const handleWidth=8;
export const minimumWidths={chat:300,code:370,diagram:570};

const clamp=(value:number,min:number,max:number)=>Math.min(max,Math.max(min,value));
export function sizeWorkspace(width:number,sizes:WorkspaceSizes) {
  const available=Math.max(width,minDesktop)-2*handleWidth;
  const chat=clamp(Math.round(available*sizes.chat/100),minimumWidths.chat,available-minimumWidths.code-minimumWidths.diagram);
  const code=clamp(Math.round(available*sizes.code/100),minimumWidths.code,available-chat-minimumWidths.diagram);
  return {chat,code,diagram:available-chat-code,available};
}

// Each divider moves only the two panes on its sides.
export function moveDivider(width:number,sizes:WorkspaceSizes,pane:'chat'|'code',delta:number):WorkspaceSizes {
  const {chat,code,diagram,available}=sizeWorkspace(width,sizes);
  const moved=pane==='chat'
    ?clamp(delta,minimumWidths.chat-chat,code-minimumWidths.code)
    :clamp(delta,minimumWidths.code-code,diagram-minimumWidths.diagram);
  return {chat:100*(chat+(pane==='chat'?moved:0))/available,code:100*(code+(pane==='code'?moved:-moved))/available};
}

export type CodeLocation=Pick<EditorSource,'path'|'line'>;

export function stepLocation(node:EditorNode) {
  // A pipeline expression may start on a previous line. Prefer its actual operator token.
  return node.operatorSource??node.source;
}

export function sourceMatches(nodes:EditorNode[],location:CodeLocation):EditorNode[] {
  const same=(ref?:EditorSource)=>ref?.path===location.path&&ref.line===location.line;
  const sites=nodes.filter(n=>same(stepLocation(n)));
  if(sites.length)return sites;
  return nodes.filter(n=>same(n.definition)||n.logic?.some(site=>same(site.source)));
}

// In a narrow, tall canvas, arrange consecutive stages in rows. Keep
// the original routing for links that would cross an intervening stage.
export function portraitLayout<T extends {node:EditorNode;position:{x:number;y:number}}>(
  layout:T[],links:ReadonlyArray<{from:string;to:string}>,
) {
  const ranks=new Map<number,T[]>();
  for(const item of layout){
    const column=ranks.get(item.position.x)??[];
    column.push(item);
    ranks.set(item.position.x,column);
  }
  const stages=[...ranks.keys()].sort((a,b)=>a-b);
  const widest=Math.max(0,...[...ranks.values()].map(row=>row.length));
  if(stages.length<3||widest>=stages.length||layout.some(({node})=>node.inputs.length>4||node.outputs.length>4))return;
  const rank=new Map(layout.map(item=>[item.node.id,stages.indexOf(item.position.x)]));
  if(links.some(link=>(rank.get(link.to)??-1)!==(rank.get(link.from)??-1)+1))return;
  const positions=new Map<string,{x:number;y:number}>();
  let y=18;
  for(const stage of stages){
    const row=ranks.get(stage)!.sort((a,b)=>a.position.y-b.position.y);
    row.forEach(({node},i)=>positions.set(node.id,{x:20+222*(i+(widest-row.length)/2),y}));
    y+=148;
  }
  return positions;
}
