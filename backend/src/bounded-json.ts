const priority=['status','complete','isError','error','blockingIssue','diagnostic','publication','collisions','destination','sourceCount','outputStructure','repairFocus','repairSource','contracts','localization','unresolvedQuestion','nextAction','nextCheck','evidenceUse','executionStatus','coverageStatus','scope','evidenceId','evidenceIds','observed','repair','nativeCaptures','validation','findings','checks','limitations','unknowns','coverage','execution','observation','source','facts'];
const length=(value:unknown)=>JSON.stringify(value)?.length??0;
const ordered=(value:Record<string,unknown>)=>Object.keys(value).sort((a,b)=>{const rank=(key:string)=>priority.includes(key)?priority.indexOf(key):priority.length;return rank(a)-rank(b);});
function stringView(text:string,budget:number){
 const result={textExcerpt:'',omittedCharacters:text.length};let low=0,high=Math.min(text.length,budget);
 while(low<high){const mid=Math.ceil((low+high)/2);result.textExcerpt=text.slice(0,mid);result.omittedCharacters=text.length-mid;if(length(result)<=budget)low=mid;else high=mid-1;}
 result.textExcerpt=text.slice(0,low);result.omittedCharacters=text.length-low;return result;
}
function compact(value:any,budget:number,depth=0,key=''):any{
 if(length(value)<=budget)return value;
 if(typeof value==='string')return stringView(value,budget);
 if(depth>16||!value||typeof value!=='object')return{omitted:true};
 if(Array.isArray(value)){
  const result:any={items:[],totalItems:value.length,omittedItems:value.length};
  const items=['findings','checks'].includes(key)?[...value].sort((a,b)=>Number(b?.status==='FAIL')-Number(a?.status==='FAIL')||Number(b?.status==='BLOCKED')-Number(a?.status==='BLOCKED')):value;
  for(const item of items){
   const available=budget-length(result)-8;if(available<96)break;
   const next=compact(item,Math.min(available,Math.max(256,Math.floor(budget/Math.min(items.length,3)))),depth+1);
   result.items.push(next);result.omittedItems=value.length-result.items.length;if(length(result)>budget){result.items.pop();result.omittedItems=value.length-result.items.length;break;}
  }return result;
 }
 const result:Record<string,unknown>={contentTruncated:true,omittedKeyCount:0,omittedKeys:[]};
 for(const name of ordered(value)){
  const available=budget-length(result)-JSON.stringify(name).length-8;
  if(available<96){result.omittedKeyCount=Number(result.omittedKeyCount)+1;(result.omittedKeys as string[]).push(name);continue;}
  const share=name==='observed'?0.9:['repair','repairFocus','diagnostic','blockingIssue','nativeCaptures'].includes(name)?0.65:0.4;
  const next=compact(value[name],Math.min(available,Math.max(256,Math.floor(budget*share))),depth+1,name);
  result[name]=next;if(length(result)>budget){delete result[name];result.omittedKeyCount=Number(result.omittedKeyCount)+1;(result.omittedKeys as string[]).push(name);}
 }
 // A pathologically long property name must not make omission metadata unbounded.
 while(length(result)>budget&&(result.omittedKeys as string[]).length)(result.omittedKeys as string[]).pop();
 return result;
}

/** Structural excerpts remain parseable JSON. Status, fatal diagnostic and
 * focused repair fields precede bulky logs/source; every omission is explicit. */
export function boundedJsonText(value:any,maxChars=20000){
 if(!Number.isSafeInteger(maxChars)||maxChars<512)throw Error('A bounded JSON view needs at least 512 characters');
 const text=JSON.stringify(value)??'null';if(text.length<=maxChars)return text;
 const metadata={contentTruncated:true,originalCharacters:text.length,retrieval:'Retrieve the complete immutable tool evidence by id; narrowed views never certify complete coverage.'};
 const budget=maxChars-length(metadata)-20,view=compact(value,budget);
 const result=Array.isArray(value)?{...metadata,view}:{...view,...metadata};
 return JSON.stringify(result);
}
