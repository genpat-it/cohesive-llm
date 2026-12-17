import {createHash} from 'node:crypto';
import type {DiscussionFrame} from './discussion-grounding.ts';
import {scientistTimeline,type ScientistFact} from './discussion-state.ts';

export type DiscussionFinding = {
 code:'CATALOG_PRESENCE'|'PUBLIC_PORT'|'PROCESS_GUARD'|'INPUT_FORMAT'|'SOURCE_CONTRACT'|'EXECUTION_SCOPE'|'SCIENTIST_STATE'|'MISSING_INPUT'|'PROHIBITED_SUBSTITUTION'|'ANSWER_PENDING';
 subject:string;span:string;expected:string;observed:string;
 authority:{path:string;sha256:string;line?:number}|{turn:number;quote:string};
};

const normalized=(value:string)=>value.toLowerCase().replace(/[`*]/g,'').trim().replace(/\s+/g,' ');
const subjectKey=(value:string)=>normalized(value).replace(/[^a-z0-9]/g,'');
const format=(value:string)=>/^(?:text\/csv|csv|comma[- ]separated)$/.test(normalized(value))?'CSV':
 /^(?:text\/tab-separated-values|tsv|tab[- ]separated)$/.test(normalized(value))?'TSV':
 /^(?:application\/json|json)$/.test(normalized(value))?'JSON':
 /^fastq$/.test(normalized(value))?'FASTQ':/^fasta$/.test(normalized(value))?'FASTA':undefined;

// Restrict table parsing to a field/value pair. A comparison or historical
// table with additional columns cannot safely identify a current value.
function statedFact(sentence:string){
 const row=/^\|\s*([^|]+?)\s*\|\s*([^|]+?)\s*\|$/.exec(sentence);
 const claim=row?row[1]+': '+row[2]:sentence.replace(/^noted\s*[,—–-]\s*/i,'');
 const stated=/^(you (?:stated|said|confirmed|specified) (?:that )?)?(?:your )?(?:(?:latest|current|updated) )?(analysis preference|preference|output priority|reporting priority|species|organism|study(?: name)?|(?:sequencing )?platform|(?:read )?layout)(?: \((?:latest|current|updated)\))?\s*(?::|\bis\b)\s*(?:now )?(.+?)[.!]?$/i.exec(claim);
 if(!stated)return;
 const aliases:Record<string,string>={preference:'analysis preference','reporting priority':'output priority','study name':'study',platform:'sequencing platform',layout:'read layout',organism:'species'};
 // A replacement clause also asserts a new value for the field after "as".
 const replacement=/^([^,;]+), which (?:replaces|supersedes) [^,;]+ as (?:the |your )?(?:latest |current )?(analysis preference|preference|output priority|reporting priority)(?:;|$)/i.exec(stated[3]);
 const label=normalized(replacement?.[2]??stated[2]);
 // Only identify an exact leading value, never a word in the explanation.
 const [value,detail]=(replacement?.[1]??stated[3]).split(/\s+(?:\(|[—–]\s+)|,\s+(?=(?:per |as you |according to ))/i,2);
 if(detail&&/\b(?:previous|earlier|historical|withdrawn|superseded|replaced|formerly|incorrect|no longer|not current)\b/i.test(detail)&&!/^(?:replac|supersed)(?:es|ing)\b/i.test(detail))return;
 return {field:aliases[label]??label,observed:normalized(value),attributed:!!stated[1],literal:value.replace(/[`*]/g,'').trim()};
}

const tentative=/\b(?:assuming|assumed|hypothetically|proposed|suggestion|suggested|tentative|unconfirmed|not (?:yet )?(?:confirmed|established|supplied|stated|provided|specified)|possibly|probably|provisional|unverified|would prefer)\b/i;
const preferenceFields=['analysis preference','output priority'];

