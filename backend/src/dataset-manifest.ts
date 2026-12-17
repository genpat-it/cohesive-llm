import {createHash} from 'node:crypto';
import {datasetIdentity} from './dataset-identity.ts';
import type {WorkflowRequest} from './workflow-intent.ts';

export function requestedDatasetManifest(request:WorkflowRequest|undefined){
 if(!request)return;
 const {text,sha256}=request;
 const artifact=[...text.matchAll(/(?:^|[.!?]\s+|\n\s*)(Use collectFile to write ([A-Za-z0-9][\w.-]*\.txt) listing each actual filtered delivery's dataset ID, sorted, one per line, with ([A-Za-z_]\w*) as a single header line and a final newline)\./gi)];
 const deliveries=[...text.matchAll(/(?:^|[.!?]\s+|\n\s*)Read each processed execution ID from the ([A-Za-z_]\w*) output and derive its dataset key with IZS extractKey\./gi)];
 if(artifact.length!==1||deliveries.length!==1||createHash('sha256').update(text).digest('hex')!==sha256)return;
 const match=artifact[0],[clause,quote,filename,header]=match,start=match.index+clause.indexOf(quote);
 return {filename,header,sibling:deliveries[0][1],authority:{requestId:request.id,sha256,start,end:start+quote.length,quote}};
}

export function manifestDeliveryIds(rows:unknown[]|undefined,isPath:(value:unknown)=>boolean){
 if(!Array.isArray(rows))return;
 const ids:string[]=[];
 for(const row of rows){
  if(!Array.isArray(row)||row.length!==2||typeof row[0]!=='string'||!/^\d+-\d+-[^-]+-.+$/.test(row[0])||!isPath(row[1]))return;
  ids.push(row[0]);
 }
 return ids;
}

export function checkDatasetIdManifest(text:string,header:string,executionIds:string[]){
 const lines=text.replace(/\r\n/g,'\n').split('\n');
 if(lines.pop()!=='')return {status:'FAIL' as const,kind:'layout',detail:'The manifest must end with a newline.'};
 if(lines.shift()!==header||lines.includes(header))return {status:'FAIL' as const,kind:'layout',detail:`The manifest must start with exactly one ${header} header line.`};
 const expected=executionIds.map(id=>datasetIdentity(id)).sort();
 const executions=new Map(executionIds.map(id=>[id,datasetIdentity(id)]));
 const wrong=lines.find(line=>executions.has(line));
 if(wrong!==undefined)return {status:'FAIL' as const,kind:'execution',detail:`The manifest contains the processed execution ID ${JSON.stringify(wrong)}. Its dataset ID is ${JSON.stringify(executions.get(wrong))}.`,
  observed:{execution:wrong,expected:executions.get(wrong)}};
 if(lines.some((line,index)=>line!==expected[index])||lines.length!==expected.length){
  const sameMembers=lines.toSorted().every((line,index)=>line===expected[index])&&lines.length===expected.length;
  return {status:'FAIL' as const,kind:sameMembers?'order':'membership',
   detail:sameMembers?'The manifest contains the correct dataset IDs in the wrong order.':
    'The manifest must contain one dataset ID per observed delivery, keeping repeated IDs.'};
 }
 return {status:'PASS' as const,detail:'The manifest has one header, a final newline, and one sorted dataset ID per observed delivery.'};
}
