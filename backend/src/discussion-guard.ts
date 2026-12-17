import {createHash} from 'node:crypto';
import {posix} from 'node:path';
import {inspectNextflowText} from './cst.ts';
import {readText} from './files.ts';

type Span={startByte:number;endByte:number;startLine:number;hasError:boolean};
type Tree={
 status:string;
 definitions:(Span&{type:string;name:string|null;sections:(Span&{type:string;text?:string})[]})[];
 calls:(Span&{function:string;possibleLocalBinding?:boolean;callee?:{name:string}})[];
 includes:{module:string|null;hasError:boolean;items:{name:string;alias:string|null}[]}[];
};
export type GuardExcerpt={path:string;sha256:string;symbol:string;calledAs:string;line:number;excerpt:string;partial:boolean};

/** A process allow-list need not describe how the helper classifies an input.
 * Show the single explicit import's literal declaration prefix, never a
 * guessed runtime value. No recursive project scan or transitive imports. */
export async function importedGuard(cwd:string,root:string,owner:string,tree:Tree):Promise<GuardExcerpt|undefined>{
 if(tree.status!=='ANALYSED'||tree.calls.length>=1000)return;
 const conditions=tree.definitions.filter(d=>d.type==='process_definition'&&!d.hasError)
  .flatMap(d=>d.sections.filter(s=>s.type==='when_section'&&!s.hasError));
 if(!conditions.length)return;
 const calls=tree.calls.filter(c=>!c.hasError&&c.callee?.name===c.function&&
  conditions.some(s=>s.startByte<=c.startByte&&c.endByte<=s.endByte));
 const imports=tree.includes.flatMap(inc=>inc.items.map(i=>({local:i.alias||i.name,name:i.name,module:inc.module})));
 const candidates=imports.filter(i=>calls.some(c=>i.local===c.function));
 if(candidates.length!==1)return;
 const {module,local,name}=candidates[0];
 if(!module||!/^\.{1,2}\/[\w./-]+\.nf$/.test(module)||tree.definitions.some(d=>d.name===local))return;
 if(calls.some(c=>c.function===local&&c.possibleLocalBinding))return;
 for(const owner of tree.definitions){
  if(!conditions.some(s=>owner.sections.includes(s)))continue;
  for(const input of owner.sections.filter(s=>s.type==='input_section')){
   if(!input.text||Buffer.byteLength(input.text)!==input.endByte-input.startByte||
    input.text.split(/[^A-Za-z0-9_]+/).includes(local))return;
  }
 }
 const path=posix.join(posix.dirname(owner),module);
 if(path.split('/')[0]!==owner.split('/')[0]||path.split('/').some(s=>s.startsWith('.')))return;
 const source=await readText(root,path,160000);
 const sha256=createHash('sha256').update(source).digest('hex');
 const parsed=await inspectNextflowText(cwd,source,path,true);
 if(!['ANALYSED','PARTIAL'].includes(parsed.status)||parsed.sourceSha256!==sha256)return;
 const defs=(parsed.definitions as Tree['definitions']).filter(d=>d.name===name);
 if(defs.length!==1||defs[0].type!=='function_definition')return;
 const def=defs[0];
 let end=def.endByte;
 if(parsed.status==='PARTIAL'&&(!parsed.errors?.length||parsed.errors.length!==parsed.errorCount))return;
 if(def.hasError){
  // A later unsupported construct does not invalidate a literal prefix.
  const first=parsed.errors.filter((e:Span)=>e.endByte>=def.startByte&&e.startByte<=def.endByte)
   .sort((a:Span,b:Span)=>a.startByte-b.startByte)[0];
  if(!first||first.startLine<=def.startLine)return;
  end=Buffer.from(source).lastIndexOf(10,first.startByte);
  if(end<=def.startByte)return;
 }
 const lines=Buffer.from(source).subarray(def.startByte,end).toString('utf8').split(/\r?\n/);
 const kept:string[]=[];
 for(const text of lines.slice(0,12)){
  if(JSON.stringify([...kept,text]).length>520)break;
  kept.push(text);
 }
 if(!kept.length)return;
 return {path,sha256,symbol:name,calledAs:local,line:def.startLine,excerpt:kept.join('\n'),partial:parsed.status==='PARTIAL'||def.hasError||kept.length!==lines.length};
}
