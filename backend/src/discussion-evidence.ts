import {createHash} from 'node:crypto';
import type {SourceResult} from './sources.ts';
import {groovyLexicalProjection} from './execution-analysis.ts';

type Declaration={name:string|null;hasError:boolean;type:string;startLine?:number;startByte?:number;
 bindings?:{kind:string;name:string;startByte:number;endByte:number;startLine:number;endLine:number}[];
 controlFlow?:{statements:{type:string;startByte:number;endByte:number}[]};
 sections:{
 type:string;hasError:boolean;startByte:number;endByte:number;startLine:number;
}[]};

/** Literal lines only. Select the workflow wiring and script, never a stub or a
 * comment. These are inspection leads, not proof of which branch executed. */
export function executionExcerpts(source:string,tree:{definitions:Declaration[];sourceSha256:string}){
 const bytes=Buffer.from(source);
 const spans:{owner:string;line:number;text:string;binding?:true}[]=[];
 const leads:{owner:string;line:number;text:string;kind:'script'|'directive'|'fixture'}[]=[];
 for(const owner of tree.definitions){
  if(!owner.name||owner.hasError)continue;
  if(owner.type==='process_definition'){
   const first=owner.sections[0];
   if(first&&owner.startByte!==undefined&&owner.startLine!==undefined){
    const header=bytes.subarray(owner.startByte,first.startByte).toString();
    const lexical=groovyLexicalProjection(header);
    if(!lexical.unknowns.length)for(const [i,row] of lexical.text.split(/\r?\n/).entries()){
     if(/^\s*(?:conda|container)\s+['"]/.test(row)&&row.trim().length<180)
      leads.push({owner:owner.name,line:owner.startLine+i,text:row.trim(),kind:'directive'});
    }
   }
   for(const section of owner.sections){
    if(section.hasError)continue;
    if(section.type==='stub_section'){
     const lines=bytes.subarray(section.startByte,section.endByte).toString().split(/\r?\n/);
     const index=lines.findIndex(row=>row.length<=180&&/\bNOT_RUN\b/.test(row));
     if(index>=0)leads.push({owner:owner.name,line:section.startLine+index,text:lines[index].trim(),kind:'fixture'});
    }
    // A directive after output: can swallow the following script: in
    // the CST. Recover only literal inspection leads, never a proof.
    if(section.type!=='output_section'||owner.sections.some(s=>s.type==='script_section'))continue;
    const raw=bytes.subarray(section.startByte,section.endByte).toString();
    const lexical=groovyLexicalProjection(raw,true);
    if(lexical.unknowns.length)continue;
    const markers=lexical.text.split(/\r?\n/),lines=raw.split(/\r?\n/);
    const start=markers.findIndex(row=>/^\s*script:\s*$/.test(row));
    if(start<0||markers.filter(row=>/^\s*script:/.test(row)).length!==1)continue;
    let remaining=4;
    for(let i=start+1;i<lines.length&&remaining;i++){
     if(/^\s*\w+:/.test(markers[i]))break;
     const text=lines[i].trim();
     if(text.length>200||!/^[\w./-]+\s+(?!\s*=).*(?:\s-|\$)/.test(text)||!/^\s*_+\s*$/.test(markers[i]))continue;
     leads.push({owner:owner.name,line:section.startLine+i,text,kind:'script'});remaining--;
    }
   }
  }
  for(const section of owner.sections){
   if(section.hasError||!['script_section','main_section'].includes(section.type))continue;
   const lines=bytes.subarray(section.startByte,section.endByte).toString().split(/\r?\n/);
   let count=0;
   for(const [index,line] of lines.entries()){
    const text=line.trim();
    if(!text||text.length>220||/^(?:#|\/\/|\/\*|\*|["']{3}|[{}]+$|(?:script|main):$)/.test(text))continue;
    const branch=/^(?:}\s*)?(?:else\s+)?if\s*\(|^(?:}\s*)?else\b/.test(text);
    const substitution=/^\w+=(?:`|\$\()[\w./-]+\s+.*\$/.test(text);
    const selector=/^(?:def\s+)?\w+\s*=\s*[\w.]+(?:\s*\?.*:|\[\w+(?:\s*[+-]\s*\d+)?\])/.test(text);
    const continuation=/^(?:[\w./-]+|\$\{\w+\}|\$\w+)\s+\\+$/.test(text);
    if(section.type==='script_section'&&!branch&&!substitution&&!selector&&!continuation&&!/^(?:template\s|[\w./-]+\s+.*(?:\s-|\$)|[\w./-]+\s+-)/.test(text))continue;
    if(section.type==='main_section'&&!/[.(|]/.test(text))continue;
    const number=section.startLine+index;
    // A reference to a port elsewhere in the file does not establish an
    // export. Mark only unique, top-level, single-statement bindings.
    const name=section.type==='main_section'&&/^(?:def\s+)?(\w+)\s*=\s*\w+(?:\.out|\([\w, .]*\))\.\w+$/.exec(text)?.[1];
    const matches=name?owner.bindings?.filter(b=>b.name===name):undefined;
    const b=matches?.length===1?matches[0]:undefined;
    const binding=b?.kind==='binding'&&b.startLine===number&&b.endLine===number&&
     bytes.subarray(b.startByte,b.endByte).toString().trim()===text&&
     owner.controlFlow?.statements.some(s=>s.type==='assignment'&&s.startByte===b.startByte&&s.endByte===b.endByte);
    if(!binding&&++count>16)continue;
    spans.push({owner:owner.name,line:number,text,...(binding?{binding:true as const}:{})});
   }
  }
 }
 return {sha256:tree.sourceSha256,spans,leads};
}

const hash=(text:string)=>createHash('sha256').update(text).digest('hex');
export type SourceSnippet=ReturnType<typeof executionExcerpts>;
type Page={id:string;digest:string;weight:number;bytes:number;path?:string;guards?:string[];offset?:number;
 source?:string;total?:number};

/** One scientist request. Retain active evidence across agent calls, including a
 * recovery branch. A new scientist turn selects its own evidence from scratch. */
export class DiscussionEvidence {
 private readonly pages=new Map<string,Page>();
 private visible=new Set<string>();
 private target?:string;
 private readonly terms:Set<string>;
 constructor(private request:string){
  this.terms=new Set(request.toLowerCase().match(/[a-z][a-z0-9_]{4,}/g));
 }
 remember(id:string,text:string){
  let value;
  try{value=JSON.parse(text);}catch{return;}
  if(value?.sourceRoot!=='references')return;
  const file=typeof value.path==='string'&&typeof value.source==='string';
  const matches=Array.isArray(value.matches)&&value.matches.length>0;
  if(!file&&!matches)return;
  const body:string=file?value.source:JSON.stringify(value.matches);
  const weight=(file?2:0)+(/(?:\b(?:if|unless|when|emit|output|take|template)\b|\s--[a-z])/i.test(body)?3:0)
   +Math.min(3,[...this.terms].filter(term=>body.toLowerCase().includes(term)).length);
  const key=hash(JSON.stringify([value.path,value.page?.offset,body]));
  const page:Page={id,digest:hash(text),weight,bytes:Buffer.byteLength(text)};
  if(file){
   page.path=value.path;
   page.offset=value.page?.offset??0;
   if(value.page?.offsetUnit==='characters'&&value.page.totalCharacters){
    page.source=body;page.total=value.page.totalCharacters;
   }
   // Only whole lines from the returned page. Do not assign a guard to an
   // arbitrary action or take a page boundary for a source boundary.
   const lines=body.split(/\r?\n/);
   if(page.offset)lines.shift();
   if(value.partial)lines.pop();
   page.guards=lines.map(line=>line.trim()).filter(line=>line.length<=155&&/^(?:}\s*)?(?:if\s*[( ]|elif |else\b|unless\b|when:)/.test(line)).slice(0,5);
  }
  this.pages.delete(key);
  this.pages.set(key,page);
  if(this.pages.size>32)this.pages.delete(this.pages.keys().next().value!);
 }
 private best(){
  const rank=(page:Page)=>page.weight+(page.path&&page.path===this.target?3:0);
  return [...this.pages.values()].reverse().sort((a,b)=>rank(b)-rank(a));
 }
 protectedIds(){
  let remaining=9000;
  const ids:string[]=[];
  for(const page of this.best()){
   if(page.bytes>remaining)continue;
   remaining-=page.bytes;ids.push(page.id);
  }
  return ids;
 }
 // Some readers increment character offsets like page numbers. Keep the
 // exact requested range in the evidence ledger. Replace only the prefix
 // proven identical to a page in the immediately preceding Pi request.
 pageDelta(result:SourceResult){
  const {sourceRoot,path,source,page}=result;
  if(sourceRoot!=='references'||!path||!source||source.length<512||page?.offsetUnit!=='characters'||!page.offset)return;
  for(const old of [...this.pages.values()].reverse()){
   if(old.path!==path||!old.source||old.total!==page.totalCharacters||old.offset===undefined||
      !this.visible.has(old.digest)||page.offset<=old.offset)continue;
   const shift=page.offset-old.offset;
   const common=old.source.slice(shift);
   if(common.length<source.length*0.9||!source.startsWith(common))continue;
   const next=page.nextOffset;
   return {sourceRoot,path,requestedOffset:page.offset,alreadyVisible:{id:old.id,characters:common.length},
    source:source.slice(common.length),partial:result.partial,
    page:{...page,offset:page.offset+common.length,scope:next===null?'End of file.':
     'Only the new suffix is shown. To continue, use offset='+next+' (character position).'}};
  }
 }
 // Supplemental projection of inspected sources. No model or filesystem calls.
 packet(target:string|undefined,source:SourceSnippet|undefined,alreadyVisible:Set<string>){
  this.target=target;
  this.visible=alreadyVisible;
  const extra:{scope:string;source?:string;lines:SourceSnippet['spans'];leads?:SourceSnippet['leads'];conditions:{path:string;id:string;guards:string[]}[]}={
   scope:'Selected literal lines only. Check conditions and omissions before generalizing. No execution observed.',lines:[],conditions:[]};
  for(const page of this.best()){
   if(!page.path||!page.guards?.length||page.path===target||alreadyVisible.has(page.digest))continue;
   extra.conditions.push({path:page.path,id:page.id,guards:page.guards});
   if(JSON.stringify(extra).length>780)extra.conditions.pop();
   if(extra.conditions.length===2)break;
  }
  if(source&&target){
   extra.source=target;
   const leads=source.leads.filter(l=>l.kind==='script'||(l.kind==='fixture'?
    /\b(?:stub|fixture|synthetic|syntax|validation)\b/i.test(this.request):
    /\b(?:version\w*|provenance|software|reproduc\w*|container\w*|environment)\b/i.test(this.request)));
   for(const lead of leads.sort((a,b)=>Number(a.kind==='script')-Number(b.kind==='script'))){
    const next=[...extra.leads??[],lead];
    if(JSON.stringify(next).length<=700)extra.leads=next;
   }
   const rank=(line:SourceSnippet['spans'][number])=>line.binding?5:
    /^\w+=(?:`|\$\()|\?[^:]+:|=\s*\w+\[/.test(line.text)?4:/\.out\b|\s\|\s/.test(line.text)?3:
    /^(?:}\s*)?(?:if|else)\b/.test(line.text)?2:/^\w+\s*=/.test(line.text)?0:1;
   const lines=[...source.spans].sort((a,b)=>rank(b)-rank(a));
   for(const line of lines){
    extra.lines.push(line);
    if(JSON.stringify(extra).length>1650)extra.lines.pop();
   }
   extra.lines.sort((a,b)=>a.line-b.line);
  }
  return extra.conditions.length||extra.lines.length||extra.leads?.length?extra:undefined;
 }
}
