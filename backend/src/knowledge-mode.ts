export type KnowledgeMode='hybrid'|'source'|'graph'|'off';

/** Website defaults may evolve; explicit legacy experiment flags retain their meaning. */
export function knowledgeMode(options:{knowledgeMode?:unknown;knowledgeGraph?:boolean;condition?:string},environment:Record<string,string|undefined>={},fallback:KnowledgeMode='off'):KnowledgeMode{
 const explicit=options.knowledgeMode;
 if(explicit!==undefined){if(typeof explicit!=='string'||!['hybrid','source','graph','off'].includes(explicit))throw Error('knowledgeMode must be hybrid, source, graph, or off');return explicit as KnowledgeMode;}
 if(options.knowledgeGraph!==undefined)return options.knowledgeGraph?'graph':'off';
 if(options.condition&&options.condition!=='proposed')return'off';
 const configured=environment.IZS_KNOWLEDGE_MODE;
 if(configured!==undefined)return knowledgeMode({knowledgeMode:configured});
 if(environment.IZS_KNOWLEDGE_GRAPH==='0')return'off';
 return fallback;
}