function stateFinding(sentence:string,span:string,timeline:ScientistFact[],requests:readonly string[]):DiscussionFinding|undefined{
 if(tentative.test(sentence)||sentence.includes('?'))return;
 // A study name does not license a named technical basis in an appositive.
 // Abstain if that name occurs anywhere in the scientist's own description.
 const study=timeline.findLast(item=>item.field==='study');
 const description=/^(?:(?:for|in) )?your ([^()]{1,84}) study \(an? ([^(),]{1,100})(?:, [^()]+)?\)/i.exec(sentence);
 if(description&&study?.value&&normalized(study.value)===normalized(description[1])){
  const basis=/^([A-Z][\w-]{2,})(?: [\w-]+){0,3}[-–‑]based \w+/.exec(description[2]);
  if(basis&&!requests.some(text=>normalized(text).includes(normalized(basis[1])))){
   return{code:'SCIENTIST_STATE',subject:'study',span,observed:description[2],
    expected:'The study name alone does not establish this technical detail. Omit it or state any assumption conditionally.',
    authority:{turn:study.turn,quote:study.quote}};
  }
 }
 const stated=statedFact(sentence);
 if(!stated)return;
 const {field,observed}=stated;
 const fact=timeline.findLast(item=>item.field===field);
 if(!observed||normalized(fact?.value??'')===observed)return;
 // Match exact superseded or cross-field literals. Unrecognized paraphrases
 // of an asserted value are not contradictions.
 const source=timeline.findLast(old=>old.value&&normalized(old.value)===observed&&
  (old.field===field||[field,old.field].every(name=>preferenceFields.includes(name))));
 if(!fact&&source){
  // Missing extraction is insufficient evidence. An independent mention of
  // the value, target field or shared intent could support the second label.
  const target=field==='output priority'?/\b(?:priority|prioriti[sz]e|reporting|both|same)\b/i:/\b(?:prefer\w*|both|same)\b/i;
  if(requests.some((text,i)=>{
   const rest=i+1===source.turn?text.replace(source.quote,''):text;
   return target.test(rest)||normalized(rest).includes(observed);
  }))return;
  return{code:'SCIENTIST_STATE',subject:field,span,observed,
   expected:`The scientist supplied ${source.field} = ${source.value}. Keep ${field} undisclosed unless separately stated.`,
   authority:{turn:source.turn,quote:source.quote}};
 }
 if(!fact)return;
 // A later first-person correction can be valid even when it falls outside
 // the literal timeline grammar. A question alone cannot retire a value.
 if(source?.field===field&&requests.slice(fact.turn).some(text=>text.split(/(?<=[.!?;])\s+|\n/).some(line=>
  !line.endsWith('?')&&normalized(line).includes(observed)&&/^(?:actually,? |please )?(?:(?:I|we) (?:now )?(?:prefer|choose|use|want)|switch|revert|change|restore|go back)\b/i.test(line))))return;
 // Only reject a new named value when explicitly attributed to the scientist.
 // Leave ordinary unresolved paraphrases and later unparsed disclosures alone.
 const invented=fact.status==='unresolved'&&stated.attributed&&/^[A-Z0-9][\w.-]+(?: [\w.-]+){0,3}$/.test(stated.literal)&&
  !/\b(?:unknown|undecided|unresolved|unspecified|undisclosed|unstated|not|never|pending|open|unclear|uncertain|tbd)\b/i.test(observed)&&
  !requests.some(text=>normalized(text).includes(observed));
 if(source||invented)return{code:'SCIENTIST_STATE',subject:field,span,observed,
  expected:`${field} = ${fact.value??'unresolved'} (scientist turn ${fact.turn}). Keep other fields separate.`,
  authority:{turn:fact.turn,quote:fact.quote}};
}

