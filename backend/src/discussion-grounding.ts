import {createHash} from 'node:crypto';
import {lstat,readdir} from 'node:fs/promises';
import {posix,resolve} from 'node:path';
import {inspectNextflowText} from './cst.ts';
import {groovyLexicalProjection} from './execution-analysis.ts';
import {readText,safePath} from './files.ts';
import {locatePublicSource,positiveSubject,type SourceLocator} from './discussion-locator.ts';
import {importedGuard,type GuardExcerpt} from './discussion-guard.ts';
import {discussionSelector} from './discussion-search.ts';
import {executionExcerpts,type SourceSnippet} from './discussion-evidence.ts';
import {moduleDocumentation} from './discussion-documentation.ts';
import {inspectSources,type SourceQuery,type SourceResult} from './sources.ts';
import {discussionScope,scientistState} from './discussion-state.ts';
import {command} from './process.ts';
import {ripgrepBinary} from './source-search.ts';

const digest = (text:string) => createHash('sha256').update(text).digest('hex');
const key = (name:string) => name.toLowerCase().replace(/[^a-z0-9]/g,'');
const words = (text:string) => text.toLowerCase().match(/[a-z][a-z0-9_.-]*/g)??[];
const genericNames=new Set(['align','analysis','assembly','assay','bam','bins','binning','complete','config','count','counts','coverage','csv','data','design','fasta','fastq',
 'files','filter','format','genome','h5ad','input','interleaved','length','library','mapping','module','nanopore','output','paired','pipeline','quality',
 'raw','reads','reference','report','results','sam','sample','scope','sequence','sequences','summary','table','template','testing','trimmed','tsv','vcf','workflow']);
const stem=(word:string)=>word.replace(/(?:aliz(?:ation|e|ed)|alis(?:ation|e|ed))$/,'');
const fileReadLimit = 160_000;
export type CatalogItem = {name:string; path:string; kind:'pipeline'|'step'|'module'; schema?:string; aliases?:string[]};
type SectionFact = {kind:string;startLine:number;text?:string;ports?:string[];excerptOmitted?:boolean};
type DefaultFact = {value:string;line:number;path:string;sha256:string};
type SchemaField = {name:string;type?:string;mimetype?:string;format?:string;description?:string;staticDefault?:DefaultFact};
export type DiscussionSource = ( {kind:'declarations';parse:'ANALYSED'|'PARTIAL';omittedNamedWorkflows:number;owners:{symbol:string|null;kind:string;startLine:number;sections:SectionFact[]}[]}
 | {kind:'schema';required:SchemaField[]}|{kind:'template';referencedBy:string;startLine:number;excerpt:string} ) & {path:string;sha256:string;omitted:number;scope:string};
type InterfaceSection = {type:string;startLine:number;startByte:number;endByte:number;hasError:boolean;text?:string;entries?:{name?:string;port?:string}[]};
type InterfaceDeclaration = {type:string; name:string|null; startLine:number; hasError:boolean; sections:InterfaceSection[]};
type LookupFact={path:string;line:number;text:string;sha256:string};
type LookupEvidence={id:string;symbol:string;scope:string;facts:LookupFact[]};

// Catalog names aid discovery. They cannot answer a literal source question.
// The cursor always counts delivered text hits, never catalog entries.
function withCatalog(result:SourceResult,items:CatalogItem[],incomplete:boolean,maxChars:number,query:string){
 if(!result.matches||!result.page||result.page.offset!==0)return result;
 const matches=result.matches.slice();
 const catalogMatches=items.slice(0,5).map(({name,path,kind,schema})=>({name,path,kind,schema}));
 const page={...result.page};
 const extra={...result,matches,page,catalogMatches,moreCatalogMatches:items.length>catalogMatches.length,
  ...(!matches.length?{selectorSha256:digest(JSON.stringify([result.sourceRoot,query]))}:{}),
  catalogScope:incomplete?'Partial name index. Verify declarations.':'Name matches only. Verify declarations.'};
 while(JSON.stringify(extra).length>maxChars){
  if(catalogMatches.length>1){
   catalogMatches.pop();extra.moreCatalogMatches=true;
  }else if(matches.length>1){
   matches.pop();page.nextOffset=matches.length;extra.partial=true;
  }else return result; // Never trade the only literal hit for a name.
 }
 return extra;
}

