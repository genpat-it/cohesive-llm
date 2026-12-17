/** Stage an existing ripgrep executable for native workers; no package download. */
import {copyFile,readFile,writeFile,mkdir,chmod,access} from 'node:fs/promises';
import {constants} from 'node:fs';
import {createHash} from 'node:crypto';
import {resolve,isAbsolute} from 'node:path';
import {ROOT} from '../backend/src/config.ts';
import {ripgrepBinary} from '../backend/src/source-search.ts';
import {command} from '../backend/src/process.ts';

const args=process.argv.slice(2);
if(args.length&&!(args.length===2&&args[0]==='--from'))throw new Error('Usage: node --import tsx scripts/install-source-search.ts [--from /absolute/path/to/rg]');
const source=args[1]??await ripgrepBinary();if(!isAbsolute(source))throw new Error('--from must be an absolute executable path');
await access(source,constants.X_OK);
const version=await command(source,['--version'],{cwd:ROOT,timeout:10000});
if(version.code!==0||!version.stdout.startsWith('ripgrep '))throw new Error('Selected executable is not a working ripgrep');
const bytes=await readFile(source),sha256=createHash('sha256').update(bytes).digest('hex');
const target=resolve(ROOT,'.tools/bin',process.platform==='win32'?'rg.exe':'rg');await mkdir(resolve(ROOT,'.tools/bin'),{recursive:true});
let previous:Buffer|undefined;try{previous=await readFile(target);}catch(e:any){if(e.code!=='ENOENT')throw e;}
if(previous&&!previous.equals(bytes))throw new Error('A different staged ripgrep already exists. Retain its provenance and explicitly remove/replace it outside an active experiment.');
if(!previous){await copyFile(source,target,constants.COPYFILE_EXCL);await chmod(target,0o755);}
const probe=await command(target,['--version'],{cwd:ROOT,env:{...process.env,PATH:'/usr/bin:/bin'},timeout:10000});
if(probe.code!==0||probe.stdout!==version.stdout)throw new Error('Staged ripgrep failed its stripped-PATH executable check');
const receiptPath=resolve(ROOT,'.tools/source-search.json');
try{const retained=JSON.parse(await readFile(receiptPath,'utf8'));if(retained.sha256!==sha256)throw new Error('Existing source-search provenance differs from the staged binary');console.log(JSON.stringify({...retained,unchanged:true}));process.exit(0);}catch(e:any){if(e.code!=='ENOENT')throw e;}
const receipt={at:new Date().toISOString(),source,target,sha256,bytes:bytes.length,version:version.stdout.split('\n')[0],platform:process.platform,architecture:process.arch,scope:'Copied existing executable; no download; native source search only'};
await writeFile(receiptPath,JSON.stringify(receipt,null,2)+'\n',{flag:'wx'});
console.log(JSON.stringify(receipt));
