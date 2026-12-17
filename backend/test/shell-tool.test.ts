import test from 'node:test';
import assert from 'node:assert/strict';
import {shellTool} from '../src/shell-tool.ts';

test('shell execution has a default timeout and respects explicit longer requests',async()=>{
 const seen:any[]=[];
 const tool=shellTool(process.cwd(),{exec:async(command,cwd,options)=>{seen.push({command,cwd,timeout:options.timeout});options.onData(Buffer.from('observed'));return{exitCode:0};}});
 const context={cwd:process.cwd(),sessionManager:{getSessionId:()=> 'test',getSessionFile:()=>undefined}} as any;
 await tool.execute('default',{command:'inspect project'},undefined,undefined,context);
 await tool.execute('longer',{command:'run longer control',timeout:300},undefined,undefined,context);
 assert.deepEqual(seen.map(s=>s.timeout),[120,300]);
 assert.deepEqual(seen.map(s=>s.command),['inspect project','run longer control']);
});
