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

test('Store never focuses Explorer and fallback carries the selected AppID',async()=>{
 const h=stub({listApps:()=>ok({apps:[{name:'explorer.exe'}]}),focus:()=>ok()})
 const entry={name:'CalcTest',source:'store',launch:'store',appId:'Example.Test!App',target:'C:\\Windows\\explorer.exe'}
 await openApp(entry.name,h.api,entry)
 assert.deepEqual(h.names(),['listApps','launch'])
 assert.deepEqual(h.calls[1][2].args,['shell:AppsFolder\\Example.Test!App'])
})

test('lost search acknowledgement or cancellation never triggers a fallback launch',async()=>{
 const entry={name:'NoReplay',source:'store',launch:'store',appId:'Example.Test!App',target:'C:\\Windows\\explorer.exe'}
 const h=stub()
 h.api.startSearch=async()=>{throw Error('lost reply')}
 assert.equal((await openApp(entry.name,h.api,entry)).uncertain,true)
 h.api.startSearch=async()=>bad('CANCELLED')
 assert.equal((await openApp(entry.name,h.api,entry)).outcome,'cancelled')
 assert.deepEqual(h.names(),['listApps','listApps'])
})

test('instant commands are restricted to standalone app names from a fresh user message',async()=>{
 assert.equal(instantApp(input('请帮我打开一下“微信”。')),app)
 for(const text of ['打开微信发送消息','不对打开微信','打开微信然后点击','先打开微信','打开微信\n请退出','打开程序.exe','打开微信。删除','打开 https://example.com','打开 C:\\\\Windows\\\\notepad.exe','打开微信 然后 发消息','','打开','切到'])assert.equal(instantApp(input(text)),undefined)
 assert.equal(instantApp(input('帮我打开微信！')),app)
 assert.equal(instantApp(input('打开chrome')),'Chrome')
 assert.equal(instantApp(input('切到记事本')),'记事本')
 assert.equal(instantApp(input('打开 微信')),app)
 // 浏览器在不同 Windows / 输入法下会得到不同的中文转写，快捷方式名也不统一。
 for(const phrase of ['打开谷歌浏览器','打开Google浏览器','打开谷歌','打开AG浏览器','打开A G浏览器'])assert.equal(instantApp(input(phrase)),'Chrome')
 assert.equal(instantApp(input('打开Edge浏览器')),'Edge')
 assert.equal(instantApp(input('打开微软浏览器')),'Edge')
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
 assert.equal(calls.filter(c=>c[0]==='launch').length,1)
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
 assert.equal(out.text,'「Chrome」启动失败，请检查启动入口。')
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
 assert.match(again.text,/启动失败/)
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
 assert.match(out.text,/启动失败/)
 assert.deepEqual(calls.map(c=>c[0]),['resolveInstalled','listApps','launch'])
 forgetApp('腾讯文档')
})

test('an app name missing from the local index falls through to the model instead of claiming it is not installed',async()=>{
 forgetApp('不存在应用')
 const {api,calls}=stub({resolveInstalled:()=>bad('APP_NOT_FOUND'),launch:()=>bad('APP_NOT_FOUND')})
 const out=await harness(api)([{...user,content:[{type:'text',text:input('打开不存在应用')}]}])
 assert.deepEqual(out.chunks,[{fallback:true}])
 assert.equal(out.text,undefined)
 assert.deepEqual(calls.map(c=>[c[0],c[1]]),[['resolveInstalled','不存在应用'],['listApps',null],['launch','不存在应用']])
 forgetApp('不存在应用')
})

