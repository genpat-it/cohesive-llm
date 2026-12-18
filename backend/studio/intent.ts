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

const workflow = /\b(?:workflows?|pipelines?|nextflow|dsl2|process(?:es)?|modules?|subworkflows?|scripts?|code|project)\b|\.(?:nf|config)\b/;
const editable = /\b(?:steps?|stages?|inputs?|outputs?|results?|exports?|ports?|channels?|parameters?|params|config|files?|samplesheets?|reports?|columns?|operator|filters?|tests?|bug|error|issue|failure)\b/;
const creation = /^(?:create|build|draft|write|generate|make|implement|develop|construct)\b/;
const edit = /^(?:adapt|edit|modify|rewrite|patch|fix|repair|update|change|set|add|remove|replace|rename|refactor|apply|switch|convert)\b/;
const execute = /^(?:run|re-?run|execute|compile|test|validate|verify)\b/;
const lead = /^(?:please|now|then|ok(?:ay)?|yes|go ahead and|(?:can|could|will|would) you|help me|i (?:want|need) you to|i'd like you to|let's)[, ]+/;
const restriction = /\b(?:read[- ]only|discussion[- ]only|(?:just|only|first) (?:explain|discuss|describe|review|tell me)|no (?:new |file |source |project )?(?:code|coding|changes?|edits?|editing|writing|execution|implementation|runs?|running|commands?|scripts?)|(?:leave|keep) (?:the |my )?(?:project|files?|source|workflow) (?:alone|unchanged|untouched|as is)|(?:before|prior to) (?:you )?(?:running|editing|writing|implementing|changing|executing)|not (?:yet|now)|hold off)\b/;
const negatedAction = /\b(?:do not|don't|never|avoid|without|not asking (?:you )?to)\b(?:[.!?]|$|[^.!?\n]{0,40}\b(?:writ\w*|cod\w*|edit\w*|chang\w*|modif\w*|creat\w*|generat\w*|build\w*|implement\w*|run\w*|execut\w*|touch\w*|sav\w*|fix\w*|patch\w*|appl\w*|test\w*|updat\w*|start\w*)\b)/;
const referringBack = /^(?:it|this|that|(?:the |this |that )?(?:plan|change|proposal|fix))(?:[.!?,]|$| (?:now|please|in|using|with|for|as|to|and)\b)/;

// A coding request need not be a request for an executable root workflow.
// Prefer the object of the instruction over a dependency mentioned later.
function entryIntent(action: string, subject: string, request: string): ScientistRoute['entry'] {
  const object = subject.match(/[\w./-]+\.(?:nf|config)\b|\b(?:workflow|pipeline|modules?|subworkflows?|process(?:es)?|functions?|helpers?|scripts?|config|copies|copy|files?|tests?)\b/)?.[0];
  if (object && !['main.nf', './main.nf', 'workflow', 'pipeline'].includes(object)) return;
  const scope = request+' '+subject;
  if (/\b(?:import[- ]only|for import only|(?:no|without|omit|skip) (?:(?:an?|the) )?(?:(?:unnamed|executable) )?(?:entry|main\.nf))\b/.test(scope)) return;
  if (/\b(?:workflow (?:module|template|config)|(?:in|as|to) (?!\.?\/?main\.nf\b)[\w./-]+\.nf)\b/.test(subject)) return;
  if (/\b(?:importable|named (?:workflow|pipeline)|workflow (?:named|called))\b/.test(subject)
      && !/\b(?:runnable|executable|entry|run it|run the workflow)\b/.test(scope)) return;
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
  if (restriction.test(request) || negatedAction.test(request)) {
    return {mode: 'discussion', reason: 'Read-only guidance requested'};
  }
  const allowFallback = !deferred.test(request);
  let fallback: ScientistRoute | undefined;
  for (const sentence of request.split(/(?:[.!?;]\s+|\n+)/)) {
    let action = sentence.trim();
    while (lead.test(action)) action = action.replace(lead, '');
    if (/\b(?:if|would|hypothetically|how to|explanation|example|summary of|outline|diagram|documentation|email|description|overview|recap|whether)\b/.test(action)) continue;
    if (/\bplan\b/.test(action) && !/^(?:implement|apply)\b/.test(action)) continue;
    const target = action.replace(/^\S+\s*/, '');
    if (/^(?:(?:me|us) )?through\b|^(?:me|us) (?:on|about|through)\b|^(?:sure|why|how|what|when|which|your answer|your response|my understanding|time|times|duration|status|history|log|logs)\b/.test(target)
      || /^(?:(?:my|this|the) )?(?:(?:stated|analysis|output) )?(?:preference|priority|goal|study name)\b/.test(target)
      || action.startsWith('verify that ')) continue;
    if (allowFallback) fallback ??= secondaryIntent(action);
    if (!creation.test(action) && !edit.test(action) && !execute.test(action)) continue;
    if (workflow.test(target) || (edit.test(action) && editable.test(target))
      || (execute.test(action) && /\b(?:tests?|stubs?|checks?)\b/.test(target))) {
      return {mode: 'coding', entry: entryIntent(action,target,request), reason: execute.test(action) ? 'Workflow execution requested' : 'Workflow creation or change requested'};
    }
    if (referringBack.test(target)) {
      const subject = previousUserTurns.map(prose).reverse().find(turn => workflow.test(turn));
      if (subject) return {mode: 'coding', entry: entryIntent(action,subject,request), reason: 'Explicit action on the workflow under discussion'};
    }
  }
  return fallback ?? {mode: 'discussion', reason: 'No explicit workflow action requested'};
}
