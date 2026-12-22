import {test} from 'node:test'
import assert from 'node:assert/strict'
import {installInstant,instantApp,instantReply,openApp,policy,rememberApp,forgetApp} from '../instant.mjs'

const input=text=>policy+'\n用户指令：'+text
const ok=(data={})=>({ok:true,data,elapsedMs:0})
const bad=code=>({ok:false,data:null,error:{code,message:code},elapsedMs:0})
const app=String.fromCharCode(0x5fae,0x4fe1)
const user={role:'user',source:{kind:'user'},id:'u',content:[{type:'text',text:input('打开微信')}]}

// 适配器被桩住：record 记录调用顺序，用来断言快路径没有越过缓存或重复枚举。
function stub(handlers={}){
 const calls=[]
 const api={
  listApps:async options=>{calls.push(['listApps',null,options]);return (handlers.listApps||(()=>ok({count:0,apps:[]})))()},
  focus:async(name,options)=>{calls.push(['focus',name,options]);return (handlers.focus||(()=>bad('APP_NOT_FOUND')))(name)},
  launch:async(name,options)=>{calls.push(['launch',name,options]);return (handlers.launch||(()=>ok({app:name})))()}
 }
 if(handlers.resolveInstalled)api.resolveInstalled=async name=>{calls.push(['resolveInstalled',name,undefined]);return handlers.resolveInstalled(name)}
 return {api,calls,names:()=>calls.map(c=>c[0])}
}
function harness(api){
 let route
 installInstant({on:(type,fn)=>{assert.equal(type,'llm/stream');route=fn}},api)
 return async (messages,extra={})=>{
  const chunks=[]
  for await(const part of route({messages,sessionId:'one',...extra},async function*(){yield {fallback:true}}))chunks.push(part)
  return {chunks,block:chunks.find(c=>c.block)?.block,text:chunks.find(c=>c.type==='text-delta')?.text}
 }
}
const silent=()=>{
 const {api,calls}=stub({listApps:()=>{throw Error('adapter must not run')}})
 return {api,calls}
}

test('instant commands are restricted to standalone app names from a fresh user message',async()=>{
 for(const text of ['打开微信发送消息','不对打开微信','打开微信然后点击','先打开微信','打开微信\n请退出','打开程序.exe','打开微信。删除','打开 https://example.com','打开 C:\\\\Windows\\\\notepad.exe','打开微信 然后 发消息','','打开','切到'])assert.equal(instantApp(input(text)),undefined)
 assert.equal(instantApp(input('帮我打开微信！')),app)
 assert.equal(instantApp(input('打开chrome')),'Chrome')
 assert.equal(instantApp(input('切到记事本')),'记事本')
 assert.equal(instantApp(input('打开 微信')),app)
 assert.equal(instantApp(input('打开腾讯文档')),'腾讯文档')
 assert.equal(instantApp(input('打开 Visual Studio Code')),'Visual Studio Code')
 assert.equal(instantApp(input('切到 WorkBuddy')),'WorkBuddy')
 assert.equal(instantApp(input('打开QQ音乐')),'QQ音乐')
 assert.equal(instantApp('打开微信'),undefined)
 const {api,calls}=silent()
 const route=harness(api)
 for(const messages of [[{...user,source:{kind:'runtime-context'}}],[{...user,role:'assistant'}],[user,{role:'user',source:{kind:'other'}}],[{...user,content:[...user.content,...user.content]}],[{...user,id:undefined}]])
  assert.equal((await route(messages)).block,undefined)
 assert.equal((await route([user],{signal:AbortSignal.abort()})).block,undefined)
 assert.deepEqual(calls,[])
})

test('a running app is switched to in-process, without a model round trip or a launch',async()=>{
 const {api,calls}=stub({listApps:()=>ok({count:1,apps:[{name:'Weixin.exe',pid:7}]}),focus:()=>ok({focused:{id:'w1'}})})
 const out=await harness(api)([user,{role:'user',source:{kind:'time-context'}}])
 assert.equal(out.block.type,'text')
 assert.equal(out.text,'已切到'+app+'。')
 assert.equal(out.chunks.some(c=>c.type==='tool-call-delta'),false)
 assert.deepEqual(calls,[['listApps',null,undefined],['focus','Weixin.exe',{headed:true}]])
})

