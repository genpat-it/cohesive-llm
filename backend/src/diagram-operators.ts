import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import type {EditorScalar, OperatorCard, OperatorField} from '../../shared/workflow-editor.ts';
import {ROOT} from './config.ts';

const text = (key: string, label: string, initial: string): OperatorField => ({key,label,initial,type:'text'});
const number = (key: string, label: string, initial: number): OperatorField => ({key,label,initial,type:'number'});
const flag = (key: string, label: string, initial: boolean): OperatorField => ({key,label,initial,type:'boolean'});
const choice = (key: string, label: string, initial: string, choices: string[]): OperatorField => ({key,label,initial,choices,type:'choice'});
const position = number('by','Key position (zero-based)',0);
const field = text('field','Field name or tuple index','0');
const compare = [text('field','Field (blank uses the whole item)',''),choice('comparison','Comparison','==',['==','!=','<','<=','>','>=']),text('value','Value as JSON','"A"')];
const remainder = flag('remainder','Keep partial results',false);
const size = number('size','Number of items',2);
const second = choice('inputs','Additional input','Choose a stream',['Choose a stream']);
const fieldName = /^[A-Za-z_][A-Za-z_0-9]*$/;

const docsPage = 'https://docs.seqera.io/nextflow/reference/operator';
function card(name: string,family: string,label: string,description: string,input: string,output: string,fields: OperatorField[] = [],options: OperatorField[] = []): OperatorCard {
  return {name,family,label,description,input,output,fields,options,documentation:`${docsPage}#${name.toLowerCase()}`,guided:true};
}
export const diagramOperators: OperatorCard[] = [
  card('map','Transform','Choose or transform fields','Returns one result for each item. Legacy map drops null results.','[["A", 3], ["B", 8]]','["A", "B"]',[field]),
  card('filter','Transform','Keep matching records','Keeps the complete original record when its rule is true. An empty result can be expected.','["A", "B", "A"]','["A", "A"]',compare),
  card('flatMap','Transform','Expand items inside records','Returns multiple emissions from a projection. Preserve sample keys when expanding file lists.','[["R1", "R2"], ["R3"]]','["R1", "R2", "R3"]',[text('field','List field or index (blank uses the whole item)','')]),
  card('flatten','Transform','Flatten nested values','Expands nested lists and can erase file or group boundaries.','[[["A"], "B"], "C"]','["A", "B", "C"]'),
  card('unique','Transform','Keep one item per key','Keeps the first item for each equality value or derived key.','["A", "B", "A"]','["A", "B"]',[text('field','Field (blank compares whole items)','')]),
  card('branch','Route','Route to the first match','A record goes to the first matching named route. A final fallback can retain everything else.','["A", "B"]','selected: ["A"] · other: ["B"]',[...compare,text('selected','Matching port','selected'),text('fallback','Fallback port','other')]),
  card('multiMap','Route','Create named projections','Projects each record into multiple named outputs. Preserve matching identities when outputs will be joined again.','[["A", 3], ["B", 8]]','keys: ["A", "B"] · values: [3, 8]',[text('left','First field','0'),text('right','Second field','1'),text('leftLabel','First output name','keys'),text('rightLabel','Second output name','values')]),
  card('first','Select','Take the first item','Selects the first arrival, optionally by a predicate. Arrival order depends on upstream execution.','["B", "A"]','"B"',[flag('match','Use a comparison',false),...compare]),
  card('last','Select','Take the final item','Waits until completion and selects the last arrival.','["B", "A"]','"A"'),
  card('until','Select','Stop before a match','Emits records before the stopping match. The triggering item stays out of the result.','["B", "A", "C"]','["B"]',compare),
  card('buffer','Select','Buffer a window','Groups arrivals in batches. The default omits an incomplete last batch.','[1, 2, 3]','[[1, 2]]',[size,remainder],[size,remainder,number('skip','Items to skip between groups',0)]),
  card('collate','Select','Create windows','The step can advance by fewer items than the window size. The default keeps a short final window.','[1, 2, 3]','[[1, 2], [3]]',[size,number('step','Step',2),flag('remainder','Keep partial results',true)]),
  card('join','Match','Join by matching key','Joins matching items. Legacy joins flatten tuple elements and usually drop unmatched keys.','[["A", 1]] and [["A", 2]]','[["A", 1, 2]]',[second,position],[position,remainder,flag('failOnDuplicate','Reject duplicate keys',false),flag('failOnMismatch','Reject missing matches',false)]),
  card('cross','Match','Keep matched left and right records','Matches unique keys and retains each entire input row in its input-side position.','[["A", 1]] and [["A", 2]]','[[["A", 1], ["A", 2]]]',[second,text('matchField','Key field or index (blank uses the default)','')],[text('matchField','Key field or index','0')]),
  card('combine','Match','Combine possible pairs','Makes combinations. With a matching key, it preserves matching multiplicity and flattens each result.','[["A", 1]] and [["A", 2]]','[["A", 1, 2]] with key 0',[second,flag('keyed','Use a matching key',true),position],[position]),
  card('concat','Combine','Append streams in source order','Completes each input stage before starting the next.','["A", "B"] and ["C"]','["A", "B", "C"]',[second]),
  card('mix','Combine','Interleave streams','Returns all emissions with no cross-stream arrival guarantee.','["A", "B"] and ["C"]','Any arrival order of A, B and C',[second]),
  card('merge','Combine','Pair by arrival','Pairs by arrival position. With two queues it can drop surplus items from the longer queue.','["A", "B"] and [1]','[["A", 1]]',[second]),
  card('groupTuple','Group','Group records by key','Collects matching row positions into aligned lists. A group size can affect completion and omitted groups.','[["A", "R1"], ["A", "R2"]]','[["A", ["R1", "R2"]]]',[position],[position,size,remainder]),
  card('transpose','Group','Expand aligned columns','Pairs values by position. Remainder mode fills missing positions with null.','[["A", [1, 2], [8]]]','[["A", 1, 8]]',[remainder],[remainder]),
  card('collect','Group','Wait and collect records','Collects into a reusable value. Legacy defaults can flatten nested data and omit an empty result.','[["A", 1], ["B", 2]]','One value containing [["A", 1], ["B", 2]] with flat disabled',[flag('flat','Flatten records',false)],[flag('flat','Flatten records',false)]),
  card('reduce','Group','Reduce to one value','Combines records using an accumulator. The seed and arrival order can affect the result.','[1, 2, 3]','6',[choice('calculation','Calculation','sum',['sum','product']),number('seed','Initial value',0)]),
  card('splitCsv','Read and deliver','Read a table','Emits records from text or files. Headers yield fields by name.','id,score followed by A,3','[{"id":"A","score":"3"}]',[flag('header','First row contains headers',true),text('sep','Separator',',')],[flag('header','First row contains headers',true),text('sep','Separator',',')]),
  card('splitFasta','Read and deliver','Read FASTA records','Reads sequence IDs and sequence text or chunks from the selected input.','>sampleA followed by ACG','One record with id sampleA and sequence ACG',[flag('record','Return ID and sequence fields',true)],[number('by','Records per chunk',1)]),
  card('splitFastq','Read and deliver','Read FASTQ records','Reads text, chunks, or structured records. Paired mode assumes synchronized files.','One read with sequence AC and quality II','One record containing ID, sequence and quality',[flag('record','Return structured records',true)],[number('by','Records per chunk',1),flag('record','Return structured records',true),flag('pe','Paired file input',false)]),
  card('collectFile','Read and deliver','Write a collected file','Produces file paths after collection. Publication is a separate rule.','["A", "B"]','A path to records.txt',[text('name','Output filename','records.txt'),flag('newLine','Add a newline per item',true)],[text('name','Output filename','records.txt'),flag('newLine','Add a newline per item',true)]),
];

