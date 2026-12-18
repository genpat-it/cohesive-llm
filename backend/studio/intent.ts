import type {IntentScore} from './semantic-router.ts';
import {actionFeatures} from './auto-features.ts';
import {decideAction} from './auto-decision.ts';

export type ScientistRoute = { mode: 'discussion' | 'coding'; reason: string; entry?: 'create' | 'preserve' };

// Keep filenames as possible objects of a request. Instructions in source,
// quoted messages and Markdown examples are never requests on their own.
function prose(text: string): string {
  return text.normalize('NFKC').toLowerCase().replace(/[‘’]/g, "'").replace(/[“”]/g, '"')
    .replace(/^ {0,3}(```|~~~)[\s\S]*?(?:^ {0,3}\1[^\n]*|(?![\s\S]))/gm, ' ')
    .replace(/^(?:[ \t]*>| {4}|\t).*$/gm, ' quote ')
    .replace(/`[^`\n]*`|"[^"]*"|(?<!\w)'[^'\n]*'(?!\w)/g,
      value => /^[`'"][\w./-]+\.(?:nf|config)[`'"]$/.test(value) ? ' '+value.slice(1,-1)+' ' : ' quote ')
    .replace(/[ \t]+/g, ' ').trim();
}

// Only a requested destination can redirect a new draft to the original
// main.nf. An example, an imported module or "using main.nf" is a source.
export function targetsMainEntry(text:string){
  return /\b(?:create|build|draft|write|generate|make|implement|develop|construct|adapt|edit|modify|rewrite|patch|fix|repair|update|change|replace|refactor|run|execute|validate|verify|compile|test|overwrite|save|(?:workflow|pipeline|file|it|this|that|code)\s+(?:in|into|inside|to|as|at))\s+(?:(?:the|my|our|existing|current|project|root|file)\s+)*(?:\.\/)?main\.nf(?=\.(?:\s|$)|[,!?;\s]|$)/.test(prose(text));
}

const workflow = /\b(?:workflows?|pipelines?|nextflow|dsl2|process(?:es)?|modules?|subworkflows?|scripts?|code|project)\b|\.(?:nf|config)\b/;
const editable = /\b(?:steps?|stages?|inputs?|outputs?|results?|exports?|ports?|channels?|parameters?|params|config|files?|samplesheets?|reports?|columns?|operator|filters?|tests?|bug|error|issue|failure)\b/;
const creation = /^(?:create|build|draft|write|generate|make|implement|develop|construct)\b/;
const edit = /^(?:adapt|edit|modify|rewrite|patch|fix|repair|update|change|set|add|remove|replace|rename|refactor|apply|switch|convert)\b/;
const execute = /^(?:run|re-?run|execute|compile|test|validate|verify)\b/;
const lead = /^(?:please|now|then|ok(?:ay)?|yes|go ahead and|(?:can|could|will|would) you|help me|i (?:want|need) you to|i'd like you to|let's)[, ]+/;
const restriction = /\b(?:read[- ]only|discussion[- ]only|(?:just|only|first) (?:explain|discuss|describe|review|tell me)|no (?:new |file |source |project )?(?:code|coding|changes?|edits?|editing|writing|execution|implementation|runs?|running|commands?|scripts?)|(?:leave|keep) (?:the |my )?(?:project|files?|source|workflow) (?:alone|unchanged|untouched|as is)|(?:before|prior to) (?:you )?(?:running|editing|writing|implementing|changing|executing)|not (?:yet|now)|hold off)\b/;
const negatedAction = /\b(?:do not|don't|never|avoid|without|not asking (?:you )?to)\b(?:[.!?]|$|[^.!?\n]{0,40}\b(?:writ\w*|cod\w*|edit\w*|chang\w*|modif\w*|creat\w*|generat\w*|build\w*|implement\w*|run\w*|execut\w*|touch\w*|sav\w*|fix\w*|patch\w*|appl\w*|test\w*|updat\w*|start\w*)\b)/;
// A guard applies across the full message, even if an earlier clause
// contains a perfectly good command. It also precedes semantic inference.
const futureAction = /\b(?:later(?: on)?(?=[.,!?]|$)|maybe later|at some point|some day|someday|wait for|for (?:now|today) (?:just|only|i only)|only (?:need|want) (?:a |an )?(?:quick )?(?:outline|plan|explanation|advice)|don't act|do not act|not (?:ready|authorizing|requesting)|just (?:consider|thinking)|before (?:making|applying) (?:a |any |the )?(?:change|edit)s?)\b/;
const postponed = /\b(?:once (?:i|we) (?:say|approve|confirm)|(?:before|until) (?:i|we) (?:say|agree|confirm|approve)|(?:do not|don't|never) (?:do|perform|take|make) (?:any )?(?:work|actions?|anything|edits?|changes?)|wait (?:until|for)|(?:ask(?: me)?|explain|review|discuss) first|after (?:i|we) (?:confirm|agree|decide|approve)|(?:pending|until) (?:my |our )?(?:approval|confirmation)|before (?:i|we) (?:confirm|decide|approve)|(?:not|don't) (?:do (?:it|anything)|proceed|make (?:any )?(?:edits?|changes?)|alter (?:the |my )?(?:files?|project))|do nothing|(?:for|as) (?:a )?(?:discussion|hypothetical)|no (?:file |project )?(?:modifications?|alterations?)|hypothetically|suppose (?:we|i|you)|(?:only|just) (?:answer|advise|analyze|inspect)|(?:discuss|explain|review) only)\b/;
const referringBack = /^(?:it|this|that|(?:the |this |that )?(?:plan|change|proposal|fix))(?:[.!?,]|$| (?:now|please|in|using|with|for|as|to|and)\b)/;
const withDependency = /^(?:it|this|that|the plan) (?:using|with)\b/;

// A coding request need not be a request for an executable root workflow.
// Prefer the object of the instruction over a dependency mentioned later.
function entryIntent(action: string, subject: string, request: string): ScientistRoute['entry'] {
  const object = subject.match(/[\w./-]+\.(?:nf|config)\b|\b(?:workflow|pipeline|modules?|subworkflows?|process(?:es)?|functions?|helpers?|scripts?|config|copies|copy|files?|tests?)\b/)?.[0];
  if (object && !['main.nf', './main.nf', 'workflow', 'pipeline'].includes(object)) return;
  const scope = request+' '+subject;
  if (/\b(?:import[- ]only|for import only|(?:no|without|omit|skip) (?:(?:an?|the) )?(?:(?:unnamed|executable) )?(?:entry|main\.nf))\b/.test(scope)) return;
  if (/\b(?:workflow (?:module|template|config)|(?:in|as|to|under|at|into) (?!(?:\.\/)?main\.nf\b)[\w./-]+\.nf)\b/.test(subject)) return;
  if (/\b(?:workflow|pipeline|main\.nf) (?:in|under|into) (?:the )?(?:\.\/)?(?:modules|subworkflows|workflows|steps|lib)\b/.test(subject)) return;
  // An exact copy has its own source. A setting change only protects a
  // previously saved entry, even when the instruction starts with "make".
  if (/\b(?:workflow|pipeline|main\.nf) (?:verbatim|byte[- ]for[- ]byte|unmodified|unchanged|as[- ]is)\b/.test(subject)) return;
  if (/\b(?:importable|named (?:workflow|pipeline)|workflow (?:named|called))\b/.test(subject)
      && !/\b(?:runnable|executable|entry|run it|run the workflow)\b/.test(scope)) return;
  if (/^make\b/.test(action) && /\b(?:(?:changes?|edits?) (?:to|in)|(?:workflow|pipeline|main\.nf) (?:configurable|editable|adjustable))\b/.test(subject)) return 'preserve';
  if (creation.test(action)) return object ? 'create' : undefined;
  return 'preserve';
}

// Extra guards apply only to new fallback decisions. For instance,
// "Create a workflow without imports" still requests a new workflow.
const deferred = /\b(?:unless|maybe|suppose|what if|no (?:new |file |source |project )?(?:imports?|modifications?|alterations?)|tell me|for discussion|do nothing|wait (?:until|for)|(?:explain|ask(?: me)?|discuss|review) first|before (?:you |we )?import|(?:don't|do not|never|avoid|without)\b[^.!?\n]{0,40}\b(?:make|alter\w*|import\w*|reus\w*|includ\w*))\b/;
const commentary = /\b(?:answer|reply|response|context|notes?|instructions?|suggestions?|details?|summary|tell|explain|show|discuss|teach|possible|generally|support|capable|understand|sense of|errors?|failures?|problems?|failed|fails|syntax|feasible|theory|hypothetical|illustrat\w*|excerpt|comparison|table of|list of)\b/;

// The local model cannot request creation of a new root workflow.
function secondaryIntent(action: string): ScientistRoute | undefined {
  if (!/^(?:import|reuse|include|make|expose|turn) /.test(action) || commentary.test(action)) return;
  if (/^(?:import|reuse|include) (?:of|from|into|in|is|was|the idea|information)\b/.test(action)) return;
  const features = actionFeatures(action);
  switch (decideAction(features)) {
    case 'component':
      if (!features.componentVerb) return;
      return {mode: 'coding', reason: 'Local decision tree: reuse a project component'};
    case 'setting':
      if (!features.settingVerb) return;
      return {mode: 'coding', entry: 'preserve', reason: 'Local decision tree: make a workflow setting editable'};
  }
}

/** Route the latest scientist message only. History can resolve a pronoun,
 * but an earlier coding request never authorizes action on a later question. */
export function routeScientistMessage(text: string, previousUserTurns: readonly string[] = []): ScientistRoute {
  const request = prose(text);
  // The staged controller can both mutate files and run checks. An express
  // restriction on either takes precedence over an apparent action verb.
  if (restriction.test(request) || negatedAction.test(request) || postponed.test(request) || futureAction.test(request)) {
    return {mode: 'discussion', reason: 'Read-only guidance requested'};
  }
  const allowFallback = !deferred.test(request);
  let fallback: ScientistRoute | undefined;
  for (const sentence of request.split(/(?:[.!?;]\s+|\n+)/)) {
    let action = sentence.trim();
    while (lead.test(action)) action = action.replace(lead, '');
    if (/\b(?:if|would|hypothetically|how to|explanation|example|summary of|outline|diagram|documentation|email|description|overview|recap|whether)\b/.test(action)) continue;
    if (/\bplan\b/.test(action) && !/^(?:implement|apply)\b/.test(action)) continue;
    // In "use these modules to build a workflow" the modules are inputs.
    // Require a direct imperative and an explicit workflow deliverable.
    if (allowFallback && /^(?:use|reuse|import|include) /.test(action) && !uncertain.test(request) && !commentary.test(action)) {
      const build = action.match(/\b(?:to|and(?: then)?|then) ((?:create|build|write|draft|implement|generate|construct|develop|make) (?:(?:a|an|the|new|nextflow|dsl2|executable|runnable) )*(?:workflow|pipeline|(?:\.\/)?main\.nf)\b.*)/);
      if (build) action = build[1];
    }
    const target = action.replace(/^\S+\s*/, '');
    if (/^(?:(?:me|us) )?through\b|^(?:me|us) (?:on|about|through)\b|^(?:sure|why|how|what|when|which|your answer|your response|my understanding|time|times|duration|status|history|log|logs)\b/.test(target)
      || /^(?:(?:my|this|the) )?(?:(?:stated|analysis|output) )?(?:preference|priority|goal|study name)\b/.test(target)
      || action.startsWith('verify that ')) continue;
    if (allowFallback) fallback ??= secondaryIntent(action);
    if (!creation.test(action) && !edit.test(action) && !execute.test(action)) continue;
    const needsSubject = creation.test(action) && withDependency.test(target);
    if ((!needsSubject && workflow.test(target)) || (edit.test(action) && editable.test(target))
      || (execute.test(action) && /\b(?:tests?|stubs?|checks?)\b/.test(target))) {
      return {mode: 'coding', entry: entryIntent(action,target,request), reason: execute.test(action) ? 'Workflow execution requested' : 'Workflow creation or change requested'};
    }
    if (referringBack.test(target)) {
      const subject = previousUserTurns.map(prose).reverse().find(turn => workflow.test(turn));
      if (subject) return {mode: 'coding', entry: entryIntent(action,workflowSubject(subject),request), reason: 'Explicit action on the workflow under discussion'};
    }
  }
  return fallback ?? {mode: 'discussion', reason: 'No explicit workflow action requested'};
}

// A preamble may mention input files before naming the actual deliverable.
function workflowSubject(text: string) {
  return text.match(/\b(?:create|build|write|generate|implement|develop|construct)\s+((?:(?:a|an|the|new|named|nextflow|dsl2)\s+)*(?:workflow|pipeline|module|process)\b.*)/)?.[1] ?? text;
}

const extraVerb = /^(?:use|pull|turn|import|reuse|include|connect|swap|bring|regenerate|put together|put|implement|code|integrate|wire|rebuild|rerun|save)\b/;
const indirect = /^(?:i (?:need|want|would like)|i'd like) (?:a |an |the |this |my )?(?:new )?(?:nextflow )?(?:workflow|pipeline|module|script|report|change)\b/;
const uncertain = /\b(?:if|would (?:it|this|that|we|i)|whether|maybe|later|might|could (?:we|i|it)|can (?:it|i|we)|tell me|possible|suggest|help me understand|want to know|how to|hypothetically|for example|what happens|proposal|advice|plan for|instead of editing|without (?:writing|changing|running))\b/;

// The score can resolve a candidate instruction. It cannot grant an action
// just because an earlier request or a quoted example mentions one.
export async function routeStudioTurn(text:string, history:readonly string[], score:IntentScore,
  libraries:readonly string[]=[]):Promise<ScientistRoute> {
  const direct=routeScientistMessage(text,history);
  if(direct.mode==='coding'||direct.reason==='Read-only guidance requested')return direct;
  const request=prose(text);
  // For a mixed request such as "I have these files, create a workflow.
  // ... and tell me what it produced", the second sentence asks for a
  // report. Do not let it erase the explicit action in the first sentence.
  // Restrictions, deferrals and hypothetical language still apply globally.
  const first=request.split(/(?:[.!?;]\s+|\n+)/,1)[0];
  const deliverable=first.match(/,\s+(?:please\s+)?((?:create|build|write|generate|implement|develop|construct)\s+(?:(?:a|an|the|new|nextflow|dsl2)\s+)*(?:workflow|pipeline))\b/);
  const review=deliverable?first+' '+request.slice(first.length).replace(/\btell me\b/g,''):request;
  if(deferred.test(review)||uncertain.test(review)||commentary.test((deliverable?first:request).replace(/\b(?:generate|regenerate|build|create) (?:the |a )?summary (?:in|for|from)\b/g,''))||
    /^(?:why|how|where|when|which|what|is|are|should|does|do you|would it|may i|explain|list|describe|review|discuss)\b/.test(request))return direct;
  const prior=history.slice(-8).map(prose).reverse();
  const previous=prior.find(t=>workflow.test(t)) ?? prior.find(t=>editable.test(t));
  let candidate:ScientistRoute | undefined;
  for(const sentence of request.split(/(?:[.!?;]\s+|\n+|,\s+|\s+(?:and then|so|then)\s+)/)){
    let action=sentence.trim().replace(/^(?:so|alright|great|sure|fine|actually|instead|sounds good)\s+/,'');
    while(lead.test(action))action=action.replace(lead,'');
    if(!action || /^(?:make sure|make sense|run (?:me |us )?through|update me|verify that|check whether)\b/.test(action))continue;
    if (/^(?:import|reuse|include)\b/.test(action) && !/\b(?:into|using|from)\b/.test(action)) continue;
    const target=action.replace(/^\S+\s*/, '');
    const current=workflow.test(target)||editable.test(target)||
      (/\b(?:configurable|editable|adjustable|as a parameter|into a parameter)\b/.test(target) &&
       /\b(?:folder|directory|path|row|rows|threshold|output|value)\b/.test(target))||
      (!!previous && edit.test(action) && /\b(?:selection|setting|formatter|format|delimiter|threshold)\b/.test(target));
    const back=!!previous && (referringBack.test(target)||/^(?:these|those|them|that (?:one|version|here)|it here|the (?:changes?|(?:first|second|last) (?:option|fix|proposal)))\b/.test(target));
    if(!current && !back && !indirect.test(action))continue;
    if(!creation.test(action)&&!edit.test(action)&&!execute.test(action)&&!extraVerb.test(action)&&!indirect.test(action))continue;
    const subject=workflowSubject(back && (!current || (creation.test(action) && withDependency.test(target))) ? previous! : action);
    const kind=indirect.test(action)||action.startsWith('put together ')?'create':action;
    const entry=entryIntent(kind,subject,request);
    candidate={mode:'coding',entry,reason:'Local MiniLM: workflow action requested'};
    break;
  }
  if(!candidate)return direct;
  // Normalize only names of installed libraries in the classifier input.
  // Never rewrite the request that reaches the worker.
  const known=new Set(libraries.map(s=>s.toLowerCase()));
  const input=deliverable&&candidate.entry==='create'?first:request;
  const normalized=input.replace(/[\w-]+/g,word=>known.has(word)?'the shared library':word);
  const confidence=await score(normalized);
  return confidence!==null && confidence>=0.58 ? candidate : direct;
}
