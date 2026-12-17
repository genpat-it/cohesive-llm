/** Quoted CSV/TSV reader, including escaped quotes and embedded newlines. */
export type WorkflowTableRows=Record<string,string>[]&{columns:string[]};
export function readWorkflowTable(source:string,delimiter='\t'):WorkflowTableRows {
 const records:string[][]=[];let row:string[]=[],cell='',quoted=false,closed=false;
 source=source.replace(/^\uFEFF/,'');
 for(let i=0;i<source.length;i++){const c=source[i];if(quoted){if(c==='"'){if(source[i+1]==='"'){cell+='"';i++;}else{quoted=false;closed=true;}}else cell+=c;}
  else if(c==='"'){if(cell||closed)throw Error('Malformed quoted table cell');quoted=true;}
  else if(c===delimiter){row.push(cell);cell='';closed=false;}
  else if(c==='\n'||c==='\r'){if(c==='\r'&&source[i+1]==='\n')i++;row.push(cell);if(row.some(v=>v!==''))records.push(row);row=[];cell='';closed=false;}
  else{if(closed)throw Error('Unexpected text after a quoted table cell');cell+=c;}
 }
 if(quoted)throw Error('Unterminated quoted table cell');row.push(cell);if(row.some(v=>v!==''))records.push(row);
 const header=records.shift();if(!header?.length||header.some(h=>!h)||new Set(header).size!==header.length)throw Error('A nonempty table with unique named columns is required');
 const rows=records.map(r=>{if(r.length!==header.length)throw Error('Malformed table row');return Object.fromEntries(header.map((h,i)=>[h,r[i]]));});
 Object.defineProperty(rows,'columns',{value:header,enumerable:false});return rows as WorkflowTableRows;
}
