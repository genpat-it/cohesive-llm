import {createHash} from 'node:crypto';
import {resolve} from 'node:path';
import {ROOT} from './config.ts';
import {groovyLexicalProjection} from './execution-analysis.ts';
import {readNextflowDoc,readNextflowOperatorSections} from './documentation.ts';
import {nextflowOperatorSummary,repairRules} from './nextflow-semantics.ts';
import type {RepairFact} from './repair-probes.ts';
import type {SyntaxParser} from '../../shared/types.ts';

type OperatorMention={name:string;basis:'request'|'optional'|'project'|'history';rank:number;index:number};

/** Treat a name in a code expression or an operator directive as a stronger
 * signal than a word in prose. Output labels and negated uses are not directives. */
function operatorMentions(text:string,known:readonly string[]){
 const catalog=new Map(known.map(name=>[name.toLowerCase(),name]));
 const hits:OperatorMention[]=[],excluded=new Set<string>();
 for(const match of text.matchAll(/\b[A-Za-z][A-Za-z0-9_]*\b/g)){
  const name=catalog.get(match[0].toLowerCase()),index=match.index!;
  if(!name)continue;
  const before=text.slice(Math.max(0,index-90),index),after=text.slice(index+match[0].length,index+match[0].length+50);
  if(before.endsWith('/')||after.startsWith('/')||after.startsWith('.nf'))continue;
  const code=/^\s*[({]/.test(after);
  if(/\b(?:do not|don't|never|avoid|instead of|without|remove|replace|drop)\s+(?:(?:use|call|apply|using|the)\s+){0,3}`?$/i.test(before)){
   excluded.add(name);
   continue;
  }
  if(!code&&/\b(?:label|named|called|emit|output|parameter|param|key|field|column|file)\s+(?:the\s+)?`?$/i.test(before)&&!/^\s*`?\s+(?:channel\s+)?operator\b/i.test(after))continue;
  const directive=/\b(?:operator|use|using|uses|with|via|then|and|call|invoke|apply|apply one|existing|preserve|by|followed by)\s+(?:(?:the|one|a|an|two|existing|single|built-in|channel|tuple-aware|[\w]+-argument)\s+){0,4}`?$/i.test(before)||
   /^\s*`?\s+(?:channel\s+)?(?:operator|closure)\b/i.test(after);
  const inline=before.endsWith('`')&&after.startsWith('`');
  const camel=/[a-z][A-Z]/.test(name);
  const recent=hits.at(-1),separator=recent&&text.slice(recent.index+recent.name.length,index);
  const inOperatorList=recent?.basis==='request'&&!!separator&&/^\s*`?\s*,\s*(?:then\s+|and\s+)?`?$/.test(separator);
  const sentenceCommand=/(?:^|[.!?;:]|,\s*then)\s*$/i.test(before)&&/^[A-Z]/.test(match[0])&&
   /^\s+(?:the|each|both|all|only|their|them|this|that|its|actual|source|original|length\d|\d)\b/i.test(after)&&
   !['first','last','view','dump','set','take'].includes(name);
  const operatorOption=/^(?:['’]s|\s+(?:batch size|stride|sort option))\b/i.test(after);
  if(code||directive||inline||camel||inOperatorList||operatorOption)hits.push({name,basis:'request',rank:code||directive?3:2,index});
  else if(sentenceCommand)hits.push({name,basis:'optional',rank:1,index});
 }
 for(const hit of hits)if(hit.basis==='request')excluded.delete(hit.name);
 // These are optional starting points for behavior expressed without an
 // operator name. They never add an operator requirement to the request.
 const cues:Array<[string,RegExp]>=[
  ['splitCsv',/\b(?:parse|read|load)\b[\s\S]{0,100}\b(?:CSV|TSV|tab-separated|comma-separated|samplesheet)\b/i],
  ['splitFasta',/\bFASTA\b[\s\S]{0,160}\b(?:seqString|sequence records?|each sequence|each entry|parse|headers)\b|\bparse\b[\s\S]{0,100}\bFASTA\b/i],
  ['splitFastq',/\b(?:parse|partition|split)\b[\s\S]{0,110}\b(?:FASTQ|R1\/R2 file pair)\b[\s\S]{0,105}\b(?:chunks?|read records?|readHeader|readString)\b/i],
  ['reduce',/\b(?:fold\b.{0,80}(?:accumulator|counts?|starting|sums?|addition)|running (?:total|tally)|accumulator|reduction)\b/i],
  ['collate',/\boverlapping\s+(?:review\s+)?windows\b/i],
  ['buffer',/\bnon[- ]overlapping\s+(?:[\w-]+\s+){0,3}batches\b/i],
  ['until',/\bprefix\b.{0,35}\bbefore\b.{0,35}\b(?:cutoff|boundary|stop[_ -]?dataset)\b/i],
  ['first',/\b(?:earliest|first)\s+(?:complete\s+|matching\s+|available\s+)?(?:delivery|result|item|record)\b/i],
  ['last',/\b(?:final|last)\s+(?:delivery\s+|matching\s+)?(?:result|item|record|delivery)\b.{0,35}\b(?:arrived|received|stream)\b|\bselect(?:ing)?\s+the\s+last\s+item\b/i],
  ['unique',/\b(?:deduplicate|removing repeated identical|suppress repeated)\b/i],
  ['merge',/\b(?:lockstep|position by position|pair corresponding positions)\b/i],
  ['combine',/\bbroadcast(?:ing)?\b[\s\S]{0,95}\b(?:singleton|value channel|all records|all receipts)\b/i],
  ['concat',/\b(?:emit|export)\b.{0,45}\b(?:every|all)\b.{0,55}\bbefore\b.{0,30}\b(?:emitting|exporting)\b/i],
  ['mix',/\b(?:interleave|one live output stream|as it becomes available|arrival order does not matter)\b/i],
  ['branch',/\b(?:mutually exclusive (?:routes|branches)|partition\b.{0,40}\bchannel\b.{0,40}\broutes?)\b/i],
  ['multiMap',/\b(?:simultaneous|multiple)\s+labelled\s+(?:views|outputs)\b/i],
  ['join',/\bmatch\b.{0,50}\bby\s+(?:their\s+)?(?:dataset|sample|matching)\s+(?:ID|key|identity)\b/i],
  ['groupTuple',/\b(?:group|regroup)\b.{0,55}\b(?:records?|rows?|files?|manifest)\b.{0,40}\bby\b|\bregroup\s+by\b/i],
  ['collect',/\b(?:exactly one list|one collected (?:list|batch)|collected .*sort option)\b|\bflat:\s*false\b/i],
  ['flatMap',/\b(?:one|a separate)\s+(?:\[[^\]\n]+\]\s+)?(?:record|receipt)\s+(?:per|for every)\s+(?:actual\s+|individual\s+)?(?:file|member)\b/i],
  ['flatten',/\b(?:individual|separate)\s+(?:actual\s+)?(?:HTML report|output|file)?\s*Paths\b.{0,35}\bnot\s+(?:per-sample tuples|nested lists)\b/i],
  ['filter',/\b(?:filter\s+source\s+records|select only (?:records|filenames)|discard incomplete deliveries)\b/i],
 ];
 for(const [name,pattern] of cues){
  const match=pattern.exec(text);
  if(match&&!excluded.has(name)&&!hits.some(hit=>hit.name===name)&&catalog.has(name.toLowerCase()))hits.push({name,basis:'optional',rank:1,index:match.index});
 }
 hits.sort((a,b)=>b.rank-a.rank||a.index-b.index);
 return {mentions:hits.filter((hit,index)=>!excluded.has(hit.name)&&hits.findIndex(other=>other.name===hit.name)===index),excluded};
}

export const requestedOperators=(text:string,known:readonly string[])=>operatorMentions(text,known).mentions;

function sectionSummary(text:string){
 const heading=text.split('\n')[0];
 const paragraph=text.slice(heading.length).split(/\n\s*\n/).map(line=>line.trim()).find(line=>/^(?:The |Emit|Return|Create|Transform|Apply|Calculate|Select|Use|Given|Operator)/i.test(line));
 return (paragraph??'The linked operator reference defines the arguments, output behavior and available examples.').replace(/\s+/g,' ').slice(0,320);
}

export async function prepareOperators(options:{version:string;parser:SyntaxParser;request:string;priorRequests?:readonly string[];projectSource?:string;docsRoot?:string}){
 const {version,parser,request,projectSource,docsRoot=resolve(ROOT,'.tools/nextflow-docs')}=options;
 const sections=await readNextflowOperatorSections(version,docsRoot),names=sections.map(section=>section.name);
 const {mentions,excluded}=operatorMentions(request,names);
 const sourceCalls=new Set([...groovyLexicalProjection(projectSource??'').text.matchAll(/\.([A-Za-z]\w*)\s*[({]/g)].map(match=>match[1]));
 for(const name of names)if(sourceCalls.has(name)&&!excluded.has(name)&&!mentions.some(mention=>mention.name===name))mentions.push({name,basis:'project',rank:0,index:0});
 for(const prior of [...(options.priorRequests??[])].reverse())for(const mention of requestedOperators(prior,names)){
  if(mention.basis==='request'&&!excluded.has(mention.name)&&!mentions.some(current=>current.name===mention.name))mentions.push({...mention,basis:'history',rank:0});
 }
 // Protect directly requested operators first. Possible patterns and existing
 // project operators add context after the requested ones have been projected.
 const facts:RepairFact[]=[];
 for(const mention of mentions){
  const section=sections.find(section=>section.name===mention.name)!;
  const doc=await readNextflowDoc(version,section.path,section.startLine,docsRoot,section.endLine,parser);
  if(doc.status!=='PASS'||!doc.sha256||!doc.text)continue;
  const rule=repairRules.find(rule=>rule.subject===mention.name);
  const statement=rule?.statement??nextflowOperatorSummary(mention.name)??sectionSummary(doc.text);
  const scope=mention.basis==='optional'?'Optional pattern for the requested behavior. ':mention.basis==='project'?'Operator present in the visible project source. ':mention.basis==='history'?'Operator named in an earlier public request. ':'';
  const example=rule?.code??doc.examples?.find(example=>example.path.endsWith('.nf')&&!example.partial&&example.text.length<=800)?.text;
  const ref={path:section.path,root:resolve(docsRoot,version,'corpus'),sha256:doc.sha256,startLine:section.startLine,endLine:doc.endLine??section.endLine,version,reference:true};
  const id='fact-'+createHash('sha256').update(JSON.stringify([version,section.name,doc.sha256,section.startLine,statement])).digest('hex').slice(0,20);
  facts.push({id,subject:section.name,statement:scope+statement,authority:'pinned_documentation',questions:rule?.questions??[],sourceRefs:[ref],
   evidenceIds:['doc:'+doc.sha256+':'+section.startLine],...(example&&mention.basis==='request'?{example:{code:example,sourceRef:ref,...(rule?.files?{files:rule.files}:{})}}:{})});
 }
 return {catalog:names,mentioned:mentions.map(mention=>({name:mention.name,basis:mention.basis})),facts};
}
