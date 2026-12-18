import type {graphLayout} from './workflow-layout.ts';
import type {EditorEvidence,EditorNode,EditorPort,EditorSetting,WorkflowEditorModel} from '../../shared/workflow-editor.ts';

export type GuideModel=Pick<WorkflowEditorModel,'entry'|'root'|'scopes'|'nodes'|'edges'|'operators'|'evidence'>&Partial<Pick<WorkflowEditorModel,'tables'|'settings'>>;

const tools:Record<string,[string,string]> = {
  fastp:['Trim reads with fastp','Prepares sequencing reads. The available file lists and reports depend on the selected component ports.'],
  trimmomatic:['Trim reads with Trimmomatic','Prepares sequencing reads. Paired and unpaired reads can be exposed on different outputs.'],
  chopper:['Filter long reads with Chopper','Applies the selected length and quality settings to long reads.'],
  fastqc:['Check reads with FastQC','Summarizes properties of input reads in a quality report.'],
  falco:['Check reads with Falco','Summarizes properties of input reads in a quality report.'],
  spades:['Assemble reads with SPAdes','Builds longer sequences from the reads it receives.'],
  shovill:['Assemble reads with Shovill','Builds a draft assembly from the reads it receives.'],
  flye:['Assemble long reads with Flye','Builds an assembly from long sequencing reads.'],
  mlst:['Type the assembly with MLST','Looks up alleles at the typing loci used by the selected scheme.'],
  chewbacca:['Type the assembly with chewBBACA','Produces an allele profile using the selected typing schema.'],
  flaa:['Type the assembly at flaA','Examines the flaA locus using the component’s selected reference and settings.'],
  staramr:['Screen the assembly with StarAMR','Searches an assembly for known resistance markers. These are sequence-based predictions.'],
  abricate:['Screen the assembly with ABRICATE','Searches the assembly against the database selected in the component.'],
  prokka:['Annotate the assembly with Prokka','Predicts features in an assembled sequence and prepares annotation files.'],
};
const supporting=new Set(['map','flatMap','flatten','unique','collect','view','dump','set']);
const words:Record<string,string>={riscd:'RISCD',fastq:'FASTQ',fasta:'FASTA',qc:'QC',amr:'AMR',mlst:'MLST',id:'ID',ids:'IDs',rna:'RNA',dna:'DNA',tsv:'TSV',csv:'CSV'};
export function readableLabel(name:string) {
  const cleaned=name.replace(/([a-z])([A-Z])/g,'$1 $2').replace(/_+/g,' ').replace(/\s+/g,' ').trim();
  const spelling=cleaned.split(' ').map(word=>words[word.toLowerCase()]??word).join(' ');
  return spelling?spelling[0].toUpperCase()+spelling.slice(1):name;
}
function toolFor(node:EditorNode) {
  if(node.kind!=='component')return;
  const path=node.definition?.path.toLowerCase()??'';
  const declared=(node.declarationName??node.symbol).toLowerCase();
  const library=path.match(/(?:^|\/)izs\/steps\/([^/]+__([a-z0-9]+)(?:_adapter)?)\.nf$/);
  if(library){
    const [,wrapper,tool]=library;
    if(declared===wrapper||declared===wrapper.replace(/_adapter$/,''))return tools[tool];
    return tools[declared];
  }
  const module=path.match(/(?:^|\/)nf-core\/(?:modules\/)?(?:nf-core\/)?([a-z0-9]+)\/(?:[^/]+\/)?main\.nf$/)?.[1];
  return module&&declared===module?tools[module]:undefined;
}
// A literal list can use method names that also occur in the Nextflow
// operator catalog. Restrict this distinction to simple literal receivers.
export function isListCall(node:EditorNode) {
  const expression=node.kind==='operator'&&node.inputs.find(port=>port.id==='receiver')?.expression;
  return !!expression&&/^\[\s*(?:(?:'[^'\\]*'|"[^"$\\]*"|-?\d+|true|false)\s*(?:,\s*|(?=\])))*\]$/.test(expression.trim());
}
export function stepTitle(node:EditorNode) {
  if(isListCall(node))return `List.${node.symbol} · line ${(node.operatorSource??node.source).line}`;
  if(node.kind==='component')return toolFor(node)?.[0]??readableLabel(node.label);
  if(node.symbol==='getInput')return 'Load project inputs';
  return readableLabel(node.label);
}
const humanPosition=(position:number)=>['first','second','third','fourth'][position]??`field ${position+1}`;
const optionLabel:Record<string,string>={by:'Key or field position',failOnDuplicate:'Reject duplicate keys',failOnMismatch:'Reject unmatched keys',remainder:'Keep remainders',flat:'Flatten nested records',size:'Group size',step:'Window advance',skip:'Skip between windows',sort:'Sort collected results',header:'First row is a header',sep:'Field separator'};
const numberedPositions=/^\[\s*\d+(?:\s*,\s*\d+)*\s*\]$|^\d+$/;
function fieldPositions(value:string) {
  const positions=value.match(/\d+/g)?.map(Number)??[];
  if(positions.length===1)return `the ${humanPosition(positions[0])} field`;
  return positions.map(position=>`field ${position+1}`).join(', ')+' in that order';
}
// An input read by a rule is not a second channel into the operator.
function fieldComparison(body:string){
  const match=body.match(/^\{\s*(?:([A-Za-z_]\w*)\s*->\s*)?([A-Za-z_]\w*)\.([A-Za-z_]\w*)\s*(==|!=)\s*([A-Za-z_]\w*)\s*\}$/);
  if(!match||match[2]!== (match[1]??'it')||match[5]===match[2])return;
  return {column:match[3],equals:match[4]==='==',reference:match[5]};
}
// Resolve the declared argument, not a setting that happens to have the same name.
function ruleArgument(model:GuideModel,node:EditorNode,reference:string) {
  const local=model.nodes.filter(n=>n.scope===node.scope&&n.label===reference);
  const input=local.length===1&&local[0].kind==='input'?local[0]:undefined;
  const callers=model.nodes.filter(n=>n.expand===node.scope);
  const caller=callers.length===1?callers[0]:undefined;
  const ports=input&&caller?caller.inputs.filter(p=>p.label===input.label):[];
  return {input,caller,port:ports.length===1&&!ports[0].diagnostic?ports[0]:undefined};
}

function branchDefault(model:GuideModel,{input,caller,port}:ReturnType<typeof ruleArgument>) {
  if(!input||!caller||!port||caller.kind!=='component')return;
  const wired=model.edges.filter(e=>e.to===caller.id&&e.in===port.id);
  let expression=port.expression?.trim();
  if(wired.length){
    // Accept exactly one caller-side alias, only on the edge bound to this port.
    const candidates=model.nodes.filter(n=>n.scope===caller.scope&&n.label===expression);
    const alias=candidates[0];
    if(wired.length!==1||candidates.length!==1||alias.kind!=='binding'||alias.id!==wired[0].from||
       !alias.outputs.some(p=>p.id===wired[0].out&&p.expression===expression)||alias.inputs.length!==1)return;
    expression=alias.inputs[0].expression?.trim();
  }
  const key=expression?.match(/^params\.([A-Za-z_]\w*)$/)?.[1];
  if(!key)return;
  const saved=model.settings?.filter(s=>s.key===key);
  // Studio marks duplicate declarations and potentially overridden defaults read-only.
  const setting=saved?.length===1?saved[0]:undefined;
  if(setting?.editable&&setting.source?.path===model.entry&&setting.origin==='Default in workflow source'&&
     setting.value!==undefined)return setting;
}

export function branchRoutes(model:GuideModel,node:EditorNode) {
  if(node.kind!=='operator'||node.symbol!=='branch')return [];
  const block=/^\{\s*(?:([A-Za-z_]\w*)\s*->\s*)?([^{}]+?)\s*\}$/.exec(node.sourceRule?.body??'');
  if(!block)return [];
  const item=block[1]??'it';
  const lines=block[2].split(/\r?\n/).map(line=>line.trim()).filter(Boolean);
  if(lines.length!==node.outputs.length)return [];
  const routes:{label:string;condition:string;input?:EditorNode;setting?:EditorSetting}[]=[];
  for(const [index,line] of lines.entries()){
    const named=/^([A-Za-z_]\w*)\s*:\s*(.+)$/.exec(line);
    if(!named||named[1]!==node.outputs[index].label||routes.some(r=>r.label===named[1]))return [];
    const label=named[1];
    if(named[2]==='true'&&index>0&&index===lines.length-1){
      routes.push({label,condition:'Otherwise'});
      continue;
    }
    const test=/^([A-Za-z_]\w*)\[(0|[1-9]\d{0,2})\]\s*==\s*([A-Za-z_]\w*)$/.exec(named[2]);
    if(!test||test[1]!==item||test[3]===item||['true','false','null'].includes(test[3]))return [];
    const argument=ruleArgument(model,node,test[3]);
    const setting=branchDefault(model,argument);
    const field=['First field','Second field','Third field','Fourth field'][Number(test[2])]??('Field '+(Number(test[2])+1));
    const value=setting?JSON.stringify(setting.value):test[3];
    routes.push({label,condition:field+' equals '+value,input:argument.input,setting});
  }
  return routes;
}

export function ruleContext(model:GuideModel,node:EditorNode){
  const table=model.tables?.find(t=>t.node===node.id);
  if(table)return {table};
  if(node.kind!=='operator'||!['filter','until'].includes(node.symbol))return;
  const edge=model.edges.filter(e=>e.to===node.id&&e.in==='receiver');
  const inputTable=edge.length===1?model.tables?.find(t=>t.node===edge[0].from):undefined;
  const rule=fieldComparison(node.sourceRule?.body??'');
  if(!rule)return {table:inputTable};
  const {input,port}=ruleArgument(model,node,rule.reference);
  const key=port?.expression?.trim().match(/^params\.([A-Za-z_]\w*)$/)?.[1];
  const saved=key?model.settings?.filter(s=>s.key===key&&s.source?.path==='params.json'&&s.value!==undefined):undefined;
  const setting=saved?.length===1?saved[0]:undefined;
  return {table:inputTable,input,setting};
}

function selectionMeaning(body:string) {
  const parsed=body.match(/^\{\s*(?:([A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*)\s*->\s*)?([^{}]+?)\s*\}$/);
  if(!parsed)return;
  // Describe a simple field comparison without inventing a runtime value.
  const field=fieldComparison(body);
  if(field)return 'the '+field.column+' field '+(field.equals?'matches ':'differs from ')+field.reference;
  const parameters=parsed[1]?.split(/\s*,\s*/)??['it'];
  const comparisons=parsed[2].split(/\s*&&\s*/).map(test=>test.match(
    /^([A-Za-z_]\w*)(?:\[([0-9]+)\])?\s*(==|!=|>=|<=|>|<)\s*([A-Za-z_]\w*|-?\d+(?:\.\d+)?|'[^'\\\r\n]*'|"[^"\\$\r\n]*")$/,
  ));
  if(!comparisons.length||comparisons.some(test=>!test||!parameters.includes(test[1])||
    parameters.includes(test[4])||(parameters.length>1&&test[2]!==undefined)))return;
  const operation:Record<string,string>={'==':'equals','!=':'differs from','>':'is greater than','<':'is less than','>=':'is at least','<=':'is at most'};
  const clauses=comparisons.map(test=>{
    const [,variable,position,op,value]=test!;
    const field=position!==undefined?`field ${Number(position)+1}`:parameters.length>1?`field ${parameters.indexOf(variable)+1} (${variable})`:'the item';
    const name=/^[A-Za-z_]\w*$/.test(value)&&!['true','false','null'].includes(value)?readableLabel(value).toLowerCase():value;
    return `${field} ${operation[op]} ${name}`;
  });
  return clauses.join(' and ');
}
// Empty options are proposals. Do not present catalog examples as saved values.
export function optionSetting(node:EditorNode,key:string){
  const values=node.sourceRule?.arguments?.filter(item=>item.name===key)??[];
  if(key==='matchField'&&node.symbol==='cross'&&node.sourceRule?.body){
    const m=node.sourceRule.body.match(/^\{\s*(?:(\w+)\s*->\s*)?(\w+)\s*\[\s*(\d+)\s*\]\s*\}$/);
    return m&&m[2]===(m[1]??'it')?{value:Number(m[3])}:{unknown:true};
  }
  if(!values.length)return {};
  if(values.length!==1)return {unknown:true};
  const text=values[0].expression.trim();
  if(text==='true'||text==='false')return {value:text==='true'};
  if(/^-?\d+(\.\d+)?$/.test(text)&&Number.isFinite(Number(text)))return {value:Number(text)};
  if(/^'[^'\\\r\n]*'$|^"[^"\\$\r\n]*"$/.test(text))return {value:text.slice(1,-1)};
  return {unknown:true};
}

export function stepExplanation(model:GuideModel,node:EditorNode) {
  const tool=toolFor(node);
  const card=node.kind==='operator'?model.operators.find(item=>item.name===node.symbol):undefined;
  const options=node.sourceRule?.arguments??[];
  if(isListCall(node))return {
    description:'The method acts on a list in the saved source. A channel connection cannot be inferred from its name.',
    rule:node.sourceRule?.body,
    options:options.map(option=>({...option,label:optionLabel[option.name]??readableLabel(option.name)})),
    example:undefined,
  };
  let description=tool?.[1]??card?.description;
  let example=card?.input&&card.output?{input:card.input,output:card.output,configured:false}:undefined;
  if(node.kind==='operator'&&node.symbol==='buffer'){
    const size=optionSetting(node,'size').value;
    const remainder=optionSetting(node,'remainder');
    const keep=remainder.unknown?undefined:remainder.value??false;
    // The catalog illustration uses size 2 and drops a short final group.
    // Only illustrate a saved fixed-size rule that we can interpret exactly.
    example=undefined;
    description='Groups incoming records according to the rule in the saved code.';
    if(typeof size==='number'&&Number.isSafeInteger(size)&&size>0&&typeof keep==='boolean'&&
        options.every(o=>o.name==='size'||o.name==='remainder')&&!node.sourceRule?.body){
      description=size===1?'Places each record in its own group.':
        `Groups records in sets of ${size} and ${keep?'keeps':'omits'} a smaller final group.`;
      if(size<=8){
        const items=Array.from({length:Math.max(4,size+1)},(_,i)=>i+1);
        const groups:number[][]=[];
        for(let i=0;i<items.length;i+=size){
          const group=items.slice(i,i+size);
          if(group.length===size||keep)groups.push(group);
        }
        example={input:JSON.stringify(items),output:JSON.stringify(groups),configured:true};
      }
    }
  }
  if(node.symbol==='getInput'){
    description='Lets the workflow resolve its configured input records. Each consumer uses the records or values declared by its inputs.';
  }else if(node.kind==='input'&&!description){
    description=node.inputs.length?'Creates an input from the source expression below.':'Receives data or a setting from the calling workflow.';
  }else if(node.kind==='component'&&!description){
    description=node.expand?'Runs the steps in this subworkflow. Its declared ports are the inputs and results shown here.':'Runs the component declared in the project source.';
  }else if(node.kind==='output'){
    description=node.inputs.some(port=>port.label==='Published stream')
      ?'The workflow declares this result for publication. The run determines which files are available.'
      :'Makes this result available to the calling workflow on a named output.';
  }else if(node.kind==='condition'){
    description='Applies a condition in the source. Its scope and exact test are shown in the code.';
  }else if(node.kind==='binding'){
    description='Gives an existing value or one or more streams a local name for later steps.';
  }
  if(node.symbol==='view'||node.symbol==='dump')description='Prints records for inspection. This step does not publish a result file.';
  if(node.kind==='operator'&&node.sourceRule?.body&&(node.symbol==='filter'||node.symbol==='until')){
    const condition=selectionMeaning(node.sourceRule.body);
    if(condition)description=node.symbol==='filter'?`Keeps the entire record when ${condition}.`:`Stops before the first record where ${condition}.`;
  }
  if(node.symbol==='concat')description='Delivers all records from the first input before delivering records from the next. Upstream tools can run independently.';
  if(node.symbol==='join'||node.symbol==='cross'||node.symbol==='combine'){
    const by=options.find(option=>option.name==='by')?.expression;
    const simpleKey=node.symbol==='cross'&&node.sourceRule?.body?.match(/^\{\s*(?:(\w+)\s*->\s*)?(\w+)\s*\[\s*(\d+)\s*\]\s*\}$/);
    const key=by&&numberedPositions.test(by)?fieldPositions(by):simpleKey&&simpleKey[2]===(simpleKey[1]??'it')?fieldPositions(simpleKey[3]):undefined;
    if(node.symbol==='join'){
      const duplicate=options.find(option=>option.name==='failOnDuplicate')?.expression==='true';
      const unmatched=options.find(option=>option.name==='failOnMismatch')?.expression==='true';
      if(duplicate||unmatched)description=`Matches records by key. This workflow rejects ${duplicate&&unmatched?'duplicate and unmatched':duplicate?'duplicate':'unmatched'} keys.`;
    }
    if(key)description=`${description??'Compares input records.'} The source matches using ${key}.`;
  }
  return {
    description:description??'The result depends on the source expression and the values it receives.',
    rule:node.sourceRule?.body,
    options:options.map(option=>({...option,label:optionLabel[option.name]??readableLabel(option.name)})),
    example,
  };
}
export function guideScope(model:GuideModel,scope?:string) {
  let current=scope??model.root??model.scopes[0]?.id;
  const seen=new Set<string>();
  while(current&&!seen.has(current)){
    seen.add(current);
    const members=model.nodes.filter(node=>node.scope===current);
    const components=members.filter(node=>node.kind==='component');
    const target=components[0]?.expand;
    if(components.length!==1||!target||!model.scopes.some(item=>item.id===target)||
       members.some(node=>node.kind==='output'||node.kind==='condition'||node.kind==='operator'&&!supporting.has(node.symbol)))break;
    current=target;
  }
  return current;
}
export function selectedGuideScope(model:GuideModel,selection?:string) {
  return selection&&model.scopes.some(item=>item.id===selection)?selection:guideScope(model);
}
export function parentGuideScope(model:GuideModel,scope:string,previous?:string) {
  if(scope===model.root)return;
  const callers=new Set(model.nodes.filter(node=>node.expand===scope&&node.scope!==scope).map(node=>node.scope));
  if(previous&&callers.has(previous))return previous;
  if(callers.size===1)return callers.values().next().value;
}

export function evidenceLabel(evidence:EditorEvidence) {
  if(evidence.imported)return evidence.mode==='stub'?'Imported · earlier stub run':'Imported · earlier workflow run';
  const mode=evidence.mode?' · '+evidence.mode:'';
  if(evidence.freshness==='earlier')return 'Earlier or unqualified evidence'+mode;
  return evidence.mode==='stub'?'Saved stub run':evidence.mode==='functional'?'Recorded workflow run':'Recorded evidence'+mode;
}

function observationText(value:unknown):unknown {
  if(Array.isArray(value))return value.map(observationText);
  if(value&&typeof value==='object'){
    if('__path' in value&&typeof value.__path==='string')return {file:value.__path.split(/[\\/]/).at(-1)};
    return Object.fromEntries(Object.entries(value).map(([key,item])=>[key,observationText(item)]));
  }
  return value;
}
export function recordPreview(value:unknown) {
  return JSON.stringify(observationText(value),null,2)??'Unknown value';
}

// Neither a truncation notice nor a redacted path is an identifier.
function omittedValue(value:string) {
  return value==='Record exceeds the preview limit.'||value==='[path omitted]';
}
function filenameMatches(name:string,query:string) {
  // A delimiter-bounded prefix can be useful for lab identifiers containing punctuation.
  // This only establishes a filename match, never a record's identity.
  return name===query||(name.startsWith(query)&&/^[_.-]/.test(name.slice(query.length)));
}
export function recordMatch(value:unknown,query:string):'exact'|'filename'|undefined {
  if(!query||omittedValue(query))return;
  if(typeof value==='string'||typeof value==='number')return String(value)===query?'exact':undefined;
  if(!value||typeof value!=='object')return;
  if('__path' in value&&typeof value.__path==='string'){
    const filename=value.__path.split(/[\\/]/).at(-1)??'';
    return filenameMatches(filename,query)?'filename':undefined;
  }
  if(!Array.isArray(value)&&Object.hasOwn(value,query))return 'exact';
  const found=Object.values(value).map(item=>recordMatch(item,query));
  return found.includes('exact')?'exact':found.includes('filename')?'filename':undefined;
}

// A positional value could be an execution ID, count or group name. Only an explicit
// sample or dataset field on the record or its leading metadata identifies a delivery.
function sampleFields(row:unknown):string[] {
  const first=Array.isArray(row)?row[0]:row;
  if(!first||typeof first!=='object'||Array.isArray(first))return [];
  const data=first as Record<string,unknown>;
  return [data,data.meta].flatMap(item=>{
    if(!item||typeof item!=='object'||Array.isArray(item))return [];
    return Object.entries(item).flatMap(([key,value])=>
      /^(sample|dataset)(?:_?id)?$|^ds$/i.test(key)&&(typeof value==='string'||typeof value==='number')?[String(value)]:[]);
  });
}
export function matchExplanation(row:unknown,query:string) {
  const match=recordMatch(row,query);
  if(!match)return;
  if(match==='filename')return 'Match in a delivered filename';
  return sampleFields(row).includes(query)?'Match in a sample or dataset field':'Match in a record value or key';
}
export function currentSampleNodes(evidence:EditorEvidence|undefined,query:string) {
  const matched=new Set<string>();
  if(!query||omittedValue(query)||evidence?.freshness!=='current'||evidence.imported||
    evidence.native!=='PASS'||evidence.observation!=='OBSERVED')return matched;
  for(const output of evidence.outputs){
    if(output.node&&output.rows.some(row=>sampleFields(row).includes(query)))matched.add(output.node);
  }
  return matched;
}

export function previewMatches(evidence:EditorEvidence|undefined,query:string){
  const matches=new Map<string,string>();
  if(!query||!evidence)return matches;
  const earlier=evidence.imported||evidence.freshness==='earlier';
  for(const output of evidence.outputs){
    if(!output.node)continue;
    const rows=output.rows.map(row=>recordMatch(row,query));
    if(rows.includes('exact')){
      const primary=output.rows.some(row=>sampleFields(row).includes(query));
      matches.set(output.node,primary?(earlier?'Earlier sample':'Sample field'):(earlier?'Earlier value':'Value or key'));
    }else if(rows.includes('filename'))matches.set(output.node,earlier?'Earlier filename':'Filename match');
  }
  return matches;
}

export function diagramMatches(model:GuideModel|undefined,query:string,graph:ReturnType<typeof graphLayout>){
  const evidence=model?.evidence;
  const hits=previewMatches(evidence,query);
  const local=new Set(graph.layout.map(item=>item.node.id));
  const matched=new Set([...currentSampleNodes(evidence,query)].filter(id=>local.has(id)));
  const related=new Set(matched);
  // Only draw source dependencies within this scope. A child delivery never
  // qualifies the parent call itself as a sample observation.
  for(const id of related)for(const link of graph.links)if(link.to===id)related.add(link.from);
  const localHit=[...hits.keys()].some(id=>local.has(id));
  const called=new Set(model?.nodes.filter(node=>hits.has(node.id)).map(node=>node.scope));
  // Walk calls backwards so a match in a grandchild stays discoverable.
  const parents=new Map<string,Set<string>>();
  for(const node of model?.nodes??[])if(node.expand){
    if(!parents.has(node.expand))parents.set(node.expand,new Set());
    parents.get(node.expand)!.add(node.scope);
  }
  for(const scope of called)for(const parent of parents.get(scope)??[])called.add(parent);
  let inside=false;
  for(const {node} of graph.layout){
    if(node.expand&&called.has(node.expand)&&!hits.has(node.id)){hits.set(node.id,'Match inside');inside=true;}
  }
  let caption='';
  if(query){
    if(matched.size)caption='Outlined outputs contain a matching sample or dataset field. Arrows show connections in the saved code.';
    else if(localHit)caption=evidence?.imported||evidence?.freshness==='earlier'
      ?'Earlier matches only. Arrows show connections in the saved code.'
      :'A filename, value or key matches. Check the record for sample identity.';
    else if(inside)caption='Matching records are inside a called workflow. Expand it to see the outputs.';
    else if(hits.size)caption='Matches are in another section. Use Show delivery in Evidence.';
    else if(evidence?.outputs.some(port=>port.rows.some(row=>recordMatch(row,query))))caption='A record matches in Evidence. Its output could not be located on the diagram.';
    else caption='No match in the displayed records.';
  }
  return {matched,related,hits,caption};
}

export function previewFiles(row:unknown,query:string){
  const files:{name:string;matched:boolean}[]=[];
  function visit(value:unknown){
    if(!value||typeof value!=='object')return;
    if('__path' in value&&typeof value.__path==='string'){
      const name=value.__path.split(/[\\/]/).at(-1);
      if(name)files.push({name,matched:recordMatch(value,query)==='filename'});
      return;
    }
    Object.values(value).forEach(visit);
  }
  visit(row);
  return files;
}

export function recordedIdentifiers(evidence?:EditorEvidence) {
  const ids=new Set<string>();
  function add(value:unknown){
    if((typeof value==='string'||typeof value==='number')&&value!==''&&!omittedValue(String(value))&&ids.size<100)ids.add(String(value));
  }
  function visit(value:unknown){
    if(ids.size>=100)return;
    if(typeof value==='string'&&/^DS\d+$/.test(value))add(value);
    if(!value||typeof value!=='object')return;
    if('__path' in value&&typeof value.__path==='string'){
      const name=value.__path.split(/[\\/]/).at(-1)??'';
      // Offer a known dataset token or a paired filename stem. Keep arbitrary
      // basenames intact when there is no recognizable naming convention.
      add(name.match(/^(DS\d+)(?:[-_.]|$)/)?.[1]??name.match(/^(.+?)(?:_L\d{3})?[_-]R[12](?:[._-]|$)/i)?.[1]??name);
      return;
    }
    if(Array.isArray(value))add(value[0]);
    else if('id' in value)add(value.id);
    for(const id of sampleFields(value))add(id);
    for(const [key,item] of Object.entries(value)){
      if(/^DS\d+$/.test(key))add(key);
      visit(item);
    }
  }
  for(const output of evidence?.outputs??[])for(const row of output.rows){if(typeof row==='string')add(row);visit(row);}
  return [...ids];
}

export function scopeGuide(model:GuideModel,scope?:string) {
  const members=model.nodes.filter(node=>node.scope===scope);
  const byId=new Map(members.map(node=>[node.id,node]));
  const wires=model.edges.filter(edge=>byId.has(edge.from)&&byId.has(edge.to));
  const pending=new Map(members.map(node=>[node.id,0]));
  const levels=new Map(members.map(node=>[node.id,0]));
  const downstream=new Map<string,string[]>();
  for(const wire of wires){
    pending.set(wire.to,pending.get(wire.to)!+1);
    const consumers=downstream.get(wire.from)??[];
    consumers.push(wire.to);
    downstream.set(wire.from,consumers);
  }
  const queue=members.filter(node=>pending.get(node.id)===0);
  for(const node of queue){
    for(const to of downstream.get(node.id)??[]){
      levels.set(to,Math.max(levels.get(to)!,levels.get(node.id)!+1));
      const remaining=pending.get(to)!-1;
      pending.set(to,remaining);
      if(remaining===0)queue.push(byId.get(to)!);
    }
  }
  const inputs=members.filter(node=>node.kind==='input'||node.kind==='code'&&node.symbol==='getInput');
  const declared=members.filter(node=>node.kind==='output');
  const called=new Set(members.flatMap(node=>node.kind==='component'&&node.expand?[node.expand]:[]));
  const outputs=declared.length?declared:model.nodes.filter(node=>node.kind==='output'&&called.has(node.scope));
  const major=members.filter(node=>node.kind==='component'||node.kind==='condition'||node.kind==='operator'&&!supporting.has(node.symbol));
  const primary=major.length?major:members.filter(node=>node.kind==='operator'&&!['view','dump'].includes(node.symbol));
  primary.sort((a,b)=>levels.get(a.id)!-levels.get(b.id)!||a.source.start-b.source.start||a.source.end-b.source.end);
  const shown=new Set([...inputs,...primary,...outputs].map(node=>node.id));
  const additional=members.filter(node=>!shown.has(node.id));
  return {inputs,primary,outputs,additional};
}
export function correspondingPorts(model:GuideModel,node:EditorNode,port:EditorPort,direction:'in'|'out') {
  const index=new Map(model.nodes.map(item=>[item.id,item]));
  return model.edges.flatMap(edge=>{
    if(direction==='in'&&edge.to===node.id&&edge.in===port.id){
      const other=index.get(edge.from);
      const peer=other?.outputs.find(output=>output.id===edge.out);
      return other&&peer?[{node:other,port:peer}]:[];
    }
    if(direction==='out'&&edge.from===node.id&&edge.out===port.id){
      const other=index.get(edge.to);
      const peer=other?.inputs.find(input=>input.id===edge.in);
      return other&&peer?[{node:other,port:peer}]:[];
    }
    return [];
  });
}