const binary = new Set(['join','cross','combine','concat','mix','merge']);
export const operatorNeedsPeer = (name: string) => binary.has(name);
const factories = ['fromPath','fromFilePairs','fromList','of','value','empty','topic','from','interval','watchPath'];
const catalog = new Map<string, Promise<OperatorCard[]>>();
export function diagramCatalog(version: string, typed: boolean) {
  const cacheKey = `${version}:${typed}`;
  if (!catalog.has(cacheKey)) catalog.set(cacheKey, loadCatalog(version,typed));
  return catalog.get(cacheKey)!;
}
async function loadCatalog(version: string, typed: boolean) {
  const path = version === '26.10.5' ? 'reference/operator.mdx' : 'reference/operator.md';
  const raw = await readFile(resolve(ROOT,'.tools/nextflow-docs',version,'corpus',path),'utf8').catch(()=>undefined);
  const headings = [...(raw??'').matchAll(/^## (\w+)\b[^\n]*\n([\s\S]*?)(?=^## |(?![\s\S]))/gm)];
  const docs = new Map(headings.map(match => [match[1],match[2]]));
  const canonical = diagramOperators.map(operator => {
    const result = {...operator,guided:typed ? ['map','filter','flatMap','mix'].includes(operator.name) : (!raw || docs.has(operator.name))};
    if (typed) {
      result.description = operator.name === 'map' ? 'Transforms each item. With static typing, null results can remain in the output.' : operator.name === 'collect'
        ? 'Collects into a reusable list value. Static typing uses list collection semantics.'
        : `${operator.description} This example uses the legacy form. Check the typed reference for this project.`;
      result.documentation = 'https://docs.seqera.io/nextflow/tutorials/static-types-operators';
    } else if (docs.has(operator.name)) {
      result.documentation = `https://github.com/nextflow-io/nextflow/blob/v${version}/docs/${path}#${operator.name.toLowerCase()}`;
    }
    return result;
  });
  const curated = new Set(canonical.map(operator=>operator.name));
  const extras = [...new Set([...docs.keys(),...factories])].filter(name=>!curated.has(name)).map(name=>({
    name,label:name,family:factories.includes(name)?'Channel sources':'More operators',
    description:docs.get(name)?.split('\n').map(line=>line.trim()).find(line=>line.startsWith('The ')&&!line.includes('`{'))?.slice(0,320)
      ?? 'Inspect the pinned documentation and edit this expression in Code.',
    input:'',output:'',fields:[],options:[],guided:false,
    documentation:factories.includes(name)?`https://docs.seqera.io/nextflow/reference/stdlib-namespaces/channel#${name.toLowerCase()}`:`${docsPage}#${name.toLowerCase()}`,
  }));
  return [...canonical,...extras];
}

export function groovyLiteral(value: EditorScalar): string {
  if (typeof value !== 'string') return JSON.stringify(value);
  let result = "'";
  for (const char of value) {
    if (char === "'" || char === '\\') result += '\\' + char;
    else if (char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127) result += '\\u' + char.charCodeAt(0).toString(16).padStart(4,'0');
    else result += char;
  }
  return result + "'";
}
export function scalar(value: unknown): EditorScalar {
  if (value === null || typeof value === 'boolean' || typeof value === 'string' && value.length <= 2048 || typeof value === 'number' && Number.isFinite(value)) return value;
  throw Error('Enter one finite number, short string, boolean, or null.');
}
export function validateOption(field: OperatorField, value: unknown): EditorScalar {
  const result = scalar(value);
  if (field.type === 'boolean' && typeof result === 'boolean') return result;
  if (field.type === 'text' && typeof result === 'string') {
    if (field.key === 'name' && (!/^[\w][\w.-]*$/.test(result) || result === '..')) throw Error('Enter a filename without directory separators.');
    if (field.key === 'sep' && [...result].length !== 1) throw Error('Choose a one-character separator.');
    return result;
  }
  if (field.type === 'choice' && typeof result === 'string' && field.choices?.includes(result)) return result;
  if (field.type === 'number' && typeof result === 'number' && (field.key === 'seed' || Number.isSafeInteger(result) && result >= (['by','skip'].includes(field.key)?0:1))) return result;
  throw Error(`Invalid value for ${field.label}.`);
}
function projection(value: EditorScalar, receiver: string) {
  if (typeof value !== 'string') throw Error('Choose a field or a tuple index.');
  if (!value) return receiver;
  if (/^(?:0|[1-9]\d{0,3})$/.test(value)) return `${receiver}[${value}]`;
  if (fieldName.test(value)) return `${receiver}.${value}`;
  throw Error('Use a field name or a zero-based tuple index.');
}
export const matchClosure = (field: EditorScalar) => `{ item -> ${projection(field,'item')} }`;
function portNames(left:EditorScalar,right:EditorScalar) {
  if(typeof left!=='string'||typeof right!=='string'||left===right||![left,right].every(label=>fieldName.test(label)&&!['true','false','null','if','else','switch','return'].includes(label)))
    throw Error('Use two distinct, simple port names.');
  return [left,right];
}
export function operatorSuffix(operator: OperatorCard, submitted: Record<string, unknown>, peer?: string) {
  if (!operator.guided || !submitted || typeof submitted !== 'object' || Array.isArray(submitted)) throw Error('This operator form opens in Code.');
  if (operatorNeedsPeer(operator.name) && !peer) throw Error('Choose an additional stream.');
  const fields = Object.fromEntries(operator.fields.filter(f=>f.key!=='inputs').map(f=>[f.key,validateOption(f,submitted[f.key]??f.initial)]));
  const call = (options = '') => `.${operator.name}(${options})`;
  const predicate = () => `${projection(fields.field,'item')} ${fields.comparison} ${groovyLiteral(scalar(JSON.parse(String(fields.value))))}`;
  switch (operator.name) {
    case 'map':
    case 'flatMap':
    case 'unique': return fields.field === '' && operator.name==='unique' ? call() : `.${operator.name} { item -> ${projection(fields.field,'item')} }`;
    case 'filter':
    case 'until': return `.${operator.name} { item -> ${predicate()} }`;
    case 'first': return fields.match ? `.first { item -> ${predicate()} }` : call();
    case 'branch': {
      const [left,right]=portNames(fields.selected,fields.fallback);
      return `.branch { item ->\n    ${left}: ${predicate()}\n    ${right}: true\n}`;
    }
    case 'multiMap': {
      const [left,right]=portNames(fields.leftLabel,fields.rightLabel);
      return `.multiMap { item ->\n    ${left}: ${projection(fields.left,'item')}\n    ${right}: ${projection(fields.right,'item')}\n}`;
    }
    case 'join': return call(`${peer}, by: ${fields.by}`);
    case 'cross': return call(peer)+(fields.matchField?' '+matchClosure(fields.matchField):'');
    case 'combine': return call(fields.keyed ? `${peer}, by: ${fields.by}` : peer);
    case 'merge':
    case 'mix':
    case 'concat': return call(peer);
    case 'buffer': return call(`size: ${fields.size}, remainder: ${fields.remainder}`);
    case 'collate': return call(`${fields.size}, ${fields.step}, ${fields.remainder}`);
    case 'groupTuple': return call(`by: ${fields.by}`);
    case 'transpose': return call(`remainder: ${fields.remainder}`);
    case 'collect': return call(`flat: ${fields.flat}`);
    case 'reduce': return `.reduce(${fields.seed}) { accumulator, item -> accumulator ${fields.calculation==='sum'?'+':'*'} item }`;
    case 'splitCsv': return call(`header: ${fields.header}, sep: ${groovyLiteral(fields.sep)}`);
    case 'splitFasta': return call(fields.record?'record: [id: true, seqString: true]':'');
    case 'splitFastq': return call(`record: ${fields.record}`);
    case 'collectFile': return call(`name: ${groovyLiteral(fields.name)}, newLine: ${fields.newLine}`);
    default: return call();
  }
}
