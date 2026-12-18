import {isDeepStrictEqual} from 'node:util';
import {createHash} from 'node:crypto';
import type {EditorComponent, EditorEdge, EditorEvidence, EditorNode, EditorPort, EditorRuntime, EditorScalar, EditorSetting, EditorSource, WorkflowEditorModel} from '../../shared/workflow-editor.ts';
import {projectHash,readText,safePath} from './files.ts';
import {SourceGraph,type GraphNode,type GraphExtraction} from './source-graph.ts';
import {diagramCatalog} from './diagram-operators.ts';
import {WorkflowVerifier,type WorkflowVerification} from './workflow-verification.ts';
import {evidenceMatches} from './tool-evidence.ts';
import {readWorkflowTable} from './workflow-table.ts';
import {inspectLegacyHelpers} from './legacy-helper-syntax.ts';
import {dirname,posix} from 'node:path';

export const editorDigest = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');
export const editorConflict = (message: string) => Object.assign(new Error(message), {statusCode:409});
export const editorRevision = (project: string, entry: string, runtime: EditorRuntime) =>
  editorDigest(JSON.stringify([project,entry,runtime.version,runtime.parser]));

// Match the saved project before linking output names. Different entry files can
// declare identically named outputs, even within a single project.
export function verificationRevision(check?:WorkflowVerification) {
  const identity=check?.identity;
  const entry=check?.identityRequest?.entry??check?.execution?.entry;
  if(!identity||!entry||!check?.execution||(identity.parser!=='v1'&&identity.parser!=='v2'))return;
  for(const run of [check.execution,check.observation?.execution]){
    if(run?.entry!==undefined&&run.entry!==entry)return;
  }
  return editorRevision(identity.projectHash,entry,{version:identity.version,parser:identity.parser});
}

export interface Span {start: number; end: number; text: string; type: string; key?: string; value?: Span; singleListItem?: Span; memberPath?: string[]; callSelection?: {start:number;end:number;names:string[]}}
export interface EditorGraphNode extends GraphNode {
  editor_owner?: string;
  editor_value?: Span;
  editor_direct?: boolean;
  editor_single_alias?: string;
  editor_chain?: {parameter:string; stages:[number,number][]}|null;
  receiver?: Span;
  pipe_input?: Span;
  pipe_result?: Span;
  pipe_shadowed?: boolean;
  method?: Span;
  method_line?: number;
  args?: Span[];
  argumentList?: Span;
  closure?: Span;
  statement?: Span;
  binding?: string;
  set_name?: string;
  set_line?: number;
  destructuredPosition?: number;
  callback_literals?: Array<{label:string;span:Span}>;
  simple_projection?: boolean;
  direct?: boolean;
  normalAccess?: boolean;
  standalone?: boolean;
}
interface Endpoint {node: EditorNode; port: EditorPort}
export interface EditorProjection {
  model: WorkflowEditorModel;
  graph: Map<string,EditorGraphNode>;
  sources: Map<string,{node: EditorGraphNode; span: Span}>;
  settingSites: Map<string,{source: EditorSource; json: boolean}>;
  projectHash: string;
}

const identifier = /^[A-Za-z_][\w]*$/;
const dataflowKinds = new Set(['process_definition','workflow_definition']);
const sources = new Set(['fromPath','fromFilePairs','fromList','of','value','empty','from','interval','watchPath','topic']);
const factoryLabels:Record<string,string> = {fromPath:'Find files',fromFilePairs:'Find paired files',fromList:'Read a list',of:'Create input records',value:'Set a reusable value',empty:'Start with an empty stream',from:'Create a stream',interval:'Generate timed values',watchPath:'Watch a path',topic:'Read a topic'};
const factoryReceiver = /^(?:channel|Channel)$/;
const settingValue = /^(?:true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)$/;
const short = (value: string, limit=500) => value.length>limit ? value.slice(0,limit)+'…' : value;

export function scalarSource(text: string): EditorScalar | undefined {
  if (settingValue.test(text)) return JSON.parse(text);
  if (/^"[^"\\$\r\n]*"$/.test(text) || /^'[^'\\\r\n]*'$/.test(text)) return text.slice(1,-1);
  return undefined;
}
function source(n: GraphNode, span?: Span): EditorSource {
  return {path:n.source_file,line:Number(n.source_location?.match(/^L(\d+)/)?.[1])||1,
    start:span?.start??n.start_byte!,end:span?.end??n.end_byte!,sha256:n.source_sha256!};
}
// A chained call starts at its receiver, which can be many lines above the operator.
function operatorSource(n:EditorGraphNode):EditorSource|undefined {
  return n.method && n.method_line && n.method.text===n.label
    ? {...source(n,n.method),line:n.method_line} : undefined;
}
const order = (a:GraphNode,b:GraphNode) => a.start_byte!-b.start_byte!;
const safeName = (value:unknown):value is string => typeof value==='string' && identifier.test(value);

