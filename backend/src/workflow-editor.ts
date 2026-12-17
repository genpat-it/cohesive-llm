import {randomUUID} from 'node:crypto';
import {constants} from 'node:fs';
import {lstat,mkdir,mkdtemp,open,rename,rm} from 'node:fs/promises';
import {dirname,posix,resolve} from 'node:path';
import type {EditorComponent,EditorDraft,EditorEvidence,EditorNode,EditorOperation,EditorPort,EditorRuntime,EditorSource} from '../../shared/workflow-editor.ts';
import {files,openProjectFile,projectHash,projectHashWithFile,readText,safePath} from './files.ts';
import {groovyLiteral,matchClosure,operatorSuffix,scalar,validateOption} from './diagram-operators.ts';
import {diagramEvidence,editorConflict,editorDigest,editorRevision,inspectEditor,scalarSource,type EditorProjection,type Span} from './workflow-editor-model.ts';
import type {WorkerRequest} from './worker.ts';
import type {WorkflowVerification} from './workflow-verification.ts';

type Edit = {source:EditorSource;text:string};
type DraftState = 'draft'|'applying'|'applied'|'undoing'|'undone'|'conflicted';
interface StoredDraft {view:EditorDraft;before:string;after:string;state:DraftState;appliedRevision?:string;parent?:string}
interface DraftStore {
  artifact(project:string,kind:string):unknown;
  saveArtifact(project:string,kind:string,data:unknown):void;
}
type Launch = (request:WorkerRequest,emit:(kind:string,data:unknown)=>void,signal?:AbortSignal)=>Promise<any>;
const checkJournal = 'editor_journal';
const lastEdit = 'editor_last_edit';
const kind = (id:string) => 'editor_draft_'+id;
const approvedName = /^[A-Za-z_]\w*$/;

function modify(path:EditorSource,span:Span,text:string):Edit {
  return {source:{...path,start:span.start,end:span.end},text};
}
// A bare delivery name is both the public port and its value. Replacing the
// value alone would silently rename the port or disconnect its consumers.
function replaceStream(node:EditorNode,span:Span,expression:string):Edit {
  const bare=node.kind==='output'&&span.start===node.source.start&&span.end===node.source.end;
  if(!bare||span.text===expression)return modify(node.source,span,expression);
  if(!approvedName.test(node.label)||node.label!==span.text)throw Error('Name this output in Code before changing its connection.');
  return modify(node.source,span,node.label+' = '+expression);
}
function at(text:Buffer,start:number,end:number) {return text.subarray(start,end).toString('utf8');}
function regex(word:string) {return new RegExp(`\\b${word}\\b`,'g');}

function fileChanges(raw:string,edits:Edit[]) {
  const bytes=Buffer.from(raw);
  const merged=[...edits].sort((a,b)=>a.source.start-b.source.start||a.source.end-b.source.end);
  const first=merged[0].source.start,last=merged.at(-1)!.source.end;
  const sha=editorDigest(raw);
  let cursor=first,after='';
  for(const edit of merged){
    const {sha256,start,end,path}=edit.source;
    if(path!==merged[0].source.path||sha256!==sha||start<cursor||end<start||end>bytes.length)throw editorConflict('The source span changed. Open a fresh draft.');
    after+=at(bytes,cursor,start)+edit.text;
    cursor=end;
  }
  return {before:at(bytes,first,last),after,updated:at(bytes,0,first)+after+at(bytes,last,bytes.length),
    source:{...merged[0].source,line:at(bytes,0,first).split('\n').length,start:first,end:last}};
}

function downstream(projection:EditorProjection,start:string[]) {
  const affected=new Set(start),seen=new Set(start.map(id=>id+':')),queue=start.map(id=>({id,out:undefined as string|undefined}));
  const push=(id:string,out?:string)=>{
    const key=id+':'+(out??'');
    if(!seen.has(key)){seen.add(key);affected.add(id);queue.push({id,out});}
  };
  for(let i=0;i<queue.length;i++){
    const step=queue[i];
    for(const edge of projection.model.edges)if(edge.from===step.id&&(!step.out||edge.out===step.out))push(edge.to);
    const node=projection.model.nodes.find(node=>node.id===step.id);
    if(node?.kind==='output'){
      for(const parent of projection.model.nodes.filter(parent=>parent.expand===node.scope)){
        const port=parent.outputs.find(port=>port.label===node.label);
        if(port)push(parent.id,port.id);
      }
    }
  }
  return projection.model.nodes.filter(node=>affected.has(node.id)&&node.kind==='output').map(node=>({id:node.id,label:node.label}));
}

