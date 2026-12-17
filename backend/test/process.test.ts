import test from 'node:test';
import assert from 'node:assert/strict';
import {command} from '../src/process.ts';

test('a zero job deadline allows completion and still supports cancellation',async()=>{
 const completed=await command(process.execPath,['-e',"setTimeout(()=>console.log('completed'),60)"],{cwd:process.cwd(),timeout:0});
 assert.equal(completed.code,0);assert.match(completed.stdout,/completed/);assert.equal(completed.timedOut,false);
 const controller=new AbortController();
 const pending=command(process.execPath,['-e','setTimeout(()=>{},10000)'],{cwd:process.cwd(),timeout:0,signal:controller.signal});
 setTimeout(()=>controller.abort(),60);
 const cancelled=await pending;assert.notEqual(cancelled.code,0);assert.equal(cancelled.timedOut,false);
});
