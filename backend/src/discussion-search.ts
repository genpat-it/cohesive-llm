import {lstat,readdir} from 'node:fs/promises';
import {safePath} from './files.ts';
import type {SourceQuery} from './sources.ts';

async function exists(root:string,path:string){
 try{await lstat(await safePath(root,path));return true;}
 catch(error){
  if(['ENOENT','ENOTDIR'].includes((error as NodeJS.ErrnoException).code??''))return false;
  throw error;
 }
}

// Scope is resolved once, before catalog lookup, evidence reuse and actual IO.
// Project paths must never silently become public reads after a failed lookup.
export async function discussionSelector(cwd:string,root:string,raw:SourceQuery):Promise<SourceQuery>{
 const args={...raw};
 if(args.reference===false){
  if(args.library)throw Error('library selects approved sources. Use reference:true with library, or remove library to inspect the project.');
  return args;
 }
 const path=args.path,first=path?.split('/')[0];
 if(!args.library&&(!path||path==='.')){
  if(!path&&args.query?.trim())args.reference=true;
  return args;
 }
 const libraries=(await readdir(root,{withFileTypes:true})).filter(d=>d.isDirectory()&&!d.name.startsWith('.')).map(d=>d.name).sort();
 const prefix=first==='references';
 if(args.library){
  if(first&&!prefix&&first!==args.library&&libraries.includes(first))
   throw Error('Source path is outside the selected library. Use a root-relative path beginning with the selected library name.');
  if(!libraries.includes(args.library)){
   const names=libraries.slice(0,12).join(', ').slice(0,260);
   throw Error(`Unknown library. Use inspect_sources({ "reference": true }) for public roots. Visible names include ${names||'(none)'}. Use path for subdirectories.`);
  }
  args.reference=true;
 }
 if(args.reference===undefined&&first&&(prefix||libraries.includes(first))){
  if(await exists(cwd,first))throw Error('Ambiguous source root. Specify reference:true for the approved library or reference:false for the project.');
  args.reference=true;
 }
 if(args.reference&&prefix){
  if(path==='references'||path==='references/')delete args.path;
  else args.path=path!.slice('references/'.length);
 }
 // Bind a relative path to its declared owner before lookup caching. A
 // references/ prefix is always root-relative. Never search a sibling owner.
 if(args.library&&args.path&&args.path!=='.'){
  const parts=args.path.split('/');
  if(!parts[0]||parts.some(part=>part.startsWith('.')))throw Error('Use a relative public path without hidden or traversal segments.');
  if(parts[0]!==args.library){
   if(prefix||libraries.includes(parts[0]))throw Error('Source path is outside the selected library.');
   if(await exists(root,args.path))throw Error('Ambiguous public path. Begin the path with the selected library name.');
   args.path=args.library+'/'+args.path;
  }
  if(!await exists(root,args.path))
   throw Error('No current entry at '+args.path.slice(0,240)+'. List the selected library to check the path. This miss cannot establish component absence.');
 }
 return args;
}