test('Chinese Chrome aliases query installed shortcuts by every known name, not only the canonical key',async()=>{
 forgetApp('Chrome')
 const {api,calls}=stub({
  resolveInstalled:name=>name==='谷歌浏览器'?{ok:true,entry:{name:'谷歌浏览器',target:'C:/Program Files/Google/Chrome/Application/chrome.exe'}}:bad('APP_NOT_FOUND'),
  launch:()=>ok({app:'chrome.exe'})
 })
 const out=await harness(api)([{...user,content:[{type:'text',text:input('打开AG浏览器')}]}])
 assert.equal(out.text,'已请求打开Chrome。')
 assert.deepEqual(calls.filter(c=>c[0]==='resolveInstalled').map(c=>c[1]),['Chrome','Google Chrome','谷歌浏览器'])
 assert.deepEqual(calls.filter(c=>c[0]==='launch').map(c=>[c[1],c[2]]),[['C:/Program Files/Google/Chrome/Application/chrome.exe',{activate:true,headed:true,timeoutMs:20000}]])
 forgetApp('Chrome')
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

test('打开指令要求切到前台，失焦不写为打开成功，拒绝切换不重启',async()=>{
 const entry={name:'Demo',target:'C:\\Apps\\Demo.exe'}
 const h=stub({})
 let activation
 h.api.verify=async (item,api,opts)=>{activation=opts.activate;return {state:'unfocused'}}
 const outcome=await openApp('Demo',h.api,entry)
 assert.equal(activation,true)
 assert.match(instantReply('Demo',outcome),/没能切到前台/)
 assert.deepEqual(h.names(),['listApps','launch'])
 const busy=stub({listApps:()=>ok({apps:[{name:'Demo.exe'}]}),focus:()=>bad('FOCUS_UNCONFIRMED')})
 const switched=await openApp('Demo',busy.api,entry)
	assert.equal(switched.verified,false)
	assert.deepEqual(busy.names(),['listApps','focus'])
})

test('桌面快捷方式始终直接启动，不进入 Windows 搜索',async()=>{
 forgetApp('DeskDemo')
 const calls=[]
 const api={
  listApps:async()=>{calls.push('list');return ok({apps:[]})},
  focus:async()=>{calls.push('focus');return bad('APP_NOT_FOUND')},
  startSearch:async()=>{calls.push('search');return {ok:true}},
  launch:async(name)=>{calls.push('launch');return ok({app:'DeskDemo.exe'})},
  verify:async()=>({state:'window',foreground:true,app:'DeskDemo.exe'})
 }
 const out=await openApp('DeskDemo',api,{name:'DeskDemo',target:'C:\\Apps\\DeskDemo.exe',source:'desktop'})
 assert.equal(out.ok,true)
 assert.equal(out.via,'direct')
 assert.deepEqual(calls,['list','launch'])
})

test('开始菜单普通应用直接启动并验证；商店应用仍走 Windows 搜索',async()=>{
 forgetApp('StartDemo')
 let activation
 const calls=[]
 const api={
  listApps:async()=>{calls.push('list');return ok({apps:[]})},
  focus:async()=>bad('APP_NOT_FOUND'),
  startSearch:async(name,opts)=>{calls.push(['search',name,opts.signal instanceof AbortSignal]);return {ok:true,command:'start-search',data:{mode:'start-search',foreground:'StartDemo'}}},
  launch:async()=>{calls.push('launch');return ok({})},
  verify:async(entry,provided,opts)=>{activation=opts.activate;calls.push(['verify',entry.name]);return {state:'window',foreground:true,app:'StartDemo.exe'}}
 }
 const out=await openApp('StartDemo',api,{name:'StartDemo',target:'C:\\Apps\\StartDemo.exe',source:'start-menu'})
 assert.equal(out.ok,true)
 assert.equal(out.via,'direct')
 assert.equal(out.verified,true)
 assert.equal(activation,true)
 assert.deepEqual(calls.map(c=>Array.isArray(c)?c[0]:c),['list','launch','verify'])
 assert.equal(calls.some(c=>Array.isArray(c)&&c[0]==='search'),false)
 assert.equal(instantReply('StartDemo',out),'已打开StartDemo。')
 // The verified process is cached; the next request focuses it without search.
 api.focus=async name=>{calls.push(['focus',name]);return ok({foreground:true})}
 const again=await openApp('StartDemo',api)
 assert.equal(again.outcome,'switched')
 assert.deepEqual(calls.at(-1),['focus','StartDemo.exe'])
 const storeCalls=[]
 const store=await openApp('CalcStore',{listApps:async()=>ok({apps:[]}),focus:async()=>bad('APP_NOT_FOUND'),startSearch:async()=>{storeCalls.push('search');return {ok:true}},launch:async()=>{storeCalls.push('launch');return ok({})}},{name:'CalcStore',target:'C:\\Windows\\explorer.exe',source:'store',launch:'store',appId:'Microsoft.WindowsCalculator_8wekyb3d8bbwe!App'})
 assert.equal(store.ok,true)
 assert.equal(store.via,'start-search')
 assert.deepEqual(storeCalls,['search'])
 forgetApp('StartDemo')
})

test('搜索不确定时不重复启动；搜索未派发或应用不在开始菜单索引时回退原启动器',async()=>{
 forgetApp('UncertainDemo')
 let launched=0
 const base={
  listApps:async()=>ok({apps:[]}),focus:async()=>bad('APP_NOT_FOUND'),
  launch:async()=>{launched++;return ok({app:'UncertainDemo.exe'})},
  verify:async()=>({state:'window',foreground:true,app:'UncertainDemo.exe'})
 }
  const storeEntry={name:'UncertainStore',target:'C:\\Windows\\explorer.exe',source:'store',launch:'store',appId:'Example.Test!App'}
  const uncertain=await openApp('UncertainDemo',{...base,startSearch:async()=>({ok:false,uncertain:true,error:{code:'START_SEARCH_UNCONFIRMED'}})},storeEntry)
 assert.equal(uncertain.ok,true)
 assert.equal(uncertain.uncertain,true)
 assert.equal(launched,0)
 assert.equal(instantReply('UncertainDemo',uncertain),'已请求启动「UncertainDemo」，暂时无法确认是否打开。')
  const fallback=await openApp('UncertainDemo',{...base,startSearch:async()=>({ok:false,uncertain:false,error:{code:'START_UI_UNAVAILABLE'}})},storeEntry)
 assert.equal(fallback.ok,true)
 assert.equal(fallback.via,undefined)
 assert.equal(launched,1)
 let searched=0
 const registry=await openApp('RegDemo',{...base,startSearch:async()=>{searched++;return {ok:true}}},{name:'RegDemo',target:'C:\\Apps\\RegDemo.exe',source:'app-paths'})
 assert.equal(registry.ok,true)
 assert.equal(searched,0)
 assert.equal(launched,2)
})
