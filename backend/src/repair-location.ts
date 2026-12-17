import type {RepairSourceRef} from './repair-probes.ts';

export interface RepairExpression extends RepairSourceRef {
 line:number;endLine:number;expression:string;partial:boolean;symbol?:string;
}
export interface NativeInvocation {
 callee:string; form:'missing_symbol'|'member_dispatch'|'invalid_arguments';
 receiverType?:string;
}
interface SourceSpan {startByte:number;endByte:number;startLine:number;endLine:number}
export interface ParsedCall extends SourceSpan {
 function?:string;hasError:boolean;possibleLocalBinding?:boolean;inWorkflow?:boolean;workflow?:string|null;
 callee?:SourceSpan&{name:string};receiver?:SourceSpan&{text:string};
}
export interface LocatedInvocation {
 callee:string;form:NativeInvocation['form'];receiverType?:string;
 receiverExpression?:string;call?:RepairExpression;
}
export type SourceContractKind='function'|'process'|'workflow';
export interface SourceFunctionContract extends RepairSourceRef {
 symbol:string;calledAs:string;signature:string;excerpts:Array<{startLine:number;endLine:number;text:string;partial:boolean}>;
 kind?:SourceContractKind;caller?:RepairExpression;errorSite?:{line:number;expression:string};
 scope:string;
}
export interface FailureLocation {
 basis:'cst_error'|'native_location'|'source_invocation'|'source_error_literal'|'unavailable';
 source?:RepairExpression;alternatives:RepairExpression[];omittedAlternatives:number;closureSyntax?:boolean;
 contracts:SourceFunctionContract[];unknowns:string[];
 callHints?:string[];omittedCallHints?:number;invocation?:LocatedInvocation;
 argumentCall?:{path:string;sha256:string;line:number;text:string};
 reportingSite?:{path:string;sha256:string;line:number};
 sourceAction?:string;
 possibleLocalBinding?:boolean;
}

