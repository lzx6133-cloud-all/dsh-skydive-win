import {test} from 'node:test'
import assert from 'node:assert/strict'
import {quickChoice} from '../config.mjs'
import {chooseControl,exactControl} from '../guide.mjs'
import {PassThrough} from 'node:stream'
import {EventEmitter} from 'node:events'
import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import childProcess from 'node:child_process'
import {syncBuiltinESMExports} from 'node:module'

const route={provider:'local',model:'main',reasoningEffort:'max',cwd:'sample'}
const models=[{id:'main'},{id:'model-flash'}]
test('fast routing stays on the same provider and preserves the main route',()=>{
 const fast=quickChoice(route,'打开计算器',true,models)
 assert.deepEqual(fast,{provider:'local',model:'model-flash',cwd:'sample'})
 for(const text of ['点击确认支付','打开浏览器然后搜索','点击发送','删除文件','请分析这个表格'])
  assert.equal(quickChoice(route,text,true,models),route)
 assert.equal(quickChoice(route,'点击菜单',false,models),route)
 assert.equal(quickChoice(route,'点击菜单',true,[]),route)
 assert.equal(quickChoice({...route,model:'model-flash'},'点击菜单',true,models).reasoningEffort,'low')
 assert.equal(route.reasoningEffort,'max')
})
const request={labels:['菜单','文件'],text:'打开文件菜单',app:'test.exe',note:'只读'}
function llm(raw){
 return {async prepareCall(config){return {config,async *stream(options){
   assert.deepEqual(options.tools,[])
   assert.equal(options.messages.length,1)
   const input=JSON.parse(options.messages[0].content[0].text)
   assert.equal(input.preference,'只读')
   assert.deepEqual(input.controls,[[1,'菜单'],[2,'文件']])
   yield {type:'reasoning-delta',text:'ignore'}
   yield {type:'text-delta',text:raw}
 }}}}
}
test('exact guide avoids remote calls only for a unique unambiguous label',()=>{
 const request={text:'点击文件',labels:['设置','文件']}
 assert.equal(exactControl(request).index,1)
 for(const change of [{text:'点击文件然后发送'},{text:'文件'},{note:'always ask'},{labels:['文件',' 文件 ']},{labels:[null]}])
  assert.equal(exactControl({...request,...change}),undefined)
})
test('guide accepts only a known index and never uses model coordinates or tools',async()=>{
 const ask=raw=>chooseControl(llm(raw),route,request,new AbortController().signal)
 assert.deepEqual(await ask('{"id":2,"hint":"点击文件","x":8,"action":"click"}'),{index:1,hint:'点击文件'})
 assert.equal((await ask('{"id":0,"hint":"不确定"}')).index,-1)
 for(const x of ['{"id":3,"hint":"x"}','{"id":-1,"hint":"x"}','click(123,3)','{"id":"1","hint":"x"}'])await assert.rejects(ask(x))
})
test('guide IPC uses the host model without starting an agent, ignores cancelled tickets',async t=>{
 const previous=process.env.USERPROFILE
 const temp=mkdtempSync(join(tmpdir(),'skydive-modes-'))
 process.env.USERPROFILE=temp
 mkdirSync(join(temp,'.dsh','skydive-private'),{recursive:true})
 writeFileSync(join(temp,'.dsh','skydive-private','no-voice-pack'),'')
 const old=childProcess.spawn,clean=[],events=[]
 let rpc,created=0
 const panel=Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough()})
 panel.stdin.on('data',d=>events.push(JSON.parse(d)))
 childProcess.spawn=()=>{created++;return panel}
 syncBuiltinESMExports()
 try{
  const {apply}=await import('../index.js')
  const ctx={effect:fn=>clean.push(fn()),inject:(keys,f)=>f(ctx),llm:llm('{"id":2,"hint":"点这里"}'),connection:{rpc:{handle(path,fn){rpc=fn;return ()=>{}}}}}
  apply(ctx)
  const call=async(op,extra={})=>(await rpc('panel',{op,client:'test',...extra},new AbortController().signal,{principal:{kind:'owner'}})).value
  await call('show')
  const sid=events[0].sid
  const send=(kind,key)=>panel.stdout.write(JSON.stringify({kind,key,sid,...request})+'\n')
  send('guide','a')
  assert.equal((await call('wait')).ticket,'a')
  send('cancel-guide','a')
  await call('selection',{ticket:'a',model:route})
  send('guide','b')
  await call('selection',{ticket:'b',model:route})
  await new Promise(r=>setImmediate(r))
  assert.deepEqual(events.filter(e=>e.kind==='guided'),[{kind:'guided',key:'b',index:1,hint:'点这里'}])
  send('guide','c')
  send('steer','blocked')
  assert.match(events.at(-1).error,/引导/)
  send('cancel-guide','c')
  panel.stdout.write(JSON.stringify({kind:'steer',sid:'expired',key:'old'})+'\n')
  assert.match(events.at(-1).error,/会话/)
  send('send','old')
  const correct=(key,replaces)=>panel.stdout.write(JSON.stringify({...request,kind:'replace',key,sid,replaces})+'\n')
  correct('bad','expired')
  assert.ok(events.some(e=>e.key==='bad'&&e.error))
  correct('new','old')
  assert.ok(events.some(e=>e.key==='old'&&e.error))
  assert.equal((await call('wait')).ticket,'new')
  send('takeover','new')
  send('send','pending')
  send('takeover','pending')
  await call('selection',{ticket:'pending',model:route})
  assert.ok(events.some(e=>e.kind==='ack'&&e.key==='pending'&&e.error))
  t.mock.timers.enable({apis:['setTimeout']})
  send('guide','slow-selection')
  t.mock.timers.tick(8001)
  assert.ok(events.some(e=>e.key==='slow-selection'&&e.kind==='guided'&&e.error))
  await call('selection',{ticket:'slow-selection',model:route})
  let reply
  const saved=ctx.llm.prepareCall
  ctx.llm.prepareCall=()=>new Promise(resolve=>{reply=resolve})
  send('guide','slow-model')
  await call('selection',{ticket:'slow-model',model:route})
  t.mock.timers.tick(30001)
  assert.match(events.at(-1).error,/超时/)
  reply(await saved({}))
  await new Promise(r=>setImmediate(r))
  assert.equal(events.filter(e=>e.key==='slow-model').length,1)
  ctx.llm.prepareCall=saved
  send('guide','retry')
  await call('selection',{ticket:'retry',model:route})
  await new Promise(r=>setImmediate(r))
  assert.equal(events.at(-1).index,1)
  t.mock.timers.reset()
  assert.equal(created,1)
 }finally{for(const f of clean.reverse())f();childProcess.spawn=old;syncBuiltinESMExports()
  process.env.USERPROFILE=previous
  rmSync(temp,{recursive:true,force:true})
 }
})

test('guide rejects aborted, blank and failed model streams without exposing details',async()=>{
 const ask=(service,signal=new AbortController().signal)=>chooseControl(service,route,request,signal)
 await assert.rejects(ask(llm(' ')),{code:'EMPTY_RESPONSE'})
 await assert.rejects(ask(llm(''),AbortSignal.abort()),{name:'AbortError'})
 const service={async prepareCall(){return {async *stream(){
  yield {type:'text-delta',text:'{"id":1,"hint":"x"}'}
  yield {type:'finish',reason:{kind:'error',failure:{code:'MISSING_CREDENTIAL',message:'private'}}}
 }}}}
 await assert.rejects(ask(service),e=>e.code==='MISSING_CREDENTIAL'&&!e.message.includes('private'))
})