test('a closed app is launched once and the reply says it was requested',async()=>{
 forgetApp(app) // 上一条用例把 Weixin.exe 缓存了下来
 const {api,calls}=stub({})
 const out=await harness(api)([user])
 assert.equal(out.text,'已请求打开'+app+'。')
 assert.deepEqual(calls,[['listApps',null,undefined],['launch',app,{activate:true,headed:true,timeoutMs:20000}]])
})

test('a denied launch reports the missing permission instead of pretending success',async()=>{
 const {api,calls}=stub({launch:()=>bad('PERM_DENIED')})
 const out=await harness(api)([user])
 assert.match(out.text,/授权/)
 assert.equal(calls.filter(c=>c[0]==='launch').length,3)
 assert.equal(out.chunks.some(c=>c.type==='tool-call-delta'),false)
})

test('two running instances are ambiguous and nothing is launched',async()=>{
 const {api,calls}=stub({listApps:()=>ok({count:2,apps:[{name:'WeChat.exe'},{name:'Weixin.exe'}]}),focus:()=>ok({focused:{id:'w1'}})})
 const out=await harness(api)([user])
 assert.equal(out.text,'未找到唯一匹配的应用，请指定完整名称。')
 assert.deepEqual(calls.map(c=>c[0]),['listApps'])
})

test('an unexpected failure is reported as unconfirmed, never thrown',async()=>{
 const {api}=stub({listApps:()=>ok({apps:[{name:'chrome.exe'}]}),focus:()=>bad('APP_NOT_FOUND'),launch:()=>bad('LAUNCH_FAILED')})
 const out=await harness(api)([{...user,content:[{type:'text',text:input('打开Chrome')}]}])
 assert.equal(out.text,'未确认应用是否已打开，请检查窗口。')
 const boom=await harness({listApps:async()=>{throw Error('spawn ENOENT')},focus:async()=>{throw Error('x')},launch:async()=>{throw Error('x')}})([user])
 assert.equal(boom.text,'未确认应用是否已打开，请检查窗口。')
})

test('a remembered name skips app discovery, and is dropped once it stops resolving',async()=>{
 const {api,calls}=stub({focus:()=>ok({focused:{id:'w1'}})})
 rememberApp(app,'Weixin.exe')
 const out=await harness(api)([user])
 assert.equal(out.text,'已切到'+app+'。')
 assert.deepEqual(calls,[['focus','Weixin.exe',{headed:true}]])

 const stale=stub({listApps:()=>ok({apps:[{name:'Weixin.exe'}]}),focus:()=>bad('APP_NOT_FOUND'),launch:()=>bad('LAUNCH_FAILED')})
 rememberApp(app,'gone.exe')
 const again=await harness(stale.api)([user])
 assert.equal(again.text,'未确认应用是否已打开，请检查窗口。')
 // 缓存失效后重走完整流程：focus(缓存) → listApps → focus(枚举到的名字) → 三个别名各启动一次。
 assert.deepEqual(stale.names(),['focus','listApps','focus','launch','launch','launch'])
 forgetApp(app)
})

test('the same user message is answered once',async()=>{
 const {api}=stub({listApps:()=>ok({apps:[{name:'Weixin.exe'}]}),focus:()=>ok({focused:{id:'w1'}})})
 const route=harness(api)
 assert.equal((await route([user])).block.type,'text')
 assert.equal((await route([user])).block,undefined)
})

test('openApp and instantReply stay usable on their own',async()=>{
 const {api}=stub({listApps:()=>ok({apps:[{name:'Weixin.exe'}]}),focus:()=>ok({focused:{id:'w1'}})})
 const result=await openApp(app,api)
 assert.equal(result.ok,true)
 assert.equal(result.outcome,'switched')
 assert.equal(instantReply(app,result),'已切到'+app+'。')
 assert.equal((await openApp('..\\\\evil',stub().api)).outcome,'unknown_app')
 const missing=stub({listApps:()=>ok({apps:[]}),launch:()=>bad('APP_NOT_FOUND')})
 const lost=await openApp('酷狗音乐',missing.api)
 assert.equal(lost.ok,false)
 assert.equal(lost.outcome,'not_found')
 assert.match(instantReply('酷狗音乐',lost),/启动入口/)
})