/** Normalize diagnostic formats while keeping argument types separate from the receiver. */
export const componentArity=/^\s*(?:ERROR\s*(?:~|:)\s*)?(?<kind>Process|Workflow)\s+[`'"](?<scope>(?:[\w$]+:)*)(?<callee>[A-Za-z_$][\w$]*)[`'"]\s+declares\s+(?<expected>\d+)\s+inputs?(?:\s+channels?)?\s+but\s+(?:was called with\s+(?<called>\d+)\s+arguments?|(?<given>\d+)\s+(?:was|were)\s+given)\b/im;
export const missingImportedComponent=/^\s*(?:ERROR\s*(?:~|:)\s*)?Cannot find a component with name '([A-Za-z_]\w*)' in module: ([^\r\n]+)$/m;
export const transposeElement=/^\s*(?:ERROR\s*(?:~|:)\s*)?Not a valid transpose element at index:\s*(\d{1,4})\s+--\s+Offending tuple:/im;

export function nativeInvocation(diagnostic:{message:string;cause?:string}):NativeInvocation|undefined{
 const text=[diagnostic.cause,diagnostic.message].filter(Boolean).join('\n');
 const arity=componentArity.exec(text)?.groups;
 if(arity)return{callee:arity.callee,form:'invalid_arguments'};
 if(/(?:^|\n)(?:ERROR\s*~\s*)?(?:Join (?:mismatch|duplicate)\b|Detected join operation duplicate emission\b)/i.test(text))return {callee:'join',form:'member_dispatch'};
 const methodOnType=/\bUnknown method invocation\s+[`'"]?([A-Za-z_$][\w$]*)[`'"]?\s+on\s+[`'"]?([\w.$]+(?:<[^\r\n>]{1,120}>)?)[`'"]?\s+type\b/i.exec(text);
 if(methodOnType)return{callee:methodOnType[1],receiverType:methodOnType[2],form:'member_dispatch'};
 const methodWithoutType=/^[ \t]*(?:ERROR\s*(?:~|:)\s*)?Unknown method invocation\s+[`'"]?([A-Za-z_$][\w$]*)[`'"]?[ \t]*$/im.exec(text);
 if(methodWithoutType)return{callee:methodWithoutType[1],form:'missing_symbol'};
 if(transposeElement.test(diagnostic.message))return{callee:'transpose',form:'member_dispatch'};
 const signature=/\bNo signature of (?:static )?method:\s*([\w.$]+)\.([A-Za-z_$][\w$]*)\s*\(/i.exec(text);
 if(signature)return{callee:signature[2],receiverType:signature[1],form:'member_dispatch'};
 const missing=/\bMissing process or function\s+[`'"]?([A-Za-z_$][\w$]*)/i.exec(text);
 if(missing)return{callee:missing[1],form:'missing_symbol'};
 const invalid=/\bInvalid method invocation\s+[`'"]?([A-Za-z_$][\w$]*)[`'"]?\s+with arguments\b/i.exec(text);
 if(invalid)return{callee:invalid[1],form:'invalid_arguments'};
}

/** Native arity identifies the actual callee even when the parser only
 * captures its boundary and reports syntax errors in the argument list. */
export function componentCallAtFailure(tree:any,source:string,line:number,message:string){
 const parsed=componentArity.exec(message)?.groups;
 if(!parsed||!['ANALYSED','PARTIAL'].includes(tree?.status)||tree.includes?.some((include:any)=>include.hasError))return;
 const owner=parsed.scope.split(':').filter(Boolean).at(-1);
 const matches=(tree.calls??[]).filter((call:ParsedCall)=>call.inWorkflow&&!call.possibleLocalBinding&&!call.receiver&&
  call.callee?.name===parsed.callee&&(!owner||call.workflow===owner)&&call.startLine<=line&&call.endLine>=line);
 if(matches.length!==1)return;
 const call=matches[0] as ParsedCall,callee=call.callee!;
 if(tree.status==='PARTIAL'&&(!tree.errors?.length||tree.errors.length!==tree.errorCount||
    tree.errors.some((error:any)=>error.missing||error.boundedExpression?.type!=='argument_list'||error.startByte<callee.endByte||error.endByte>call.endByte||
     error.context?.startByte!==call.startByte||error.context?.endByte!==call.endByte)))return;
 const expression=Buffer.from(source).subarray(call.startByte,call.endByte).toString('utf8');
 if(!expression.startsWith(parsed.callee)||!expression.trimEnd().endsWith(')')||expression.length>800||call.endLine-call.startLine>12)return;
 return {call,expression,authorisedCallee:parsed.callee,kind:parsed.kind.toLowerCase(),expected:Number(parsed.expected),actual:Number(parsed.called??parsed.given)};
}

export function receiverSubject(type:string|undefined){
 const owner=type?.replace(/<.*>$/,'');
 if(owner&&/^(?:(?:java\.util\.)?(?:List|ArrayList|LinkedList|Arrays\$ArrayList|ImmutableCollections\$ListN|ImmutableCollections\$List12)|(?:nextflow\.util\.)?ArrayBag)$/.test(owner))return'collection_methods';
 if(owner&&/^(?:(?:java\.nio\.file\.)?Path|(?:sun\.nio\.fs\.)?(?:UnixPath|WindowsPath))$/.test(owner))return'path';
}

/** Match the leaf callee in the parsed expression. The first line of a
 * receiver chain may be the native location even when its method is later. */
export function callsAtFailure(calls:ParsedCall[],line:number,invocation?:NativeInvocation){
 const nearby=calls.filter(call=>!call.hasError&&call.startLine<=line&&call.endLine>=line);
 if(!invocation)return nearby.filter(call=>!call.receiver&&/^[A-Za-z_]\w*$/.test(call.function??''))
  .sort((a,b)=>(a.endByte-a.startByte)-(b.endByte-b.startByte));
 const matching=nearby.filter(call=>call.callee?.name===invocation.callee&&
  (invocation.form!=='member_dispatch'||!!call.receiver));
 const exactLine=matching.filter(call=>call.callee?.startLine===line);
 return exactLine.length?exactLine:matching;
}

export function locateInvocation(path:string,source:string,sha256:string,call:ParsedCall,invocation:NativeInvocation):LocatedInvocation{
 const selected=call.callee!;
 return{...invocation,receiverExpression:call.receiver?.text,
  call:expressionAt(path,source,sha256,selected.startLine,Math.max(selected.endLine,Math.min(selected.startLine+2,call.endLine)),selected.name)};
}

/** Whole source lines, including exact nesting/arguments. Never a type inference. */
export function expressionAt(path:string,source:string,sha256:string,line:number,endLine=line,symbol?:string):RepairExpression{
 const lines=source.split('\n'),first=Math.max(1,line-1),last=Math.min(lines.length,endLine+1);
 const selected:string[]=[];let used=0;
 for(let i=first;i<=last;i++){const text=`${i}: ${lines[i-1]}`;if(used+text.length>1000)break;selected.push(text);used+=text.length+1;}
 return{path,sha256,line,endLine:last,startLine:first,expression:selected.join('\n'),partial:selected.length<last-first+1,symbol};
}

export function syntaxLocation(structure:any,path:string,source:string,sha256:string,line?:number):FailureLocation{
 const result:FailureLocation={basis:'unavailable',alternatives:[],omittedAlternatives:0,contracts:[],unknowns:[]};
 const declaration=line?(structure.definitions??[]).find((d:any)=>d.startLine<=line&&d.endLine>=line):undefined;
 const errors=(structure.errors??[]).filter((e:any)=>declaration?e.startLine>=declaration.startLine&&e.endLine<=declaration.endLine:line?Math.abs(e.startLine-line)<=2:false)
  .sort((a:any,b:any)=>Math.abs(a.startLine-(line??a.startLine))-Math.abs(b.startLine-(line??b.startLine))||a.startByte-b.startByte);
 if(!errors.length)return result;
 const locations=errors.map((e:any)=>{
  const call=(structure.calls??[]).filter((c:any)=>c.startLine<=e.startLine&&c.endLine>=e.endLine).sort((a:any,b:any)=>(a.endByte-a.startByte)-(b.endByte-b.startByte))[0];
  return expressionAt(path,source,sha256,e.startLine,e.endLine,call?.function?.split('.').at(-1));
 });
 result.basis='cst_error';result.source=locations[0];result.alternatives=locations.slice(1,3);result.omittedAlternatives=Math.max(0,locations.length-3);
 result.closureSyntax=errors.some((e:any)=>e.text?.trim()==='->'||e.text&&e.context?.type==='closure'&&e.context.text?.includes('->')&&e.context.text.split('->')[0].includes(e.text));
 result.unknowns.push('CST error locations are repair candidates inside the failing declaration, not a replacement native compiler verdict. The native-reported location is preserved separately.');
 return result;
}

/** Preserve the signature, normalization and failure branch; full bodies remain retrievable. */
export function contractFromSource(options:{path:string;source:string;sha256:string;symbol:string;calledAs?:string;signature?:string;kind?:SourceContractKind;sections?:Array<{type:string;startLine:number;endLine:number}>;startLine:number;endLine:number;errorLine?:number;caller?:RepairExpression;errorExpression?:string}):SourceFunctionContract{
 const lines=options.source.split('\n'),body=lines.slice(options.startLine-1,options.endLine).join('\n');
 const ports=(options.sections??[]).filter(section=>['take_section','emit_section','input_section','output_section'].includes(section.type))
  .map(section=>[section.startLine,section.endLine]);
 const error=options.errorLine?[[Math.max(options.startLine,options.errorLine-4),Math.min(options.endLine,options.errorLine+2)]]:[];
 const ranges=body.length<=2200?[[options.startLine,options.endLine]]:ports.length
  ? [[options.startLine,options.startLine],...ports,...error]
  : [[options.startLine,Math.min(options.endLine,options.startLine+11)],...error];
 const excerpts:Array<{startLine:number;endLine:number;text:string;partial:boolean}>=[];let used=0;
 for(const [start,end]of ranges){const selected:string[]=[];for(let i=start;i<=end;i++){const text=lines[i-1]??'';if(used+text.length>2200)break;selected.push(text);used+=text.length+1;}if(selected.length)excerpts.push({startLine:start,endLine:start+selected.length-1,text:selected.join('\n'),partial:body.length>2200||selected.length<end-start+1});}
 return{path:options.path,sha256:options.sha256,startLine:options.startLine,endLine:options.endLine,symbol:options.symbol,calledAs:options.calledAs??options.symbol,signature:options.signature??lines[options.startLine-1]??'',kind:options.kind,excerpts,caller:options.caller,...(options.errorLine?{errorSite:{line:options.errorLine,expression:options.errorExpression??lines[options.errorLine-1]??''}}:{}),scope:'Source declaration and declared interface. Runtime argument values require separate observation. Omitted lines remain retrievable with workflow_context source at this path.'};
}