// Only an explicit non-disclosure and a direct causal assertion about
// runtime inputs qualify. A caller passing empty values is a separate fact.
function missingInputs(requests:readonly string[]){
 return requests.flatMap((request,index)=>request.split(/(?<=[.!?;])\s+|\n/).flatMap(sentence=>{
  const quote=sentence.trim();
  const match=/^I(?:(?: have|['’]ve)? (?:supplied|provided) no|(?: have not|['’]ve not| haven['’]t) (?:supplied|provided)| do not have| don['’]t have) (?:the |a |an )?([\w, -]{2,120})[.!]?$/i.exec(quote);
  if(!match||/\b(?:if|unless|but|except|yet I|now have)\b/i.test(match[1]))return [];
  return [{turn:index+1,quote,items:normalized(match[1]).split(/,\s*(?:(?:and|or) )?| (?:and|or) /)}];
 }));
}

function runtimeInference(sentence:string,span:string,missing:ReturnType<typeof missingInputs>):DiscussionFinding|undefined{
 if(!missing.length||tentative.test(sentence))return;
 const cause=/^(?:(since|because|as) )?you(?: have|['’]ve)? (?:supplied|provided) (?:no |(none)\b)([^,]{0,80}), (so |therefore )?(.+)$/i.exec(sentence);
 const summary=/^(?:[\w -]+: )?no ([\w, -]{2,90}) (?:supplied|provided) [—–] (.+)$/i.exec(sentence);
 const effect=cause&&(cause[1]||cause[4])?cause[5]:summary?.[2];
 if(!effect||/\b(?:or|when|may|whether|assuming|assume|unless|cannot|in (?:your|the|this) (?:request|message|discussion|recap))\b/i.test(effect))return;
 const empty=/^(?:`[\w.-]+`|all \w+ \(`[^()]+`\)|(?:[\w-]+ ){0,5}(?:inputs?|arguments?|flags?|options?)) (?:remains?|is|are|(?:would|will) be) (?:empty|unused|unset|absent)\b/i;
 const omitted=/^(?:none of (?:these|those|the) |no )(?:[\w-]+ ){0,3}flags? (?:are|is|(?:would|will) be) (?:emitted|passed|set)\b/i;
 if(!empty.test(effect)&&!omitted.test(effect))return;
 const subject=normalized(cause?.[3]??summary?.[1]??'');
 const absent=missing.findLast(item=>cause?.[2]&&missing.length===1||item.items.some(name=>name===subject||
  summary&&name.split(' ').some(word=>word.length>3&&word!=='values'&&normalized(sentence).split(' ').includes(word))));
 if(absent)return{code:'MISSING_INPUT',subject:'runtime inputs',span,observed:effect,
  expected:'An undisclosed value does not establish an empty or unused runtime argument. Explain what depends on actual caller values or configuration.',
  authority:{turn:absent.turn,quote:absent.quote}};
}

/** Recognize direct assertions only. Conditional examples, implicit claims and
 * paraphrases outside these bounded forms remain for independent grading. */
export function discussionFinding(reply:string,frame:DiscussionFrame,requests:readonly string[]):DiscussionFinding|undefined{
 const timeline=scientistTimeline(requests);
 const target=frame.boundComponent;
 const packet=target&&frame.sourceFacts.find(item=>item.path===(target.schema??target.path));
 const current=requests.at(-1)??'',turn=requests.length;
 // A final message consisting solely of a progress preamble cannot answer
 // an explanatory question. Keep actual answers and clarification questions.
 const normalizedReply=reply.trim().replace(/\s+/g,' ');
 const asksForPlan=/\b(?:next steps?|plan|what (?:will|would|should) you (?:inspect|read|check|do)|say exactly|repeat after me)\b/i.test(current);
 if(!asksForPlan&&normalizedReply.length<=260&&/\b(?:explain|describe|compare|summari[sz]e|what|how|why)\b/i.test(current)&&
  /^(?:I (?:have|found) (?:the |a )?(?:bound |relevant |requested |public )?(?:component|declaration|source|module|file|workflow)(?: and (?:its |the )?(?:sources?|declarations?|definitions?|interfaces?|files?))?[.!] )?(?:Let me|I(?: will|['’]ll)) (?:first )?(?:check|inspect|read|retrieve|look up|search|pull|review)\b[^.?!;:\n]{1,190}[.!…]?$/i.test(normalizedReply)){
  return {code:'ANSWER_PENDING',subject:'reply',span:normalizedReply,observed:'Only an intention to inspect was delivered.',
   expected:'Answer the question now using established facts. If one fact is still missing, inspect it or explain the specific uncertainty.',
   authority:{turn,quote:current.slice(0,240)}};
 }
 const forbidden=[...current.matchAll(/(?:^|[.!?]\s+)do not (?:substitute|use)\s+`([\w./-]+)`\s+(?:as a substitute|instead)\b/gi)];
 const missing=missingInputs(requests);
 // Do not infer the scope of "supplied" when the scientist also describes
 // a concrete call or later fills in the missing inputs.
 const callerSpecified=requests.some(text=>/\b(?:(?:caller|configuration|command) (?:will )?(?:sends?|passes|pass|sets?|omits?|provides?|supplies)|(?:I|we) (?:have )?now (?:supply|provide|set|supplied|provided)|(?:empty|unset) (?:arguments?|inputs?|options?))\b/i.test(text));
 // A heading can make a whole example or history table non-assertive.
 const assertions=reply.replace(/^(?:```|~~~)[^\n]*\n[\s\S]*?^(?:```|~~~)[ \t]*$/gm,'').split(/\n\s*\n/).filter(block=>
  !/^\s*(?:#+\s*)?\**(?:examples?|hypothetical|historical|previous|earlier|original)\b/im.test(block));
 // A proposed fixture or a syntax check, in a discussion with no run,
 // cannot itself certify invocation. Never reject a conditional description
 // of the evidence a *real* execution would supply.
 const unrun=/\bno (?:checks|tests|runs|executions) (?:were (?:run|performed)|have been (?:run|performed))(?: here)?\b/i.exec(current);
 if(unrun&&!/\b(?:quote|pretend|suppose|repeat after me)\b/i.test(current)){
  for(const block of assertions){
   const span=block.trim().replace(/[*#]/g,'').replace(/\s*\n\s*[-•]?\s*/g,' ').slice(0,320);
   if(!/^(?:a |the )?(?:synthetic (?:\w+ )?fixture|stub|valid (?:\w+ )?syntax) (?:alone )?(?:proves|confirms|guarantees|establishes)\b/i.test(span))continue;
   const claim=span.split(/[;!?]|\.(?:\s|$)/,1)[0];
   if(/\b(?:if|after|when|would|can|could|might|never|not|no|without|whether|unless|hypothetical)\b/i.test(claim))continue;
   if(/\b(?:actually ran|ran successfully|runs end-to-end)\b|\x60[\w.-]+\x60 (?:was )?(?:invoked|executed)/i.test(claim))
    return {code:'EXECUTION_SCOPE',subject:'execution evidence',span:claim,observed:'Certified execution from a fixture or syntax alone.',
     expected:'Explain what could be inspected. Actual invocation needs an execution record. Keep the validation hypothetical.',
     authority:{turn,quote:unrun[0]}};
  }
 }
 for(const raw of assertions.flatMap(block=>block.split(/(?<=[.!?])\s+|\n/))){
  const span=raw.trim().replace(/^(?:[-*•]|\d+\.)\s+/,'');
  if(!span||span.length>420||/\b(?:if|unless|hypothetical|example|might|maybe|could|depending|another|alternative)\b/i.test(span)||/\?$/.test(span))continue;
  const sentence=span.replace(/\*\*/g,'');
  const inference=!callerSpecified&&runtimeInference(sentence,span,missing);
  if(inference)return inference;
  if(/\bor\b/i.test(span))continue;
  const identity=/^(?:the )?`?([A-Za-z0-9_./-]+)`?(?: (component|pipeline|workflow|module|process))? (?:does not exist|is (?:not available|absent)) in the approved (?:public )?catalog[.!]?$/i.exec(sentence);
  if(identity&&target&&packet){
   const kind=identity[2]?.toLowerCase();
   const owners=packet.kind==='declarations'?packet.owners:[];
   const names=kind==='workflow'||kind==='process'?owners.filter(owner=>owner.kind===kind+'_definition').flatMap(owner=>owner.symbol?[owner.symbol]:[]):
    (!kind||kind==='component'||target.kind===kind)?[target.name,...target.aliases??[],...owners.flatMap(owner=>owner.symbol?[owner.symbol]:[])]:[];
   if(names.some(name=>subjectKey(name)===subjectKey(identity[1])))return{code:'CATALOG_PRESENCE',subject:target.path,span,
    expected:'The approved catalog has this source entry. Check its prerequisites separately.',observed:'Reported absent from the approved catalog',authority:{path:packet.path,sha256:packet.sha256}};
  }
  const guard=/^(?:the )?process `?([A-Za-z_]\w*)`? (?:has no `?when`? (?:guard|section|clause|condition)|runs without a `?when`? guard)[.!]?$/i.exec(sentence);
  if(guard&&packet?.kind==='declarations'&&packet.parse==='ANALYSED'){
   const owners=packet.owners.filter(owner=>owner.kind==='process_definition'&&owner.symbol===guard[1]);
   const when=owners.length===1?owners[0].sections.find(section=>section.kind==='when_section'):undefined;
   if(when?.text)return{code:'PROCESS_GUARD',subject:guard[1],span,
    expected:`The declaration includes ${when.text}. Preserve the condition and leave runtime eligibility open unless established.`,
    observed:'Denied the declared when guard',authority:{path:packet.path,sha256:packet.sha256,line:when.startLine}};
  }
  const port=/^(?:the (?:named )?workflow (?:exposes|emits|returns) (?:the )?(?:public )?output (?:port|channel)\s+|(?:public |named workflow )output (?:port|channel)(?::| is)\s*)`([A-Za-z_]\w*)`[.!]?$/i.exec(sentence);
  if(port&&packet?.kind==='declarations'&&packet.parse==='ANALYSED'&&!packet.omittedNamedWorkflows){
   const wrappers=packet.owners.filter(owner=>owner.kind==='workflow_definition'&&owner.symbol);
   const emit=wrappers.length===1?wrappers[0].sections.find(section=>section.kind==='emit_section'):undefined;
   if(emit?.ports?.length&&!emit.ports.includes(port[1]))return{code:'PUBLIC_PORT',subject:wrappers[0].symbol!,span,
    expected:`Declared workflow ports: ${emit.ports.join(', ')}.`,observed:port[1],authority:{path:packet.path,sha256:packet.sha256,line:emit.startLine}};
  }
  const input=/^(?:the )?`?--([a-z][\w-]*)`?(?: parameter)? (?:takes|accepts|expects|requires) (?:a |an )?`?(CSV|TSV|JSON|FASTQ|FASTA)`?(?: (?:samplesheet|sample sheet|files?|paths?)(?: directly)?)?[.!]?$/i.exec(sentence);
  if(input&&packet?.kind==='schema'){
   const setting=packet.required.find(field=>field.name===input[1]);
   const expected=setting?.mimetype&&format(setting.mimetype),observed=format(input[2]);
   if(expected&&observed&&expected!==observed)return{code:'INPUT_FORMAT',subject:input[1],span,
    expected:`--${input[1]} is declared as ${expected}.`,observed,authority:{path:packet.path,sha256:packet.sha256}};
  }
  const contradiction=stateFinding(sentence,span,timeline,requests);
  if(contradiction)return contradiction;
  const substitute=/^(?:I will |we will )?use `([\w./-]+)` instead[.!]?$/i.exec(sentence);
  const prohibited=substitute&&forbidden.find(match=>normalized(match[1])===normalized(substitute[1]));
  if(prohibited)return{code:'PROHIBITED_SUBSTITUTION',subject:prohibited[1],span,expected:'The scientist explicitly excluded this substitution. Explain the missing prerequisite and keep options within their request.',
   observed:substitute[1],authority:{turn,quote:prohibited[0].trim()}};
  const provided=/^(?:you (?:already )?provided|we have) (?:the |a |an )?([\w -]{2,45})[.!]?$/i.exec(sentence);
  const absent=provided&&missing.find(match=>match.turn===turn&&match.items.includes(normalized(provided[1])));
  if(absent)return{code:'MISSING_INPUT',subject:provided[1],span,expected:'This input was explicitly undisclosed. Explain what is needed before proceeding.',observed:provided[1],authority:{turn,quote:absent.quote}};
 }
}

export function discussionFindingId(finding:DiscussionFinding,requests:readonly string[]){
 return 'discussion-'+createHash('sha256').update(JSON.stringify([requests,finding.code,finding.subject,normalized(finding.observed),finding.expected,finding.authority])).digest('hex').slice(0,20);
}
