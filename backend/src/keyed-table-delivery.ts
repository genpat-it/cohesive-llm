import {readWorkflowTable} from './workflow-table.ts';

/** Explicit CSV-to-output binding. Indices refer to the emitted row. */
export function keyedTableBinding(text:string){
 const matches=[...text.matchAll(/\bBind ([A-Za-z_]\w*) to the CSV at params\.([A-Za-z_]\w*) using column ([A-Za-z_]\w*) for tuple index (\d{1,2}) and column ([A-Za-z_]\w*) for tuple index (\d{1,2})(?=\.|$)/g)];
 if(matches.length!==1)return;
 const [quote,output,parameter,key,keyIndex,value,valueIndex]=matches[0];
 if(key===value||Number(keyIndex)===Number(valueIndex))return;
 return {output,parameter,key,keyIndex:Number(keyIndex),value,valueIndex:Number(valueIndex),start:matches[0].index!,quote};
}

export function intactKeyedTable(bytes:Buffer,key:string,value:string){
 const text=bytes.toString('utf8');
 if(bytes.length>250_000||!Buffer.from(text).equals(bytes))return;
 try {
  const rows=readWorkflowTable(text,',');
  if(rows.length<1||rows.length>128||!rows.columns.includes(key)||!rows.columns.includes(value)||
     rows.some(row=>!row[key])||new Set(rows.map(row=>row[key])).size!==rows.length)return;
  return rows;
 }catch{return;}
}

/** Match a simple, source-scoped two-column projection followed by collect().
 * Follow only direct bindings of the join's observed table input. */
export function flattenedTableProjection(binding:Pick<NonNullable<ReturnType<typeof keyedTableBinding>>,'key'|'value'>,
 bindings:readonly {name:string;kind:string;value?:string;startLine:number}[],receiver:string){
 const projection=new RegExp(`\\.splitCsv\\(\\s*header\\s*:\\s*true(?:\\s*,[^()\\n]*)?\\s*\\)\\s*\\.map\\s*\\{\\s*([A-Za-z_]\\w*)\\s*->[^{\u007d]*?\\[\\s*\\1\\.${binding.key}\\s*,\\s*\\1\\.${binding.value}\\s*\\]\\s*\\}\\s*(\\.collect\\s*\\(\\s*\\))`);
 let current=receiver;
 for(let depth=0;depth<4;depth++){
  const matches=bindings.filter(item=>item.kind==='binding'&&item.name===current);
  if(matches.length!==1||!matches[0].value)return;
  const {name,startLine,value}=matches[0],found=projection.exec(value);
  if(found){
   const offset=found.index+found[0].lastIndexOf(found[2]);
   return {name,line:startLine+value.slice(0,offset).split('\n').length-1,expression:found[2]};
  }
  const upstream=/^\s*([A-Za-z_]\w*)\s*(?=\.|$)/.exec(value)?.[1];
  if(!upstream||upstream===current)return;
  current=upstream;
 }
}
