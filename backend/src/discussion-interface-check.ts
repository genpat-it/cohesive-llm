import type {DiscussionFinding} from './discussion-check.ts';
import type {DiscussionFrame,DiscussionSource} from './discussion-grounding.ts';

type Declaration=Extract<DiscussionSource,{kind:'declarations'}>;
type Line={owner:string;line:number;text:string;binding?:true};
type VisibleFrame=DiscussionFrame&{excerpts?:{source?:string;lines:Line[]}};
type Conflict={line:number;subject:string;observed:string;expected:string};

// Inspect only affirmative statements in the reply. Never interpret sample
// code, quotations, or a proposed change as the current declaration.
function* assertions(reply:string){
 let fence='',example=false;
 for(const raw of reply.split(/\r?\n/)){
  const marker=/^\s*(`{3,}|~{3,})/.exec(raw);
  if(marker){
   if(!fence)fence=marker[1];
   else if(marker[1].startsWith(fence))fence='';
   continue;
  }
  if(fence||/^\s*>|^ {4}/.test(raw))continue;
  const label=raw.trim().replace(/^#+\s*|\*\*/g,'');
  if(/^(?:examples?|hypothetical|earlier|historical|previous|proposed|incorrect|original|imagine|suppose)\b/i.test(label))example=true;
  else if(/^#+\s/.test(raw))example=false;
  if(example)continue;
  for(const sentence of raw.trim().split(/(?<=[.!?])\s+/)){
   const span=sentence.replace(/^(?:[-*•]|\d+\.)\s+/,'');
   if(!span||span.length>420||span.endsWith('?'))continue;
   const text=span.replace(/\*\*/g,'').replace(/, if present,/i,'');
   if(/\b(?:if|unless|hypothetical|example|might|maybe|could|would|depending|another|alternative|or|incorrect|mistaken|previously|instead)\b/i.test(text.replace(/only if the caller passes null[.!]?$/i,'')))continue;
   yield {span,text};
  }
 }
}

function exportConflict(text:string,source:Declaration,lines:Line[]):Conflict|undefined{
 const claim=/^(?:the )?(?:named )?workflow (?:emits|exports|returns|exposes) (?:a |the )?(?:single |public )?(?:(?:port|channel|output) (?:called |named )?)?`(\w+)`(?: \(line \d+\))?(?:,? which is| from| as) `(\w+)\.out\.(\w+)`(?: [—–] [^?]+)?[.!]?$/i.exec(text);
 if(!claim||source.omittedNamedWorkflows)return;
 const [,name,callee,port]=claim;
 const owners=source.owners.filter(o=>o.kind==='workflow_definition'&&o.symbol);
 if(owners.length!==1)return;
 const owner=owners[0],emit=owner.sections.find(s=>s.kind==='emit_section');
 if(!emit?.text||emit.excerptOmitted)return;
 // Only a literal solitary export or an independently verified unique
 // assignment to its name. A use of .out elsewhere proves neither.
 const match=/^emit:(\s*)(\w+)(?:\s*=\s*(.+))?$/.exec(emit.text);
 if(!match||match[2]!==name)return;
 const bindings=lines.filter(l=>l.owner===owner.symbol&&l.binding&&l.line<emit.startLine&&
  /^(?:def\s+)?(\w+)\s*=/.exec(l.text)?.[1]===name);
 const binding=match[3]?{text:name+' = '+match[3],line:emit.startLine+match[1].split('\n').length-1}:
  bindings.length===1?bindings[0]:undefined;
 if(!binding)return;
 const target=/^(?:def\s+)?\w+\s*=\s*(\w+)(?:\.out|\([\w, .]*\))\.(\w+)$/.exec(binding.text);
 if(!target||target[1]!==callee||target[2]===port)return;
 return {subject:owner.symbol+'.'+name,line:binding.line,observed:callee+'.out.'+port,
  expected:`The workflow exports ${name}. Its binding is ${binding.text}. Keep other internal ports separate.`};
}

function option(text:string){
 const parsed=/^(--?[a-zA-Z][\w-]*)(?:[ =](?:\$\{(\w+)\}|\$(\w+))([.\w/-]*))?$/.exec(text);
 if(parsed)return {flag:parsed[1],variable:parsed[2]??parsed[3],suffix:parsed[4]};
}

// Require the selected variable as a separate argument in a visible command.
// Join continuations only across adjacent physical lines.
function commandUses(script:Line[],assignment:Line,local:string,command?:string){
 for(const [index,row] of script.entries()){
  if(row.line<=assignment.line||!/^\w[\w./-]*\s+/.test(row.text)||/^(?:def|echo|printf|if)\b/.test(row.text))continue;
  if(command&&row.text.split(/\s/)[0]!==command)continue;
  let invocation=row.text;
  for(let i=index+1;i<script.length&&/\\$/.test(invocation)&&script[i].line===script[i-1].line+1;i++){
   invocation=invocation.replace(/\\+$/,'')+' '+script[i].text;
  }
  if(/[#"'`|;&]/.test(invocation))continue;
  if(invocation.split(/\s+/).slice(1).some(arg=>arg==='$'+local||arg==='${'+local+'}'))return true;
 }
 return false;
}