async function dirs(root:string) {
 return (await readdir(root,{withFileTypes:true})).filter(item=>!item.name.startsWith('.')).sort((a,b)=>a.name.localeCompare(b.name));
}

async function catalog(root:string) {
 const libraries=(await dirs(root)).filter(entry=>entry.isDirectory()).map(entry=>entry.name);
 const items:CatalogItem[]=[];
 const incomplete:string[]=[];
 await Promise.all(libraries.map(async library=>{
  try{
   for(const entry of await dirs(resolve(root,library))){
    if(!entry.isDirectory())continue;
    const path=library+'/'+entry.name;
    if(entry.name==='steps'){
     for(const step of await dirs(resolve(root,path))){
      if(!step.isFile()||!/^step_.*__.+\.nf$/.test(step.name))continue;
      items.push({name:step.name.slice(0,-3).split('__').at(-1)!,path:path+'/'+step.name,kind:'step'});
     }
     continue;
    }
    const files=await dirs(resolve(root,path));
    const has=(name:string)=>files.some(file=>file.name===name&&file.isFile());
    if(has('main.nf'))items.push({name:entry.name,path:path+'/main.nf',kind:'pipeline',
     ...(has('nextflow_schema.json')?{schema:path+'/nextflow_schema.json'}:{})});
   }
  }catch{incomplete.push(library);}
 }));
 const modules=await ripgrepBinary().then(binary=>command(binary,['--files','--null','--no-config','--no-ignore-vcs','--no-ignore-parent',
  '-g','**/modules/**/main.nf','-g','**/subworkflows/**/main.nf'],{cwd:root,timeout:2500})).catch(()=>undefined);
 const modulesComplete=!!modules&&!modules.truncated&&!modules.timedOut&&modules.code<=1;
 if(modulesComplete){
  for(const path of modules.stdout.split('\0').filter(Boolean)){
   const parts=path.split('/'),group=parts.findIndex(part=>part==='modules'||part==='subworkflows');
   if(group<1||parts.some(part=>!/^[\w.-]+$/.test(part)||part.startsWith('.')))continue;
   const names=parts.slice(group+1,-1).filter(part=>!['nf-core','local'].includes(part));
   if(names.length)items.push({name:names.at(-1)!,path,kind:'module',aliases:[names.join(' ')]});
  }
 }
 return {libraries,items:items.sort((a,b)=>a.path.localeCompare(b.path)),incomplete:incomplete.sort(),modulesComplete};
}