test('an installed app that is not running is launched from its real exe path',async()=>{
 forgetApp('腾讯文档')
 const {api,calls}=stub({
  resolveInstalled:()=>({ok:true,entry:{name:'腾讯文档',target:'D:\\\\TencentDocs\\\\TencentDocs.exe'}}),
  launch:()=>ok({app:'TencentDocs.exe'})
 })
 const out=await harness(api)([{...user,content:[{type:'text',text:input('打开腾讯文档')}]}])
 assert.equal(out.text,'已请求打开腾讯文档。')
 assert.deepEqual(calls.map(c=>[c[0],c[1]]),[['resolveInstalled','腾讯文档'],['listApps',null],['launch','D:\\\\TencentDocs\\\\TencentDocs.exe']])
 assert.deepEqual(calls[2][2],{activate:true,headed:true,timeoutMs:20000})
 forgetApp('腾讯文档')
})

test('an installed app that is already running is switched to by its exe name',async()=>{
 forgetApp('腾讯文档')
 const {api,calls}=stub({
  resolveInstalled:()=>({ok:true,entry:{name:'腾讯文档',target:'D:\\\\TencentDocs\\\\TencentDocs.exe'}}),
  listApps:()=>ok({apps:[{name:'TencentDocs.exe'}]}),
  focus:()=>ok({focused:{id:'w1'}})
 })
 const out=await harness(api)([{...user,content:[{type:'text',text:input('打开腾讯文档')}]}])
 assert.equal(out.text,'已切到腾讯文档。')
 assert.deepEqual(calls.map(c=>[c[0],c[1]]),[['resolveInstalled','腾讯文档'],['listApps',null],['focus','TencentDocs.exe']])
 assert.equal(calls.some(c=>c[0]==='launch'),false)
 forgetApp('腾讯文档')
})

test('a known installed app reports the real launch error without trying bare aliases',async()=>{
 forgetApp('腾讯文档')
 const {api,calls}=stub({
  resolveInstalled:()=>({ok:true,entry:{name:'腾讯文档',target:'D:\\\\TencentDocs\\\\TencentDocs.exe'}}),
  launch:()=>bad('LAUNCH_FAILED')
 })
 const out=await harness(api)([{...user,content:[{type:'text',text:input('打开腾讯文档')}]}])
 assert.equal(out.text,'未确认应用是否已打开，请检查窗口。')
 assert.deepEqual(calls.map(c=>c[0]),['resolveInstalled','listApps','launch'])
 forgetApp('腾讯文档')
})

test('an app name missing from the index still reports not found',async()=>{
 forgetApp('不存在应用')
 const {api}=stub({resolveInstalled:()=>bad('APP_NOT_FOUND'),launch:()=>bad('APP_NOT_FOUND')})
 const out=await harness(api)([{...user,content:[{type:'text',text:input('打开不存在应用')}]}])
 assert.equal(out.text,'没有找到「不存在应用」的启动入口，请确认它已安装，或者先手动打开一次。')
 forgetApp('不存在应用')
})

test('a shortcut pointing at a launcher still matches the real running exe',async()=>{
 forgetApp('腾讯文档')
 const {api,calls}=stub({
  resolveInstalled:()=>({ok:true,entry:{name:'腾讯文档',target:'D:\\\\TencentDocs\\\\TencentDocsLauncher.exe'}}),
  listApps:()=>ok({apps:[{name:'TencentDocs.exe',pid:42}]}),
  focus:()=>ok({focused:{id:'w9'}})
 })
 const out=await harness(api)([{...user,content:[{type:'text',text:input('打开腾讯文档')}]}])
 assert.equal(out.text,'已切到腾讯文档。')
 assert.deepEqual(calls.map(c=>[c[0],c[1]]),[['resolveInstalled','腾讯文档'],['listApps',null],['focus','TencentDocs.exe']])
 forgetApp('腾讯文档')
})