function flagConflict(text:string,owner:string,inputs:string[],script:Line[]):Conflict|undefined{
 // A val may itself contain a filename. Only contradict a claim about a
 // specific argument where its literal source shows a different value.
 const file=/^(?:the )?(?:input (?:control )?\(?`(\w+)`(?:, the `val`)?\)?|`(\w+)` input(?: control)?)(?::| is) (?:a |the )?(?:caller[- ](?:provided|supplied) )?(?:input )?(?:file|path|filename) (?:that is )?(?:fed|passed|supplied) (?:to `([\w.-]+)` )?(?:as|via|to) `([^`]+)`[.!]?$/i.exec(text);
 const state=/^when `(\w+)` is (on|off|true|false), (?:the )?`(--?[\w-]+)` (?:flag )?is (added|included|passed|omitted|absent)[.!]?$/i.exec(text);
 const name=file?.[1]??file?.[2]??state?.[1];
 const claimed=option(file?.[4]??state?.[3]??'');
 if(!name||!claimed||!inputs.some(s=>s==='val('+name+')'||s==='val '+name))return;
 const selectors=script.filter(l=>/^(?:def\s+)?\w+\s*=\s*(\w+)\s*\?/.exec(l.text)?.[1]===name);
 if(selectors.length!==1)return;
 const row=selectors[0];
 const assignment=/^(?:def\s+)?(\w+)\s*=\s*\w+\s*\?\s*("[^"]*"|'[^']*')\s*:\s*("[^"]*"|'[^']*')$/.exec(row.text);
 if(!assignment)return;
 const [,local,yes,no]=assignment;
 if((yes.length===2)===(no.length===2))return;
 const active=yes.length>2,literal=active?yes:no;
 const selected=option(literal.slice(1,-1));
 if(!selected||selected.flag!==claimed.flag||selected.variable&&literal.startsWith("'"))return;
 if(local===name||script.some(l=>{
  if(l===row)return false;
  const assign=/^(?:def\s+)?(\w+)\s*=\s*(.+)/.exec(l.text);
  return l.text.includes(selected.flag)||assign&&(assign[1]===local||assign[1]===name||
   assign[1]===selected.variable&&assign[2].split(/\W+/).includes(name));
 }))return;
 if(!commandUses(script,row,local,file?.[3]))return;
 const binding={subject:owner+'.'+name,line:row.line};
 if(state){
  const enabled=/^(on|true)$/i.test(state[2]),included=/^(added|included|passed)$/i.test(state[4]);
  if((enabled===active)===included)return;
  return {...binding,observed:state[0],expected:`The script selects ${selected.flag} on a ${active?'truthy':'falsy'} ${name} value. It says ${row.text}.`};
 }
 if(!selected.variable||selected.variable===name)return;
 if(claimed.variable&&(claimed.variable!==selected.variable||claimed.suffix!==selected.suffix))return;
 return {...binding,observed:name+' supplied as '+selected.flag,
  expected:`The input val(${name}) selects whether to add the argument. The argument uses ${selected.variable}. The script says ${row.text}.`};
}

function inputConflict(text:string,source:Declaration,lines:Line[]):Conflict|undefined{
 if(source.omitted||source.owners.length!==1)return;
 const [owner]=source.owners;
 if(owner.kind!=='process_definition'||!owner.symbol)return;
 const input=owner.sections.find(s=>s.kind==='input_section');
 if(!input?.text||input.excerptOmitted)return;
 const script=lines.filter(l=>l.owner===owner.symbol&&l.line>input.startLine);
 const declarations=input.text.replace(/^input:\s*/,'').split(/\r?\n/).map(s=>s.trim());
 // Groovy's Elvis operator falls back on falsy values. Do not equate
 // this with a null test, or infer which values the caller actually used.
 const onlyNull=/^(?:the (?:module|process|script) applies a fallback:\s*)?(?:the )?(?:fallback|default) (?:of )?[`'"]?([\w.-]+)[`'"]? (?:is )?(?:used|applies|selected|applied) only (?:if|when) the caller passes null[.!]?$/i.exec(text);
 if(onlyNull&&declarations.filter(s=>/^val[ (]/.test(s)).length===1){
  const choices=script.flatMap(row=>{
   const m=/^(?:def\s+)?(\w+)\s*=\s*(\w+)\s*\?:\s*(['"]?)([\w.-]+)\3$/.exec(row.text);
   if(!m||m[4]!==onlyNull[1]||!declarations.some(s=>s==='val('+m[2]+')'||s==='val '+m[2]))return [];
   return [{row,input:m[2],name:m[1]}];
  });
  if(choices.length===1){
   const {row,input,name}=choices[0];
   return {subject:owner.symbol+'.'+name,line:row.line,observed:'null-only fallback for '+name,
    expected:`The expression ${row.text} tests Groovy truth. Explain the fallback for falsy ${input} values without assuming what the caller supplied.`};
  }
 }
 const denial=/^(?:the )?`(\w+)` (?:stage|process|module) (?:has no access to|does not receive) (?:the )?`?(\w+)`?[.!]?$/i.exec(text);
 const exclusive=/^(?:the )?`(\w+)` (?:stage|process|module) (?:operates only on|receives only|takes only) (?:the )?(?:[a-z]+ ){0,2}`?(\w+)`?(?: it(?:['’]s| is) handed)?[.!]?$/i.exec(text);
 const claim=denial??exclusive;
 if(!claim)return flagConflict(text,owner.symbol,declarations,script);
 if(claim[1]!==owner.symbol||/\b(?:and|plus|with|except)\b/i.test(text))return;
 const paths=declarations.flatMap(entry=>entry.replace(/^tuple\s+/,'').split(/,\s*/))
  .flatMap(field=>{const m=/^path(?:\((\w+)\)|\s+(\w+))$/.exec(field);return m?[m[1]??m[2]]:[];});
 if(!paths.includes(claim[2]))return;
 // Do not infer access from a name alone. Require a second positive fact
 // connecting the path to a script operation on that same resource.
 for(const row of script){
  const read=/^(?:\w+=(?:`|\$\())?(?:find|ls|cat|head|tail)\s+(?:-[\w-]+\s+)*"?\$\{(\w+)\}"?(?=\s|$|[`|)])/.exec(row.text);
  if(!read||!paths.includes(read[1])||(denial?read[1]!==claim[2]:read[1]===claim[2]))continue;
  const name=read[1];
  return {subject:owner.symbol+'.'+name,line:row.line,observed:denial?'no access to '+name:'only '+claim[2],
   expected:`${owner.symbol} declares path ${name}. Its script references that input in ${row.text}. Separate input access from the purpose of the analysis. No execution is implied.`};
 }
}

/** Check only the pinned component and literal evidence visible on this call.
 * The controller revalidates the hash before acting on the finding. */
export function discussionInterfaceFinding(reply:string,frame:VisibleFrame,requests:readonly string[]):DiscussionFinding|undefined{
 const path=frame.boundComponent?.path;
 if(!path||/\b(?:imagine|suppose|hypothetical|pretend|quote|repeat after me)\b/i.test(requests.at(-1)??''))return;
 const sources=frame.sourceFacts.filter(s=>s.path===path);
 const [source]=sources;
 if(sources.length!==1||source.kind!=='declarations'||source.parse!=='ANALYSED'||!/^[a-f0-9]{64}$/.test(source.sha256))return;
 const lines=frame.excerpts?.source===path?frame.excerpts.lines:[];
 for(const {span,text} of assertions(reply)){
  const conflict=exportConflict(text,source,lines)??inputConflict(text,source,lines);
  if(!conflict)continue;
  const {line,...details}=conflict;
  return {code:'SOURCE_CONTRACT',span,...details,authority:{path,sha256:source.sha256,line}};
 }
}
