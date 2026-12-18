import {access,readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {resolve} from 'node:path';
import {ROOT,config} from './config.ts';
import {readText} from './files.ts';
import {command} from './process.ts';
export async function inspectNextflow(cwd:string,path='main.nf',reference=false){
 if(reference&&path.split('/').some(p=>p.startsWith('.')))throw new Error('Archived or hidden references are not public libraries');
 const source=await readText(reference?config.publicSources:cwd,path);
 return inspectNextflowText(cwd,source,path,reference);
}

export async function inspectNextflowDelivery(cwd:string,path:string){
 return inspectNextflowText(cwd,await readText(cwd,path),path,false,{deliveryFlow:true});
}

/** A partial parse can identify a missing entry when every syntax error is
 * enclosed by a real, delimited workflow main section. */
export function usableEntryTree(tree:any,sha256:string){
 if(tree?.sourceSha256!==sha256)return false;
 if(tree.status==='ANALYSED')return true;
 const errors=tree.errors;
 if(tree.status!=='PARTIAL'||!errors?.length||errors.length!==tree.errorCount)return false;
 return errors.every((error:any)=>!error.missing&&tree.definitions?.some((owner:any)=>owner.type==='workflow_definition'&&owner.entryBoundary&&
  owner.sections.some((section:any)=>section.type==='main_section'&&error.startByte>=section.startByte&&
   error.endByte<=section.endByte&&error.endByte<=owner.entryBoundary.bodyEndByte)));
}

/** Reuse a single clean entry wrapper. Leave named public interfaces,
 * ambiguous callers and syntax errors elsewhere alone. */
export function namedEntryHeaderEdit(source:Buffer,tree:any,requests:readonly string[],path='main.nf'){
 const sha256=createHash('sha256').update(source).digest('hex');
 if(!usableEntryTree(tree,sha256))return;
 const owners=tree.definitions.filter((owner:any)=>owner.type==='workflow_definition');
 if(owners.some((owner:any)=>!owner.name))return;
 const imports=tree.includes?.filter((item:any)=>!item.hasError&&item.module?.startsWith('.'))
  .flatMap((item:any)=>item.items.map((symbol:any)=>symbol.alias??symbol.name))??[];
 const invoked=(name:string)=>tree.definitions.filter((item:any)=>item.name===name&&['workflow_definition','process_definition'].includes(item.type)).length+
  imports.filter((symbol:string)=>symbol===name).length===1;
 const candidates=owners.filter((owner:any)=>owner.entryBoundary&&!owner.hasError&&/^[A-Za-z_]\w*$/.test(owner.name)&&
  !owner.sections.some((section:any)=>['take_section','emit_section','publish_section'].includes(section.type))&&
  !tree.calls.some((call:any)=>call.function===owner.name||call.topLevelArgument===owner.name)&&
  owner.controlFlow?.calls?.some((call:any)=>call.unconditional&&invoked(call.function)&&
   tree.calls.some((site:any)=>site.startByte===call.startByte&&!site.possibleLocalBinding)));
 if(candidates.length!==1)return;
 const [wrapper]=candidates;
 const namedInterface=new RegExp('\\bworkflow\\s+(?:(?:named|called)\\s+)?[\x60\'"]?'+wrapper.name+'(?!\\w|\\.\\w)','i');
 if(requests.some(request=>namedInterface.test(request)))return;
 const oldText=source.subarray(wrapper.startByte,wrapper.entryBoundary.headerEndByte).toString('utf8');
 if(!/^workflow[ \t]+[A-Za-z_]\w*[ \t]*\{$/.test(oldText))return;
 return {path,line:wrapper.startLine,sha256,oldText,newText:'workflow {'};
}

/** Wrap an existing standalone invocation without renaming its public workflow
 * or changing the input wiring. A partial parse cannot prove the call is unique. */
export function standaloneEntryCallEdit(source:Buffer,tree:any,path='main.nf'){
 const sha256=createHash('sha256').update(source).digest('hex');
 if(tree?.status!=='ANALYSED'||tree.sourceSha256!==sha256||tree.calls.length>=1000)return;
 const definitions=tree.definitions as {type:string;name:string|null;hasError:boolean;entryBoundary?:unknown;sections:{type:string}[]}[];
 if(definitions.some(item=>item.type==='workflow_definition'&&!item.name))return;
 const calls=tree.calls.filter((call:any)=>call.standaloneZeroArgCall&&
  definitions.some(item=>item.type==='workflow_definition'&&item.name===call.function));
 if(calls.length!==1)return;
 const [call]=calls;
 const matching=definitions.filter(item=>item.name===call.function);
 if(call.possibleLocalBinding||matching.length!==1||matching[0].hasError||!matching[0].entryBoundary||
  matching[0].sections.some(section=>section.type==='take_section')||
  tree.includes.some((include:any)=>include.items.some((binding:any)=>(binding.alias??binding.name)===call.function)))return;
 const invocation=source.subarray(call.startByte,call.endByte).toString('utf8');
 if(!/^[A-Za-z_]\w*[ \t]*\([ \t]*\)$/.test(invocation))return;
 const replacement='workflow { '+invocation+' }';
 const unique=(text:string,start:number)=>source.indexOf(text)===start&&source.indexOf(text,start+1)===-1;
 if(unique(invocation,call.startByte))
  return {path,line:call.startLine,sha256,oldText:invocation,newText:replacement};
 // An identical spelling in e.g. a comment makes Pi's text edit ambiguous.
 // Anchor the exact call to its physical line without changing the surroundings.
 const start=call.startByte?Math.max(0,source.lastIndexOf(10,call.startByte-1)):0;
 const newline=source.indexOf(10,call.endByte),end=newline===-1?source.length:newline+1;
 const oldText=source.subarray(start,end).toString('utf8');
 if(end-start>240||!unique(oldText,start))return;
 const newText=source.subarray(start,call.startByte).toString('utf8')+replacement+source.subarray(call.endByte,end).toString('utf8');
 return {path,line:call.startLine,sha256,oldText,newText};
}

export async function inspectNextflowText(cwd:string,source:string,path:string,reference=false,options:{deliveryFlow?:boolean;entryFlow?:boolean;parameterSetting?:string}={}){
 const python=resolve(ROOT,'.tools/tree-sitter-python/bin/python');
 try{await access(python);}catch{return{status:'BLOCKED',detail:'Optional tree-sitter parser is not installed. See environments/nextflow-parser.json and README.'};}
 const result=await command(python,[resolve(ROOT,'scripts/inspect-nextflow.py')],{cwd,stdin:JSON.stringify({source,...options}),timeout:10000});
 if(result.code!==0||result.timedOut||result.truncated)return{status:'BLOCKED',detail:result.timedOut?'CST inspection exceeded its limit':result.stderr.slice(-2000)||'CST output was incomplete'};
 return{path,reference,parser:JSON.parse(await readFile(resolve(ROOT,'environments/nextflow-parser.json'),'utf8')),...JSON.parse(result.stdout)};
}
