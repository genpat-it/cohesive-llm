import type {EditorEdge,EditorNode} from '../../shared/workflow-editor.ts';

export interface DiagramLink extends EditorEdge {
  via: EditorNode[];
}
type DiagramPosition={x:number;y:number};

export function graphLayout(nodes:EditorNode[],edges:EditorEdge[],detail:boolean) {
  const members=new Map(nodes.map(node=>[node.id,node]));
  const valid=edges.filter(edge=>members.has(edge.from)&&members.has(edge.to));
  const outgoing=new Map<string,EditorEdge[]>();
  const incoming=new Map<string,EditorEdge[]>();
  for(const edge of valid){
    const from=outgoing.get(edge.from)??[];
    from.push(edge);
    outgoing.set(edge.from,from);
    const to=incoming.get(edge.to)??[];
    to.push(edge);
    incoming.set(edge.to,to);
  }

  // A compact edge may summarize a straight projection. Keep selection,
  // fan-out, aggregation and match operations visible in the reading view.
  const contracted=new Map<string,EditorEdge>();
  if(!detail)for(const node of nodes){
    const into=incoming.get(node.id),out=outgoing.get(node.id);
    if(node.kind==='operator'&&node.symbol==='map'&&into?.length===1&&out?.length===1){
      contracted.set(node.id,out[0]);
    }
  }
  for(const id of contracted.keys()){
    const seen=new Set<string>();
    let cursor=id;
    while(contracted.has(cursor)){
      if(seen.has(cursor)){
        for(const member of seen)contracted.delete(member);
        break;
      }
      seen.add(cursor);
      cursor=contracted.get(cursor)!.to;
    }
  }
  const visible=nodes.filter(node=>!contracted.has(node.id));
  const links:DiagramLink[]=valid.flatMap(edge=>{
    if(contracted.has(edge.from))return [];
    const via:EditorNode[]=[];
    let target=edge.to,last=edge;
    while(contracted.has(target)){
      via.push(members.get(target)!);
      last=contracted.get(target)!;
      target=last.to;
    }
    // A compact edge represents more than one declaration. Never reuse the first
    // declaration's ID when the editor switches back to the full graph.
    const id=via.length?'projection:'+edge.id+':'+last.id:edge.id;
    return [{...edge,id,to:target,in:last.in,editable:!via.length&&edge.editable,via}];
  });

  const previous=new Map<string,DiagramLink[]>();
  const next=new Map<string,DiagramLink[]>();
  for(const edge of links){
    const from=next.get(edge.from)??[];
    from.push(edge);
    next.set(edge.from,from);
    const to=previous.get(edge.to)??[];
    to.push(edge);
    previous.set(edge.to,to);
  }
  const remaining=new Map(visible.map(node=>[node.id,previous.get(node.id)?.length??0]));
  const ranks=new Map(visible.map(node=>[node.id,0]));
  const pending=visible.filter(node=>remaining.get(node.id)===0);
  for(const node of pending)for(const edge of next.get(node.id)??[]){
    ranks.set(edge.to,Math.max(ranks.get(edge.to)!,ranks.get(node.id)!+1));
    const count=remaining.get(edge.to)!-1;
    remaining.set(edge.to,count);
    if(count===0)pending.push(members.get(edge.to)!);
  }

  const original=new Map(visible.map((node,index)=>[node.id,index]));
  const columnGroups=new Map<number,EditorNode[]>();
  for(const node of visible){
    const rank=ranks.get(node.id)!;
    const column=columnGroups.get(rank)??[];
    column.push(node);
    columnGroups.set(rank,column);
  }
  const columns=[...columnGroups].sort(([a],[b])=>a-b).map(([,column])=>column);
  const localRows=new Map<string,number>();
  const indexRows=(column:EditorNode[])=>column.forEach((node,index)=>localRows.set(node.id,(index+.5)/column.length));
  columns.forEach(indexRows);
  const neighborOrder=(node:EditorNode,forward:boolean) => {
    const edges=(forward?previous:next).get(node.id)??[];
    const neighbors=edges.filter(edge=>ranks.get(edge.from)!<ranks.get(edge.to)!);
    if(!neighbors.length)return localRows.get(node.id)!;
    return neighbors.reduce((total,edge)=>{
      const peer=members.get(forward?edge.from:edge.to)!;
      const ports=forward?peer.outputs:peer.inputs;
      const index=ports.findIndex(port=>port.id===(forward?edge.out:edge.in));
      const slot=(Math.max(index,0)+.5)/Math.max(1,ports.length)-.5;
      return total+localRows.get(peer.id)!+slot*.055;
    },0)/neighbors.length;
  };
  // Order columns from their actual neighboring ports. The source order
  // breaks ties. This is a layout preference and never changes the edges.
  for(const forward of [true,false,true]){
    const sweep=forward?columns:[...columns].reverse();
    for(const column of sweep){
      column.sort((a,b)=>neighborOrder(a,forward)-neighborOrder(b,forward)||original.get(a.id)!-original.get(b.id)!);
      indexRows(column);
    }
  }
  const positions=new Map<string,DiagramPosition>();
  const height=(node:EditorNode)=>98+Math.max(node.inputs.length,node.outputs.length,1)*21;
  const maxColumnHeight=Math.max(0,...columns.map(column=>column.reduce((total,node)=>total+height(node),0)));
  for(const column of columns){
    let y=24+Math.min(190,(maxColumnHeight-column.reduce((total,node)=>total+height(node),0))/2);
    for(const node of column){
      positions.set(node.id,{x:ranks.get(node.id)!*270+22,y});
      y+=height(node);
    }
  }
  return {layout:visible.map(node=>({node,position:positions.get(node.id)!})),links};
}

export function linkEndpoints(link:DiagramLink,nodes:EditorNode[]){
  const producer=nodes.find(node=>node.id===link.from);
  const consumer=nodes.find(node=>node.id===link.to);
  const output=producer?.outputs.find(port=>port.id===link.out);
  const input=consumer?.inputs.find(port=>port.id===link.in);
  return {producer,consumer,output,input};
}

export function connectedFocus(links:DiagramLink[],step:string,connection:string){
  const featured=links.filter(link=>connection?link.id===connection:step&&(link.from===step||link.to===step));
  return {
    active:connection?featured.length>0:!!step,
    edges:new Set(featured.map(link=>link.id)),
    nodes:new Set([...(step?[step]:[]),...featured.flatMap(link=>[link.from,link.to])]),
  };
}
