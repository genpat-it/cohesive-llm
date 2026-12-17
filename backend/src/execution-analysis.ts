/** Deliberately bounded static I/O analysis. Unrecognised expressions retain an
 * explicit unknown; this is not a Python, Groovy or shell compiler. */
export interface PythonBinding {path:string;argv:string[]}
export interface PythonIO {reads:string[];writes:string[];unknowns:string[];imports:string[]}

/** Remove Groovy comments without touching strings, template bodies or slashy
 * regexes. Offsets/newlines are retained for the bounded source adapters. */
export function groovyLexicalProjection(source:string,maskStringBodies=false):{text:string;unknowns:string[]}{
 let out='',at=0,quote='';const unknowns=new Set<string>(),escaped=(index:number)=>{let slashes=0;for(let p=index-1;p>=0&&source[p]==='\\';p--)slashes++;return slashes%2===1;};
 while(at<source.length){
  if(quote){const close=quote;
   if(quote==='$/'&&(source.startsWith('$$',at)||source.startsWith('$/',at)))unknowns.add('dollar-slashy escape coverage is unresolved');
   if(quote==='$/'&&source.startsWith('/$',at)){out+='/$';at+=2;quote='';continue;}
   if(quote!=='$/'&&source.startsWith(close,at)&&!escaped(at)){out+=close;at+=close.length;quote='';continue;}
   out+=maskStringBodies&&source[at]!=='\n'?'_':source[at];at++;continue;
  }
  if(source.startsWith('//',at)){while(at<source.length&&source[at]!=='\n')out+=' ',at++;continue;}
  if(source.startsWith('/*',at)){out+='  ';at+=2;while(at<source.length&&!source.startsWith('*/',at)){out+=source[at]==='\n'?'\n':' ';at++;}if(at<source.length){out+='  ';at+=2;}else unknowns.add('unterminated Groovy block comment');continue;}
  const token=['"""',"'''",'$/','"',"'"].find(q=>source.startsWith(q,at));if(token){quote=token;out+=token;at+=token.length;continue;}
  if(source[at]==='/'){const prefix=source.slice(0,at);if(/[=~(:,\[;{}?]\s*$|\b(?:return|case|assert|throw|in)\s*$/.test(prefix)){quote='/';out+='/';at++;continue;}unknowns.add('ambiguous Groovy slash token is outside lexical coverage');}
  out+=source[at++];
 }
 if(quote)unknowns.add('unterminated Groovy string or slashy pattern');return{text:out,unknowns:[...unknowns]};
}
export function withoutGroovyComments(source:string):string{return groovyLexicalProjection(source).text;}

/** A literal project-level override defeats a requested functional run.
 * Do not interpret profile blocks, strings or computed Groovy expressions. */
export function forcedStubRunLine(source:string):number|undefined{
 const text=groovyLexicalProjection(source,true).text;
 let depth=0,enabledAt:number|undefined;
 for(const token of text.matchAll(/[{}\[\]()]|(?:^|;)[^\S\r\n]*stubRun[^\S\r\n]*=\s*(?:\(\s*(true|false)\s*\)|(true|false))(?=[^\S\r\n]*(?:;|$))/gm)){
  if(token[0].length===1){depth+= '({['.includes(token[0])?1:-1;continue;}
  if(depth===0)enabledAt=(token[1]??token[2])==='true'?token.index:undefined;
 }
 if(enabledAt!==undefined)return text.slice(0,enabledAt).split('\n').length;
}

/** Type tests do not read files. Only proven type-only imports are removed;
 * imports used as call targets, dynamic classes and filesystem APIs stay unknown. */
export function withoutPureGroovyTypeReferences(source:string):string{
 let result=source.replace(/\binstanceof\s+(?:java\.nio\.file\.Path|java\.io\.File|java\.util\.Collection)\b/g,'instanceof Object');
 for(const match of result.matchAll(/^\s*import\s+(java\.nio\.file\.Path|java\.io\.File|java\.util\.Collection)\s*;?\s*$/gm)){
  const symbol=match[1].split('.').at(-1)!,without=result.replace(match[0],'');
  if(!new RegExp('\\b'+symbol+'\\b').test(without.replace(new RegExp('\\binstanceof\\s+'+symbol+'\\b','g'),'instanceof Object')))result=result.replace(match[0],'');
 }
 return result;
}

export interface GroovyFileIO {reads:string[];writes:string[];unknowns:string[]}
export const isOutputDirectoryParameter=(name:string)=>/^(?:out|output|results?|publish|destination|dest|work)(?:dir|directory)$/i.test(name);
/** File constructors/path conversions are separated from actual reads/writes.
 * The alias adapter requires one binding and only known write uses; escapes,
 * reassignments, dynamic paths and unanalysed readers retain explicit unknowns. */
export function groovyFileIO(source:string,parameters:Record<string,unknown>):GroovyFileIO{
 const lexical=groovyLexicalProjection(source),text=lexical.text,reads=new Set<string>(),writes=new Set<string>(),unknowns=new Set<string>(lexical.unknowns);
 if(/\bdef\s+file\s*\(|(?:^|[;{}])\s*file\s*=(?!=)/m.test(text))unknowns.add('Groovy file callable is shadowed or rebound');
 const generatedWorkPath=(expression:string)=>/^(["'])\$\{?workflow\.workDir\}?\/[^$"'\r\n]+\1$/.test(expression)&&!expression.split('/').includes('..');
 const calls=[...text.matchAll(/\b(?:new\s+(?:java\.io\.)?File|file)\s*\(/g)];
 for(const call of calls){const start=call.index!,argsStart=start+call[0].length;let end=argsStart,depth=0,quote='';
  if(text[start-1]==='.')unknowns.add('unresolved file method receiver');
  for(;end<text.length;end++){const c=text[end];if(quote){if(c===quote&&text[end-1]!=='\\')quote='';continue;}if(c==='"'||c==="'"){quote=c;continue;}if(c==='(')depth++;else if(c===')'){if(!depth)break;depth--;}}
  if(end>=text.length){unknowns.add('unparsed Groovy file expression');continue;}
  const constructor=/^new\s/.test(call[0]),args=argumentsAt(text,argsStart);
  if(!args||args.length!==1&&!(constructor&&args.length===2)){unknowns.add('unsupported Groovy file arguments');continue;}
  const expression=args[0],parent=scalarExpression(expression,parameters),child=args.length===2?scalarExpression(args[1],parameters):undefined;
  const value=args.length===1?parent:parent!==undefined&&child&&!/^(?:\/|\\|[a-z][a-z0-9+.-]*:)/i.test(child)?parent+'/'+child:undefined;
  const rest=text.slice(end+1),directWrite=/^\s*\.(?:text\s*=(?!=)|write\s*\()/.test(rest);
  if(value!==undefined&&/^[a-z][a-z0-9+.-]*:\/\//i.test(value)){unknowns.add('external Groovy file access');continue;}
  let writesOnly=directWrite;
  if(!writesOnly){const linePrefix=text.slice(text.lastIndexOf('\n',start-1)+1,start),alias=/(?:^|[;{}])\s*(?:def\s+)?([A-Za-z_]\w*)\s*=\s*$/.exec(linePrefix)?.[1];
   if(alias){const occurrences=[...text.matchAll(new RegExp('\\b'+alias+'\\b','g'))];writesOnly=occurrences.length>1&&occurrences.every(m=>m.index!<start&&m.index!>=start-linePrefix.length||m.index!>end&&/^\s*\.(?:text\s*=(?!=)|write\s*\()/.test(text.slice(m.index!+alias.length)));}
  }
  if(writesOnly){if(value!==undefined)writes.add(value);else if(generatedWorkPath(expression))writes.add('<workflow.workDir>/'+expression.slice(expression.indexOf('/')+1,-1));else unknowns.add('unresolved generated file destination');continue;}
  const parameter=/^params\.([A-Za-z_]\w*)$/.exec(expression)?.[1];
  if(!constructor&&parameter&&isOutputDirectoryParameter(parameter)&&value!==undefined&&!/[*?{[]/.test(value)&&/^\s*[,)]/.test(rest)){
   // A bare directory argument carries a location into a consumer. It does
   // not prove that every pre-existing file underneath it is an input.
   unknowns.add('unresolved use of output directory argument: '+expression);continue;
  }
  // A file value may escape into a consumer. Treat its resolved path as an
  // input rather than trusting that a later arbitrary consumer only writes.
  if(value!==undefined)reads.add(value);else unknowns.add('unresolved Groovy file read or escaped alias');
  if(constructor&&!/^\s*\.text\b/.test(rest))unknowns.add('unanalysed File constructor consumer');
 }
 if(/\b(?:readFile|readLines|readText|readBytes|text)\s*\(/.test(text))unknowns.add('unresolved Groovy reader call');
 return{reads:[...reads],writes:[...writes],unknowns:[...unknowns]};
}
const standard=new Set(['sys','csv','re','json','pathlib','collections','math','os','typing','builtins','functools','itertools','statistics','string','io','argparse','dataclasses']);
function pythonCallGuard(source:string){
 const unknowns=new Set<string>(),defined=new Set([...source.matchAll(/\bdef\s+([A-Za-z_]\w*)\s*\(/g)].map(m=>m[1]));
 const builtins=new Set(['open','len','str','int','float','bool','print','range','enumerate','zip','sorted','sum','min','max','list','tuple','set','dict','next','abs','round','all','any']);
 const methods=new Set(['read','readline','readlines','write','writelines','close','flush','split','strip','rstrip','lstrip','startswith','endswith','lower','upper','replace','join','partition','rpartition','get','items','values','keys','append','extend','sort','reverse','count']);
 const qualified=new Set(['io.open','builtins.open','csv.reader','csv.DictReader','csv.writer','csv.DictWriter','json.loads','json.dumps','re.sub','re.findall','re.match','re.search','os.path.join','os.path.basename','os.path.dirname','os.path.isabs','sys.exit']);
 const fileMethods=new Set(['read','readline','readlines','write','writelines','close','flush']),handles=new Set([...source.matchAll(/\bwith\s+(?:io\.|builtins\.)?open\([^\n]*\)\s+as\s+(\w+)/g)].map(m=>m[1]));
 for(const assignment of source.matchAll(/^\s*(\w+)\s*=\s*(?:io\.|builtins\.)?open\s*\(/gm))handles.add(assignment[1]);
 for(const assignment of source.matchAll(/^\s*(\w+)\s*=\s*(.+)$/gm))if(handles.has(assignment[1])&&!/^(?:io\.|builtins\.)?open\s*\(/.test(assignment[2]))unknowns.add('Python file handle is rebound: '+assignment[1]);
 if(/^\s*from\s+\S+\s+import\b/m.test(source))unknowns.add('Python from-import aliases are outside the bounded I/O adapter');
 if(/^\s*import\s+[^\n#]+\bas\s+/m.test(source))unknowns.add('Python import aliases are outside the bounded I/O adapter');
 for(const assignment of source.matchAll(/^\s*([A-Za-z_]\w*)\s*=/gm))if(builtins.has(assignment[1])||defined.has(assignment[1]))unknowns.add('Python callable name is rebound: '+assignment[1]);
 for(const definition of source.matchAll(/\bdef\s+\w+\s*\(([^)]*)\)/g))for(const name of definition[1].match(/[A-Za-z_]\w*/g)??[])if(builtins.has(name)||defined.has(name))unknowns.add('Python callable parameter shadows a known call: '+name);
 if(/\b(?:getattr|setattr|delattr|vars|dir|type|object|__builtins__|__dict__|__class__|__getattribute__)\b|^\s*(?:class|async|@)\b|\)\s*\(|\]\s*\(/m.test(source))unknowns.add('Python reflection, class construction or indirect invocation is unresolved');
 if(/[^\x00-\x7f]/.test(source))unknowns.add('Non-ASCII Python source is outside the bounded call-target adapter');
 for(const match of source.matchAll(/\b([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*)\s*\(/g)){
  const target=match[1],last=target.split('.').at(-1)!,method=target.includes('.')||source[match.index!-1]==='.';
  if(['if','while','for','with'].includes(target))continue;
  const root=target.split('.')[0],directOpen=source[match.index!-1]==='.'&&/\b(?:io\.|builtins\.)?open\s*\([^;\n]*\)\s*\.\s*$/.test(source.slice(0,match.index));
  if(qualified.has(target)||!method&&(builtins.has(target)||defined.has(target))||method&&methods.has(last)&&!standard.has(root)&&(!fileMethods.has(last)||handles.has(root)||directOpen))continue;
  unknowns.add('unsupported Python call target: '+target);
 }
 return[...unknowns];
}
export function pythonIO(source:string,argv?:string[]):PythonIO{
 const reads=new Set<string>(),writes=new Set<string>(),unknowns=new Set<string>(),imports=new Set<string>(),aliases=new Map<string,string>(),assigned=new Set<string>();
 const value=(expression:string):string|undefined=>{expression=expression.trim();const quoted=/^(['"])([^'"\r\n]*)\1$/.exec(expression);if(quoted)return quoted[2];const argument=/^sys\.argv\[(\d+)\]$/.exec(expression);if(argument)return argv?.[Number(argument[1])];return aliases.get(expression);};
 for(const line of source.split('\n')){const assignment=/^([ \t]*)([A-Za-z_]\w*)\s*=\s*(.+?)\s*(?:#.*)?$/.exec(line);if(assignment){if(assigned.has(assignment[2])||assignment[1]){aliases.delete(assignment[2]);if(new RegExp('\\bopen\\s*\\(\\s*'+assignment[2]+'\\b').test(source))unknowns.add('conditional or reassigned Python alias: '+assignment[2]);}else{const bound=value(assignment[3]);if(bound!==undefined)aliases.set(assignment[2],bound);}assigned.add(assignment[2]);}}
 for(const match of source.matchAll(/^\s*(?:from\s+([\w.]+)\s+import\b|import\s+([^\n#]+))/gm)){for(const module of (match[1]?[match[1]]:match[2].split(',').map(m=>m.trim().split(/\s+/)[0]))){imports.add(module.split('.')[0]);if(!standard.has(module.split('.')[0]))unknowns.add('external or unresolved Python import: '+module);}}
 if(/\bsys\.argv(?:\s*\[[^\]]+\])?\s*=|\bopen\s*=|\bdef\s+open\b/.test(source))unknowns.add('Python argv or open is rebound');
 for(const issue of pythonCallGuard(source))unknowns.add(issue);
 if(/\b(?:__import__|eval|exec|compile|globals|locals|input)\s*\(|\bsys\.(?:stdin|path|modules)\b|\b(?:requests|urllib|socket|subprocess|importlib)\b|\bos\.(?:environ|getenv|system|popen|listdir|walk|scandir|stat|access|readlink|chdir)\b|\bos\.path\.(?:exists|isfile|isdir|getsize|getmtime)\b/.test(source))unknowns.add('dynamic Python code, environment, filesystem traversal or external access');
 let recognised=0;for(const match of source.matchAll(/\bopen\s*\(\s*([^,\n)]+)(?:,\s*([^,\n)]+))?\s*\)/g)){
  recognised++;const path=value(match[1]),mode=match[2]===undefined?'r':value(match[2]);if(path===undefined||mode===undefined||/\bdef\s+\w+\s*\(/.test(source)&&/^[A-Za-z_]\w*$/.test(match[1].trim())){unknowns.add('unresolved Python open expression');continue;}if(/^[wax]b?$/.test(mode))writes.add(path);else if(/^r(?:b|\+|b\+|\+b)?$/.test(mode)){reads.add(path);if(mode.includes('+'))writes.add(path);}else unknowns.add('unsupported Python open mode');
 }
 if((source.match(/\bopen\s*\(/g)??[]).length!==recognised)unknowns.add('unparsed Python open expression');
 if(/\.(?:read_text|read_bytes|read_csv|loadtxt|glob|rglob|iterdir)\s*\(|\b(?:Path|readFile|readLines)\s*\(/.test(source))unknowns.add('unresolved Python helper file access');
 // A local stdlib module shadow can change import semantics; callers also hash
 // visible helper files and reject any matching project module separately.
 return{reads:[...reads],writes:[...writes],unknowns:[...unknowns],imports:[...imports]};
}
export function scalarExpression(expression:string,parameters:Record<string,unknown>,bindings:Record<string,string>={},allowBare=false):string|undefined{
 expression=expression.trim();const param=/^params\.([A-Za-z_]\w*)$/.exec(expression);if(param)return typeof parameters[param[1]]==='string'?parameters[param[1]] as string:undefined;if(Object.hasOwn(bindings,expression))return bindings[expression];
 const quoted=/^(['"])([\s\S]*)\1$/.exec(expression);if(quoted)expression=quoted[2];else if(!allowBare||!/^(?:[\w./-]|\$\{[^}]+\}|\$[A-Za-z_]\w*)+$/.test(expression))return undefined;
 let failed=false;expression=expression.replace(/\$\{([^}]+)\}|\$([A-Za-z_]\w*)/g,(_,braced,bare)=>{const key=braced??bare;if(key==='projectDir'||key==='baseDir')return'.';if(Object.hasOwn(bindings,key))return bindings[key];const p=/^params\.([A-Za-z_]\w*)$/.exec(key);if(p&&typeof parameters[p[1]]==='string')return parameters[p[1]] as string;failed=true;return'';});return failed?undefined:expression;
}
function argumentsAt(source:string,start:number):string[]|undefined{
 const args:string[]=[];let depth=0,quote='',part='';for(let i=start;i<source.length;i++){const c=source[i];if(quote){part+=c;if(c===quote&&source[i-1]!=='\\')quote='';continue;}if(c==='"'||c==="'"){quote=c;part+=c;continue;}if(c==='('){depth++;part+=c;}else if(c===')'){if(!depth){if(part.trim())args.push(part.trim());return args;}depth--;part+=c;}else if(c===','&&!depth){args.push(part.trim());part='';}else part+=c;}return undefined;
}
function invocationValue(expression:string,parameters:Record<string,unknown>):string|undefined{
 const wrapper=/^(?:file|(?:Channel|channel)\.value)\s*\(([\s\S]*)\)$/.exec(expression.trim());return wrapper?invocationValue(wrapper[1],parameters):scalarExpression(expression,parameters);
}
function processArguments(source:string,parameters:Record<string,unknown>){
 const result:Record<string,string>={},ambiguous=new Set<string>();for(const definition of source.matchAll(/\bprocess\s+([A-Za-z_]\w*)\s*\{/g)){
  const rest=source.slice(definition.index!+definition[0].length),section=/\binput\s*:\s*([\s\S]*?)(?=^\s*(?:output|script|shell|stub|when)\s*:)/m.exec(rest);if(!section)continue;
  const lines=section[1].split('\n').map(s=>s.trim()).filter(s=>s&&!s.startsWith('//')),formals=lines.map(s=>/^(?:path|val)\s+([A-Za-z_]\w*)\s*$/.exec(s)?.[1]);if(formals.some(v=>!v))continue;
  const calls=[...source.matchAll(new RegExp('\\b'+definition[1]+'\\s*\\(','g'))];if(calls.length!==1)continue;const args=argumentsAt(source,calls[0].index!+calls[0][0].length);if(args?.length!==formals.length)continue;
  for(const [index,formal]of formals.entries()){const value=invocationValue(args[index],parameters);if(value===undefined)continue;if(Object.hasOwn(result,formal!)&&result[formal!]!==value)ambiguous.add(formal!);else result[formal!]=value;}
 }for(const key of ambiguous)delete result[key];return result;
}
export function pythonBindings(source:string,parameters:Record<string,unknown>):{bindings:PythonBinding[];unknowns:string[];python:boolean}{
 const bindings:PythonBinding[]=[],unknowns:string[]=[],formals=processArguments(source,parameters);let python=false;
 for(const match of source.matchAll(/^\s*(python(?:3(?:\.\d+)?)?)\s+([^\r\n]+)$/gm)){
  python=true;if(match[1]!=='python3')unknowns.push('Python invocation does not select the identified python3 interpreter');const tokens=match[2].match(/"[^"\r\n]*"|'[^'\r\n]*'|\S+/g)??[],resolved=tokens.map(t=>scalarExpression(t,parameters,formals,true));
  if(tokens.some(t=>/[<>|;&`]/.test(t))||resolved.some(t=>t===undefined)||!resolved[0]?.endsWith('.py')){unknowns.push('Python invocation has unresolved helper/argument bindings');continue;}bindings.push({path:resolved[0]!,argv:resolved as string[]});
 }return{bindings,unknowns,python};
}
