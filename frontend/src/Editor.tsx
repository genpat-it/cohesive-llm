import MonacoEditor,{DiffEditor as MonacoDiffEditor,loader} from '@monaco-editor/react';
import * as monaco from 'monaco-editor';
import EditorWorker from 'monaco-editor/esm/vs/editor/editor.worker?worker';
import {useEffect,useRef} from 'react';
(self as any).MonacoEnvironment={getWorker:()=>new EditorWorker()};
loader.config({monaco});
export default function Editor({focusLine,...props}:any){const editor=useRef<monaco.editor.IStandaloneCodeEditor|null>(null);const reveal=()=>{if(editor.current&&focusLine){editor.current.revealLineInCenter(focusLine);editor.current.setPosition({lineNumber:focusLine,column:1});}};useEffect(reveal,[focusLine]);return <MonacoEditor {...props} onMount={value=>{editor.current=value;reveal();}}/>;}
export function DiffEditor(props:any){return <MonacoDiffEditor {...props}/>;}
