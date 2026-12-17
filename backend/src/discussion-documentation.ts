import {createHash} from 'node:crypto';
import type {DiscussionSource} from './discussion-grounding.ts';
import {readText} from './files.ts';

type Line={line:number;text:string};
type Field={row:Line;value:string;body:Line[]};
type Documentation={path:string;sha256:string;lines:Line[]};
const hash=(text:string)=>createHash('sha256').update(text).digest('hex');

// Only recognize literal mapping keys at a fixed indentation. Do not resolve
// YAML tags, aliases or merges, or descend into tool and output descriptions.
function fields(rows:Line[],indent:number){
 const result=new Map<string,Field>();
 let current:Field|undefined;
 for(const row of rows){
  const text=row.text.trimStart(),depth=row.text.length-text.length;
  if(depth>indent){
   if(!current)return;
   current.body.push(row);
   continue;
  }
  const match=/^([\w-]+):(?: +(.*))?$/.exec(text);
  if(depth!==indent||!match||result.has(match[1]))return;
  current={row,value:(match[2]??'').trimEnd(),body:[]};
  result.set(match[1],current);
 }
 return result;
}

function identifier(field?:Field){
 return field&&!field.body.length?/^(["']?)([A-Za-z_]\w*)\1$/.exec(field.value)?.[2]:undefined;
}

function description(field?:Field){
 if(!field?.value)return;
 const {value,body}=field;
 if(/^[|>][-+]?$/.test(value)){
  if(!body.length)return;
 }else if(/^["']/.test(value)){
  if(!/^(?:"[^"\\]+"|'[^']+')$/.test(value)||body.length)return;
 }else if([value,...body.map(line=>line.text.trim())].some(text=>/^[\[\]{}!&*#|>]|^[-?] |:(?: |$)| #/.test(text)))return;
 return [field.row,...body];
}

function inputGroups(input?:Field){
 if(!input||input.value==='[]'&&!input.body.length)return [];
 if(input.value||!input.body.length)return;
 type Entry={row:Line;body:Line[];indent:number};
 const entries=new Map<string,Entry>();
 let last:Entry|undefined;
 let tuple=false;
 for(const row of input.body){
  const label=/^(  - - |    - |  - )([A-Za-z_]\w*): *$/.exec(row.text);
  if(!label){
   if(!last)return;
   last.body.push(row);
   continue;
  }
  const [,prefix,name]=label;
  if(entries.has(name)||prefix==='    - '&&!tuple)return;
  tuple=prefix!=='  - ';
  last={row,body:[],indent:prefix.length+2};
  entries.set(name,last);
 }
 const groups:{name:string;lines:Line[]}[]=[];
 for(const [name,entry] of entries){
  const mapping=fields(entry.body,entry.indent);
  const type=mapping?.get('type'),lines=description(mapping?.get('description'));
  if(!type||!identifier(type)||!lines)return;
  groups.push({name,lines:[entry.row,type.row,...lines]});
 }
 return groups;
}

/** The caller binds a unique module path. Documentation is a separate source
 * of literal hints and never establishes a command, guard or observed result. */
export async function moduleDocumentation(root:string,source:DiscussionSource,question:string):Promise<Documentation|undefined>{
 if(source.kind!=='declarations'||source.parse!=='ANALYSED'||source.omitted||source.omittedNamedWorkflows||source.owners.length!==1)return;
 const [owner]=source.owners;
 if(owner.kind!=='process_definition'||!owner.symbol||!/^[_A-Za-z]\w*$/.test(owner.symbol))return;
 const segments=source.path.split('/'),group=segments.indexOf('modules');
 if(source.path.length>384||segments.at(-1)!=='main.nf'||group<1||group>=segments.length-2||
  segments.some(part=>!/^[-\w][\w.-]*$/.test(part)))return;
 const path=source.path.replace(/main\.nf$/,'meta.yml');
 const [main,text]=await Promise.all([readText(root,source.path,160_000),readText(root,path,32_000)]).catch(()=>[]);
 if(!main||!text||hash(main)!==source.sha256||/[\u0000-\u0009\u000b\u000c\u000e-\u001f\ufffd]|\r(?!\n)/.test(text))return;
 const declaration=main.split(/\r?\n/)[owner.startLine-1];
 if(/^\s*process\s+([A-Za-z_]\w*)\s*\{/.exec(declaration??'')?.[1]!==owner.symbol)return;
 const rows=text.split(/\r?\n/).map((text,index)=>({line:index+1,text})).filter(row=>!/^ *(?:#|$)/.test(row.text));
 const top=fields(rows,0);
 if(!top||identifier(top.get('name'))?.toLowerCase()!==owner.symbol.toLowerCase())return;
 const summary=description(top.get('description')),inputs=inputGroups(top.get('input'));
 if(!summary||!inputs)return;
 const words=new Set(question.toLowerCase().match(/[a-z_]\w*/g));
 const groups=[{name:'',lines:summary},...inputs].filter(group=>group.name!=='meta'||words.has('meta'));
 const score=(name:string)=>words.has(name.toLowerCase())?2:name?0:1;
 const lines:Line[]=[];
 for(const group of groups.sort((a,b)=>score(b.name)-score(a.name))){
  if(JSON.stringify([...lines,...group.lines]).length<=480)lines.push(...group.lines);
 }
 if(!lines.length)return;
 return {path,sha256:hash(text),lines:lines.sort((a,b)=>a.line-b.line)};
}
