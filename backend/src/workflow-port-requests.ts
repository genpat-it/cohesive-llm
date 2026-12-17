type PortRequest = {name:string;takes:string;emit:string;start:number;end:number;requestQuote:string};

const identifier = String.raw`\x60?([A-Za-z_]\w*)\x60?`;
const argumentsList = String.raw`(\x60?[A-Za-z_]\w*\x60?(?:\s*(?:,\s*(?:and\s+|then\s+)?|\s+and\s+|\s+then\s+)\x60?[A-Za-z_]\w*\x60?)*)`;
const ownerSentence = new RegExp(String.raw`^\s*(?:use|create|implement|write|build)\s+${identifier}\s+taking\s+${argumentsList}\s*\.$`, 'i');
const alsoSentence = new RegExp(String.raw`^\s*also\s+emit\s+[^.;]{1,120}?\s+as\s+${identifier}\s+from\s+${identifier}\s+taking\s+${argumentsList}\s*\.$`, 'i');
const artifactAndChannel = new RegExp(String.raw`^\s*emit\s+${identifier}\s+as\s+(?:the\s+(?:generated|collected|written)\s+)?Path\s+and\s+the\s+(?:unchanged\s+)?${identifier}\s+channel\s+from\s+${identifier}\s+taking\s+${argumentsList}\s*\.$`, 'i');
const orderedList = /^\s*emit\s+these\s+(?:labels|views|outputs|channels|streams)\s+as\s+([\x60\w, ]{3,160})\s+respectively\s*\.$/i;
const listSeparator = /\s*,\s*(?:and\s+)?|\s+and\s+/i;
const coordinatedAliases = /(?:^\s*|,\s*(?:and\s+)?|\s+and\s+)(?:also\s+)?emit\s+[^.;]{1,100}?\s+as\s+\x60?([A-Za-z_]\w*)\x60?(?=\s*(?:,\s*(?:and\s+)?(?:also\s+)?emit\b|\s+and\s+(?:also\s+)?emit\b|\.$))/gi;
const qualification = /\b(?:if|unless|optionally|optional|may|never|instead of|rather than|do not)\b/i;
const exactWorkflowEmit = new RegExp(String.raw`^\s*(?:use|create|implement|write|build)\s+${identifier}\s+taking\s+${argumentsList}\s*(?:;\s*|,\s*(?:and\s+)?|\s+and\s+)emit\s+(\x60?[A-Za-z_]\w*\x60?)\s*\.$`, 'i');

/** A code-style output in an explicit interface declaration is a required
 * port even when the request describes its contents in prose. */
export function exactWorkflowEmits(text:string):PortRequest[]{
 return [...text.matchAll(/[^.?!\n]+\./g)].flatMap(sentence=>{
  const found=exactWorkflowEmit.exec(sentence[0]);
  if(!found||qualification.test(sentence[0])||!/[\x60_]/.test(found[3]))return [];
  const start=sentence.index+sentence[0].search(/\S/),end=sentence.index+sentence[0].length;
  return [{name:found[1],takes:found[2],emit:found[3].replaceAll('`',''),start,end,requestQuote:text.slice(start,end)}];
 });
}

export function standaloneWorkflowInputs(text:string){
 return [...text.matchAll(/[^.?!;\r\n]+[.?!;]?/g)].flatMap(sentence=>{
  const requestQuote=sentence[0].trim();
  const owner=ownerSentence.exec(requestQuote.replace(/[.?!;]$/,'')+'.');
  return owner?[{name:owner[1],takes:owner[2],requestQuote}]:[];
 });
}

/** Source quotes for adjacent clauses that explicitly attach named aliases to
 * one workflow. The aliases establish port names only. */
export function detachedWorkflowPorts(text:string):PortRequest[]{
 const sentences = [...text.matchAll(/[^.?!\n]+\./g)];
 const ports:PortRequest[] = [];
 const append = (name:string, takes:string, aliases:string[], first:RegExpMatchArray, last:RegExpMatchArray) => {
  if(aliases.length<2||new Set(aliases).size!==aliases.length||aliases.some(alias=>!/^[A-Za-z_]\w*$/.test(alias)))return;
  const start = first.index!+first[0].search(/\S/), end = last.index!+last[0].length;
  const requestQuote = text.slice(start,end);
  for(const emit of aliases)ports.push({name,takes,emit,start,end,requestQuote});
 };
 for(const sentence of sentences){
  const pair=artifactAndChannel.exec(sentence[0]);
  if(pair)append(pair[3],pair[4],[pair[1],pair[2]],sentence,sentence);
 }
 for(let i=1;i<sentences.length;i++){
  const before=sentences[i-1], after=sentences[i];
  if(before.index!+before[0].length!==after.index)continue;
  const ownerBefore=ownerSentence.exec(before[0]), ownerAfter=ownerSentence.exec(after[0]);
  const list=orderedList.exec(after[0]);
  if(ownerBefore&&list){
   append(ownerBefore[1],ownerBefore[2],list[1].trim().split(listSeparator).map(alias=>alias.replace(/^`([A-Za-z_]\w*)`$/,'$1')),before,after);
  }
  if(ownerAfter&&/^\s*emit\s/i.test(before[0])&&!qualification.test(before[0])){
   const matches=[...before[0].matchAll(coordinatedAliases)];
   if(matches[0]?.index===0&&matches.at(-1)!.index!+matches.at(-1)![0].length===before[0].length-1&&
      matches.every((match,index)=>index===0||matches[index-1].index!+matches[index-1][0].length===match.index)){
    append(ownerAfter[1],ownerAfter[2],matches.map(match=>match[1]),before,after);
   }
  }
  const additional=alsoSentence.exec(after[0]);
  const prior=/,\s+emitting\s+(?:each|the)\s+[^.;]{1,100}?\s+as\s+\x60?([A-Za-z_]\w*)\x60?\s*\.$/i.exec(before[0]);
  if(additional&&prior&&!qualification.test(before[0])&&!qualification.test(after[0])&&
     !/\bfrom\s+\x60?\w+\x60?\s+taking\b/i.test(before[0])){
   append(additional[2],additional[3],[prior[1],additional[1]],before,after);
  }
 }
 return ports;
}
