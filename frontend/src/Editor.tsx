import MonacoEditor,{DiffEditor as MonacoDiffEditor,loader} from '@monaco-editor/react';
import * as monaco from 'monaco-editor';
import EditorWorker from 'monaco-editor/esm/vs/editor/editor.worker?worker';
import {useEffect,useRef} from 'react';
(self as any).MonacoEnvironment={getWorker:()=>new EditorWorker()};
loader.config({monaco});

// Monaco does not ship a Groovy tokenizer. Colour the common DSL2 constructs
// for reading. Navigation and diagram data still use the saved source model.
if(!monaco.languages.getLanguages().some(item=>item.id==='groovy')){
  monaco.languages.register({id:'groovy',extensions:['.nf','.groovy']});
  monaco.languages.setMonarchTokensProvider('groovy',{
    tokenizer:{
      root:[
        [/\/\/.*$/,'comment'],[/\/\*/,'comment','@comment'],
        [/"""/,'string','@tripleDouble'],[/'''/,'string','@tripleSingle'],
        [/"([^"\\]|\\.)*"|'([^'\\]|\\.)*'/,'string'],
        [/\b(?:workflow|process|include|from|as|take|main|emit|input|output|script|shell|when|publishDir|def|if|else|return|true|false|null)\b/,'keyword'],
        [/\b(?:Channel|channel|params|workflow|projectDir|[A-Z][A-Z_0-9]+)\b/,'type.identifier'],
        [/\b\d+(?:\.\d+)?\b/,'number'],
      ],
      comment:[[/\*\//,'comment','@pop'],[/[^*]+|\*/,'comment']],
      tripleDouble:[[/"""/,'string','@pop'],[/[^"]+|"/,'string']],
      tripleSingle:[[/'''/,'string','@pop'],[/[^']+|'/,'string']],
    },
  });
}

export default function Editor({focusLine,focusKey,onLocate,locateRef,...props}:React.ComponentProps<typeof MonacoEditor>&{
  focusLine?:number; focusKey?:number; onLocate?:(line:number)=>void;
  locateRef?:React.MutableRefObject<(()=>void)|undefined>;
}) {
  const editor=useRef<monaco.editor.IStandaloneCodeEditor|null>(null);
  const marker=useRef<monaco.editor.IEditorDecorationsCollection|null>(null);
  const locate=useRef(onLocate);
  locate.current=onLocate;
  function reveal(){
    const instance=editor.current;
    marker.current?.clear();
    if(!instance||!focusLine||focusLine>(instance.getModel()?.getLineCount()??0))return;
    instance.revealLineInCenterIfOutsideViewport(focusLine);
    instance.setPosition({lineNumber:focusLine,column:1});
    marker.current?.set([{range:new monaco.Range(focusLine,1,focusLine,1),options:{
      isWholeLine:true,className:'linked-source-line',linesDecorationsClassName:'linked-source-mark',
    }}]);
  }
  useEffect(reveal,[focusLine,focusKey]);
  useEffect(()=>{
    if(!locateRef)return;
    locateRef.current=()=>{
      const line=editor.current?.getPosition()?.lineNumber;
      if(line)locate.current?.(line);
    };
    return ()=>{locateRef.current=undefined;};
  },[locateRef]);
  return <MonacoEditor {...props} onMount={value=>{
    editor.current=value;
    marker.current=value.createDecorationsCollection();
    value.onMouseDown(e=>{
      if(!e.event.leftButton||!e.target.position||e.target.type!==monaco.editor.MouseTargetType.CONTENT_TEXT)return;
      marker.current?.clear();
      locate.current?.(e.target.position.lineNumber);
    });
    reveal();
  }}/>;
}
export function DiffEditor(props:any){return <MonacoDiffEditor {...props}/>;}
