import { readFile,writeFile,mkdir,rm,copyFile,mkdtemp } from 'node:fs/promises';
import { resolve,dirname,join } from 'node:path';
import { tmpdir } from 'node:os';
import { files,safePath } from './files.ts';
import { validate } from './nextflow.ts';
import type {BehaviorSpec,Observation,Sample,Relation,Witness,Obligation,SyntaxParser} from '../../shared/types.ts';
export function checkSpec(value:unknown):BehaviorSpec{
 if(typeof value==='string')throw new Error('behavior must be a JSON object, not a JSON-encoded string. Use behavior: {version: 1, samples: [{id: "A"}], obligations: [{relation: "required_outputs", description: "One report per sample", outputs: ["sample_report"]}], observationFile: "results/observations.jsonl", execution: "functional", inputParameter: "samples"}.');
 if(!value||typeof value!=='object'||Array.isArray(value))throw new Error('behavior must be an object matching the declared tool schema, or omit it when unsupported.');
 const s=value as BehaviorSpec;
 if(!s||s.version!==1||!Array.isArray(s.samples)||!s.samples.length||s.samples.length>50||!Array.isArray(s.obligations)||!s.obligations.length)throw new Error('A behavioral specification needs 1..50 samples and explicit obligations');
 if(!['stub','functional'].includes(s.execution)||!/^\w+$/.test(s.inputParameter))throw new Error('Invalid execution mode or input parameter');
 if(!s.observationFile?.endsWith('.jsonl')||s.observationFile.startsWith('.')||s.observationFile.includes('..')||s.observationFile.startsWith('/'))throw new Error('Observation file must be a relative JSONL output artifact');
 if(new Set(s.samples.map(x=>x.id)).size!==s.samples.length||s.samples.some(x=>typeof x.id!=='string'||!x.id))throw new Error('Sample identifiers must be nonempty and unique');
 const known:Relation[]=['input_reordering','sample_addition','sample_removal','reference_broadcast','group_separation','required_outputs','preservation'];
 if(s.obligations.some(o=>!known.includes(o.relation)||typeof o.description!=='string'||(['input_reordering','sample_addition','sample_removal'].includes(o.relation)&&o.independent!==true)))throw new Error('Only explicitly sample-independent requests allow independence transformations');
 return structuredClone(s);
}
export function canonical(rows:Observation[]){return rows.map(r=>JSON.stringify(Object.fromEntries(Object.entries(r).sort(([a],[b])=>a.localeCompare(b))))).sort().join('\n');}
export function inspectObservations(rows:Observation[],samples:Sample[],obligation:Obligation):string|null{
 if(!Array.isArray(rows)||rows.some(r=>!r||typeof r.sample!=='string'||typeof r.output!=='string'))return 'Malformed observation rows; sample and output must be strings.';
 const known=new Map(samples.map(s=>[s.id,s]));
 if(obligation.relation==='required_outputs'){
  for(const sample of samples)for(const output of obligation.outputs??[]){const matches=rows.filter(r=>r.sample===sample.id&&r.output===output);if(matches.length!==1)return `${sample.id} has ${matches.length} ${output} records; expected exactly one.`;}
  for(const r of rows)if(!known.has(r.sample)&&r.sample!=='*')return `Unexpected sample ${r.sample} appears in the outputs.`;
 }
 if(obligation.relation==='group_separation')for(const r of rows){const sample=known.get(r.sample);if(sample&&sample.group!==undefined&&r.group!==sample.group)return `${r.sample} is assigned to group ${r.group??'(missing)'}; expected ${sample.group}.`;}
 if(obligation.relation==='reference_broadcast')for(const sample of samples){const rs=rows.filter(r=>r.sample===sample.id);if(!rs.length)return `${sample.id} receives no output from the shared reference.`;if(sample.reference!==undefined&&rs.some(r=>r.reference!==sample.reference))return `${sample.id} does not retain reference ${sample.reference}.`;}
 return null;
}
export function transform(samples:Sample[],relation:Relation):Sample[]|null{
 if(relation==='input_reordering'){if(samples.length<2)return null;return [...samples.slice(1),samples[0]];}
 if(relation==='sample_removal'){if(samples.length<2)return null;return samples.slice(0,-1);}
 if(relation==='sample_addition'){const first=samples[0];let id=first.id+'_additional';while(samples.some(s=>s.id===id))id+='_';return [...samples,{...first,id}];}
 return null;
}
export type Observe=(samples:Sample[])=>Promise<Observation[]>;
export async function testBehavior(spec:BehaviorSpec,observe:Observe,options:{maxRuns?:number;untargeted?:boolean;previous?:Observation[];signal?:AbortSignal}={}):Promise<Witness[]>{
 checkSpec(spec);const maxRuns=options.maxRuns??10;let runs=0;
 const run=async(samples:Sample[])=>{if(options.signal?.aborted)throw new Error('Cancelled');if(runs>=maxRuns)throw new Error('Test execution budget exhausted');runs++;return observe(samples);};
 let baseline:Observation[];
 try{baseline=await run(spec.samples);}catch(e:any){return[{status:'BLOCKED',relation:spec.obligations[0].relation,detail:e.message,baseline:[],followup:[],samples:spec.samples,runs,evidenceScope:spec.execution}];}
 const results:Witness[]=[];const obligations=[...spec.obligations];if(options.untargeted)obligations.sort((a,b)=>a.relation.localeCompare(b.relation));
 for(const o of obligations){let followed:Observation[]=[],samples=spec.samples;
  try{
   const direct=inspectObservations(baseline,spec.samples,o);let detail=direct;
   if(['required_outputs','group_separation','reference_broadcast'].includes(o.relation)){
    results.push({status:detail?'FAIL':'PASS',relation:o.relation,detail:detail??o.description,baseline,followup:[],samples,runs,evidenceScope:spec.execution});continue;
   }
   if(o.relation==='preservation'){
    if(!options.previous){results.push({status:'BLOCKED',relation:o.relation,detail:'No previous observed version is available for preservation checks.',baseline,followup:[],samples,runs,evidenceScope:spec.execution});continue;}
    const filter=(rows:Observation[])=>rows.filter(r=>!o.outputs?.length||o.outputs.includes(r.output));
    detail=canonical(filter(options.previous))===canonical(filter(baseline))?null:'An output marked for preservation changed after the edit.';
   }else{
    const variant=transform(spec.samples,o.relation);if(!variant)throw new Error('This transformation needs at least two samples.');samples=variant;followed=await run(samples);
    const ids=new Set(o.relation==='sample_removal'?samples.map(s=>s.id):spec.samples.map(s=>s.id));
    const project=(rows:Observation[])=>rows.filter(r=>ids.has(r.sample));
    const violated=spec.obligations.filter(r=>['required_outputs','group_separation','reference_broadcast'].includes(r.relation)).map(r=>inspectObservations(followed,samples,r)).find(Boolean);
    detail=violated??(canonical(project(baseline))===canonical(project(followed))?null:`Outputs changed under ${o.relation.replaceAll('_',' ')} despite an explicit independence requirement.`);
    // Shrink only by removing complete independent samples, retaining the relation's premises.
    if(detail&&spec.samples.length>2&&!options.untargeted){let current=spec.samples;for(let i=0;i<current.length&&current.length>2&&runs+2<=maxRuns;i++){const smaller=current.filter((_,j)=>j!==i);const changed=transform(smaller,o.relation);if(!changed)break;const a=await run(smaller),b=await run(changed);const keep=new Set((o.relation==='sample_removal'?changed:smaller).map(s=>s.id));if(canonical(a.filter(r=>keep.has(r.sample)))!==canonical(b.filter(r=>keep.has(r.sample)))){current=smaller;followed=b;samples=smaller;}}}
   }
   results.push({status:detail?'FAIL':'PASS',relation:o.relation,detail:detail??o.description,baseline,followup:followed,samples,runs,evidenceScope:spec.execution});
  }catch(e:any){results.push({status:'BLOCKED',relation:o.relation,detail:e.message,baseline,followup:followed,samples,runs,evidenceScope:spec.execution});}
 }
 return results;
}
export async function observeProject(cwd:string,spec:BehaviorSpec,samples:Sample[],options:{version?:string;parser?:SyntaxParser;signal?:AbortSignal}={}):Promise<Observation[]>{
 const temp=await mkdtemp(join(process.env.IZS_SCRATCH??tmpdir(),'izs-witness-'));
 try{
  for(const f of await files(cwd)){if(f.path===spec.observationFile)continue;if(f.size>20_000_000)throw new Error(`Fixture ${f.path} exceeds the controlled-test size limit`);const dest=await safePath(temp,f.path);await mkdir(dirname(dest),{recursive:true});await copyFile(await safePath(cwd,f.path),dest);}
  const output=await safePath(temp,spec.observationFile);await rm(output,{force:true});
  const result=await validate(temp,spec.execution,{version:options.version,parser:options.parser,signal:options.signal,parameters:{...spec.parameters,[spec.inputParameter]:samples},timeout:60000});
  if(result.status!=='PASS')throw new Error(`${result.status}: ${result.findings.map(f=>f.detail).join(' ').slice(0,3000)}`);
  const raw=await readFile(output,'utf8');if(raw.length>2_000_000)throw new Error('Observation artifact is too large');const rows=raw.split('\n').filter(x=>x.trim()).map(x=>JSON.parse(x));
  if(!rows.length)throw new Error('Execution produced no observable output rows');
  return rows;
 }finally{await rm(temp,{recursive:true,force:true});}
}
export async function witnessProject(cwd:string,spec:BehaviorSpec,options:{version?:string;parser?:SyntaxParser;maxRuns?:number;untargeted?:boolean;previous?:Observation[];signal?:AbortSignal}={}){return testBehavior(spec,samples=>observeProject(cwd,spec,samples,options),options);}
