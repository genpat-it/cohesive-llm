import {spawn, type ChildProcessWithoutNullStreams} from 'node:child_process';
import {existsSync} from 'node:fs';
import {resolve} from 'node:path';
import {createInterface} from 'node:readline';
import {fileURLToPath} from 'node:url';

const root=fileURLToPath(new URL('../..',import.meta.url));
export type IntentScore = (text:string)=>Promise<number | null>;

// One local CPU process per Studio server. No user-controlled executable,
// network requests, credentials, conversation history or project files.
export function localIntentModel(location = process.env.STUDIO_ROUTER_DIR) {
  const dir=resolve(location || resolve(root,'.runtime/auto-router'));
  const python=resolve(dir,'venv/bin/python');
  const enabled=location!=='off' && existsSync(python) && existsSync(resolve(dir,'model_quint8_avx2.onnx'));
  let child:ChildProcessWithoutNullStreams | undefined;
  let next=0, retryAt=0;
  const waiting=new Map<number,(value:number|null)=>void>();
  function stop(proc:ChildProcessWithoutNullStreams) {
    if(child!==proc)return;
    child=undefined;
    retryAt=Date.now()+30_000;
    proc.kill();
    for(const finish of waiting.values())finish(null);
  }
  function start() {
    const proc=spawn(python,['-I',resolve(root,'scripts/studio-router.py'),dir],{
      env:{PATH:'/usr/bin:/bin',PYTHONUTF8:'1'},stdio:'pipe',
    });
    child=proc;
    proc.once('error',()=>stop(proc));
    proc.once('exit',()=>stop(proc));
    proc.stdin.on('error',()=>stop(proc));
    proc.stderr.resume();
    createInterface({input:proc.stdout}).on('line',line=>{
      if(child!==proc)return;
      try{
        const {id,score}=JSON.parse(line);
        if(!waiting.has(id))return stop(proc);
        waiting.get(id)!(Number.isFinite(score)&&score>=0&&score<=1?score:null);
      }catch{stop(proc);}
    });
    return proc;
  }
  const score:IntentScore=async text=>{
    if(!enabled || retryAt>Date.now() || waiting.size>=16 || !text || text.length>2000)return null;
    const proc=child??start(),id=++next;
    return new Promise(resolve=>{
      const timer=setTimeout(()=>stop(proc),6000);
      waiting.set(id,result=>{
        clearTimeout(timer);
        waiting.delete(id);
        resolve(result);
      });
      proc.stdin.write(JSON.stringify({id,text})+'\n');
    });
  };
  return {enabled,score,close(){if(child)stop(child);}};
}