function exactMatches(items:CatalogItem[],query:string,automatic=false) {
 if(automatic)query=positiveSubject(query);
 const normalized=key(query), queryWords=words(query).flatMap(word=>word.split(/[_.-]+/)).filter(Boolean);
 const tokens=new Set(words(query).map(key)), phrase=' '+queryWords.join(' ')+' ';
 const namedContext=query.replace(/[’']/g,"'");
 const pipelineRequest=/\b(?:select|choose|recommend|find)\b[^.!?\n]{0,80}\bpipeline\b/i.test(query);
 const matches=items.map(item=>{
  const name=key(item.name);
  const exactPath=query.toLowerCase().includes(item.path.toLowerCase());
  const qualified=item.aliases?.some(alias=>alias.includes(' ')&&phrase.includes(' '+words(alias).join(' ')+' '));
  const explicitName=name===normalized||[...query.matchAll(/`([^`]+)`/g)].some(match=>key(match[1])===name);
  const roleMatch=item.kind==='step'&&queryWords.some(word=>word.length>3&&new RegExp(`[_/]${word}__`,'i').test(item.path));
  const familyMatch=item.kind==='module'&&item.aliases?.some(alias=>{
   const family=words(alias).at(-2);
   if(!family||genericNames.has(family)||!queryWords.includes(family))return false;
   const hints=new Set(queryWords.map(stem).filter(word=>word!==family&&word.length>=3&&!genericNames.has(word)&&name.includes(word)));
   return hints.size>=2;
  });
  const workflowRequested=/\b(?:workflow|preprocessing step)\b/i.test(query);
  const knownWord=name.length>=3&&!genericNames.has(name)&&tokens.has(name);
  const escaped=item.name.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
  const deliberate=knownWord&&(!automatic||pipelineRequest&&item.kind==='pipeline'||roleMatch||new RegExp(
   `(?:\\blibrary's |\\b(?:use|using|choose|inspect|for|the module|the tool) )${escaped}\\b|\\b${escaped} (?:\\w+ ){0,2}(?:workflow|pipeline|component|module|tool|step)\\b`,'i').test(namedContext));
  const named=explicitName||deliberate;
  return {item,score:exactPath?8:qualified?7:named&&roleMatch?6:named&&pipelineRequest&&item.kind==='pipeline'?5:
   named&&workflowRequested&&item.kind==='step'?4:named?3:familyMatch?2:0};
 });
 const best=Math.max(0,...matches.map(match=>match.score));
 return best?matches.filter(match=>match.score===best).map(match=>match.item):[];
}

function staticParams(configuration:string){
 const defaults=new Map<string,{value?:string;line:number}>();
 const {text,unknowns}=groovyLexicalProjection(configuration);
 if(unknowns.length)return defaults;
 const blocks=[...text.matchAll(/^params[ \t]*\{[ \t]*$/gm)];
 if(blocks.length!==1)return defaults;
 const start=text.slice(0,blocks[0].index).split('\n').length;
 let depth=1;
 for(const [offset,line] of text.slice(blocks[0].index!+blocks[0][0].length).split('\n').entries()){
  // Skip quoted braces. Unfamiliar config syntax is left to a source read.
  const structural=line.replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g,'');
  if(/["'/$]/.test(structural)||/"""|'''/.test(line))return new Map();
  const assignment=depth===1&&/^\s*([A-Za-z_]\w*)\s*=\s*(.*?)\s*;?\s*$/.exec(line);
  if(assignment){
   const [,name,expression]=assignment,literal=/^(['"])([^'"$\\]+)\1$/.exec(expression);
   defaults.set(name,{value:defaults.has(name)?undefined:literal?.[2],line:start+offset});
  }
  depth+=(structural.match(/\{/g)?.length??0)-(structural.match(/\}/g)?.length??0);
  if(depth===0)return defaults;
 }
 return new Map<string,{value?:string;line:number}>();
}

const templateLiteral=/^[ \t]*template\s*(?:\([ \t]*)?['"]([\w.-]+\.py)['"][ \t]*\)?[ \t]*$/m;

export class DiscussionGrounding {
 private index:Promise<Awaited<ReturnType<typeof catalog>>>|undefined;
 private readonly retained=new Map<string,DiscussionSource>();
 readonly snippets=new Map<string,SourceSnippet>();
 private readonly pending=new Map<string,Promise<DiscussionSource|undefined>>();
 private readonly lookups=new Map<string,LookupEvidence>();
 private readonly seenSelectors=new Map<string,string>();
 private locator:Promise<SourceLocator|undefined>|undefined;
 private primaryPath:string|undefined;
 private guard?:GuardExcerpt;
 private uniqueOwner=false;
 private automatic:Promise<{matches:CatalogItem[];bound?:CatalogItem;locator?:SourceLocator}>|undefined;

 constructor(private readonly cwd:string,private readonly root:string,private readonly requests:readonly string[]){}

 private entries(){return this.index??=catalog(this.root).catch(()=>({libraries:[],items:[],incomplete:['catalog unavailable'],modulesComplete:false}));}

 private sourceLocator(){
  return this.locator??=this.entries().then(index=>locatePublicSource(this.cwd,this.root,this.requests.at(-1)??'',index.libraries,fileReadLimit));
 }

 private async resolveLocatorAlias(args:SourceQuery):Promise<SourceQuery>{
  if(!args.path||args.reference===false)return args;
  const locator=await this.sourceLocator();
  const alias=args.path.replace(/^references\//,'');
  if(locator?.status!=='VERIFIED'||alias!==locator.alias||locator.path===alias)return args;
  if(args.library&&args.library!==locator.path.split('/')[0])return args;
  if(args.reference===undefined&&!args.path.startsWith('references/')){
   const available=await safePath(this.cwd,args.path).then(path=>lstat(path)).then(()=>true,error=>error.code!=='ENOENT');
   if(available)throw new Error('Both project and reference sources match this selector. Set reference explicitly.');
  }
  if(!await this.factsCurrent(locator.path,locator.sha256))throw new Error('The approved declaration changed. Verify its revision before using this alias.');
  return {...args,reference:true,path:locator.path};
 }

 private async localTemplate(path:string,source:string){
  const name=templateLiteral.exec(source)?.[1];
  if(!name)return;
  const helper=posix.join(posix.dirname(path),'templates',name);
  const text=await readText(this.root,helper,fileReadLimit).catch(()=>undefined);
  if(text)return {path:helper,text};
 }

 private async resolveEquivalentModules(items:CatalogItem[]){
  if(items.length<2||items.length>6||items.some(item=>item.kind!=='module'||item.path.split('/').slice(1).join('/')!==items[0].path.split('/').slice(1).join('/')))return;
  const copies=await Promise.all(items.map(async item=>{
   const source=await readText(this.root,item.path,fileReadLimit).catch(()=>undefined);
   return source?{item,source,template:await this.localTemplate(item.path,source)}:undefined;
  }));
  if(!copies.every(copy=>copy&&copy.source===copies[0]?.source))return;
  const templates=copies.filter(copy=>copy&&copy.template);
  if(!templates.every(copy=>copy&&copy.template?.text===(templates[0]&&templates[0].template?.text)))return;
  return (templates[0]||copies[0]||undefined)?.item;
 }

 private async schema(path:string):Promise<DiscussionSource|undefined>{
  const source=await readText(this.root,path,fileReadLimit);
  const parsed=JSON.parse(source);
  const groups=[parsed,...Object.values(parsed.definitions??{}),...Object.values(parsed.$defs??{})] as Array<{
   required?:string[];properties?:Record<string,{type?:string;mimetype?:string;format?:string;description?:string}>;
  }>;
  const fields:SchemaField[]=[];
  const configPath=posix.join(posix.dirname(path),'nextflow.config');
  const configuration=await readText(this.root,configPath,fileReadLimit).catch(()=>undefined);
  const names=new Set<string>();
  const defaults=configuration?staticParams(configuration):undefined;
  for(const group of groups){
   if(!Array.isArray(group?.required))continue;
   for(const name of group.required){
    const value=group.properties?.[name];
    if(!value||!/^[A-Za-z_][\w-]*$/.test(name)||names.has(name))continue;
    names.add(name);
    // Report simple static literals only. An effective configuration can override them.
    const literal=defaults?.get(name);
    fields.push({name,type:value.type,format:value.format,mimetype:value.mimetype,description:value.description?.slice(0,125),
     ...(literal?.value!==undefined?{staticDefault:{value:literal.value,line:literal.line,path:configPath,sha256:digest(configuration!)}}:{})});
   }
  }
  if(!fields.length)return;
  return {kind:'schema',path,sha256:digest(source),required:fields.slice(0,5),omitted:Math.max(0,fields.length-5),
   scope:'Required settings as declared in schema groups. Defaults can satisfy them. Branch-dependent settings require their own source.'};
 }

 private async interface(path:string):Promise<DiscussionSource|undefined>{
  const source=await readText(this.root,path,fileReadLimit), sha256=digest(source);
  const tree=await inspectNextflowText(this.cwd,source,path,true);
  if(!['ANALYSED','PARTIAL'].includes(tree.status)||tree.sourceSha256!==sha256||!Array.isArray(tree.definitions))return;
  const declarations=(tree.definitions as InterfaceDeclaration[]).filter(owner=>!owner.hasError&&['workflow_definition','process_definition'].includes(owner.type))
   .sort((a,b)=>Number(b.type==='workflow_definition')-Number(a.type==='workflow_definition'));
  if(!declarations.length)return;
  this.snippets.set(path,executionExcerpts(source,tree));
  if(path===this.primaryPath&&this.uniqueOwner)this.guard=await importedGuard(this.cwd,this.root,path,tree).catch(()=>undefined);
  const bytes=Buffer.from(source);
  for(const owner of declarations.slice(0,3)){
   const script=owner.sections.find(section=>section.type==='script_section'&&!section.hasError);
   const text=script&&bytes.subarray(script.startByte,script.endByte).toString('utf8');
   if(!text||!templateLiteral.test(text.trimEnd().split('\n').at(-1)??''))continue;
   const helper=await this.localTemplate(path,text);
   if(!helper)continue;
   const lines=helper.text.split(/\r?\n/), branch=lines.findIndex(line=>/^if\s+.+:\s*$/.test(line));
   if(branch<0)continue;
   this.remember({kind:'template',path:helper.path,referencedBy:path,sha256:digest(helper.text),startLine:branch+1,
    excerpt:lines.slice(branch,branch+10).join('\n').slice(0,640),omitted:Math.max(0,lines.length-branch-10),
    scope:'Excerpt of the module-local Python template referenced by its script. Read the rest before making broader claims.'});
  }
  return {kind:'declarations',path,sha256,parse:tree.status,
   omittedNamedWorkflows:declarations.slice(3).filter(owner=>owner.type==='workflow_definition'&&owner.name).length,
   owners:declarations.slice(0,3).map(owner=>({
   symbol:owner.name,kind:owner.type,startLine:owner.startLine,sections:owner.sections.filter(section=>!section.hasError&&/^(take|emit|input|output|when)_section$/.test(section.type)).map(section=>{
    const text=section.text??bytes.subarray(section.startByte,section.endByte).toString('utf8');
    const ports=section.entries?.map(entry=>section.type==='emit_section'?entry.name:section.type==='output_section'?entry.port:undefined);
    return {kind:section.type,startLine:section.startLine,...(text&&text.length<=240?{text:text.trim()}:{excerptOmitted:true}),
     ...(ports?.length&&ports.length<=32&&ports.every((port):port is string=>!!port&&/^[A-Za-z_]\w*$/.test(port))?{ports}:{})};
   }),
  })),omitted:Math.max(0,declarations.length-3),scope:'Local declarations. A task tag adds no fields to output records. A process output does not establish a workflow export or observed delivery.'};
 }

 private async retain(path:string){
  if(this.retained.has(path)){
   const entry=this.retained.get(path)!;this.retained.delete(path);this.retained.set(path,entry);return entry;
  }
  let reading=this.pending.get(path);
  if(!reading){
   reading=(path.endsWith('.nf')?this.interface(path):this.schema(path)).catch(()=>undefined);
   this.pending.set(path,reading);
  }
  const packet=await reading;this.pending.delete(path);
  if(packet)this.remember(packet);
  return packet;
 }

 private remember(packet:DiscussionSource){
  this.retained.set(packet.path,packet);
  if(this.retained.size>5){
   const oldest=[...this.retained.keys()].find(path=>path!==this.primaryPath)!;
   this.retained.delete(oldest);this.snippets.delete(oldest);
  }
 }

 async inspect(raw:SourceQuery){
  raw=await this.resolveLocatorAlias(raw);
  const args=await discussionSelector(this.cwd,this.root,raw);
  const symbol=args.query?.trim();
  const scope=args.path??args.library??'.';
  const selector=JSON.stringify([scope,args.query,args.maxChars]);
  const exactSymbol=!!symbol&&symbol===args.query&&/^[A-Za-z_]\w{2,63}$/.test(symbol)&&!args.offset&&
   scope!=='.'&&scope.split('/').every(part=>/^[\w-][\w.-]*$/.test(part))&&
   (!args.library||scope.split('/')[0]===args.library);
  const covers=(record:LookupEvidence)=>record.symbol===symbol&&(record.scope===scope||record.facts.some(fact=>fact.path===scope));
  const covering=exactSymbol&&args.reference&&[...this.lookups.values()].reverse().find(covers);
  if(covering&&this.seenSelectors.get(selector)===covering.id&&await this.lookupCurrent(covering)){
   const retained={sourceRoot:'references',lookupEvidence:{...covering,scope,facts:covering.facts.filter(fact=>scope===covering.scope||fact.path===scope)},
    reusedDiscussionLookup:covering.id,
    scope:'This selector was already answered. These are the retained lines for the same question. Use a file read, a different selector, or the original receipt for other facts.'};
   if(JSON.stringify(retained).length<=(args.maxChars??4200))return retained;
  }
  const result=await inspectSources(this.cwd,args,this.root,'discussion');
  if(result.relativeNames)return result;
  if(args.reference&&args.query?.trim()&&!args.path&&!args.library&&!args.offset){
   const index=await this.entries(),matches=exactMatches(index.items,args.query);
   if(matches.length){
    const combined=withCatalog(result,matches,!!index.incomplete.length||!index.modulesComplete,args.maxChars??4200,args.query);
    if(combined.matches?.length||'catalogMatches' in combined)return combined;
   }
  }
  // Two different searches can both return []. Preserve their distinct
  // identities when Pi's history projection compares content digests.
  if(args.query&&result.matches?.length===0){
   const q=args.query;
   const searched={scope:scope.slice(0,160),query:q.length<=120?q:undefined,
    selectorSha256:digest(JSON.stringify([result.sourceRoot,scope,q,args.offset??0]))};
   return {...result,searched,lookupScope:'No matches on this page. A text-search miss cannot establish catalog absence.'};
  }
  if(!args.reference)return result;
  if(exactSymbol&&args.path&&!result.partial&&result.matches?.length){
   const assignment=new RegExp(`^\\s*(?:params\\.)?${symbol}\\s*=(?!=)`);
   const branch=new RegExp(`^\\s*if\\s*\\([^)]*\\b${symbol}\\b`);
   const configurations=result.matches.filter(match=>/\.config$/.test(match.path)&&assignment.test(match.text));
   const config=configurations.length===1?configurations[0]:undefined;
   const project=config&&posix.dirname(config.path)+'/';
   const hits=project?result.matches.filter(match=>match.path.startsWith(project)&&(match===config||
    /\.nf$/.test(match.path)&&/\bif\s*\(|\([^)]*params\./.test(match.text)||
    /\/nextflow_schema\.json$/.test(match.path)&&match.text.trim().startsWith(`"${symbol}":`))):[];
   const facts:LookupFact[]=[];
   for(const hit of hits.slice(0,5)){
    const source=await readText(this.root,hit.path,fileReadLimit).catch(()=>undefined);
    if(source&&source.split(/\r?\n/)[hit.line-1]?.includes(hit.text.trim()))facts.push({path:hit.path,line:hit.line,text:hit.text.trim().slice(0,190),sha256:digest(source)});
   }
   if(facts.some(fact=>fact.path===config?.path)&&facts.some(fact=>/\.nf$/.test(fact.path)&&branch.test(fact.text))){
    const id='lookup-'+digest(JSON.stringify([scope,symbol,facts])).slice(0,20);
    this.lookups.set(id,{id,symbol: symbol!,scope,facts});
    if(this.lookups.size>2)this.lookups.delete(this.lookups.keys().next().value!);
   }
   const current=[...this.lookups.values()].reverse().find(covers);
   if(current&&await this.lookupCurrent(current)){
    this.seenSelectors.set(selector,current.id);
    if(this.seenSelectors.size>24)this.seenSelectors.delete(this.seenSelectors.keys().next().value!);
   }
  }
  const packet=result.path&&(/\.nf$|\/nextflow_schema\.json$/.test(result.path))?await this.retain(result.path):undefined;
  return {...result,...(packet?{retainedInterface:{path:packet.path,sha256:packet.sha256}}:{}),
   lookupScope:args.query?`Content search in ${args.path??args.library??'approved reference roots'}. A text-search miss cannot establish catalog absence.`:
    'Directory or file inspection at the displayed path. The result does not cover sibling libraries.'};
 }

 // Keep companion documentation scoped to the particular public module.
 // Multiple packages may ship identical code with different documentation.
 async documentation(frame:DiscussionFrame){
  const target=frame.boundComponent;
  if(target?.kind!=='module'||!target.path.endsWith('/main.nf'))return;
  const source=frame.sourceFacts.find(item=>item.path===target.path);
  if(!source)return;
  try{
   const doc=await moduleDocumentation(this.root,source,this.requests.at(-1)??'');
   if(!doc||this.uniqueOwner)return doc;
   const {libraries}=await this.entries();
   const suffix=target.path.slice(target.path.indexOf('/'));
   for(const library of libraries){
    const path=library+suffix;
    if(path===target.path||!await this.factsCurrent(path,source.sha256))continue;
    const other=await readText(this.root,posix.join(posix.dirname(path),'meta.yml'),fileReadLimit)
     .catch(e=>{if(e.code!=='ENOENT')throw e;});
    if(other!==undefined&&digest(other)!==doc.sha256)return;
   }
   return doc;
  }catch{return;}
 }

 async frame(){
  const index=await this.entries();
  const {matches,bound,locator}=await (this.automatic??=(async()=>{
   const current=this.requests.at(-1)??'';
   const latest=exactMatches(index.items,current,true);
   const locator=await this.sourceLocator();
   if(locator?.status==='UNVERIFIED')return {matches:latest.slice(0,5),locator};
   if(locator){
    const path=locator.path;
    const pinned:CatalogItem=index.items.find(item=>item.path===path)??{
     name:posix.basename(path,'.nf'),kind:'module',path,
    };
    // Outrank a generic word shared by several unrelated tools or a mention
    // of the parent pipeline. An explicit new subject still takes priority.
    const positive=positiveSubject(current);
    const suffix=(file:string)=>file.slice(file.indexOf('/')+1);
    const related=(item:CatalogItem)=>suffix(item.path)===suffix(path)||
     item.kind==='pipeline'&&suffix(path).startsWith(posix.dirname(suffix(item.path))+'/')&&!/\b(?:whole|entire|full) pipeline\b/i.test(positive)||
     item.kind==='module'&&path.split('/').slice(1,-1).some(part=>key(part)===key(item.name));
    const newPath=latest.some(item=>item.path!==path&&positive.includes(item.path));
    const newTopic=latest.length>0&&!latest.some(related)&&new Set(latest.map(item=>suffix(item.path))).size===1;
    const mentions=(text:string)=>words(text).some(word=>key(word)===key(pinned.name));
    const excluded=mentions(current)&&!mentions(positive);
    if(!newPath&&!newTopic&&!excluded){
     this.primaryPath=path;this.uniqueOwner=locator.copies===1;
     const packet=await this.retain(path);
     if(packet&&packet.sha256!==locator.sha256)return {matches:[],locator:{status:'UNVERIFIED' as const,reason:'The source changed during inspection.'}};
     return {matches:[],bound:pinned,locator};
    }
   }
   let catalogMatch=latest;
   for(let i=this.requests.length-2;!catalogMatch.length&&i>=0;i--)catalogMatch=exactMatches(index.items,this.requests[i],true);
   const schemas=catalogMatch.filter(item=>item.schema);
   const exact=schemas.length===1&&catalogMatch.every(item=>item.name===schemas[0].name)?schemas[0]:
    catalogMatch.length===1?catalogMatch[0]:await this.resolveEquivalentModules(catalogMatch);
   this.primaryPath=exact?.schema??exact?.path;this.uniqueOwner=catalogMatch.length===1;
   if(this.primaryPath)await this.retain(this.primaryPath);
   return {matches:catalogMatch.slice(0,5),bound:exact};
  })());
  const fields=scientistState(this.requests);
  const verified=locator?.status==='VERIFIED'?locator:undefined;
  const stale=verified&&!await this.factsCurrent(verified.path,verified.sha256);
  const subject=stale?undefined:bound;
  const target=subject?.schema??subject?.path;
  const frame={guardEvidence:undefined as GuardExcerpt|undefined,scope:'Read-only source facts and literal scientist disclosures. Unlisted facts and interfaces can remain unknown.',
   scientistState:fields,scientistScope:discussionScope(this.requests),catalogCandidates:matches.slice(),boundComponent:subject,libraries:index.libraries.slice(0,16),
   ...(locator?{sourceBinding:stale?'The pinned declaration changed. Confirm its revision.':locator.status==='VERIFIED'?locator.scope:locator.reason}:{}),
   ...(target?{sourceSelector:{reference:true,path:target}}:{}),
   additionalLibraries:Math.max(0,index.libraries.length-16),incompleteLibraries:index.incomplete.slice(0,8),
   moduleLookup:index.modulesComplete?'INDEXED_PATHS':'INCOMPLETE',sourceFacts:[] as DiscussionSource[],lookupFacts:[] as LookupEvidence[]};
  while(JSON.stringify(frame).length>3600&&frame.catalogCandidates.length)frame.catalogCandidates.pop();
  const primary=target&&this.retained.get(target);
  if(primary&&!stale&&await this.factsCurrent(primary.path,primary.sha256)){
   frame.sourceFacts.push(primary);
   while(JSON.stringify(frame).length>3600&&frame.catalogCandidates.length)frame.catalogCandidates.pop();
   if(JSON.stringify(frame).length>3600)frame.sourceFacts.pop();
  }
  // Keep proven relationships visible independently of Pi's tool-result projection.
  for(const lookup of [...this.lookups.values()].reverse()){
   if(!await this.lookupCurrent(lookup))continue;
   frame.lookupFacts.push(lookup);
   if(JSON.stringify(frame).length>3600)frame.lookupFacts.pop();
  }
  const guard=this.guard;
  if(guard&&primary&&frame.sourceFacts.includes(primary)&&await this.factsCurrent(primary.path,primary.sha256)
   &&await this.factsCurrent(guard.path,guard.sha256)&&JSON.stringify({...frame,guardEvidence:guard}).length<=3600){
   frame.guardEvidence=guard;
  }
  for(const packet of [...this.retained.values()].reverse()){
   if(packet===primary||stale&&verified&&(packet.path===verified.path||packet.kind==='template'&&packet.referencedBy===verified.path))continue;
   if(!await this.factsCurrent(packet.path,packet.sha256))continue;
   if(packet.kind==='template'&&!frame.sourceFacts.some(item=>item.path===packet.referencedBy))continue;
   frame.sourceFacts.push(packet);
   if(JSON.stringify(frame).length>3600)frame.sourceFacts.pop();
  }
  return frame;
 }

 private async lookupCurrent(lookup:LookupEvidence){
  const files=new Map(lookup.facts.map(fact=>[fact.path,fact.sha256]));
  return (await Promise.all([...files].map(([path,sha])=>this.factsCurrent(path,sha)))).every(Boolean);
 }

 async factsCurrent(path:string,sha256:string){
  return await readText(this.root,path,fileReadLimit).then(text=>digest(text)===sha256).catch(()=>false);
 }
}

export type DiscussionFrame = Awaited<ReturnType<DiscussionGrounding['frame']>>;
