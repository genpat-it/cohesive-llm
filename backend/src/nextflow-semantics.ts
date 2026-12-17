import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {ROOT} from './config.ts';
import {readNextflowDoc,readNextflowSymbol} from './documentation.ts';

// Summaries are curated interpretations, linked to hash-verified versioned
// documentation. They are not a type checker or proof of an arbitrary workflow.
const summaries:Record<string,string>={
 of:'Each argument becomes one channel emission. Passing one list as one argument emits that whole list once. Spreading arguments differs from passing a batch.',
 fromList:'Emit each top-level list item separately; an item that is itself a tuple/list remains one item. This is suitable for a parameter list of sample records.',
 value:'Create a value channel containing one value. Do not wrap an existing channel merely to match a workflow take name.',
 map:'Transform individual emitted values. A returned list/tuple is a single emitted record. A null result is not emitted. Channel operators return channels, not synchronous lists.',
 filter:'Keep emitted values for which the predicate is true. Empty output can be valid; inspect concrete predicate values and their runtime types before diagnosing missing samples.',
 flatMap:'Map each input and emit the members of the returned collection. For a per-file projection, return complete tuples. Assign per-delivery indices inside the closure. For a requested filename order, sort a copy and retain the original Path objects.',
 flatten:'Flatten nested collections. It can erase deliberate sample/file nesting; apply only when that is the requested relationship.',
 branch:'Route an item to the first matching labelled condition. A colon inside the closure declares a route label, while closure parameters use an arrow. Inspect every extracted label, including an accidental leading label, before associating positionally destructured outputs with intended names. Prefer named outputs when identity matters. A catch-all label can retain otherwise rejected items. Labels alone do not imply biological quality.',
 multiMap:'Create multiple labelled outputs from each input. Preserve sample keys in independent branches if those outputs will later be associated.',
 join:'Join by matching keys; the default key is position 0. Use the requested by index. Check duplicate and unmatched-key behavior with failOnDuplicate/failOnMismatch where required. Verify the actual emitted layout instead of assuming input positions survive unchanged.',
 combine:'Combines emissions, optionally matching keys with by. Its grouping/flattening differs from cross and join. Preserve key identity and inspect the actual tuple after combining.',
 cross:'Pair matching-key items while retaining the two input records as nested values. It is not the same flattening or multiplicity contract as join/combine.',
 merge:'Pairs queues by arrival and does not match sample keys. A value channel reuses its scalar for each queue item.',
 mix:'Interleave emissions; arrival order is not guaranteed. Preserve record identity instead of assuming one input finishes first.',
 concat:'Emit each source channel in sequence. This differs from asynchronous interleaving and does not itself match samples.',
 groupTuple:'Group by key (position 0 by default), collecting other tuple positions into lists. Already grouped file lists become nested lists. Keep jointly aligned metadata/file columns together.',
 collect:'Collect emissions into a channel containing a collection. Use flat: false to retain each complete record. To sort the emitted table, use the collect sort option or sort a concrete list inside map. Default flattening and empty-channel behavior differ from toList.',
 toList:'Collect emissions into a channel containing a list, including an empty list for an empty stream. The result is still a channel.',
 toSortedList:'Collect/sort emissions into a channel containing a list. Sorting must preserve whole sample records and any aligned columns.',
 collectFile:'Collect values into output files. Grouping keys, sort options and filenames affect the resulting artifacts; verify actual contents.',
 buffer:'Emit collections grouped by the requested size/criteria. Remainder handling affects coverage; inspect actual boundary and final groups.',
 collate:'Emit fixed-size groups, optionally overlapping. Remainder and step affect duplicate/missing members.',
 transpose:'Transpose tuple fields containing collections. Unequal-length handling and optional remainder affect emitted row count and associations.',
 splitCsv:'Parse emitted files/text into rows. Header options change row representation; filter and project actual rows without treating the channel as a list.',
 splitFasta:'Parse the actual emitted FASTA file/text. Requested record fields such as id and seqString are available with record options. Preserve producer lineage when the request requires parsing a module output.',
 splitFastq:'splitFastq(record: true, limit: n) emits complete four-field records and caps each source item separately. A tuple carrying one Path can retain its other fields with each emitted record. Do not iterate over a scalar Path as a file list.',
 unique:'Remove duplicates according to the chosen comparison/key. Confirm that deduplication is requested before dropping repeated samples.',
 until:'Emit values until the predicate becomes true; the triggering item and subsequent items are excluded. Source ordering is an assumption, not an automatic guarantee.',
 first:'Apply first { row -> predicate } to the source channel. It emits the original first matching row without projecting fields or sorting. Its order depends on the source arrivals.',
 last:'Emit the last item after the source completes. Confirm source ordering and nonempty assumptions.',
 reduce:'Aggregate emitted values into an accumulator and emit the result as a channel value. Preserve requested sample/group relationships and inspect empty-input behavior.',
};
/** The same catalog drives graph facts and builtin recognition during repair. */
export const isNextflowBuiltin=(symbol:string)=>Object.hasOwn(summaries,symbol);
export const nextflowOperatorSummary=(name:string)=>Object.hasOwn(summaries,name)?summaries[name]:undefined;
export interface SemanticRule {operator:string;summary:string;examples?:Array<{path:string;source:string;sha256:string;text:string;partial:boolean}>;documentation:{version:string;revision?:string;path:string;source:string;sha256:string;startLine:number}}
const cache=new Map<string,Promise<SemanticRule[]>>();
export function nextflowSemantics(version:string){
 if(!cache.has(version))cache.set(version,(async()=>{
  const rules:SemanticRule[]=[];
  const paths=version==='26.10.5'?['reference/operator.mdx','reference/stdlib-namespaces/channel.mdx']:['reference/operator.md','reference/channel.md'];
  for(const path of paths){
   const verified=await readNextflowDoc(version,path);if(verified.status!=='PASS')continue;
   const raw=await readFile(resolve(ROOT,'.tools/nextflow-docs',version,'corpus',path),'utf8');
   for(const [index,line] of raw.split('\n').entries()){
    const name=/^#{2,6}\s+`?([A-Za-z]\w*)(?:\s*$|\()/.exec(line)?.[1];
    if(name&&summaries[name]){
     const section=await readNextflowDoc(version,path,index+1);
     const examples=section.examples?.filter(example=>example.path.endsWith('.nf')).sort((a,b)=>Number(b.path.includes('mapper'))-Number(a.path.includes('mapper'))).slice(0,2).map(example=>({...example,text:example.text.slice(0,900),partial:example.partial||example.text.length>900}));
     rules.push({operator:name,summary:summaries[name],...(examples?.length?{examples}:{}),documentation:{version,revision:verified.revision,path,source:verified.source!,sha256:verified.sha256!,startLine:index+1}});
    }
   }
  }
  const processPath=version==='26.10.5'?'process.mdx':'process.md',process=await readNextflowDoc(version,processPath);
  if(process.status==='PASS')rules.push({operator:'process_path',summary:'A process path output matching a glob can emit a collection of Paths when multiple files match. Inspect its native emission and arity; do not assume one tuple per file or add groupTuple merely to collect already paired files. Keep broader QC and paired-read ports distinct.',documentation:{version,revision:process.revision,path:processPath,source:process.source!,sha256:process.sha256!,startLine:1}});
  return [...new Map(rules.map(rule=>[rule.operator,rule])).values()];
 })());
 return cache.get(version)!;
}