function findNode(projection:EditorProjection,id:string) {
  const node=projection.model.nodes.find(item=>item.id===id);
  if(!node)throw Error('Choose a resolved workflow step.');
  const reason=projection.model.scopes.find(scope=>scope.id===node.scope)?.readOnlyReason;
  if(reason)throw Error(reason);
  return node;
}
function findInput(projection:EditorProjection,node:EditorNode,input:string) {
  const result=projection.sources.get(node.id+':'+input);
  if(!result)throw Error('This input opens in Code.');
  return result;
}
function findComponent(projection:EditorProjection,scope:string,id:string) {
  const component=projection.model.scopes.find(item=>item.id===scope)?.components.find(item=>item.id===id);
  if(!component)throw Error('Choose a unique, in-scope component.');
  return component;
}
function outbound(projection:EditorProjection,from:string,port:string,destination:EditorNode,position:number) {
  const producer=findNode(projection,from), output=producer.outputs.find(item=>item.id===port);
  const declared=projection.graph.get(producer.id);
  const afterMain=destination.kind==='output' || ['workflow_emit','workflow_publish'].includes(projection.graph.get(destination.id)?.statement?.type??'');
  const producerInMain=!['workflow_emit','workflow_publish'].includes(declared?.statement?.type??'');
  if(producer.scope!==destination.scope||producer.id===destination.id||producer.source.path!==destination.source.path||
    (declared?.statement?.end??producer.source.end)>position&&!(afterMain&&producerInMain)||!output?.expression) {
    throw Error('Choose a named output defined earlier in this workflow.');
  }
  return {producer,output,expression:output.expression};
}
function componentPorts(projection:EditorProjection,component:EditorComponent) {
  const declaration=component.id.slice(0,component.id.lastIndexOf(':'));
  const related=(relation:string)=>[...projection.graph.values()].filter(n=>n.editor_owner===declaration&&n.type===relation).sort((a,b)=>a.start_byte!-b.start_byte!);
  return {inputs:related('take'),outputs:related('emit')};
}