async function optionalText(cwd: string,path: string) {
  try {return await readText(cwd,path);} catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

/** Top-level JSON values retain byte spans. Duplicate keys cannot be edited safely. */
function jsonSettings(raw: string) {
  const values = JSON.parse(raw);
  if (!values || typeof values!=='object' || Array.isArray(values)) return [];
  const tokens = [...raw.matchAll(/"(?:[^"\\]|\\.)*"|[{}\[\],:]|true|false|null|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g)];
  const entries = new Map<string,{key:string;value:unknown;start:number;end:number;duplicate:boolean}>();
  let depth = 0;
  let offset = 0;
  let byteOffset = 0;
  for (const [index,token] of tokens.entries()) {
    byteOffset += Buffer.byteLength(raw.slice(offset,token.index));
    offset = token.index;
    const value = token[0];
    if (depth===1 && value.startsWith('"') && tokens[index+1]?.[0]===':') {
      const field = tokens[index+2];
      if (!field) continue;
      const key = JSON.parse(value);
      const start = byteOffset+Buffer.byteLength(raw.slice(token.index,field.index));
      const end = start+Buffer.byteLength(field[0]);
      entries.set(key,{key,value:values[key],start,end,duplicate:entries.has(key)});
    }
    if (value==='{' || value==='[') depth++;
    if (value==='}' || value===']') depth--;
  }
  return [...entries.values()];
}

// A preview must show the entire selection. Keep mixed or long lists in Code.
function selectionIds(key:string,value:unknown):string[]|undefined {
  if(!['selected_samples','selected_datasets','selected_sample_ids','selected_dataset_ids','fastp_dataset_ids'].includes(key)||
    !Array.isArray(value)||value.length>20)return;
  if(value.every(id=>typeof id==='string'&&/^(?:DS\d{1,15}|sample[_-][A-Za-z0-9_-]{1,24})$/.test(id)))return value;
}

async function settings(cwd: string,entry: string,extraction: GraphExtraction,config: string|undefined) {
  const settings: EditorSetting[] = [];
  const sites: EditorProjection['settingSites'] = new Map();
  const raw = await optionalText(cwd,'params.json');
  const schemaText = await optionalText(cwd,'nextflow_schema.json');
  let properties: Record<string,{description?:string;default?:unknown;enum?:unknown[]}> = {};
  if (schemaText) {
    try {
      const schema = JSON.parse(schemaText);
      const definitions = {...schema.definitions,...schema.$defs};
      const refs = Array.isArray(schema.allOf) ? schema.allOf : [];
      for (const ref of refs) {
        const name = typeof ref?.$ref==='string' && ref.$ref.match(/^#\/(?:definitions|\$defs)\/([^/]+)$/)?.[1];
        if (name) Object.assign(properties,definitions[name]?.properties);
      }
      Object.assign(properties,schema.properties);
    } catch { /* The raw schema remains available in Code. */ }
  }
  const metadata = (key:string) => {
    const def = Object.hasOwn(properties,key) ? properties[key] : undefined;
    return {description:typeof def?.description==='string'?short(def.description):undefined,
      choices:Array.isArray(def?.enum)?def.enum.filter(isScalar).slice(0,30):undefined};
  };
  if (raw !== undefined) {
    try {
      for (const setting of jsonSettings(raw)) {
        const current = isScalar(setting.value) ? setting.value : undefined;
        const span:EditorSource = {path:'params.json',line:raw.slice(0,Buffer.from(raw).subarray(0,setting.start).toString().length).split('\n').length,start:setting.start,end:setting.end,sha256:editorDigest(raw)};
        const editable = current!==undefined && !setting.duplicate && /^[\w][\w.-]*$/.test(setting.key);
        if(editable)sites.set(setting.key,{source:span,json:true});
        const previewIds=setting.duplicate?undefined:selectionIds(setting.key,setting.value);
        settings.push({key:setting.key,value:current,previewIds,source:span,editable,origin:'Supplied in params.json',scope:setting.duplicate?'Duplicate key. Resolve it in Code.':'Used when Studio runs with project inputs.',...metadata(setting.key)});
      }
    } catch {
      settings.push({key:'params.json',origin:'Invalid JSON',editable:false,scope:'Repair the parameters file in Code.'});
    }
  }
  const known = new Set(settings.map(setting=>setting.key));
  const declarations = extraction.nodes.filter((n): n is EditorGraphNode=>n.type==='editor_setting'&&n.source_file===entry);
  for(const n of declarations) {
    const literal = n.editor_value && scalarSource(n.editor_value.text);
    const editable = !!n.editor_value && literal!==undefined && !known.has(n.label)
      && declarations.filter(declaration=>declaration.label===n.label).length===1
      && config === undefined;
    const span = source(n,n.editor_value);
    if(editable)sites.set(n.label,{source:span,json:false});
    if(!known.has(n.label))settings.push({key:n.label,value:literal,source:span,editable,origin:'Default in workflow source',scope:'Other run overrides can change the effective value.',...metadata(n.label)});
    known.add(n.label);
  }
  for(const [key,def] of Object.entries(properties))if(!known.has(key)){
    settings.push({key,value:isScalar(def.default)?def.default:undefined,origin:'Declared in parameter schema',editable:false,scope:'Inspect the active settings before substituting a schema default.',...metadata(key)});
  }
  if(config!==undefined)settings.push({key:'nextflow.config',origin:'Project configuration',editable:false,
    source:{path:'nextflow.config',line:1,start:0,end:Buffer.byteLength(config),sha256:editorDigest(config)},
    scope:'Profiles and computed settings are resolved by Nextflow. Open Code to inspect them.'});
  return {settings,sites};
}
const isScalar = (value:unknown):value is EditorScalar => value===null ||
  typeof value==='string'||typeof value==='boolean'||typeof value==='number'&&Number.isFinite(value);

export function projectGraph(extraction:GraphExtraction,entry:string,catalog:WorkflowEditorModel['operators'],parser:EditorRuntime['parser']) {
  // A delivery alias names a public port. It does not redefine the local
  // stream of the same name, even if its right side is a call.
  const graph = new Map<string,EditorGraphNode>(extraction.nodes.map((n:EditorGraphNode)=>{
    const delivery=n.type==='call'&&(n.statement?.type==='workflow_emit'||n.statement?.type==='workflow_publish');
    return [n.id,delivery&&n.binding?{...n,binding:undefined}:n];
  }));
  const outgoing = new Map<string,GraphExtraction['edges']>();
  for (const edge of extraction.edges) {
    if(edge.confidence!=='EXTRACTED')continue;
    const related = outgoing.get(edge.source);
    if(related) related.push(edge); else outgoing.set(edge.source,[edge]);
  }
  const relatives = (id:string,relation:string) => {
    const related=(outgoing.get(id)??[]).filter(e=>e.relation===relation).flatMap(e=>graph.get(e.target)??[]).sort(order);
    if(parser!=='v1'||relation!=='emits'||graph.get(id)?.type!=='workflow_definition')return related;
    return related.filter((port,index)=>{
      if(port.editor_value?.text!==port.port_name||port.editor_value?.start!==port.start_byte||
         port.editor_value?.end!==port.end_byte)return true;
      const equivalents=related.filter(candidate=>candidate.port_name===port.port_name);
      const definition=equivalents[1];
      // In an emit section, a bare name followed by its one definition
      // describes one delivery. Leave competing definitions visible.
      return equivalents.length!==2||equivalents[0]!==related[index]||
        !definition.editor_value||definition.editor_value.start===definition.start_byte;
    });
  };
  const registry = new Map(catalog.map(card=>[card.name,card]));
  const workflows = [...graph.values()].filter(n=>n.type==='workflow_definition');
  const root = workflows.find(n=>n.source_file===entry&&n.label==='<entry>');
  const scopes:WorkflowEditorModel['scopes'] = [];
  const nodes:EditorNode[] = [];
  const edges:EditorEdge[] = [];
  const pipeIssues:string[] = [];
  const pipeIssue=(n:EditorGraphNode,reason:string)=>{
    const message=`Pipe to ${n.label}: ${reason}. Open Code to inspect this connection.`;
    pipeIssues.push(short(`${n.source_file} · line ${source(n).line} · ${message}`));
    return message;
  };
  const inputs = new Map<string,{node:EditorGraphNode;span:Span}>();
  for(const scope of workflows) {
    const readOnlyReason=scope.editor_callback_source_only===true
      ? 'This workflow contains a callback Studio could only read as source. Open Code to edit it.'
      : undefined;
    const members = [...graph.values()].filter(n=>n.editor_owner===scope.id);
    const calls = members.filter(n=>n.type==='call').sort(order);
    const callsBySpan = new Map(calls.map(call=>[`${call.start_byte}:${call.end_byte}`,call]));
    for(const call of calls)if(call.pipe_result)callsBySpan.set(`${call.pipe_result.start}:${call.pipe_result.end}`,call);
    const receiverCall = (span?:Span) => span&&callsBySpan.get(`${span.start}:${span.end}`);
    const bindings = [...members.filter(n=>n.type==='editor_binding'),...calls.flatMap(n=>{
      if(n.set_name)return [{...n,label:n.set_name,editor_direct:true}];
      if((!n.direct&&!n.pipe_result)||!Array.isArray(n.destructured_outputs))return [];
      return n.destructured_outputs.flatMap((label:unknown,destructuredPosition:number)=>safeName(label)?[{...n,label,editor_direct:true,destructuredPosition}]:[]);
    })];
    for(const n of calls)if(n.editor_single_alias){
      const name=n.editor_single_alias;
      const declarations=relatives(n.id,'calls');
      const locals=bindings.filter(binding=>binding.label===name);
      const unique=declarations.length===1&&relatives(declarations[0].id,'emits').length===1
        &&locals.length===1&&!relatives(scope.id,'takes').some(port=>port.port_name===name);
      if(!unique){
        // Keep a shadowing definition so a similarly named input cannot be
        // selected by fallback lookup when the component result is ambiguous.
        for(const binding of locals)if(binding.id===n.id)binding.editor_direct=false;
        pipeIssues.push(short(n.source_file+' · line '+source(n).line+' · Cannot resolve ('+name+') from '+n.label+
          '. This connection needs one declared output and an unambiguous local name. Open Code to inspect it.'));
      }
    }
    const scopeNodes:EditorNode[] = [];
    const invocation = new Map<string,EditorNode>();
    const outputNodes = [
      ...relatives(scope.id,'emits'),...relatives(scope.id,'publishes'),
    ];
    const available = [...graph.values()].filter(n=>n.source_file===scope.source_file &&
      (dataflowKinds.has(n.type)&&n.label!=='<entry>' || n.type==='import'))
      .map(n=>({label:n.label,target:n.type==='import'?relatives(n.id,'aliases')[0]:n}));
    const components:EditorComponent[] = available.filter(item=>item.target&&item.target.confidence==='EXTRACTED'
        && item.target.id!==scope.id && dataflowKinds.has(item.target.type)&&safeName(item.label)
        && available.filter(other=>other.label===item.label).length===1)
      .map(({label,target})=>{
        const incoming=relatives(target.id,'takes'),outgoing=relatives(target.id,'emits');
        return {id:target.id+':'+label,label,symbol:label,family:/\b(?:nf-core|nfcore)\b/i.test(target.source_file)?'nf-core':/\bizs\b/i.test(target.source_file)?'IZS':'Local',
          source:source(target),input:incoming.length===1?incoming[0].contract:undefined,
          output:outgoing.length===1?outgoing[0].contract:undefined};
      });
    scopes.push({id:scope.id,label:scope.label==='<entry>'?scope.source_file:scope.label,source:source(scope),components,readOnlyReason});
    const add=(n:EditorGraphNode,kind:EditorNode['kind'],label:string,detail?:string):EditorNode=>{
      const node:EditorNode={id:n.id,scope:scope.id,label,symbol:n.label,kind,source:source(n),detail,inputs:[],outputs:[]};
      scopeNodes.push(node);
      return node;
    };
    for(const n of relatives(scope.id,'takes')) {
      const node = add(n,'input',n.port_name??n.label);
      node.outputs.push({id:'self',label:n.port_name??n.label,expression:safeName(n.port_name)?n.port_name:undefined,contract:n.contract,carrier:'unknown'});
    }
    // A closure declaration does not itself produce a channel. Each invocation
    // gets its own operator instances, even when both share the same source spans.
    const closures=bindings.filter(b=>b.editor_direct&&b.editor_value?.type==='closure');
    const instances=new Map<string,{call:EditorGraphNode;definition:EditorGraphNode;result:boolean}>();
    const invoked=new Set<string>();
    const localIssue=(call:EditorGraphNode,reason:string)=>{
      const message=short('Local closure '+call.label+' on line '+source(call).line+': '+reason+'. Open Code to inspect the connection.');
      pipeIssues.push(call.source_file+' · '+message);
      return message;
    };
    const displayed=closures.length?calls.flatMap((call):EditorGraphNode[]=>{
      // A call in a closure definition only belongs to an invocation. Do not
      // draw its body as a separate, unconditional part of this workflow.
      if(closures.some(b=>b.start_byte!<call.start_byte!&&call.end_byte!<=b.end_byte!))return [];
      const defs=closures.filter(b=>b.label===(call.receiver?.text??call.label));
      if(!defs.length||call.pipe_input)return [call];
      // A lookup inside map { ... }, branch { ... } or another operator
      // callback works on a record. It is not a workflow-level channel call.
      if(!call.statement&&calls.some(owner=>owner.closure&&owner.closure.start<call.start_byte!&&call.end_byte!<owner.closure.end))
        return [call];
      const definition=defs[0],chain=definition.editor_chain;
      invoked.add(definition.label);
      if(call.receiver){
        localIssue({...call,label:definition.label},'cannot trace this indirect invocation');
        return [];
      }
      const reject=(reason:string)=>{localIssue(call,reason);return [];};
      const takes=relatives(scope.id,'takes');
      if(bindings.filter(b=>b.label===call.label).length!==1||takes.some(p=>p.port_name===call.label)||
         available.some(a=>a.label===call.label)||relatives(call.id,'calls').length||definition.end_byte!>call.start_byte!)
        return reject('the definition is ambiguous or shadowed');
      const arg=call.args?.[0];
      if(!chain||!call.statement||call.closure||call.args?.length!==1||arg?.type!=='identifier')
        return reject('cannot trace a single input through this expression');
      const candidates=[...takes.filter(p=>p.port_name===arg.text),...bindings.filter(b=>b.label===arg.text)];
      if(candidates.length!==1||candidates[0].end_byte!>arg.start||candidates[0].editor_direct===false||candidates[0].editor_value?.type==='closure')
        return reject('the input '+arg.text+' has no unique definition');
      const stages=chain.stages.map(([start,end])=>callsBySpan.get(start+':'+end));
      for(const stage of stages){
        if(!stage?.receiver)return reject('an operator could not be resolved');
        const base=stage.receiver.text;
        if(factoryReceiver.test(base)&&sources.has(stage.label)){
          if(bindings.some(b=>b.label===base)||takes.some(p=>p.port_name===base)||chain.parameter===base)
            return reject('the channel factory is shadowed');
        }else if(!registry.has(stage.label))return reject('unknown operator '+stage.label);
      }
      return stages.map((original,index)=>{
        const stage=original!,id=call.id+':local:'+stage.id;
        const clone={...stage,id,statement:call.statement,normalAccess:false,
          binding:index===0?call.binding:undefined,
          receiver:stage.receiver?.text===chain.parameter?arg:stage.receiver};
        graph.set(id,clone);
        instances.set(id,{call,definition,result:index===0});
        return clone;
      });
    }):calls;
    for(const raw of displayed) {
      const declaration=relatives(raw.id,'calls')[0];
      const isComponent=declaration&&dataflowKinds.has(declaration.type);
      // A pipe uses the left expression as a single input, or as the
      // operator receiver. Never synthesize editable argument positions.
      let n=raw;
      if(raw.pipe_input){
        const named=available.filter(item=>item.label===raw.label);
        const operator=!declaration&&!named.length&&(registry.has(raw.label)||raw.set_name);
        let reason;
        if(raw.pipe_shadowed||bindings.some(b=>b.label===raw.label)||named.length>1)reason='ambiguous or shadowed target';
        else if(isComponent&&(relatives(declaration.id,'takes').length!==1||raw.args?.length||raw.closure))reason='expected exactly one component input';
        else if(!isComponent&&!operator)reason='unknown or unsupported target';
        if(reason){
          pipeIssue(raw,reason);
          continue;
        }
        n=isComponent?{...raw,args:[raw.pipe_input]}:{...raw,receiver:raw.pipe_input};
      }
      const isHelper=declaration?.type==='function_definition'&&!!n.statement;
      const factory=!n.pipe_input&&n.receiver&&factoryReceiver.test(n.receiver.text)&&sources.has(n.label) &&
        !bindings.some(binding=>binding.label===n.receiver?.text)&&!relatives(scope.id,'takes').some(port=>port.port_name===n.receiver?.text);
      const parameterReceiver=!n.pipe_input&&n.receiver?.memberPath?.[0]==='params'&&!bindings.some(binding=>binding.label==='params');
      const operator=n.receiver&&!parameterReceiver?registry.get(n.label):undefined;
      const customMethod=!!n.statement&&!!n.receiver&&n.normalAccess===true&&!operator&&!factory&&
        (parameterReceiver||calls.some(consumer=>consumer.statement&&registry.has(consumer.label)&&receiverCall(consumer.receiver)===n));
      if(!isComponent&&!isHelper&&!factory&&!operator&&!n.set_name&&!customMethod){
        if(n.direct&&n.statement&&n.standalone) add(n,'code',n.label,'Open Code to inspect unresolved or custom execution: '+n.expression);
        continue;
      }
      if(!n.statement&&!isComponent)continue;
      const label=n.set_name??(isComponent||isHelper?n.label:factory?factoryLabels[n.label]:operator&&operator.label||n.label);
      const node=add(n,isComponent?'component':n.set_name?'binding':isHelper||customMethod?'code':factory?'input':'operator',label,n.expression);
      const instance=instances.get(n.id);
      if(instance){
        node.source=source(instance.call);
        node.definition=source(instance.definition);
        node.detail=instance.call.expression+'\n'+n.expression;
      }
      if(node.kind==='operator')node.operatorSource=operatorSource(n);
      if(node.kind==='operator'||node.kind==='code'){
        const options=(n.args??[]).flatMap(arg=>arg?.key&&arg.value?[{name:arg.key,expression:short(arg.value.text,140)}]:[]);
        if(options.length||n.closure)node.sourceRule={arguments:options.length?options:undefined,body:n.closure?short(n.closure.text,600):undefined};
      }
      invocation.set(n.id,node);
      const binds=!instance && !!n.binding && bindings.filter(binding=>binding.label===n.binding).length===1? n.binding : undefined;
      if(isComponent) {
        node.definition=source(declaration);
        node.declarationName=declaration.label;
        const ports=relatives(declaration.id,'emits');
        const usable=n.direct&&!!n.statement&&calls.filter(c=>c.label===n.label&&!c.receiver).length===1&&safeName(n.label)
          && !bindings.some(binding=>binding.label===n.label)
          && !relatives(scope.id,'takes').some(port=>port.port_name===n.label);
        const selector=usable?n.label+'.out':undefined;
        const taken=relatives(declaration.id,'takes');
        const possibleQueue=n.args?.some(arg=>arg&&arg.type!=='named_argument'&&arg.type!=='integer_literal'&&scalarSource(arg.text)===undefined);
        const destructured=Array.isArray(n.destructured_outputs)&&n.destructured_outputs.length===ports.length?n.destructured_outputs as string[]:undefined;
        for(const [position,port] of ports.entries()){
          const portLabel=port.port_name??String(position);
          const suffix=safeName(portLabel)?'.'+portLabel:`[${position}]`;
          const local=n.editor_single_alias&&!bindings.some(b=>b.id===n.id&&b.editor_direct)?undefined:destructured?.[position];
          const uniquePort=ports.filter(candidate=>candidate.port_name===port.port_name).length===1;
          const expression=safeName(local)&&bindings.filter(binding=>binding.label===local).length===1?local:
            selector&&uniquePort?(ports.length===1&&!safeName(portLabel)?selector:selector+suffix):undefined;
          node.outputs.push({id:port.id,label:portLabel,expression,position,contract:port.contract,carrier:possibleQueue?'unknown':'value'});
        }
        node.expand=declaration.type==='workflow_definition'?declaration.id:undefined;
        if(taken.length===(n.args??[]).length && n.args?.every(arg=>arg&&!arg.key)){
          for(const [position,port] of taken.entries()){
            const id='input-'+position;
            node.inputs.push({id,label:/^\d+$/.test(port.port_name??'')?`Input ${position+1}`:port.port_name??`Input ${position+1}`,position,
              contract:port.contract,expression:n.args[position].text,carrier:'unknown'});
            inputs.set(n.id+':'+id,{node:n,span:n.args[position]});
          }
        }
        node.editable=usable;
        const taskDetails=[...graph.values()].filter(item=>item.editor_owner===declaration.id&&(item.type==='editor_condition'||item.type==='editor_delivery'));
        if(taskDetails.length)node.detail=[node.detail,...taskDetails.map(item=>item.summary)].filter(Boolean).join('\n');
      }else{
        if(isHelper)node.definition=source(declaration);
        const receiver=n.receiver;
        const precedingCall=receiverCall(receiver);
        const component=precedingCall&&n.set_name?relatives(precedingCall.id,'calls')[0]:undefined;
        const emitted=component&&dataflowKinds.has(component.type)?relatives(component.id,'emits'):[];
        const aliases=emitted.length>1&&emitted.every(port=>safeName(port.port_name))&&
          new Set(emitted.map(port=>port.port_name)).size===emitted.length
          ? emitted.map(port=>({name:port.port_name!,source:port.contract??port.label})) : undefined;
        const aliasBundle=n.set_name&&(aliases||precedingCall&&['branch','multiMap'].includes(precedingCall.label)&&precedingCall.branch_labels);
        const labels=((aliasBundle||n.branch_labels)??[]).filter((port:{name:string})=>safeName(port.name)) as Array<{name:string;source:string}>;
        const bundleMix=n.label==='mix'&&!n.args?.length&&!n.closure&&precedingCall?.label==='multiMap'
          ? (precedingCall.branch_labels??[]).filter((port:{name:string})=>safeName(port.name)) as Array<{name:string}>
          : [];
        const multi=!!aliasBundle||['branch','multiMap'].includes(n.label);
        const positional=['branch','multiMap'].includes(n.label)&&(n.direct||!!n.pipe_result)&&Array.isArray(n.destructured_outputs)&&
          n.destructured_outputs.length===labels.length&&labels.length===n.branch_labels?.length&&
          new Set(labels.map(port=>port.name)).size===labels.length;
        node.outputs=multi?labels.map((port,position)=>{
          const local=positional?n.destructured_outputs[position]:undefined;
          return {id:port.name,label:port.name,expression:binds?`${binds}.${port.name}`:
            safeName(local)&&bindings.filter(binding=>binding.label===local).length===1?local:undefined,
          contract:port.source,...(positional?{position}:{})};
        }):
          [{id:'self',label:n.label==='value'?'Reusable value':'Output',expression:binds,
            carrier:factory?n.label==='value'?'value':'queue':['collect','reduce','first','last'].includes(n.label)?'value':'unknown'}];
        if((aliasBundle||bundleMix.length>1)&&receiver){
          for(const port of aliasBundle?labels:bundleMix){
            const id='bundle-'+port.name;
            node.inputs.push({id,label:port.name,expression:receiver.text});
            inputs.set(n.id+':'+id,{node:n,span:receiver});
          }
        }else if(!factory&&n.receiver){
          node.inputs.push({id:'receiver',label:['join','cross','combine','merge','mix','concat'].includes(n.label)?'Left stream':'Input',expression:n.receiver.text});
          inputs.set(n.id+':receiver',{node:n,span:n.receiver});
        }
        for(const [position,arg] of (n.args??[]).entries()){
          if(!arg||arg.key)continue;
          const id='argument-'+position;
          node.inputs.push({id,label:factory?(n.label==='of'?`Item ${position+1}`:position===0?'Source':`Argument ${position+1}`):position===0&&['join','cross','combine','merge','mix','concat'].includes(n.label)?'Right stream':`Argument ${position+1}`,expression:arg.text,position});
          inputs.set(n.id+':'+id,{node:n,span:arg});
        }
        node.editable=!!n.statement && n.normalAccess===true && !!operator?.guided && !n.set_name && bundleMix.length<=1;
        for(const [index,literal] of (n.callback_literals??[]).entries())if(literal.span){
          const id='predicate-'+index;
          node.inputs.push({id,label:literal.label,expression:literal.span.text});
          inputs.set(n.id+':'+id,{node:n,span:literal.span});
        }
        node.template=node.editable && !multi && (!n.closure||n.simple_projection) &&
          !(n.args??[]).some(a=>!a||a.text.length!==a.end-a.start) &&
          (n.args??[]).every(a=>!!a.key ? scalarSource(a.value?.text??'')!==undefined : scalarSource(a.text)!==undefined);
        node.options=node.editable?operator?.options.map(option=>option.key).filter(key=>key==='matchField'?(!n.closure||n.simple_projection):
          n.args?.some(arg=>arg.key===key && scalarSource(arg.value?.text??'')!==undefined) ||
          n.argumentList?.type==='argument_list' && n.argumentList.text.startsWith('(') && n.argumentList.text.endsWith(')') && !n.args?.some(arg=>arg.key===key)):[];
      }
    }
    for(const nested of calls.filter(call=>!call.statement&&registry.has(call.label))){
      const owner=calls.filter(call=>invocation.has(call.id)&&call.closure&&call.closure.start<nested.start_byte!&&nested.end_byte!<call.closure.end).at(-1);
      if(!owner)continue;
      const node=invocation.get(owner.id)!;
      (node.logic??=[]).push({symbol:nested.label,source:operatorSource(nested)??source(nested)});
    }
    for(const n of members.filter(n=>n.type==='editor_condition')){
      const node=add(n,'condition',n.label,n.summary);
      if(n.editor_value){
        node.inputs.push({id:'condition',label:'Condition',expression:n.editor_value.text});
        inputs.set(n.id+':condition',{node:n,span:n.editor_value});
      }
    }
    for(const n of outputNodes){
      const delivery=n.type==='publish'? [...graph.values()].find(d=>d.type==='editor_delivery'&&d.source_file===scope.source_file&&d.label===n.port_name&&!d.editor_owner):undefined;
      const node=add(n,'output',n.port_name??n.label,delivery?.summary??n.contract);
      if(n.editor_value){
        node.inputs.push({id:'delivery',label:n.type==='publish'?'Published stream':'Emitted stream',expression:n.editor_value.text});
        inputs.set(n.id+':delivery',{node:n,span:n.editor_value});
      }
      if(delivery?.editor_value){
        node.inputs.push({id:'destination',label:'Publish path',expression:delivery.editor_value.text});
        inputs.set(n.id+':destination',{node:delivery,span:delivery.editor_value});
      }
    }
    for(const binding of bindings) {
      if(!binding.editor_direct||!binding.editor_value||binding.editor_value.type==='closure'&&invoked.has(binding.label)||scopeNodes.some(node=>graph.get(node.id)?.binding===binding.label))continue;
      const node=add(binding,'binding',binding.label,binding.summary);
      node.inputs.push({id:'value',label:'Defined by',expression:binding.editor_value.text});
      node.outputs.push({id:'self',label:'Value',expression:bindings.filter(n=>n.label===binding.label).length===1?binding.label:undefined,carrier:'unknown'});
      inputs.set(binding.id+':value',{node:binding,span:binding.editor_value});
    }
    const bySpan = new Map<string,EditorNode>();
    for(const node of invocation.values()){
      const instance=instances.get(node.id),stage=graph.get(node.id)!;
      if(instance)bySpan.set(instance.call.id+':'+stage.start_byte+':'+stage.end_byte,node);
      if(!instance||instance.result)bySpan.set(node.source.start+':'+node.source.end,node);
      const pipe=graph.get(node.id)?.pipe_result;
      if(pipe)bySpan.set(`${pipe.start}:${pipe.end}`,node);
    }
    const pick=(node:EditorNode|undefined,value?:string):Endpoint|undefined => {
      if(!node)return;
      const candidates=value===undefined?node.outputs:node.outputs.filter(port=>port.label===value||String(port.position??-1)===value);
      if(candidates.length===1)return {node,port:candidates[0]};
    };
    function checkNamedOutput(component:EditorNode,requested:string,port:EditorPort){
      const declaration=relatives(component.id,'calls')[0];
      if(port.id!=='delivery'||component.kind!=='component'||!component.definition||declaration?.confidence!=='EXTRACTED'||
        component.outputs.some(output=>output.label===requested))return;
      const names=component.outputs.map(output=>output.label).filter(safeName);
      const message=names.length?`${component.symbol} has no declared output named ${requested}. Available names are ${names.join(', ')}.`:
        `${component.symbol} has no declared named outputs. The expression selects ${requested}.`;
      port.diagnostic={message:short(message),definition:component.definition};
    }
    const resolveInput=(span:Span,owner:EditorNode,input:EditorPort):Endpoint|undefined=>{
      const bundlePort=input.id.startsWith('bundle-')?input.id.slice(7):undefined;
      const local=instances.get(owner.id);
      const key=span.start+':'+span.end;
      const direct=(local&&bySpan.get(local.call.id+':'+key))??bySpan.get(key);
      if(direct&&direct!==owner)return pick(direct,bundlePort);
      if(span.callSelection){
        const called=bySpan.get(`${span.callSelection.start}:${span.callSelection.end}`);
        const names=span.callSelection.names;
        if(called?.kind==='operator'&&called!==owner&&names.length===1&&['branch','multiMap'].includes(called.symbol)){
          return pick(called,names[0]);
        }
        if(called?.kind==='component'&&called!==owner&&(names.length===1||names.length===2&&names[0]==='out')){
          if(names.length===2)checkNamedOutput(called,names[1],input);
          return pick(called,names.length===1&&names[0]==='out'?undefined:names.at(-1));
        }
        return;
      }
      const path=(span.memberPath?.join('.')??span.text).match(/^([A-Za-z_]\w*)(?:(\.out)?\.([A-Za-z_]\w*)|(\.out)?\[(\d+)\]|(\.out))?$/);
      if(!path)return;
      const [,base,outName,port,outIndex,index,bundle]=path;
      const explicit=!!(outName||outIndex||bundle);
      const definitions=bindings.filter(binding=>binding.label===base);
      if(definitions.length>1){
        const locations=definitions.map(definition=>definition.set_line
          ? {...source(definition,definition.method),line:definition.set_line}
          : source(definition));
        const lines=[...new Set(locations.map(location=>location.line))].sort((a,b)=>a-b);
        input.diagnostic={message:short(`${base} has multiple source definitions on ${lines.length===1?'line':'lines'} ${lines.join(', ')}. Open Code to identify which definition should supply this input.`),
          definition:locations[0]};
        return;
      }
      const binding=definitions[0];
      const evaluatedAfterMain=owner.kind==='output'||['workflow_emit','workflow_publish'].includes(graph.get(owner.id)?.statement?.type??'');
      if(binding&&(!binding.editor_direct||!evaluatedAfterMain&&binding.end_byte!>span.start))return;
      const matching=scopeNodes.filter(node=>node!==owner&&(evaluatedAfterMain||node.source.end<=span.start)&&
        (binding?((graph.get(node.id)?.binding===base||node.id===binding.id)&&(!explicit||node.kind==='component')):
          ((node.kind==='component'&&node.symbol===base&&(explicit||!port&&!index))||node.kind==='input'&&node.outputs[0]?.expression===base&&!explicit)));
      if(outName&&port&&matching.length===1)checkNamedOutput(matching[0],port,input);
      const found=matching.filter(node=>node.outputs.length);
      if(found.length!==1)return;
      if(binding?.destructuredPosition!==undefined){
        const call=graph.get(found[0].id);
        if(call?.destructured_outputs?.length!==found[0].outputs.length)return;
        return pick(found[0],String(binding.destructuredPosition));
      }
      return pick(found[0],port??index);
    };
    for(const node of scopeNodes){
      for(const port of node.inputs){
        const site=inputs.get(node.id+':'+port.id)!;
        // A singleton list in Channel.from([x]) wraps a value, but still depends
        // on x. Use its identifier for lookup only. Keep the port and edit span intact.
        const item=node.kind==='input'&&port.id==='argument-0'&&(node.symbol==='from'||node.symbol==='fromList')
          ?site.span.singleListItem:undefined;
        const endpoint=resolveInput(item??site.span,node,port);
        if(!endpoint){
          const local=instances.get(node.id);
          if(local&&port.id==='receiver'){
            const message=localIssue(local.call,'could not trace '+site.span.text+' to a unique producer');
            port.diagnostic??={message,definition:node.source};
          }else if(site.node.pipe_input===site.span){
            const message=pipeIssue(site.node,'the source does not identify a unique output');
            port.diagnostic??={message,definition:node.source};
          }else if(node.kind==='component'&&!port.diagnostic&&
            !/^params(?:\.|\[)/.test(site.span.text)&&
            (['identifier','member_expression','subscript_expression'].includes(site.span.type)||
             (site.span.text.includes('?')&&!['string','string_literal'].includes(site.span.type))||
             /^\[\s*[A-Za-z_]/.test(site.span.text))){
            port.diagnostic={message:short('No unique producer for this expression in the workflow. Open Code to inspect the input.'),
              definition:node.source};
          }
          continue;
        }
        if(endpoint.port.carrier)port.carrier=endpoint.port.carrier;
        const editable=!readOnlyReason&&!instances.has(node.id)&&!instances.has(endpoint.node.id)&&!site.node.pipe_input&&!!endpoint.port.expression && (node.kind==='component'&&node.editable===true||node.kind==='operator'&&node.editable===true||node.kind==='output');
        edges.push({id:`${node.id}:${port.id}`,from:endpoint.node.id,out:endpoint.port.id,to:node.id,in:port.id,editable});
      }
      if(readOnlyReason){
        node.editable=false;
        node.template=false;
        node.options=[];
      }
      if(node.kind==='operator'&&!edges.some(edge=>edge.to===node.id&&edge.in==='receiver')){
        node.editable=false;
        node.template=false;
        node.options=[];
      }
    }
    nodes.push(...scopeNodes);
  }
  return {graph,nodes,edges,scopes,root:root?.id,sources:inputs,pipeIssues};
}

export function observedDeliveryNodes(nodes:EditorNode[],scopes:WorkflowEditorModel['scopes'],workflow:string,port:string) {
  const owners=new Set(scopes.filter(scope=>scope.label===workflow).map(scope=>scope.id));
  const aliases=nodes.filter(node=>node.kind==='component'&&node.symbol===workflow&&node.expand);
  if(aliases.length===1)owners.add(aliases[0].expand!);
  return nodes.filter(node=>node.kind==='output'&&node.label===port&&owners.has(node.scope));
}

// Preserve a short positional identifier when large nested lists cannot be displayed.
// Do not treat a tuple's first field as proof of sample ownership.
export function editorRecordPreview(row:unknown){
  const rendered=JSON.stringify(row);
  if(rendered&&rendered.length<=2400)return row;
  const omitted='Record exceeds the preview limit.';
  if(Array.isArray(row)&&row.length>1&&typeof row[0]==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/.test(row[0]))
    return [row[0],omitted];
  return omitted;
}

// This is an editor projection only. Never promote a partial check, change
// the stored verdict, or borrow rows from a different launch of the same code.
type SavedCheck=WorkflowVerification & {sessionId?:string;stale?:boolean};
export function editorObservation(latest:SavedCheck|undefined,lookup:(session:string,id:string)=>SavedCheck|undefined){
  if(!latest?.sessionId||!latest.execution?.id||latest.stale||latest.observation||
     latest.evidenceUse!=='reused'||!latest.freshness?.reusable||!latest.receiptIds?.length)return latest;
  const prior=lookup(latest.sessionId,latest.execution.id);
  if(!prior||prior.stale||prior.sessionId!==latest.sessionId||prior.execution?.id!==latest.execution.id||
     !prior.freshness?.reusable||prior.evidenceUse==='last_observed'||prior.observation?.status!=='OBSERVED'||
     !latest.receiptIds.every(id=>prior.receiptIds?.includes(id))||
     !verificationRevision(latest)||verificationRevision(latest)!==verificationRevision(prior)||
     !isDeepStrictEqual(prior.identity,latest.identity)||!isDeepStrictEqual(prior.identityRequest,latest.identityRequest)||
     !isDeepStrictEqual(prior.outputContract,latest.outputContract))return latest;
  return {...latest,observation:prior.observation,receiptIds:prior.receiptIds};
}

export function diagramEvidence(verification:WorkflowVerification|undefined,nodes:EditorNode[],scopes:WorkflowEditorModel['scopes'],fresh:boolean):EditorEvidence|undefined {
  if(!verification?.execution)return;
  const observation=verification.observation;
  const outputs:EditorEvidence['outputs']=[];
  for(const observed of observation?.observations??[]){
    if(typeof observed?.workflow!=='string'||typeof observed?.output!=='string'||!Array.isArray(observed.values))continue;
    const targets=observedDeliveryNodes(nodes,scopes,observed.workflow,observed.output);
    const rows: unknown[]=[];
    for(const row of observed.values.slice(0,40)){
      rows.push(editorRecordPreview(row));
    }
    outputs.push({node:targets.length===1?targets[0].id:undefined,workflow:observed.workflow,port:observed.output,count:observed.values.length,
      complete:observation.status==='OBSERVED'&&observation.observationCoverage?.complete===true,rows});
  }
  const observationDetail=observation?.detail??observation?.blockingIssue?.detail;
  const finding=verification.repairFindings?.find(item=>item.status==='FAIL')?.detail??verification.execution.findings?.find(item=>item.status==='FAIL')?.detail;
  return {freshness:fresh?'current':'earlier',scope:short(verification.scope??'',350),native:verification.executionStatus??verification.execution.status,mode:verification.execution.mode,
    verdict:verification.status,finding:finding?short(finding,450):undefined,
    observation:observation?.status??'NOT_RUN',behavior:fresh&&verification.complete?'PASS':verification.coverageStatus==='FAIL'?'FAIL':'UNVERIFIED',
    observationDetail:typeof observationDetail==='string'?short(observationDetail,450):undefined,
    receipts:verification.receiptIds??[],outputs};
}

// Follow only explicit input edges across uniquely called workflow boundaries.
// A second caller, a transformation or an ambiguous argument invalidates the preview.
function tablePathArgument(projection:ReturnType<typeof projectGraph>,reader:EditorNode) {
  let target=reader.id,port='receiver',foundFactory=false;
  for(let hops=0;hops<=8;hops++){
    const wires=projection.edges.filter(edge=>edge.to===target&&edge.in===port);
    if(!wires.length)return foundFactory?projection.sources.get(target+':'+port)?.span:undefined;
    if(wires.length!==1)return;
    const input=projection.nodes.find(node=>node.id===wires[0].from);
    if(input?.kind!=='input')return;
    const source=projection.graph.get(input.id);
    if(source?.label==='fromPath'){
      // The workflow may take an already opened channel, or the path itself.
      if(foundFactory||input.inputs.length!==1)return;
      foundFactory=true;
      target=input.id;
      port=input.inputs[0].id;
      continue;
    }
    if(source?.type!=='take'||!safeName(source.port_name))return;
    const parents=projection.nodes.filter(node=>node.expand===input.scope);
    if(parents.length!==1)return;
    const matches=parents[0].inputs.filter(p=>p.label===source.port_name);
    if(matches.length!==1||matches[0].diagnostic)return;
    target=parents[0].id;
    port=matches[0].id;
  }
}

async function tablePreviews(cwd:string,projection:ReturnType<typeof projectGraph>,visibleSettings:EditorSetting[]) {
  const tables:WorkflowEditorModel['tables']=[];
  let declaredKey: string|undefined;
  try{
    const schema=JSON.parse(await optionalText(cwd,'assets/schema_input.json')??'null');
    const candidates=Object.entries(schema?.items?.properties??{}).filter(([,col]:[string,any])=>col?.meta?.id===true||col?.meta?.id==='id'||Array.isArray(col?.meta)&&col.meta.includes('id')).map(([name])=>name);
    if(candidates.length===1)declaredKey=candidates[0];
  }catch{ /* The table preview can still show columns without a declared identity. */ }
  for(const node of projection.nodes.filter(node=>node.symbol==='splitCsv').slice(0,12)){
    const spec=projection.graph.get(node.id);
    if(spec?.args?.find(arg=>arg.key==='header')?.value?.text!=='true')continue;
    const arg=tablePathArgument(projection,node);
    if(!arg)continue;
    const options=spec.args.find(arg=>arg.key==='sep');
    const delimiter=options?.value?.text===String.raw`'\t'`||options?.value?.text===String.raw`"\t"`?'\t':options?.value?scalarSource(options.value.text):',';
    const key=arg.text.match(/^params\.([A-Za-z_]\w*)$/)?.[1];
    const input=key?visibleSettings.find(setting=>setting.key===key)?.value:scalarSource(arg.text);
    if(typeof delimiter!=='string'||[...delimiter].length!==1||typeof input!=='string'||input.startsWith('/')||/[*?{}\[\]$]|:\/\//.test(input))continue;
    try{
      // fromPath resolves local relative paths against the invocation directory.
      const file=posix.normalize(input);
      if(dirname(file).split('/').includes('..'))continue;
      const rows=readWorkflowTable(await readText(cwd,file),delimiter);
      tables.push({node:node.id,path:file,columns:rows.columns,key:declaredKey&&rows.columns.includes(declaredKey)?declaredKey:undefined,count:rows.length,
        rows:rows.slice(0,20).map(row=>Object.fromEntries(Object.entries(row).map(([field,value])=>[field,short(value)])))});
    }catch{ /* Dynamic, missing or invalid sources stay visible in the graph without rows. */ }
  }
  return tables;
}

export async function inspectEditor(cwd:string,entry:string,runtime:EditorRuntime,verification?:(WorkflowVerification & {stale?:boolean}),localWorkerState?:string):Promise<EditorProjection> {
  if(!entry.endsWith('.nf'))throw Error('Choose a Nextflow source file.');
  await safePath(cwd,entry);
  const worker=new SourceGraph(cwd);
  const config=await optionalText(cwd,'nextflow.config');
  const result=await worker.query({entry,structureOnly:true,editor:true,parser:runtime.parser,export:true}).finally(()=>worker.close());
  const extraction=result.extraction??{nodes:[],edges:[],issues:[],files:[]};
  const inspectedSources=await Promise.all(extraction.files.map(async file=>{
    const text=await readText(cwd,file.path);
    if(editorDigest(text)!==file.sha256)throw editorConflict('Source changed during inspection. Refresh the workflow.');
    return {...file,text};
  }));
  const typedSources=inspectedSources.map(file=>file.text);
  const typed=[config??'',...typedSources].some(text=>/^\s*nextflow\.enable\.types\s*=\s*true\b/m.test(text));
  const changedTyping=!!config && /\bincludeConfig\b|\benable\.types\s*=\s*(?!true\b|false\b)\S/.test(config);
  const typing=runtime.parser==='v1'?'legacy':typed?'typed':changedTyping?'unresolved':'legacy';
  const operators=(await diagramCatalog(runtime.version,typing!=='legacy')).map(card=>typing==='unresolved'?{...card,guided:false}:card);
  const projection=projectGraph(extraction,entry,operators,runtime.parser);
  const {settings:visibleSettings,sites}=await settings(cwd,entry,extraction,config);
  const tables=await tablePreviews(cwd,projection,visibleSettings);
  const hash=await projectHash(cwd);
  const revision=editorRevision(hash,entry,runtime);
  if(verificationRevision(verification)!==revision)verification=undefined;
  let fresh=false;
  if(verification&&!verification.stale&&verification.evidenceUse!=='last_observed'&&verification.freshness?.reusable&&verification.identityRequest?.entry===entry){
    const request=verification.identityRequest;
    const verifier=new WorkflowVerifier({cwd,state:localWorkerState??cwd,entry,...runtime,localWorkerState,goal:request.goal,paramsFile:request.paramsFile,runtime:request.runtime});
    try {fresh=evidenceMatches(verification.identity,await verifier.captureIdentity(request.mode,request.parameters,request.instrumentation,request.checks));}
    catch { /* An unavailable identity leaves the saved records unqualified. */ }
  }
  const helperFiles=new Set(extraction.issues.filter(issue=>issue.kind==='partial_parse'&&issue.legacyHelperBodiesOnly===true).map(issue=>issue.file));
  const helpers=runtime.parser==='v1'?inspectedSources.filter(file=>helperFiles.has(file.path)):[];
  const helperResults=await inspectLegacyHelpers(runtime.version,helpers);
  const verdicts=new Map(helpers.map(file=>[file.path,helperResults.get(file.sha256)]));
  const issues:string[]=[...projection.pipeIssues],sourceNotes:string[]=[];
  for(const issue of extraction.issues){
    const verdict=issue.kind==='partial_parse'?verdicts.get(issue.file):undefined;
    if(runtime.parser==='v1'&&issue.kind==='partial_parse'&&issue.legacyIncludeLines?.length){
      const location=issue.legacyIncludeLines.length===1?'line':'lines';
      sourceNotes.push(`${issue.file} · ${location} ${issue.legacyIncludeLines.join(', ')} · Legacy addParams include syntax. Open Code to inspect the module settings.`);
    }else if(verdict?.status==='PARSED'){
      sourceNotes.push(`${issue.file} · Legacy helper syntax accepted. Open the source to inspect its body.`);
    }else if(verdict?.status==='ERROR'){
      issues.push(short(`${issue.file} · line ${verdict.line}, column ${verdict.column} · Legacy syntax error. ${verdict.message}`));
    }else{
      issues.push(short([issue.file,issue.line&&`line ${issue.line}`,issue.detail??issue.kind].filter(Boolean).join(' · ')));
    }
  }
  if(result.detail&&!result.extraction)issues.push(short(result.detail));
  if(!projection.root&&projection.scopes.length)issues.push('Choose a named workflow to inspect. This file has no resolved entry workflow.');
  const model:WorkflowEditorModel={entry,runtime,typing,revision,root:projection.root??projection.scopes[0]?.id,
    scopes:projection.scopes,nodes:projection.nodes,edges:projection.edges,settings:visibleSettings,tables,operators,issues,
    sourceNotes:sourceNotes.length?sourceNotes:undefined,
    evidence:diagramEvidence(verification,projection.nodes,projection.scopes,fresh)};
  return {model,graph:projection.graph,sources:projection.sources,settingSites:sites,projectHash:hash};
}
