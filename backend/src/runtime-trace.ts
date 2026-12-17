import {createHash} from 'node:crypto';
import {readText,saveText} from './files.ts';
import {diagnosticMatchingOperators,diagnosticOperators} from './workflow-findings.ts';

// Do not look up observer-owned paths in the candidate's lexical params.
export function groovyStringLiteral(value:string){
 return JSON.stringify(value).replaceAll('$','\\$');
}

/** Instrument only disposable copies. Locations always describe original bytes. */
export async function instrumentRuntimeTrace(project:string,copy:string,targets:any[],token:string,captureDirectory:string,extra:{path:string;at:number;end?:number;text:string},outputs?:readonly string[],operatorFilter?:string){
 const directory=groovyStringLiteral(captureDirectory);
 const producerInput=operatorFilter==='arrivalSelection'||operatorFilter==='fileInventory'||operatorFilter==='fileBasenames'||operatorFilter==='repeatedDelivery';
 const byFile=new Map<string,any[]>();
 for(const target of targets){const path=target.sourcePath??'main.nf';const list=byFile.get(path)??[];if(!list.some(t=>t.startByte===target.startByte))list.push(target);byFile.set(path,list);}
 if(!byFile.has(extra.path))byFile.set(extra.path,[]);
 const planned:any[]=[];
 const modifiedModules:Array<{path:string;sourceSha256:string;probeSha256:string}>=[];
 for(const [path,definitions] of byFile){
  const source=await readText(project,path),raw=Buffer.from(source),sha256=createHash('sha256').update(raw).digest('hex');
  const inserts:Array<{at:number;end?:number;text:string}>=path===extra.path?[{at:extra.at,end:extra.end,text:extra.text}]:[];
  const wraps:Array<{start:number;end:number;prefix:string;suffix:string;order:number}>=[];
  for(const definition of definitions){
   const main=definition.sections.find((s:any)=>s.type==='main_section');if(!main)continue;
   const bindings=new Map<string,any>((definition.bindings??[]).map((b:any)=>[b.name,b]));
   // The ordinary interface exposes assignment bindings. The delivery CST
   // also proves a top-level literal .set target and its exact receiver span.
   const delivery=definition.deliveryFlow;
   for(const binding of delivery?.bindings??[]){
    if(bindings.has(binding.name)||delivery.conditional.includes(binding.name)||
       delivery.bindings.filter((item:any)=>item.name===binding.name).length!==1)continue;
    const expression=(definition.calls??[]).filter((call:any)=>!call.hasError&&call.receiver&&call.callee?.name==='set'&&
     call.startByte===binding.startByte&&call.endByte===binding.endByte);
    if(expression.length!==1)continue;
    const [set]=expression;
    if(/^\s*\{\s*([A-Za-z_]\w*)\s*\}\s*$/.exec(raw.subarray(set.callee.endByte,set.endByte).toString())?.[1]!==binding.name)continue;
    bindings.set(binding.name,{...binding,kind:'binding',value:raw.subarray(set.receiver.startByte,set.receiver.endByte).toString()});
   }
   const emits=definition.sections.filter((s:any)=>s.type==='emit_section').flatMap((s:any)=>s.entries);
   const needed=new Set<string>(),pending:string[]=emits.filter((e:any)=>!outputs||outputs.includes(e.name)).map((e:any)=>e.value??e.name).filter(Boolean);
   const outputExpressions=emits.filter((e:any)=>!outputs||outputs.includes(e.name));
   // Identifier dependencies are candidates from the official CST, not types.
   while(pending.length){const expression=pending.pop()??'';for(const name of expression.match(/[$A-Za-z_][$\w]*/g)??[]){if(needed.has(name)||!bindings.has(name))continue;needed.add(name);pending.push(bindings.get(name).value??'');}}
   if(!outputs)for(const b of bindings.values())if(b.kind==='take')needed.add(b.name);
   const name=definition.exportedName??definition.name;
   if(outputs&&definition.sourceSha256===sha256){
    const parents=[...bindings.values()].filter(b=>b.kind==='binding'&&needed.has(b.name)).concat(outputExpressions);
    const calls=(definition.calls??[]).filter((call:any)=>!call.hasError&&call.receiver&&
     (operatorFilter==='arrivalSelection'?['first','last','take'].includes(call.callee?.name):operatorFilter==='fileInventory'||operatorFilter==='repeatedDelivery'?call.callee?.name==='flatMap':
      operatorFilter==='fileBasenames'?call.callee?.name==='map':
      operatorFilter?call.callee?.name===operatorFilter:diagnosticOperators.has(call.callee?.name))&&
     parents.some(parent=>call.startByte>=parent.startByte&&call.endByte<=parent.endByte)&&
     (definition.controlFlow?.calls?.some((site:any)=>site.unconditional&&site.startByte===call.startByte&&site.endByte===call.endByte)||
      producerInput&&outputExpressions.some((port:any)=>port.type==='workflow_emit'&&port.endByte===call.endByte&&
       port.value===raw.subarray(call.startByte,call.endByte).toString('utf8'))));
    for(const call of calls.sort((a:any,b:any)=>b.endByte-a.endByte||a.startByte-b.startByte).slice(0,3)){
     const operator=call.callee.name;
     const owner=parents.filter(binding=>binding.kind==='binding'&&call.startByte>=binding.startByte&&call.endByte<=binding.endByte);
     const tap=(span:{startByte:number;endByte:number},role:string,ports?:string[])=>{
      const location={source_file:path,source_sha256:sha256,source_location:`L${call.startLine}-L${call.endLine}`,workflow:name,
       binding:role,kind:'operator',operator,operatorId:`${call.startByte}:${call.endByte}`,role,operatorBinding:owner.length===1?owner[0].name:undefined,
       expression:raw.subarray(call.startByte,call.endByte).toString('utf8').slice(0,320),operatorLine:call.callee.startLine,
       ...(call.defaultMatchKey?{defaultMatchKey:true}:{}),...(producerInput?{receiver:call.receiver.text}: {})};
      const key=createHash('sha256').update(JSON.stringify(location)).digest('hex').slice(0,24);
      const literal=JSON.stringify(JSON.stringify(location)).replaceAll('$','\\$');
      wraps.push({start:span.startByte,end:span.endByte,prefix:`${token}_${ports?'ports':'tap'}((`,suffix:`), '${key}', ${directory}, ${literal}${ports?', '+JSON.stringify(ports):''})`,order:wraps.length});
      planned.push(location);
     };
     tap(call.receiver,'input');
     const right=call.arguments?.find((argument:any)=>argument.type!=='named_argument'&&argument.type!=='comment');
     if(diagnosticMatchingOperators.has(operator)&&right)tap(right,'right');
     const ports=['branch','multiMap'].includes(operator)?[...new Set<string>((call.ports??[]).filter((port:unknown)=>typeof port==='string'&&/^[A-Za-z_]\w*$/.test(port)))]:undefined;
     if(!operatorFilter&&(!ports||ports.length))tap(call,'result',ports);
    }
   }
   const candidates=operatorFilter?[]:[...bindings.values()].filter(b=>needed.has(b.name)).slice(0,32);
   for(const b of candidates){
    const location={source_file:path,source_sha256:sha256,source_location:`L${b.startLine}-L${b.endLine}`,workflow:name,binding:b.name,kind:b.kind};
    const key=createHash('sha256').update(JSON.stringify(location)).digest('hex').slice(0,24);
    inserts.push({at:main.endByte,text:`\n${token}_trace(${JSON.stringify(key)}, ${b.name}, ${directory}, ${groovyStringLiteral(JSON.stringify(location))})\n`});
    planned.push(location);
   }
  }
  for(const at of new Set(wraps.flatMap(wrap=>[wrap.start,wrap.end]))){
   const close=wraps.filter(wrap=>wrap.end===at).sort((a,b)=>b.start-a.start||b.order-a.order).map(wrap=>wrap.suffix);
   const open=wraps.filter(wrap=>wrap.start===at).sort((a,b)=>b.end-a.end||a.order-b.order).map(wrap=>wrap.prefix);
   inserts.push({at,text:[...close,...open].join('')});
  }
  if(!inserts.length)continue;
  let result=raw;
  for(const insert of inserts.sort((a,b)=>b.at-a.at))result=Buffer.concat([result.subarray(0,insert.at),Buffer.from(insert.text),result.subarray(insert.end??insert.at)]);
  const instrumented=result.toString('utf8')+traceHelpers(token);
  await saveText(copy,path,instrumented);
  if(path!==extra.path)modifiedModules.push({path,sourceSha256:sha256,probeSha256:createHash('sha256').update(instrumented).digest('hex')});
 }
 return {planned,modifiedModules};
}

