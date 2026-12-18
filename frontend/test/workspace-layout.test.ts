import test from 'node:test';
import assert from 'node:assert/strict';
import {saveProjectSource} from '../src/live-state.ts';
import {isListCall,stepTitle} from '../src/workflow-guide.ts';
import {initialSizes,sizeWorkspace,moveDivider,portraitLayout,sourceMatches,stepLocation,minDesktop,minimumWidths,handleWidth} from '../src/workspace-layout.ts';
import type {EditorNode,EditorSource} from '../../shared/workflow-editor.ts';

test('comfortable default proportions and no pane collapses on resize',()=>{
  const sizes=sizeWorkspace(2016,initialSizes);
  assert.deepEqual(sizes,{chat:480,code:660,diagram:860,available:2000});
  for(const width of [minDesktop,1440,1920,2000,2560]){
    for(const delta of [-9000,-200,20,9000]){
      const current=sizeWorkspace(width,initialSizes);
      const left=sizeWorkspace(width,moveDivider(width,initialSizes,'chat',delta));
      const right=sizeWorkspace(width,moveDivider(width,initialSizes,'code',delta));
      assert.equal(left.diagram,current.diagram);
      assert.equal(right.chat,current.chat);
      for(const size of [left,right]){
        assert.ok(size.chat>=minimumWidths.chat);
        assert.ok(size.code>=minimumWidths.code);
        assert.ok(size.diagram>=minimumWidths.diagram);
        assert.equal(size.chat+size.code+size.diagram+handleWidth*2,width);
      }
    }
  }
});

const source=(path:string,line:number):EditorSource=>({path,line,start:0,end:6,sha256:'example'});
const call:EditorNode={id:'a',kind:'operator',label:'Filter',symbol:'filter',scope:'entry',
  source:source('main.nf',5),operatorSource:source('main.nf',7),inputs:[],outputs:[]};
test('map the operator token, respect file paths, and surface ambiguous lines',()=>{
  const other={...call,id:'b',operatorSource:source('modules/util.nf',7)};
  assert.deepEqual(stepLocation(call),source('main.nf',7));
  assert.deepEqual(sourceMatches([call,other],source('main.nf',7)),[call]);
  assert.deepEqual(sourceMatches([call,other],source('main.nf',5)),[]);
  assert.deepEqual(sourceMatches([call,{...call,id:'c'}],source('main.nf',7)).map(n=>n.id),['a','c']);
  assert.deepEqual(sourceMatches([call,{...other,definition:source('lib.nf',20)}],source('lib.nf',20)).map(n=>n.id),['b']);
});

test('a vertical fit preserves branch order and avoids crossing a skipped stage',()=>{
  const row=(id:string,x:number,y:number)=>({node:{...call,id},position:{x,y}});
  const layout=[row('a',0,0),row('b',270,70),row('c',270,20),row('d',540,0)];
  const links=[{from:'a',to:'b'},{from:'a',to:'c'},{from:'c',to:'d'}];
  const portrait=portraitLayout(layout,links)!;
  assert.ok(portrait.get('b')!.x>portrait.get('c')!.x);
  assert.equal(portrait.get('b')!.y,portrait.get('c')!.y);
  assert.ok(portrait.get('d')!.y>portrait.get('b')!.y);
  assert.equal(portraitLayout(layout,[...links,{from:'a',to:'d'}]),undefined);
});

test('literal list methods retain their source identity instead of a channel description',()=>{
  const receiver=(expression:string):EditorNode=>({...call,symbol:'collect',label:'Wait and collect records',
    inputs:[{id:'receiver',expression,label:'Input'}]});
  assert.equal(stepTitle(receiver("['a.csv', 'b.csv']")),'List.collect · line 7');
  assert.equal(isListCall(receiver('[1, 2, 3]')),true);
  for(const expression of ['channel.of(1,2)','records','[key: value]','[records].map { it }','project.out.records']){
    assert.equal(isListCall(receiver(expression)),false);
  }
});

test('first save creates main.nf only in a still-empty project',async()=>{
  const calls:unknown[]=[];
  const request=async(url:string,body?:object,method='GET')=>{
    calls.push([method,url,body]);
    return {files:[]};
  };
  assert.equal(await saveProjectSource(request,'p','main.nf','new',undefined,()=>true),true);
  assert.deepEqual(calls,[
    ['GET','/projects/p/files',undefined],
    ['PUT','/projects/p/file',{path:'main.nf',text:'new'}],
  ]);
});

test('first save and edits to empty or existing files reject conflicting changes',async()=>{
  for(const saved of [undefined,'','old']){
    const request=async(url:string,body?:object)=>{
      assert.equal(body,undefined);
      assert.equal(url,saved===undefined?'/projects/p/files':'/projects/p/file?path=main.nf');
      return saved===undefined?{files:[{path:'main.nf'}]}:{text:'other edit'};
    };
    await assert.rejects(saveProjectSource(request,'p','main.nf','new',saved,()=>true),/saved file has changed/);
  }
});

test('navigation while reading the saved file cancels the write',async()=>{
  const request=async(url:string,body?:object)=>{
    assert.equal(body,undefined);
    assert.equal(url,'/projects/p/file?path=lib%2Fstep.nf');
    return {text:'old'};
  };
  assert.equal(await saveProjectSource(request,'p','lib/step.nf','new','old',()=>false),false);
});
