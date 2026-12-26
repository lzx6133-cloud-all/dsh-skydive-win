import test from 'node:test'
import assert from 'node:assert/strict'
import {fork} from 'node:child_process'
import {once} from 'node:events'
import {guardedDispatch,measure,apply} from '../desktop-tool.mjs'
import {DesktopTask,toolOutcome} from '../desktop.mjs'
import {run} from '../agent-desktop.mjs'

const snap={action:'snapshot',app:'demo',windowId:'A'}
const click={action:'click',target:'@s1:e1'}
const data={app:'demo.exe',windowId:'A',snapshotId:'s1',nodes:[{ref:click.target}]}
test('resume requires a successful matching observation for each input',async()=>{
 let now=0,focused=true,missing=false,count=0
 const gate=guardedDispatch({strict:true,now:()=>now,
  windows:async()=>({ok:true,data:missing?[]:[{app_name:'demo.exe',id:'A',is_focused:focused}]}),
  execute:async a=>{if(a.action==='snapshot')return {ok:!a.fail,output:data};count++;return {ok:true}}
 })
 const denied=async a=>assert.equal((await gate(a)).ok,false)
 await denied(click)
 await denied({...snap,fail:true});await denied(click)
 for(const wrong of [{windowId:'B'},{app:'else'},{target:'@s1:e2'},{target:'@old:e1'},{target:'label'}]){
  await gate(snap);await denied({...click,...wrong})
 }
 await gate(snap);now+=30001;await denied(click)
 await gate(snap);missing=true;await denied(click);missing=false
 const key={action:'key',app:'demo',keys:['enter']}
 await gate(snap);focused=false;await denied(key);focused=true
 await gate(snap);await denied({...key,keys:['enter','enter']})
 await gate(snap);await denied({action:'raw',argv:['press','enter']})
 const snapshot=gate(snap);await denied(click);await snapshot
 assert.equal(count,0)
 assert.equal((await gate(click)).ok,true)
 await denied(click)
 await gate(snap);await gate({action:'focus',app:'demo'});await denied(click)
 assert.equal(count,2)
})
test('engine delivery, negative verification and failure reach the panel without input text',()=>{
 let tool
 apply({tools:{register:t=>{tool=t}}})
 for(const [delivery,outcome] of [['delivered_verified','verified'],['delivered_unverified','delivered'],['no_effect','ineffective'],[null,'unknown']]){
  const value=measure({action:'set_value',ok:true,output:{delivery},elapsedMs:1})
  assert.equal(value.outcome,outcome)
  assert.equal(toolOutcome({content:tool.output.render({},value)},true),outcome)
 }
 assert.equal(toolOutcome({content:[{text:'desktop click 失败'}]},true),'error')
 assert.equal(toolOutcome({content:[{text:'desktop click [verified]'}]},false),'returned')
 const messages=[]
 const task=new DesktopTask(m=>messages.push(m),{})
 task.busy=true;task.runId='test'
 const event=(type,data)=>task.receive({method:'session.event',params:{sessionId:task.sid,event:{type,data}}})
 event('tool/call',{name:'desktop',callId:1,arguments:{action:'type',text:'SECRET'}})
 event('tool/call',{name:'desktop',callId:2,arguments:{action:'type',text:'SECRET'}})
 event('tool/result',{message:{toolCallId:2,content:[{text:'desktop type 失败 [stale]'}]}})
 task.pause('manual')
 assert.deepEqual(messages.at(-1).history.map(e=>e.outcome),['cancelled','stale'])
 assert.ok(!JSON.stringify(messages).includes('SECRET'))
})
test('abort stops active CLI and prevents pre-aborted spawn',async()=>{
 const c=new AbortController()
 const exec=()=>run(['-e','setTimeout(()=>{},30000)'],{binary:process.execPath,signal:c.signal,timeoutMs:3000})
 const pending=exec()
 setTimeout(()=>c.abort(),100)
 assert.equal((await pending).error.code,'CANCELLED')
 assert.equal((await exec()).error.code,'CANCELLED')
})
test('worker cancellation stops live child and latches future dispatches',async()=>{
 const proc=fork(new URL('cancel-worker.mjs',import.meta.url),[],{silent:true,windowsHide:true,env:{...process.env,SKYDIVE_RECHECK:'1'}})
 try{
  const signal=AbortSignal.timeout(7000)
  const [first]=await once(proc,'message',{signal})
  assert.ok(first.ready)
  const result=once(proc,'exit',{signal})
  const replies=[]
  proc.on('message',m=>replies.push(m))
  proc.send({op:'cancel',id:4})
  assert.equal((await result)[0],0)
  assert.deepEqual(replies,[{op:'desktop-cancelled',id:4},{first:'CANCELLED',next:'CANCELLED'}])
 }finally{proc.kill()}
})