import {createHash} from 'node:crypto';
import type {RepairFact} from './repair-probes.ts';
export interface RepairRule {subject:string;statement:string;questions:string[];page:string;heading:string;code:string;files?:Record<string,string>}
/** Public, version-grounded language facts. These are not candidate-specific proofs. */
export const repairRules:RepairRule[]=[
 {subject:'closure_parameters',page:'script',heading:'Closures',statement:'A closure declares its argument names before ->, for example { sample, reads -> ... }. Process input qualifiers such as val(sample) and path(reads) belong to process input declarations, not closure parameter lists. Ordinary Groovy typed parameters can be valid; inspect the exact failing arrow and its surrounding expression.',questions:['closure.parameters','How are closure parameters declared?'],code:"workflow {\n channel.of(tuple('sample_X', ['one','two'])).map { sample, reads -> [sample, reads.size()] }\n  .view { assert it == ['sample_X', 2]; it }\n}\n"},
 {subject:'includes',page:'modules/modules',heading:'Local modules',statement:'A local include imports the declared component (or its explicit alias). Its relative source path is resolved against the including script. Each script must import the definitions it calls; importing a process in main.nf does not make it visible inside a separately included module. Inspect that calling module before changing a custom call.',questions:['includes.local','How are local include paths resolved?'],code:"include { IDENTITY } from './lib/identity'\nworkflow {\n IDENTITY(channel.of(7))\n IDENTITY.out.result.view { assert it == 7; it }\n}\n",files:{'lib/identity.nf':"workflow IDENTITY {\n take:\n value\n emit:\n result = value\n}\n"}},
 {subject:'positional_inputs',page:'workflow',heading:'Takes and emits',statement:'Named workflow takes bind by argument position. FLOW(reads: ch) supplies a Map argument; it does not bind a take by keyword. A Map is valid only when it is the actual declared value contract.',questions:['workflow.inputs.positional','Do workflow take inputs bind positionally?'],code:"workflow IDENTITY {\n take:\n value\n emit:\n result = value\n}\nworkflow {\n IDENTITY(channel.of(7))\n IDENTITY.out.result.view { assert it == 7; it }\n}\n"},
 {subject:'named_outputs',page:'workflow',heading:'Takes and emits',statement:'A named workflow exposes outputs declared in emit:. After FLOW(...), use FLOW.out.label. If result = FLOW(...), select result.label directly; do not add another .out to the returned output object. A local main: variable is not automatically emitted.',questions:['workflow.outputs.named','How are named workflow outputs exposed?'],code:"workflow IDENTITY {\n take:\n value\n emit:\n result = value\n}\nworkflow {\n def returned = IDENTITY(channel.of(7))\n returned.result.view { assert it == 7; it }\n}\n"},
 {subject:'splitFasta',page:'reference/operator',heading:'splitFasta',statement:'Native splitFasta accepts a FASTA Path or text. limit caps the sequences per source item. In record mode select only the requested fields, such as id, desc or seqString. For a header-only preview use record: [id: true, desc: true]. No external splitter is needed.',questions:['splitFasta.records','How can FASTA output be parsed into id and seqString records?'],code:"workflow {\n channel.of(file(params.input)).splitFasta(record: [id: true, seqString: true])\n  .view { record -> assert record.id; assert record.seqString; record }\n}\n"},
 {subject:'flatMap',page:'reference/operator',heading:'flatMap',statement:'A flatMap closure can receive fields of a tuple as separate arguments. Returning a list of records emits each member separately, while each member can still be a tuple with nested fields.',questions:['flatMap.records','How do I emit multiple tuples from one tuple input?'],code:"workflow {\n channel.of(tuple('K', 7)).flatMap { key, value -> [tuple(key, value), tuple(key, value + 1)] }\n  .toList().view { assert it == [['K', 7], ['K', 8]]; it }\n}\n"},
 {subject:'multiMap',page:'reference/operator',heading:'multiMap',statement:'A multiMap criteria closure declares at least two labelled expressions. Each label names its output channel. Use label: expression lines in the closure body. A returned Groovy map literal does not declare output labels.',questions:['multiMap.criteria','How does multiMap declare labelled outputs?'],code:"workflow {\n projected = channel.of(tuple('K', 7)).multiMap { key, value ->\n  keys: key\n  values: value\n }\n projected.keys.view { assert it == 'K'; it }\n projected.values.view { assert it == 7; it }\n}\n"},
 {subject:'merge',page:'reference/operator',heading:'merge',statement:'merge is deprecated. It pairs queues by arrival position and needs a justified lockstep relationship. A value channel can reuse one scalar across every queue emission. The closure receives one complete item from each input in order, and merge does not match keys.',questions:['merge.lockstep','How does merge pair two channels with a closure?'],code:"workflow {\n rows = channel.of(tuple('K', 7))\n keys = rows.map { row -> row[0] }\n values = rows.map { row -> row[1] }\n keys.merge(values) { key, value -> tuple(key, value) }\n  .view { assert it == ['K', 7]; it }\n}\n"},
 {subject:'branch',page:'reference/operator',heading:'branch',statement:'branch returns labeled output channels and sends each item to its first matching label. A route label is followed directly by its predicate, for example small: it < 2, not small: it -> it < 2. A label inside the closure is a branch name; select the intended named channel before applying a channel operator.',questions:['branch.outputs','What does branch return?'],code:"workflow {\n def routes = channel.of(1, 2).branch {\n  small: it < 2\n  other: true\n }\n routes.small.view { assert it == 1; it }\n routes.other.view { assert it == 2; it }\n}\n"},
 {subject:'set',page:'reference/operator',heading:'set',statement:'set binds the source channel to the closure-named variable and returns nothing. Do not assign its return value or chain operators after it; use ordinary assignment or the variable that set bound.',questions:['set.return','What does set return?','Does set return a value?'],code:"workflow {\n def result = channel.of(7).set { bound }\n assert result == null\n bound.view { assert it == 7; it }\n}\n"},
 {subject:'join',page:'reference/operator',heading:'join',statement:'join matches position 0 by default. Use by: [0, 1] for the first two fields as a compound key. The key fields are emitted once, followed by the left and right payload fields. When required, use failOnDuplicate and failOnMismatch on complete deliveries before any grouping could hide duplicates.',questions:['join.by','Which tuple field is the join key?'],code:"workflow {\n channel.of(tuple('K', 'L')).join(channel.of(tuple('K', 'R')), by: 0)\n  .view { assert it == ['K', 'L', 'R']; it }\n}\n"},
 {subject:'groupTuple',page:'reference/operator',heading:'groupTuple',statement:'groupTuple uses key position 0 unless by selects another index or list. It groups the other fields into jointly aligned lists; already list-valued fields remain nested. Grouping does not infer a dataset or execution ID role.',questions:['groupTuple.by','Which tuple field is the groupTuple key?'],code:"workflow {\n channel.of(tuple('r1', 'K'), tuple('r2', 'K')).groupTuple(by: 1)\n  .view { assert it == [['r1', 'r2'], 'K']; it }\n}\n"},
 {subject:'tuple_nesting',page:'process',heading:'Input tuples (`tuple`)',statement:'A tuple emission retains its outer record boundary. A nested reads/file list is one tuple field. Match tuple val(sample), path(reads) to that record instead of adding or removing list levels merely to satisfy a call.',questions:['tuple.nesting','Does a nested reads list remain one tuple field?'],code:"workflow {\n channel.of(tuple('K', ['R1', 'R2'])).map { sample, reads -> tuple(sample, reads) }\n  .view { assert it == ['K', ['R1', 'R2']]; it }\n}\n"},
 {subject:'path',page:'process',heading:'Input files (`path`)',statement:'A process path input stages the declared file field, which may be a Path, an accepted file-path String or a collection. A metadata Map or an entire outer tuple does not stand in for its intended file field; inspect the actual record boundary and declaration.',questions:['process.path','Which tuple field belongs to a process path input?'],code:"process SHOW {\n input:\n tuple val(sample), path(reads)\n output:\n stdout\n script:\n \"\"\"\n printf '%s\\n' '${sample}'\n wc -c < '${reads}'\n \"\"\"\n}\nworkflow {\n SHOW(channel.of(tuple('sample_A', file(params.input))))\n}\n"},
 {subject:'optional_output',page:'process',heading:'Optional outputs',statement:'A process output declaration uses the named option optional: true. For a tuple output apply the option to the entire output tuple. If an optional output is absent, it emits no value on that port.',questions:['process.optional_output','How are optional process outputs declared?'],code:"process EXAMPLE {\n output:\n path 'report.txt', optional: true, emit: report\n script:\n 'true'\n}\nworkflow {\n EXAMPLE()\n}\n"},
 {subject:'collectFile',page:'reference/operator',heading:'collectFile',statement:"collectFile uses named options, for example collectFile(name: 'report.txt', newLine: true), optionally followed by a mapping closure. A filename is not an extra positional argument beside the options Map. It emits collected artifact Paths; inspect file contents separately. This is a builtin, not a missing project import.",questions:['collectFile.arguments','What is the collectFile argument contract?'],code:"workflow {\n channel.of('one', 'two').collectFile(name: 'report.txt', newLine: true, sort: 'index')\n  .view { assert it.text.readLines() == ['one', 'two']; it.name }\n}\n"},
 {subject:'collate',page:'reference/operator',heading:'collate',statement:'collate(size, remainder) or collate(size, step, remainder) uses positional numeric/boolean arguments. collate(3, 1, false) emits complete overlapping windows of three. includeIncomplete is not a named option. The operator groups existing records; it does not expand nested file lists. Preserve the requested operator despite release deprecation warnings.',questions:['collate.arguments','What is the collate argument contract?'],code:"workflow {\n channel.of(1, 2, 3, 4).collate(3, 1, false)\n  .toList().view { assert it == [[1,2,3], [2,3,4]]; it }\n}\n"},
 {subject:'buffer',page:'reference/operator',heading:'buffer',statement:'buffer(size: n, remainder: true) groups existing channel emissions and retains a final partial group. A record containing List[Path] stays one record until an explicit requested per-file expansion. buffer does not perform that expansion. Preserve the requested operator despite release deprecation warnings.',questions:['buffer.records','Does buffer expand a nested file list?'],code:"workflow {\n channel.of(1, 2, 3, 4).buffer(size: 3, remainder: true)\n  .toList().view { assert it == [[1,2,3], [4]]; it }\n}\n"},
 {subject:'collection_methods',page:'script',heading:'Lists',statement:'A synchronous List/ArrayList/ArrayBag inside a closure is not a channel. Transform list members with collect { value -> ... }; sort a concrete list with toList().sort { a,b -> ... }. Channel map/toSortedList operate on streams and return channels. Do not flatten or split paired-file ownership unless requested. Inspect the native receiver type before changing the method.',questions:['collection.methods','How do list transformations differ from channel operators?'],code:"workflow {\n channel.of(['b','a']).map { values -> values.toList().sort().collect { value -> value.toUpperCase() } }\n  .view { assert it == ['A','B']; it }\n}\n"},
 {subject:'splitCsv',page:'reference/operator',heading:'splitCsv',statement:summaries.splitCsv,questions:['splitCsv.header'],code:"workflow {\n channel.of('sample,group\\nA,west').splitCsv(header:true).map { row -> row.sample }.view()\n}\n"},
 {subject:'collect',page:'reference/operator',heading:'collect',statement:'In ordinary untyped DSL2, collect emits a dataflow value containing a list and flattens collected values by default. collect(flat:false) preserves tuple/list records. The result is still a channel; static typed syntax can differ.',questions:['collect.flattening','Does collect flatten tuples in untyped DSL2?'],code:"workflow {\n channel.of(tuple('A', 1), tuple('B', 2)).collect(flat: false)\n  .view { assert it == [['A', 1], ['B', 2]]; it }\n}\n"},
];
export async function nextflowRepairFacts(version:string,subjects:string[],docsRoot=resolve(ROOT,'.tools/nextflow-docs')):Promise<RepairFact[]>{
 const facts:RepairFact[]=[];
 for(const subject of [...new Set(subjects)]){
  const rule=repairRules.find(rule=>rule.subject===subject);
  if(!rule){
   const statement=nextflowOperatorSummary(subject);if(!statement)continue;
   const doc=await readNextflowSymbol(version,subject,docsRoot);
   if(doc.status!=='PASS'||!doc.sha256||!doc.path||!doc.startLine)continue;
   const ref={path:doc.path,root:resolve(docsRoot,version,'corpus'),sha256:doc.sha256,startLine:doc.startLine,endLine:doc.endLine,version,reference:true};
   const example=doc.examples?.find(item=>item.path.endsWith('.nf')&&!item.partial&&item.text.length<=800);
   facts.push({id:'fact-'+createHash('sha256').update(JSON.stringify([ref,subject,statement])).digest('hex').slice(0,20),subject,statement,
    authority:'pinned_documentation',questions:[subject+'.contract'],evidenceIds:['doc:'+doc.sha256+':'+doc.startLine],sourceRefs:[ref],
    ...(example?{example:{code:example.text,sourceRef:ref}}:{})});
   continue;
  }
  const path=rule.page+(version==='26.10.5'?'.mdx':'.md');
  const verified=await readNextflowDoc(version,path,1,docsRoot);if(verified.status!=='PASS')continue;
  const raw=await readFile(resolve(docsRoot,version,'corpus',path),'utf8'),lines=raw.split('\n');
  const line=lines.findIndex(text=>text.replace(/^#{1,6}\s+/,'').trim().toLowerCase()===rule.heading.toLowerCase());if(line<0)continue;
  const section=await readNextflowDoc(version,path,line+1,docsRoot);if(section.status!=='PASS')continue;
  const sourceRef={path,root:resolve(docsRoot,version,'corpus'),sha256:section.sha256!,startLine:line+1,endLine:Math.min(lines.length,line+80),version,reference:true};
  const id='fact-'+createHash('sha256').update(JSON.stringify([version,path,section.sha256,line,rule.subject,rule.statement])).digest('hex').slice(0,20),evidenceId='doc:'+section.sha256+':'+(line+1);
  facts.push({id,subject:rule.subject,statement:rule.statement,authority:'pinned_documentation',questions:[...rule.questions],evidenceIds:[evidenceId],sourceRefs:[sourceRef],example:{code:rule.code,sourceRef,...(rule.files?{files:rule.files}:{})}});
 }
 return facts;
}
