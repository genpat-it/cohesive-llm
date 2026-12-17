import {mkdir,writeFile} from 'node:fs/promises';
import {resolve,dirname,basename} from 'node:path';
import {existsSync,realpathSync} from 'node:fs';
import {homedir,tmpdir} from 'node:os';
import {ROOT} from './config.ts';

// Native macOS development: no image rebuild, no access to private study data.
export async function localSandbox(cwd:string,state:string,publicSources:string,readonlyOrigin=process.env.IZS_READONLY_ORIGIN,readonlyCodeRoot=process.env.IZS_BASELINE_ROOT,studyIsolation=false,privateScoringCopy=false){
 const scratch=resolve(state,'scratch');await mkdir(scratch,{recursive:true});
 // Seatbelt matches canonical paths, including /var -> /private/var and resource symlinks.
 const canonical=(path:string)=>{
  let parent=resolve(path);const suffix:string[]=[];
  for(;;)try{return resolve(realpathSync(parent),...suffix);}catch(e:any){if(e.code!=='ENOENT')throw e;const next=dirname(parent);if(next===parent)throw e;suffix.unshift(basename(parent));parent=next;}
 };
 const subtree=(p:string)=>`(subpath ${JSON.stringify(canonical(p))})`;
 const harnessPaths=['backend/src/pi-qwen-canaries.ts','scripts/pi-qwen-canaries.ts','backend/test/pi-qwen-canaries.test.ts'];
 const readonlyRoots=[...new Set([readonlyOrigin,readonlyCodeRoot].filter((root):root is string=>!!root).map(root=>resolve(root)))];
 const privateData=resolve(ROOT,'data/private');
 const scoredCopy=canonical(cwd).slice(canonical(privateData).length+1);
 if(privateScoringCopy&&(!studyIsolation||!canonical(cwd).startsWith(canonical(privateData)+'/')||!/^operator-studies\/[^/]+\/[^/]+\/candidate-(?:observations|publications)\/[a-f0-9-]{36}\/project$/.test(scoredCopy)))throw Error('Private native scoring requires a disposable case-owned candidate copy');
 const privateDataFilter=privateScoringCopy?`(require-all ${subtree(privateData)} (require-not ${subtree(cwd)}))`:subtree(privateData);
 const ancestry:string[]=[];
 if(privateScoringCopy)for(let parent=dirname(canonical(cwd));parent.startsWith(canonical(privateData));parent=dirname(parent))ancestry.push(`(require-not (literal ${JSON.stringify(parent)}))`);
 // Java resolves the real working directory through its existing ancestors.
 // Keep directory contents and all sibling paths private during that lookup.
 const privatePolicy=privateScoringCopy?`(deny file-read-data file-write* ${privateDataFilter})\n(deny file-read* (require-all ${privateDataFilter} ${ancestry.join(' ')}))\n`:`(deny file-read* file-write* ${privateDataFilter})\n`;
 const protectedPaths=[resolve(ROOT,'../backend'),resolve(ROOT,'../cohesive-llm-benchmark-eval-full'),
  // The canary controller owns fixtures, independent scoring and handwritten
  // harness controls. A coding worker needs none of these implementation files.
  ...harnessPaths.map(p=>resolve(ROOT,p)),
  ...readonlyRoots.flatMap(root=>['data/private','results','.runtime','.env',...harnessPaths].map(p=>resolve(root,p))),
  ...['.ssh','.aws'].map(p=>resolve(homedir(),p))];
 let studyPolicy='';
 if(studyIsolation){
  // The source readers share a checkout with the independent evaluator. Permit only
  // their runtime entry points in directories that also contain study controls.
  const runtimeScripts=['nextflow','native-nextflow-capture.ts','nextflow-docs','nextflow-docs.ts','inspect-nextflow.py','nextflow_graph.py'];
  const runtimePins=['nextflow-docs.json','nextflow-graph.json','nextflow-parser.json'];
  const outside=(directory:string,permitted:string[])=>`(require-all ${subtree(directory)} ${permitted.map(path=>`(require-not ${subtree(path)})`).join(' ')})`;
  const studyRoots=[...new Set([resolve(ROOT),...readonlyRoots])];
  const controllerOnly=['.env','evaluation','backend/test','backend/dist','experiments','examples','docs','AGENTS.md','RESEARCH.md','RESUME_CHECKPOINT.md','PAUSED_HANDOFF.md','.git',
   'backend/src/three-case-study.ts','backend/src/staged-workflow-pilot.ts','backend/src/frozen-score.ts','backend/src/behavior-comparison.ts','backend/src/reference-comparison.ts','backend/src/evaluation.ts','backend/src/scientist-interaction-scoring.ts','backend/src/scientist-workflow-scoring.ts'];
  const reads=studyRoots.flatMap(root=>[
   ...controllerOnly.map(path=>subtree(resolve(root,path))),
   outside(resolve(root,'scripts'),runtimeScripts.map(file=>resolve(root,'scripts',file))),
   outside(resolve(root,'environments'),runtimePins.map(file=>resolve(root,'environments',file))),
   // Code and runtime resources can be shared. Study input data must come
   // from this case or the selected public source snapshot in either checkout.
   outside(resolve(root,'data'),[cwd,state,publicSources]),
  ]);
  // Host scratch directories can contain sibling candidates or evaluator copies.
  // An immutable worker checkout may itself live under a temporary directory.
  const runtimeFiles=['backend/src','shared','backend/package.json','backend/tsconfig.json','package.json','node_modules','.tools',
   ...runtimeScripts.map(file=>'scripts/'+file),...runtimePins.map(file=>'environments/'+file)];
  const temporaryAccess=[cwd,state,publicSources,...studyRoots.flatMap(root=>runtimeFiles.map(path=>resolve(root,path)))];
  for(const directory of new Set(['/private/tmp','/private/var/tmp','/private/var/folders',canonical(tmpdir())])){
   const prefix=canonical(directory)+'/';
   const allowed=temporaryAccess.filter(path=>canonical(path).startsWith(prefix)).map(subtree);
   // Opening the launcher cwd and following a shared node_modules/.tools symlink
   // require the directory or link itself. This never grants its sibling files.
   const exact=studyRoots.flatMap(root=>[root,resolve(root,'node_modules'),resolve(root,'.tools')]).filter(path=>resolve(path).startsWith(prefix));
   allowed.push(...exact.map(path=>`(literal ${JSON.stringify(resolve(path))})`));
   reads.push(allowed.length?`(require-all ${subtree(directory)} ${allowed.map(filter=>`(require-not ${filter})`).join(' ')})`:subtree(directory));
  }
  // The archived v2 repository is nested in an older independent Git repository
  // with its own study datasets, archived copies and Git object database.
  if(readonlyOrigin){
   const origin=resolve(readonlyOrigin),parent=dirname(origin);
   if(basename(origin)==='v2'&&existsSync(resolve(parent,'.git')))reads.push(outside(parent,[origin,resolve(ROOT),cwd,state,publicSources]));
  }
  // macOS Bash 3.2 ignores TMPDIR for heredocs. Hide only the system
  // temp directory entries so it falls back to the case-owned cwd.
  const shellTempRoots=['/tmp','/private/tmp','/var/tmp','/private/var/tmp','/usr/tmp'];
  const shellTempMetadata=shellTempRoots.map(path=>`(literal ${JSON.stringify(path)})`).join(' ');
  studyPolicy=`(deny file-read-data ${reads.join(' ')})\n(deny file-read-metadata ${shellTempMetadata})\n`;
 }
 // Worktrees may live below ~/.codex; expose this checkout, never account/session state.
 const codexPrivate=`(require-all ${subtree(resolve(homedir(),'.codex'))} (require-not ${subtree(ROOT)}))`;
 const otherResults=`(require-all ${subtree(resolve(ROOT,'results'))} (require-not ${subtree(cwd)}) (require-not ${subtree(state)}))`;
 const otherRuntime=`(require-all ${subtree(resolve(ROOT,'.runtime'))} (require-not ${subtree(cwd)}) (require-not ${subtree(state)}))`;
 const privateSnapshots=`(require-all ${subtree(resolve(ROOT,'data'))} (require-not ${subtree(publicSources)}) (require-not ${subtree(cwd)}) (require-not ${subtree(state)}))`;
 const otherWrites=`(require-all ${subtree(ROOT)} (require-not ${subtree(cwd)}) (require-not ${subtree(state)}))`;
 const profile=`(version 1)\n(allow default)\n${privatePolicy}(deny file-read* file-write* ${protectedPaths.map(subtree).join(' ')})\n(deny file-read-data file-write* ${codexPrivate})\n${studyPolicy}(deny file-read-data file-write* ${otherResults} ${otherRuntime} ${privateSnapshots})\n(deny file-write* ${otherWrites} ${subtree(publicSources)} ${readonlyRoots.map(subtree).join(' ')})\n`;
 const path=resolve(state,'worker.sb');await writeFile(path,profile);
 return{path,scratch};
}
