// Inputs are single normalized instructions, after removing polite prefixes.
// The offline trainer uses this same feature extractor through Node.
export function actionFeatures(action: string) {
  return {
    componentVerb: /^(?:import|reuse|include)\b/.test(action),
    settingVerb: /^(?:make|expose|turn)\b/.test(action),
    component: /\b(?:modules?|steps?|process(?:es)?|checks?|helpers?|functions?|components?)\b|\.nf\b/.test(action),
    destination: /\b(?:in|into|to|inside|under|for)\b.{0,50}\b(?:modules?|workflows?|pipelines?|project|scripts?)\b|\.nf\b/.test(action),
    source: /\bfrom\b.{0,50}\b(?:files?|steps?|modules?|folders?|library|libraries|repository)\b|\.nf\b/.test(action),
    binding: /\bas\s+[\w.-]+/.test(action),
    field: /\b(?:threshold|cutoff|filter|columns?|samples?|batch|labels?|inputs?|outputs?|reports?|files?|run|visit|format|directory|paths?)\b/.test(action),
    setting: /\b(?:(?:as|into|a|an) (?:setting|parameter|option)|configurable|adjustable|editable|selectable)\b/.test(action),
  };
}