function proveCompatibility(output:EditorPort,input:EditorPort) {
  const shape=(contract?:string)=>{
    if(!contract)return;
    const tokens=[...contract.matchAll(/\b(path|file|val|env|stdin|stdout|eval)\s*\(/g)].map(match=>match[1]==='file'?'path':match[1]);
    return /^\s*tuple\b/.test(contract)?tokens.length:tokens.length===1?1:undefined;
  };
  const expected=shape(input.contract),actual=shape(output.contract);
  if(expected!==undefined&&actual!==undefined&&expected!==actual)
    throw Error(`The selected output declares ${actual} fields and the destination declares ${expected}. Open both ports in Code to adapt the record.`);
}

function lineIndent(raw:string,byte:number) {
  const prefix=at(Buffer.from(raw),0,byte);
  const indent=prefix.slice(prefix.lastIndexOf('\n')+1);
  if(!/^[\t ]*$/.test(indent))throw Error('Choose a statement on its own line. Edit inline statements in Code.');
  return indent;
}

async function proposal(cwd:string,p:EditorProjection,operation:EditorOperation):Promise<{edits:Edit[];summary:string;start:string[]}> {
  if(!operation||typeof operation!=='object')throw Error('Choose a diagram edit.');
  if(operation.kind==='setting'){
    const setting=p.settingSites.get(operation.key);
    const model=p.model.settings.find(item=>item.key===operation.key);
    const value=scalar(operation.value);
    if(!model||!setting||!model.editable)throw Error('This setting opens in Code.');
    if(model.value!==null&&typeof value!==typeof model.value)throw Error('Keep the declared setting type.');
    if(model.choices?.length&&!model.choices.some(item=>item===value))throw Error('Choose a value from the declared schema.');
    return {edits:[{source:setting.source,text:setting.json?JSON.stringify(value):groovyLiteral(value)}],
      summary:`Change ${operation.key}`,start:p.model.nodes.filter(node=>node.scope===p.model.root).map(node=>node.id)};
  }
  if(operation.kind==='importComponent'){
    const scope=p.model.scopes.find(scope=>scope.id===operation.scope);
    const alias=operation.alias||operation.symbol;
    if(!scope||typeof operation.symbol!=='string'||typeof alias!=='string'||!approvedName.test(operation.symbol)||!approvedName.test(alias)||operation.path===scope.source.path)
      throw Error('Choose a process or workflow name and distinct alias from another project file.');
    if(scope.readOnlyReason)throw Error(scope.readOnlyReason);
    const target=await inspectEditor(cwd,operation.path,p.model.runtime);
    if(target.projectHash!==p.projectHash)throw editorConflict('The project changed while inspecting the component source.');
    const declarations=[...target.graph.values()].filter(node=>node.source_file===operation.path&&node.label===operation.symbol&&
      ['workflow_definition','process_definition'].includes(node.type)&&node.confidence==='EXTRACTED');
    if(declarations.length!==1)throw Error('The component file must contain one exactly named, resolved declaration.');
    const local=[...p.graph.values()].filter(node=>node.source_file===scope.source.path);
    if(local.some(node=>node.label===alias&&['import','process_definition','function_definition','workflow_definition'].includes(node.type)))
      throw Error('Choose a new alias. This name is already in scope.');
    const first=local.filter(node=>['process_definition','function_definition','workflow_definition'].includes(node.type)).sort((a,b)=>a.start_byte!-b.start_byte!)[0];
    const position=first.start_byte!;
    const indentation=lineIndent(await readText(cwd,scope.source.path),position);
    const relative=posix.relative(posix.dirname(scope.source.path),operation.path);
    const from=relative.startsWith('.')?relative:'./'+relative;
    const name=alias===operation.symbol?alias:`${operation.symbol} as ${alias}`;
    return {edits:[{source:{...scope.source,start:position,end:position},text:`include { ${name} } from ${groovyLiteral(from)}\n${indentation}`}],
      summary:`Import ${operation.symbol} as ${alias}`,start:[]};
  }
  if(operation.kind==='insertOperator'||operation.kind==='operator'){
    const edge=operation.kind==='insertOperator'?p.model.edges.find(item=>item.id===operation.edge):undefined;
    if(operation.kind==='insertOperator'&&!edge?.editable)throw Error('Choose a resolved stream connection.');
    const node=findNode(p,operation.kind==='operator'?operation.node:edge!.to);
    const operator=p.model.operators.find(card=>card.name===operation.operator&&card.guided);
    if(!operator)throw Error('This operator form opens in Code for this runtime.');
    const peer=operation.other && outbound(p,operation.other.node,operation.other.port,node,node.source.start).expression;
    const suffix=operatorSuffix(operator,operation.fields,peer);
    if(operation.kind==='operator'){
      const raw=p.graph.get(node.id)!;
      if(!node.template||!raw.receiver||!node.editable)throw Error('This operator contains custom logic. Edit its code or make a smaller option change.');
      return {edits:[{source:{...node.source,start:raw.receiver.end},text:suffix}],summary:`Use ${operator.name} on this stream`,start:[node.id]};
    }
    const producer=p.model.nodes.find(item=>item.id===edge!.from)!;
    const site=findInput(p,node,edge!.in);
    const endpoint=outbound(p,producer.id,edge!.out,node,site.span.start);
    return {edits:[replaceStream(node,site.span,endpoint.expression+suffix)],summary:`Insert ${operator.name} on this connection`,start:[node.id]};
  }
  if(operation.kind==='insertComponent'||operation.kind==='addComponent'){
    const edge=operation.kind==='insertComponent'?p.model.edges.find(item=>item.id===operation.edge):undefined;
    if(operation.kind==='insertComponent'&&!edge?.editable)throw Error('Choose a resolved stream connection.');
    const anchor=findNode(p,edge?.to??(operation.kind==='addComponent'?operation.from:''));
    const component=findComponent(p,anchor.scope,operation.component);
    if(operation.kind==='addComponent'&&operation.scope!==anchor.scope)throw Error('Choose a source in this workflow.');
    const {inputs,outputs}=componentPorts(p,component);
    if(inputs.length!==1||outputs.length!==1)throw Error('This component needs explicit input and output mapping in Code.');
    if(p.model.nodes.some(node=>node.scope===anchor.scope&&node.symbol===component.symbol&&node.kind==='component'))
      throw Error('This name is already invoked in the workflow. Use a distinct import alias in Code.');
    const producer=findNode(p,edge?.from??(operation.kind==='addComponent'?operation.from:''));
    const statement=p.graph.get(anchor.id)?.statement;
    if(!statement)throw Error('Choose a direct workflow statement.');
    const raw=await readText(cwd,anchor.source.path);
    const indent=lineIndent(raw,statement.start);
    const port=edge?.out??(operation.kind==='addComponent'?operation.port:'');
    if(operation.kind==='addComponent'){
      const output=producer.outputs.find(output=>output.id===port);
      if(!output?.expression)throw Error('Choose a named output.');
      proveCompatibility(output,{id:'component',label:component.label,contract:component.input});
      return {edits:[{source:{...anchor.source,start:statement.end,end:statement.end},
        text:`\n${indent}${component.symbol}(${output.expression})`}],summary:`Add ${component.label}`,start:[anchor.id]};
    }
    const site=findInput(p,anchor,edge!.in);
    const selected=outbound(p,producer.id,port,anchor,site.span.start);
    proveCompatibility(selected.output,{id:'component',label:component.label,contract:component.input});
    const consumer=anchor.inputs.find(input=>input.id===edge!.in)!;
    proveCompatibility({id:'output',label:component.label,contract:component.output},consumer);
    const output=outputs[0].port_name;
    const replacement=component.symbol+'.out'+(output&&approvedName.test(output)?'.'+output:'');
    return {edits:[
      {source:{...anchor.source,start:statement.start,end:statement.start},text:`${component.symbol}(${selected.expression})\n${indent}`},
      replaceStream(anchor,site.span,replacement),
    ],summary:`Insert ${component.label} for ${consumer.label}`,start:[anchor.id]};
  }
  const node=findNode(p,'node' in operation?operation.node:'');
  const raw=p.graph.get(node.id)!;
  if(operation.kind==='connect'){
    const port=node.inputs.find(input=>input.id===operation.input);
    const site=findInput(p,node,operation.input);
    if(!port||site.node!==raw||node.kind!=='output'&&!node.editable||node.kind==='condition'||node.kind==='binding')
      throw Error('This connection opens in Code.');
    if(node.kind==='operator'&&port.id!=='receiver'&&!['join','cross','combine','concat','mix','merge'].includes(node.symbol))
      throw Error('This argument is a setting. Edit its option or open Code.');
    const choice=outbound(p,operation.from,operation.port,node,site.span.start);
    proveCompatibility(choice.output,port);
    return {edits:[replaceStream(node,site.span,choice.expression)],summary:`Connect ${choice.producer.label} · ${choice.output.label} to ${node.label} · ${port.label}`,start:[node.id]};
  }
  if(operation.kind==='literal'){
    const site=findInput(p,node,operation.input);
    const value=scalar(operation.value);
    const previous=scalarSource(site.span.text);
    if(!(['input','condition','output','component'].includes(node.kind)||node.kind==='operator'&&node.editable&&operation.input!=='receiver')||previous===undefined||
       previous!==null&&typeof previous!==typeof value||node.kind==='output'&&operation.input!=='destination'){
      throw Error('Only a confirmed, same-type literal can be changed here. Open Code for the full expression.');
    }
    if(typeof value==='string' && node.kind==='output' && (value.startsWith('/')||value.split('/').includes('..')||value.includes('://')))
      throw Error('Choose a project-relative delivery path in the visual editor.');
    return {edits:[{source:{...node.source,path:site.node.source_file,sha256:site.node.source_sha256!,start:site.span.start,end:site.span.end},text:groovyLiteral(value)}],
      summary:`Change ${node.inputs.find(input=>input.id===operation.input)?.label??node.label}`,start:[node.id]};
  }
  if(operation.kind==='option'){
    const option=p.model.operators.find(item=>item.name===node.symbol)?.options.find(item=>item.key===operation.key);
    if(!node.editable||!option||!node.options?.includes(operation.key))throw Error('This option opens in Code.');
    const checked=validateOption(option,operation.value);
    if(operation.key==='matchField'&&node.symbol==='cross'){
      const closure=matchClosure(checked);
      const edit=raw.closure?modify(node.source,raw.closure,closure):{source:{...node.source,start:node.source.end},text:' '+closure};
      return {edits:[edit],summary:'Change the matching key on both input streams',start:[node.id]};
    }
    const value=groovyLiteral(checked);
    const present=raw.args?.filter(arg=>arg.key===operation.key)??[];
    if(present.length>1)throw Error('Resolve duplicate options in Code.');
    if(present[0]?.value)
      return {edits:[modify(node.source,present[0].value,value)],summary:`Change ${option.label} on ${node.symbol}`,start:[node.id]};
    const args=raw.argumentList;
    if(!args||!args.text.startsWith('(')||!args.text.endsWith(')'))throw Error('Open the arguments in Code.');
    const at=args.start+1;
    return {edits:[{source:{...node.source,start:at,end:at},text:`${operation.key}: ${value}${raw.args?.length?', ':''}`}],
      summary:`Set ${option.label} on ${node.symbol}`,start:[node.id]};
  }
  if(operation.kind==='component'){
    if(node.kind!=='component'||!node.editable||!raw.method||!raw.statement||!approvedName.test(node.symbol))throw Error('This component invocation opens in Code.');
    const currentScope=p.model.scopes.find(scope=>scope.id===node.scope)!;
    const bytes=Buffer.from(await readText(cwd,node.source.path));
    const useCount=[...at(bytes,currentScope.source.start,currentScope.source.end).matchAll(regex(node.symbol))].length;
    if(!operation.component){
      if(useCount!==1||!raw.standalone||p.model.edges.some(edge=>edge.from===node.id))throw Error('Disconnect this component’s consumers first or remove it in Code.');
      return {edits:[modify(node.source,raw.statement,'')],summary:`Remove ${node.label}`,start:[node.id]};
    }
    const next=findComponent(p,node.scope,operation.component);
    const nextPorts=componentPorts(p,next);
    const original=p.model.scopes.find(scope=>scope.id===node.scope)?.components.find(component=>component.symbol===node.symbol);
    if(!original||p.model.nodes.some(other=>other.id!==node.id&&other.scope===node.scope&&other.symbol===next.symbol))
      throw Error('Use an unambiguous, unused component alias.');
    const prior=componentPorts(p,original);
    const compare=(ports:typeof prior.inputs)=>ports.map(port=>port.contract?.replace(/\s+/g,''));
    if(JSON.stringify(compare(prior.inputs))!==JSON.stringify(compare(nextPorts.inputs))||
       JSON.stringify(compare(prior.outputs))!==JSON.stringify(compare(nextPorts.outputs)))
      throw Error('The component interface would change. Review the input and output mapping in Code.');
    const edits=[modify(node.source,raw.method,next.symbol)];
    for(const [key,site] of p.sources){
      const consumer=p.model.nodes.find(item=>key.startsWith(item.id+':'));
      if(consumer?.scope===node.scope&&site.span.text.match(new RegExp(`^${node.symbol}\\.out(?:[.\\[]|$)`))){
        edits.push(modify(node.source,{...site.span,end:site.span.start+node.symbol.length},next.symbol));
      }
    }
    if(useCount!==edits.length)throw Error('Other references to this component require review in Code.');
    return {edits,summary:`Replace ${node.label} with ${next.label}`,start:[node.id]};
  }
  throw Error('Unsupported diagram edit.');
}

async function atomicSave(cwd:string,path:string,previous:string,next:string) {
  const file=await safePath(cwd,path);
  const info=await lstat(file);
  if(!info.isFile()||await readText(cwd,path)!==previous)throw editorConflict('This file changed after the draft was made.');
  const state=resolve(cwd,'.izs');
  await mkdir(state,{mode:0o700}).catch(error=>{if(error.code!=='EEXIST')throw error;});
  if(!(await lstat(state)).isDirectory())throw Error('The project’s editor scratch path is unavailable.');
  const work=await mkdtemp(resolve(state,'editor-write-'));
  const temp=resolve(work,'revision');
  try {
    const handle=await open(temp,'wx',info.mode&0o777);
    try {await handle.writeFile(next,'utf8');await handle.sync();} finally {await handle.close();}
    const current=await lstat(await safePath(cwd,path));
    if(info.ino!==current.ino||info.dev!==current.dev||info.mtimeMs!==current.mtimeMs||info.ctimeMs!==current.ctimeMs)
      throw editorConflict('This file changed while the revision was being saved.');
    await rename(temp,file);
    const directory=await open(dirname(file),constants.O_RDONLY);
    try {await directory.sync();} finally {await directory.close();}
  } finally {await rm(work,{recursive:true,force:true});}
}

export class WorkflowEditor {
  private checks=new Map<string,AbortController>();
  constructor(private store:DraftStore,private state:string,private launch:Launch) {}

  async inspect(project:string,cwd:string,entry:string,runtime:EditorRuntime,verification?:WorkflowVerification,localWorkerState?:string) {
    const projection=await inspectEditor(cwd,entry,runtime,verification,localWorkerState);
    const latest=this.store.artifact(project,lastEdit) as string|undefined;
    if(latest){
      const record=this.load(project,latest);
      if(record.appliedRevision===projection.model.revision&&record.state==='applied')projection.model.undo=latest;
    }
    return projection.model;
  }

  private load(project:string,id:string):StoredDraft {
    if(typeof id!=='string'||!/^[a-f0-9-]{36}$/.test(id))throw Error('Choose a diagram draft.');
    const found=this.store.artifact(project,kind(id)) as StoredDraft|undefined;
    if(!found)throw Object.assign(Error('Draft not found.'),{statusCode:404});
    return found;
  }
  private save(project:string,draft:StoredDraft) {this.store.saveArtifact(project,kind(draft.view.id),draft);}

  readDraft(project:string,id:string) {
    const draft=this.load(project,id);
    if(draft.state!=='draft')throw editorConflict('This draft is no longer open. Refresh the workflow.');
    return draft.view;
  }

  async draft(project:string,cwd:string,entry:string,runtime:EditorRuntime,revision:string,operation:EditorOperation) {
    const projection=await inspectEditor(cwd,entry,runtime);
    if(projection.model.revision!==revision)throw editorConflict('The project or runtime changed. Refresh before editing.');
    const {edits,summary,start}=await proposal(cwd,projection,operation);
    const previous=await readText(cwd,edits[0].source.path);
    const changes=fileChanges(previous,edits);
    if(previous===changes.updated)throw Error('This edit already matches the saved source.');
    if(Buffer.byteLength(changes.updated)>2_000_000)throw Error('The changed file exceeds the editor size limit.');
    if((await projectHash(cwd))!==projection.projectHash)throw editorConflict('The project changed while the draft was being prepared.');
    const view:EditorDraft={id:randomUUID(),revision,entry,runtime,source:changes.source,before:changes.before,after:changes.after,affected:downstream(projection,start),summary};
    this.save(project,{view,before:previous,after:changes.updated,state:'draft'});
    return view;
  }

  async recover(project:string,cwd:string) {
    const pending=this.store.artifact(project,checkJournal) as string|undefined;
    if(!pending)return;
    const draft=this.load(project,pending);
    if(draft.state==='applying'||draft.state==='undoing'){
      const source=await readText(cwd,draft.view.source.path).catch(()=>undefined);
      if(source!==draft.before&&source!==draft.after)draft.state='conflicted';
      else if(source===draft.after){
        draft.state='applied';
        if(draft.appliedRevision!==editorRevision(await projectHash(cwd),draft.view.entry,draft.view.runtime))draft.appliedRevision=undefined;
        this.store.saveArtifact(project,lastEdit,draft.appliedRevision?pending:null);
      }else if(draft.state==='undoing'){
        draft.state='undone';
        draft.appliedRevision=undefined;
        this.store.saveArtifact(project,lastEdit,draft.parent??null);
      }else draft.state='draft';
      this.save(project,draft);
    }
    this.store.saveArtifact(project,checkJournal,null);
  }

  async apply(project:string,cwd:string,id:string,runtime:EditorRuntime,undo=false) {
    await this.recover(project,cwd);
    const draft=this.load(project,id);
    const {view}=draft;
    const revision=editorRevision(await projectHash(cwd),view.entry,runtime);
    const expected=undo?draft.appliedRevision:view.revision;
    if(draft.state!==(undo?'applied':'draft')||expected!==revision||undo&&this.store.artifact(project,lastEdit)!==id)
      throw editorConflict('This edit belongs to an earlier revision. Refresh before making another change.');
    if(!undo&&(view.check?.verdict==='FAIL'||view.check?.native==='FAIL'||view.check?.behavior==='FAIL'))throw Error('The draft check found a failure. Review the finding and update the change.');
    if(!undo){
      draft.parent=(this.store.artifact(project,lastEdit) as string|undefined)??undefined;
      const planned=await projectHashWithFile(cwd,view.source.path,draft.after);
      if(revision!==editorRevision(await projectHash(cwd),view.entry,runtime))throw editorConflict('The workspace changed before saving.');
      draft.appliedRevision=editorRevision(planned,view.entry,runtime);
    }
    draft.state=undo?'undoing':'applying';
    this.store.saveArtifact(project,checkJournal,id);
    this.save(project,draft);
    await atomicSave(cwd,view.source.path,undo?draft.after:draft.before,undo?draft.before:draft.after);
    draft.state=undo?'undone':'applied';
    if(undo||draft.appliedRevision!==editorRevision(await projectHash(cwd),view.entry,runtime))draft.appliedRevision=undefined;
    this.save(project,draft);
    this.store.saveArtifact(project,lastEdit,undo?draft.parent??null:draft.appliedRevision?id:null);
    this.store.saveArtifact(project,checkJournal,null);
    return {path:view.source.path,status:draft.state,revision:undo?view.revision:draft.appliedRevision};
  }

  async check(project:string,cwd:string,id:string,runtime:EditorRuntime,goal:'stub'|'functional'):Promise<EditorDraft> {
    const draft=this.load(project,id);
    const base=await projectHash(cwd);
    if(draft.state!=='draft'||draft.view.revision!==editorRevision(base,draft.view.entry,runtime))throw editorConflict('Refresh before checking this draft.');
    const check=new AbortController();
    this.checks.set(project,check);
    const work=resolve(this.state,project,id,'checks',randomUUID()),copy=resolve(work,'project');
    try{
      await mkdir(copy,{recursive:true,mode:0o700});
      for(const file of await files(cwd)){
        if(check.signal.aborted)throw Error('Draft check cancelled.');
        if(file.size>20_000_000)throw Error('The verifier cannot make a controlled copy of '+file.path+'.');
        const target=await safePath(copy,file.path);
        await mkdir(dirname(target),{recursive:true});
        const input=await openProjectFile(cwd,file.path);
        try {
          const destination=await open(target,'wx',input.info.mode&0o777);
          try {await destination.writeFile(await input.handle.readFile());}
          finally {await destination.close();}
        } finally {await input.handle.close();}
      }
      if(await projectHash(copy)!==base||await projectHash(cwd)!==base)throw editorConflict('The project changed while staging the draft.');
      await atomicSave(copy,draft.view.source.path,draft.before,draft.after);
      const run:WorkflowVerification=await this.launch({kind:'verify',cwd:copy,state:resolve(work,'state'),sessionId:'diagram-draft-'+id,
        options:{entry:draft.view.entry,goal,channelObservation:true,...runtime}},()=>{},check.signal);
      if(check.signal.aborted)throw Error('Draft check cancelled.');
      if(!run?.execution)throw Error('The checker did not return an execution receipt. The draft is still open.');
      const projection=await inspectEditor(copy,draft.view.entry,runtime);
      draft.view.check=diagramEvidence(run,projection.model.nodes,projection.model.scopes,true) as EditorEvidence;
      this.save(project,draft);
      return draft.view;
    }finally{
      this.checks.delete(project);
    }
  }

  cancel(project:string) {this.checks.get(project)?.abort();}
  close() {for(const check of this.checks.values())check.abort();}
}