export function traceHelpers(token:string){return `
def ${token}_tap(emitted, key, directory, locationJson) {
    ${token}_trace(key, emitted, directory, locationJson)
    return emitted
}
def ${token}_ports(bundle, key, directory, locationJson, ports) {
    ports.each { port ->
        def location = new groovy.json.JsonSlurper().parseText(locationJson)
        location.role = 'port:' + port
        ${token}_trace(key + '_' + port, bundle.getProperty(port), directory, groovy.json.JsonOutput.toJson(location))
    }
    return bundle
}
def ${token}_traceNorm(value) {
    if (value != null && value.getClass().name == 'nextflow.script.ChannelOut') return ['__unobserved_class': 'nextflow.script.ChannelOut', reason: 'Multi-output handle; observe its named ports separately']
    if (value instanceof java.io.File) return ['__path': value.toPath().toAbsolutePath().normalize().toString()]
    if (value instanceof java.nio.file.Path) return ['__path': value.toAbsolutePath().normalize().toString()]
    if (value instanceof Map) return value.collectEntries { key, item -> [(key.toString()): ${token}_traceNorm(item)] }
    if (value instanceof Collection) return value.collect { item -> ${token}_traceNorm(item) }
    if (value == null || value instanceof CharSequence || value instanceof Number || value instanceof Boolean) return value
    return ['__unobserved_class': value.getClass().name]
}
def ${token}_traceType(value, depth = 0) {
    if (value == null) return [kind: 'null', className: 'null']
    def cls = value.getClass().name
    if (cls == 'nextflow.script.ChannelOut') return [kind: 'channel_bundle', className: cls, scope: 'Handle only; named-port emissions are observed separately']
    if (depth >= 10) return [kind: 'truncated', className: cls]
    if (value instanceof java.nio.file.Path || value instanceof java.io.File) return [kind: 'Path', className: cls]
    if (value instanceof Map) return [kind: 'map', className: cls, fields: value.take(20).collectEntries { key, item -> [(key.toString()): ${token}_traceType(item, depth + 1)] }, truncated: value.size() > 20]
    if (value instanceof Collection) return [kind: 'list', className: cls, items: value.take(20).collect { ${token}_traceType(it, depth + 1) }, truncated: value.size() > 20]
    return [kind: value instanceof CharSequence ? 'string' : 'scalar', className: cls]
}
def ${token}_trace(key, emitted, directory, locationJson) {
    def save = { snapshot ->
        def target = new File(directory, key + '.json')
        target.parentFile.mkdirs()
        target.text = groovy.json.JsonOutput.toJson([location: new groovy.json.JsonSlurper().parseText(locationJson)] + snapshot)
    }
    if (emitted instanceof groovyx.gpars.dataflow.DataflowVariable) {
        def lifecycle = workflow
        lifecycle.onComplete {
            if (lifecycle.success) {
                def value = emitted.isBound() ? emitted.getVal() : nextflow.Channel.STOP
                if (value != nextflow.Channel.STOP) {
                    save.call([scope: 'value_channel', count: 1, values: [${token}_traceNorm(value)], types: [${token}_traceType(value)], truncated: false])
                } else {
                    save.call([scope: 'value_channel', count: 0, values: [], types: [], truncated: false])
                }
            }
        }
    } else if (emitted instanceof groovyx.gpars.dataflow.DataflowBroadcast || emitted instanceof groovyx.gpars.dataflow.DataflowReadChannel) {
        emitted.reduce([count: 0, values: [], types: []]) { acc, value ->
            acc.count = acc.count + 1
            if (acc.values.size() < 20) {
                acc.values.add(${token}_traceNorm(value))
                acc.types.add(${token}_traceType(value))
            }
            return acc
        }.subscribe { snapshot -> save.call(snapshot + [scope: 'channel', truncated: snapshot.count > 20]) }
    } else {
        save.call([scope: 'value', count: 1, values: [${token}_traceNorm(emitted)], types: [${token}_traceType(emitted)], truncated: false])
    }
}
`;}
