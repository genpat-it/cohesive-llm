import {createHash} from 'node:crypto';
import {posix} from 'node:path';
import {readText} from './files.ts';

const digest=(text:string)=>createHash('sha256').update(text).digest('hex');
const safeName=(segment:string)=>/^[\w-][\w.-]*$/.test(segment);
export const helperLiteral=/^[ \t]*template\s*(?:\([ \t]*)?['"]([\w-][\w.-]+)['"][ \t]*\)?[ \t]*$/m;

export type SourceLocator =
 | {status:'UNVERIFIED';reason:string}
 | {status:'VERIFIED';alias:string;path:string;sha256:string;copies:number;scope:string};

/** A public card is a locator only. Do not copy its prose, extracted port
 * labels, study metadata, or unverified file names into the system message. */
export async function locatePublicSource(cwd:string,root:string,request:string,libraries:string[],limit:number):Promise<SourceLocator|undefined>{
 const packet=await readText(cwd,'public-inputs.json',limit).then(text=>JSON.parse(text)).catch(()=>undefined);
 if(packet?.request!==request)return;
 const record=packet.public_context?.catalog_record;
 if(!record)return;
 const alias=record.source_file, sha256=record.source_sha256;
 if(typeof alias!=='string'||alias.length>384||!alias.endsWith('.nf')||!alias.split('/').every(safeName)
  ||typeof sha256!=='string'||!/^([a-f0-9]{64})$/.test(sha256)){
  return {status:'UNVERIFIED',reason:'The public source locator is incomplete or invalid. Confirm the approved path and revision.'};
 }
 const [prefix,...parts]=alias.split('/');
 // A named existing library never falls through to a sibling revision. For
 // legacy archive prefixes retain the entire suffix including its parents.
 const owners=libraries.includes(prefix)?[prefix]:parts.length>=2?libraries.filter(safeName):[];
 const matches=[];
 for(const owner of owners){
  const path=[owner,...parts].join('/');
  const source=await readText(root,path,limit).catch(()=>undefined);
  if(!source||source.includes('\uFFFD')||digest(source)!==sha256)continue;
  matches.push({path,source});
 }
 if(!matches.length)return {status:'UNVERIFIED',reason:'No readable public declaration matched the supplied path and hash. Ask for the revision before attributing behavior.'};
 const copies=matches.length;
 let path=matches[0].path;
 let scope=copies===1?'Verified declaration only.':'Shared declaration only. Identical bytes do not establish equivalent pipelines.';
 const templates=[...matches[0].source.matchAll(new RegExp(helperLiteral,'gm'))].map(m=>m[1]);
 if(templates.length>1&&copies>1)return {status:'UNVERIFIED',reason:'Multiple owners and template dependencies. Select a library before attributing behavior.'};
 if(templates.length===1){
  const helpers=[];
  for(const copy of matches){
   const helper=posix.join(posix.dirname(copy.path),'templates',templates[0]);
   const text=await readText(root,helper,limit).catch(()=>undefined);
   if(text!==undefined)helpers.push({path:copy.path,hash:digest(text)});
  }
  if(new Set(helpers.map(helper=>helper.hash)).size>1){
   return {status:'UNVERIFIED',reason:'Matching declarations have different templates. Select a library before attributing behavior.'};
  }
  if(helpers.length)path=helpers[0].path;
  if(helpers.length!==copies)scope=helpers.length?'Only some owners supply the template. Limit helper claims to the selected source.':
   'Template unavailable. Only the declaration is verified.';
 }
 return {status:'VERIFIED',alias,path,sha256,copies,scope};
}

/** The user's excluded alternatives must not contribute positive match
 * weights. Keep the question intact for the model, including its negatives. */
export function positiveSubject(request:string){
 return request.replace(/\b(?:rather than|instead of|excluding|(?:do not|don['’]t) (?:mean|use|select|choose|switch to)|not (?!only\b|just\b)(?=(?:its |the |a |an |requesting |asking |using |[\w-]+ (?:workflow|step|module|pipeline|component)\b)))[^,;.!?\n]*?(?=\bbut\b|[,;.!?\n]|$)/gi,' ');
}
