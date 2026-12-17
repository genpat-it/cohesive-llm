import {access,stat} from 'node:fs/promises';
import {constants} from 'node:fs';
import {isAbsolute,join,resolve} from 'node:path';
import {ROOT} from './config.ts';

// GUI/Terminal workers do not inherit Codex's bundled-tool PATH. Prefer a
// provisioned application tool, while allowing an explicit host executable.
export async function ripgrepBinary(env:NodeJS.ProcessEnv=process.env){
 const executable=async(path:string)=>{await access(path,constants.X_OK);if(!(await stat(path)).isFile())throw new Error('Not a file');};
 if(env.RG_BINARY!==undefined){
  if(!isAbsolute(env.RG_BINARY))throw new Error('RG_BINARY must be an absolute executable path');
  try{await executable(env.RG_BINARY);return env.RG_BINARY;}catch{throw new Error('RG_BINARY is not an executable file: '+env.RG_BINARY);}
 }
 const name=process.platform==='win32'?'rg.exe':'rg';
 const candidates=[resolve(ROOT,'.tools/bin',name),...(process.platform==='darwin'?['/opt/homebrew/bin/rg','/usr/local/bin/rg']:['/usr/local/bin/rg','/usr/bin/rg']),...(env.PATH??'').split(process.platform==='win32'?';':':').filter(p=>p&&isAbsolute(p)).map(p=>join(p,name))];
 for(const candidate of new Set(candidates))try{await executable(candidate);return candidate;}catch{}
 throw new Error('Source search requires ripgrep. Run node --import tsx scripts/install-source-search.ts --from /absolute/path/to/rg, or set RG_BINARY to an executable absolute path.');
}
