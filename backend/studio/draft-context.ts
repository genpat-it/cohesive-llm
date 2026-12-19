// This check reports missing context. It neither retrieves source nor
// treats a filename or preview as proof of successful component reuse.
export function draftContext(paths:readonly string[], previews:readonly {path:string}[], request:string){
 const sources=paths.filter(path=>path.endsWith('.nf'));
 const prepared=new Set(previews.map(p=>p.path));
 const visible=sources.filter(path=>prepared.has(path));
 const stats={projectFiles:paths.length,sourceFiles:sources.length,localPreviews:visible.length};
 // Avoid treating "steps" as a reference to existing code in a blank project.
 // Keep unrelated projects, negative instructions and public libraries out.
 const text=request.toLowerCase().replace(/[‘’]/g,"'");
 const phrase=/\b(?:using|use|reuse|reusing|import|importing|from)\s+((?:(?:the|my|our|its|these|existing|local|project|provided|available|imported)\s+)*)(steps|modules)\b/g;
 for(const match of text.matchAll(phrase)){
  const [whole,qualifier,folder]=match;
  const before=text.slice(0,match.index),after=text.slice(match.index+whole.length);
  if(/\b(?:don't|do not|avoid|without|skip|never|not)\s+(?:\w+\s+){0,2}$/.test(before))continue;
  if(/^\s+(?:from|of|like|such)\b/.test(after)&&!/^\s+from\s+(?:(?:this|the|my|our|imported|existing|local)\s+)*(?:project|folder|repository|repo)\b/.test(after))continue;
  if(!qualifier&&/^\s+(?:to|for)\b/.test(after))continue;
  const here=sources.filter(path=>path.toLowerCase().startsWith(folder+'/'));
  if(here.length&&!here.some(path=>prepared.has(path))){
   return {...stats,missing:folder,files:here.length,
    detail:'Studio stopped before drafting. It found '+here.length+' Nextflow '+(here.length===1?'file':'files')+' in '+folder+
      '/ but prepared no source code from that folder. The coding model was never called. No workflow was written or checked.'};
  }
 }
 return stats;
}
