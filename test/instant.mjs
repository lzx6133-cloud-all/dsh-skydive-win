import {test} from 'node:test'
import assert from 'node:assert/strict'
import {installInstant,policy,instantApp,appArguments,rememberApp} from '../instant.mjs'

const input=text=>policy+'\n用户指令：'+text
const tools=[{name:'cua_run_code',parameters:{properties:{code:{type:'string'}}}}]
function harness(){
 let route
 installInstant({on:(type,fn)=>{assert.equal(type,'llm/stream');route=fn}})
 return async (messages,extra={})=>{
  const chunks=[]
  for await(const part of route({messages,tools,sessionId:'one',...extra},async function*(){yield {fallback:true}}))chunks.push(part)
  return chunks.find(c=>c.block)?.block
 }
}
const user={role:'user',source:{kind:'user'},id:'u',content:[{type:'text',text:input('打开微信')}]}
test('instant commands are restricted to standalone app names from a fresh user message',async()=>{
 for(const text of ['打开微信发送消息','不对打开微信','打开微信然后点击','先打开微信','打开 微信','打开微信\n请退出','打开程序.exe','打开微信。删除'])assert.equal(instantApp(input(text)),undefined)
 assert.equal(instantApp(input('帮我打开微信！')),'微信')
 assert.equal(instantApp(input('打开chrome')),'Chrome')
 assert.throws(()=>appArguments('other'))
 const route=harness()
 for(const messages of [[{...user,source:{kind:'runtime-context'}}],[{...user,role:'assistant'}],[user,{role:'user',source:{kind:'other'}}],[{...user,content:[...user.content,...user.content]}]])assert.equal(await route(messages),undefined)
 assert.equal(await route([user],{tools:[]}),undefined)
 assert.equal(await route([user],{signal:AbortSignal.abort()}),undefined)
})
test('SDK handles a denial once and associates the result with its own tool ID',async()=>{
 const route=harness()
 const block=await route([user,{role:'user',source:{kind:'time-context'}}])
 assert.equal(block.name,'cua_run_code')
 assert.equal(block.arguments,appArguments('微信'))
 const answer={role:'tool',toolCallId:block.id,isError:true,content:[{type:'text',text:'SKY_DISPATCHED'}]}
 assert.equal(await route([answer],{sessionId:'other'}),undefined)
 assert.equal(await route([{...answer,toolCallId:'old'}]),undefined)
 assert.match((await route([answer])).text,/未完成/)
 assert.equal(await route([answer]),undefined)
})
test('fixed programs use only a unique matching app through CUA, with no input or clicks',async()=>{
 const AsyncFunction=Object.getPrototypeOf(async()=>{}).constructor
 const run=new AsyncFunction('cua','inspect',JSON.parse(appArguments('微信')).code)
 const item={displayName:'微信',id:'example'}
 const events=[]
 const cua={listApps:async()=>[],findApps:async()=>[item,item],getApp:async id=>{
  events.push(id);return {activate:async()=>({dispatched:true})}
 }}
 await run(cua,s=>events.push(s))
 assert.deepEqual(events,['SKY_AMBIGUOUS'])
 events.length=0
 cua.findApps=async()=>[{displayName:'微信读书'},item]
 await run(cua,s=>events.push(s))
 assert.deepEqual(events,['example','SKY_ID example','SKY_DISPATCHED'])
 events.length=0
 cua.getApp=async()=>{events.push('denied');throw Error('denied')}
 await run(cua,s=>events.push(s))
 assert.deepEqual(events,['denied','SKY_NO_ACCESS'])
 events.length=0
 // Focus is refused while the host still sees recent input; the window is
 // restored in the background instead and the reply says so.
 cua.getApp=async id=>{events.push(id);return {
  activate:async()=>{throw Error('USER_ACTIVE')},
  show:async()=>({windowId:'w1'})
 }}
 await run(cua,s=>events.push(s))
 assert.deepEqual(events,['example','SKY_ID example','SKY_BACKGROUND'])
 events.length=0
 cua.getApp=async id=>{events.push(id);return {
  activate:async()=>{throw Error('USER_ACTIVE')},
  show:async()=>{throw Error('no window')}
 }}
 await run(cua,s=>events.push(s))
 assert.deepEqual(events,['example','SKY_ID example','SKY_UNCONFIRMED'])
})

test('a remembered handle skips app discovery on the next identical command',async()=>{
 const AsyncFunction=Object.getPrototypeOf(async()=>{}).constructor
 const app=String.fromCharCode(0x5fae,0x4fe1)
 const item={displayName:app,id:'example',identity:'win-42'}
 let listed=0,searched=0,got=[]
 const cua={
  listApps:async()=>{listed++;return []},
  findApps:async()=>{searched++;return [item]},
  getApp:async id=>{got.push(id);return {activate:async()=>({dispatched:true})}}
 }
 rememberApp(app,'win-42')
 const run=new AsyncFunction('cua','inspect',JSON.parse(appArguments(app)).code)
 const events=[]
 await run(cua,s=>events.push(s))
 // 命中缓存时既不枚举应用，也不再回写 SKY_ID。
 assert.equal(listed,0)
 assert.equal(searched,0)
 assert.deepEqual(got,['win-42'])
 assert.deepEqual(events,['SKY_DISPATCHED'])
})
