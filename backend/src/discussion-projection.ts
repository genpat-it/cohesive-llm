import {discussionFinding} from './discussion-check.ts';
import {discussionInterfaceFinding} from './discussion-interface-check.ts';
import type {DiscussionEvidence} from './discussion-evidence.ts';
import type {DiscussionGraph} from './discussion-graph.ts';
import type {DiscussionFrame,DiscussionGrounding,DiscussionSource} from './discussion-grounding.ts';

type Excerpts=ReturnType<DiscussionEvidence['packet']>;
type Graph=Awaited<ReturnType<DiscussionGraph['packet']>>['packet'];
type Doc=Awaited<ReturnType<DiscussionGrounding['documentation']>>;

// Keep literal source, ownership, locations and omissions together. Revision
// hashes stay in the local receipt used by the verifier, outside the prose.
function compactSource(s:DiscussionSource){
 if(s.kind==='schema')return {path:s.path,required:s.required.map(({staticDefault,...field})=>({
  ...field,...(staticDefault?{staticDefault:{value:staticDefault.value,path:staticDefault.path,line:staticDefault.line}}:{}),
 })),omitted:s.omitted,scope:s.scope};
 if(s.kind==='template')return {path:s.path,for:s.referencedBy,line:s.startLine,excerpt:s.excerpt,omitted:s.omitted};
 return {path:s.path,parse:s.parse,omitted:s.omitted,owners:s.owners.map(o=>({
  owner:o.kind.replace('_definition','')+' '+(o.symbol??'<entry>')+' L'+o.startLine,
  sections:o.sections.map(section=>{
   const body=section.text??section.kind.replace('_section','')+' (excerpt omitted)';
   const ports=section.ports?.length?' [ports: '+section.ports.join(', ')+']':'';
   return 'L'+section.startLine+' '+body+ports;
  }),
 }))};
}

export function projectDiscussion(frame:DiscussionFrame,excerpts:Excerpts,graph:Graph,documentation?:Doc){
 const component=frame.boundComponent;
 const candidates=frame.catalogCandidates.filter(c=>c.path!==component?.path);
 const discovery=!component||candidates.length>0;
 const {guardEvidence:guard}=frame;
 const packet={
  scientistState:frame.scientistState.map(({field,value,turn,status,quote})=>({field,turn,
   ...(status==='asserted'?{value}:{status,quote})})),
  ...(frame.scientistScope.length?{scientistScope:frame.scientistScope}:{}),
  ...(component?{subject:{name:component.name,kind:component.kind,aliases:component.aliases}}:{}),
  sourceSelector:frame.sourceSelector,sourceBinding:frame.sourceBinding,
  ...(discovery?{libraries:frame.libraries,catalogNameHints:candidates}:{}),
  ...(frame.incompleteLibraries.length||frame.additionalLibraries||frame.moduleLookup!=='INDEXED_PATHS'
    ?{limitedIndex:{incomplete:frame.incompleteLibraries,additional:frame.additionalLibraries,modules:frame.moduleLookup}}:{}),
  sourceFacts:frame.sourceFacts.map(compactSource),
  ...(frame.lookupFacts.length?{lookups:frame.lookupFacts.map(({id,symbol,scope,facts})=>({
   id,symbol,scope,lines:facts.map(f=>f.path+' L'+f.line+' '+f.text),
  }))}:{}),
  ...(graph?{referenceGraph:graph}:{}),
  ...(guard?{guard:{path:guard.path,symbol:guard.symbol,calledAs:guard.calledAs,line:guard.line,partial:guard.partial,excerpt:guard.excerpt}}:{}),
  ...(excerpts?.lines.length?{selectedLines:{path:excerpts.source,lines:excerpts.lines.map(l=>l.owner+' L'+l.line+' '+l.text)}}:{}),
  ...(excerpts?.leads?.length?{inspectionOnly:{path:excerpts.source,
   lines:excerpts.leads.map(l=>l.owner+' '+l.kind+' L'+l.line+' '+l.text)}}:{}),
  ...(excerpts?.conditions.length?{otherConditions:excerpts.conditions}:{}),
  ...(documentation?{localDocumentation:{path:documentation.path,lines:documentation.lines.map(l=>'L'+l.line+' '+l.text)}}:{}),
 };
 // The verifier sees the same selected excerpts as Pi. Documentation can
 // explain a setting but cannot establish what ran or trigger a hard block.
 return {packet,visible:{...frame,excerpts}};
}

export type VisibleDiscussion=ReturnType<typeof projectDiscussion>['visible'];
export function reviewDiscussion(reply:string,visible:VisibleDiscussion,requests:readonly string[]){
 return discussionFinding(reply,visible,requests)??discussionInterfaceFinding(reply,visible,requests);
}
