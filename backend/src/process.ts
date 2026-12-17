import { spawn } from 'node:child_process';
export interface CommandResult { code:number; stdout:string; stderr:string; timedOut:boolean; truncated:boolean }
export async function command(exe:string,args:string[],options:{cwd:string;env?:NodeJS.ProcessEnv;timeout?:number;signal?:AbortSignal;stdin?:string;onLine?:(s:string)=>void}):Promise<CommandResult>{
  if(options.signal?.aborted)throw new Error('Cancelled');
  return new Promise((resolve,reject)=>{let stdout='',stderr='',pending='',timedOut=false,truncated=false;const max=2_000_000;
    const child=spawn(exe,args,{cwd:options.cwd,env:options.env??process.env,stdio:['pipe','pipe','pipe'],detached:process.platform!=='win32'});
    let killer:NodeJS.Timeout|undefined;
    const stop=()=>{try{process.kill(-child.pid!,'SIGTERM');}catch{child.kill('SIGTERM');}killer=setTimeout(()=>{try{process.kill(-child.pid!,'SIGKILL');}catch{child.kill('SIGKILL');}},2000);killer.unref();};
    const timeout=options.timeout??120000;
    const timer=timeout>0?setTimeout(()=>{timedOut=true;stop();},timeout):undefined;
    options.signal?.addEventListener('abort',stop,{once:true});
    child.stdout.on('data',b=>{const s=b.toString();if(stdout.length<max)stdout+=s.slice(0,max-stdout.length);else truncated=true;if(options.onLine){pending+=s;let n;while((n=pending.indexOf('\n'))>=0){options.onLine(pending.slice(0,n));pending=pending.slice(n+1);}}});
    child.stderr.on('data',b=>{if(stderr.length<max)stderr+=b.toString().slice(0,max-stderr.length);else truncated=true;});
    const clean=()=>{clearTimeout(timer);if(killer)clearTimeout(killer);options.signal?.removeEventListener('abort',stop);};
    child.on('error',e=>{clean();reject(e);});child.on('close',code=>{clean();if(pending&&options.onLine)options.onLine(pending);resolve({code:code??-1,stdout,stderr,timedOut,truncated});});
    if(options.stdin)child.stdin.end(options.stdin);else child.stdin.end();
  });
}
