import test from 'node:test'
import assert from 'node:assert/strict'
import {installInstant,appMemoryCommand,policy} from '../instant.mjs'
const entries=[
 {id:'chrome',name:'Google Chrome',target:'C:\\Apps\\chrome.exe',productName:'Google Chrome'},
 {id:'drive',name:'Google Drive',target:'C:\\Apps\\drive.exe'},
 {id:'wechat',name:'微信',target:'C:\\Apps\\WeChat.exe',productName:'WeChat',description:'微信，是一个生活方式'}
]
function setup({llm=null,memory={}}={}){
 const calls=[],saved={...memory};let running=new Set(),handler,seq=0
 const api={
  apps:async()=>entries,memory:()=>saved,remember:(k,e)=>{saved[k]={target:e.target,name:e.name,count:1}},
  forget:k=>{if(!(k in saved))return false;delete saved[k];return true},reset:()=>{for(const k of Object.keys(saved))delete saved[k];return true},
  focus:async name=>{calls.push(['focus',name]);return running.has(name)?{ok:true}:{ok:false,error:{code:'NOT_FOUND'}}},launch:async(target,opts)=>{calls.push(['launch',target,opts]);const base=target.split('\\').pop();running.add(base);return {ok:true,data:{app:base}}},
  listApps:async()=>({ok:true,data:{apps:[...running].map(name=>({name}))}}),verify:async()=>true
 }
 const ctx={on:(name,fn)=>{if(name==='llm/stream')handler=fn},get:name=>name==='llm'?llm:undefined}
 installInstant(ctx,api)
 async function run(text,next=async function*(){yield {type:'next'}}){
  const controller=new AbortController();const stream=handler({sessionId:'s1',signal:controller.signal,messages:[{id:'m'+(++seq),role:'user',source:{kind:'user'},content:[{type:'text',text:policy+'\n用户指令：'+text}]}],provider:'skydive-host',model:'demo'},next)
  let out='';for await(const part of stream){if(part.type==='text-delta')out+=part.text;else if(part.type==='next')out+='NEXT'}return out
 }
 return {run,calls,saved,api}
}
const mockLLM=reply=>{let calls=0;return {count:()=>calls,llm:{prepareCall:async()=>{calls++;return {config:{},async *stream(){yield {type:'text-delta',text:JSON.stringify({id:reply})};yield {type:'finish',reason:{kind:'stop'}}}}}}}}
test('本机无法确定时由当前模型选候选编号，启动成功后才记忆，下次直接命中',async()=>{
 const ai=mockLLM(1),h=setup({llm:ai.llm})
 const first=await h.run('打开那个用来聊天的绿色应用')
 assert.equal(first,'已打开微信。');assert.equal(ai.count(),1);assert.deepEqual(h.calls[0],['launch','C:\\Apps\\WeChat.exe',{activate:true,headed:true,timeoutMs:20000}]);assert.equal(h.saved['那个用来聊天的绿色应用'].target,'C:\\Apps\\WeChat.exe')
 const second=await h.run('打开那个用来聊天的绿色应用');assert.equal(second,'已切到微信。');assert.equal(ai.count(),1)
})
test('模型不可用或弃权时给出候选并接受语音序号，候选路径仍来自索引',async()=>{
 const h=setup({llm:mockLLM(0).llm})
 const first=await h.run('打开google');assert.match(first,/找到多个可能的软件/);assert.match(first,/Google Chrome/);assert.equal(h.calls.length,0)
 const second=await h.run('第二个');assert.match(second,/已打开Google Drive。/);assert.deepEqual(h.calls[0][1],'C:\\Apps\\drive.exe');assert.equal(h.saved.google.target,'C:\\Apps\\drive.exe')
})
test('说错后纠正会更新记忆，不启动错误应用',async()=>{
 const h=setup({llm:mockLLM(0).llm})
 await h.run('打开google');const reply=await h.run('不是，是微信')
 assert.match(reply,/已打开微信。/);assert.equal(h.saved.google.target,'C:\\Apps\\WeChat.exe');assert.equal(h.calls.filter(c=>c[0]==='launch').length,1);assert.equal(h.calls.find(c=>c[0]==='launch')[1],'C:\\Apps\\WeChat.exe')
})
test('应用记忆可由用户直接查看、忘记、重置；隔离到当前用户存储',async()=>{
 const h=setup({memory:{'谷歌浏览器':{target:'C:\\Apps\\chrome.exe',name:'Google Chrome',count:1}}})
 assert.match(appMemoryCommand('查看应用记忆',h.api),/谷歌浏览器/);assert.match(appMemoryCommand('忘记应用 谷歌浏览器',h.api),/已忘记/);assert.equal(h.saved['谷歌浏览器'],undefined)
 h.saved.x={target:'C:\\Apps\\chrome.exe'};assert.match(appMemoryCommand('重置应用记忆',h.api),/已清空/);assert.deepEqual(h.saved,{})
})
test('卸载或路径失效的记忆自动作废，不执行失效路径',async()=>{
 const h=setup({memory:{'谷歌浏览器':{target:'C:\\Apps\\missing.exe',name:'已卸载'}}})
 const reply=await h.run('打开谷歌浏览器')
 assert.equal(h.saved['谷歌浏览器'],undefined);assert.match(reply,/已打开Google Chrome。/);assert.ok(h.calls.every(c=>c[1]!=='C:\\Apps\\missing.exe'))
})
test('复合指令、澄清补充不会走即时启动；同一消息只处理一次',async()=>{
 const h=setup()
 assert.equal(await h.run('打开微信然后给张三发消息'),'NEXT');assert.equal(h.calls.length,0)
 const calls=[];const ctx={on:(n,f)=>n==='llm/stream'&&(globalThis.__h=f),get:()=>undefined};globalThis.__h=null;installInstant(ctx,h.api)
 const raw=policy+'\n用户指令：打开记事本'
 const stream=globalThis.__h({sessionId:'s2',provider:'x',model:'y',messages:[{id:'once',role:'user',source:{kind:'user'},content:[{type:'text',text:raw}]}]},async function*(){yield {type:'done'}})
 for await(const _ of stream){}const again=globalThis.__h({sessionId:'s2',provider:'x',model:'y',messages:[{id:'once',role:'user',source:{kind:'user'},content:[{type:'text',text:raw}]}]},async function*(){yield {type:'done'}});for await(const _ of again)calls.push(_)
 assert.equal(calls.length,1);globalThis.__h=null
})

test('a typo asks for confirmation without the model, then consumes the answer once',async()=>{
 const ai=mockLLM(1),h=setup({llm:ai.llm})
 const first=await h.run('打开ChroemX')
 assert.equal(first,'NEXT')
 assert.match(await h.run('打开Chromr'),/Google Chrome/)
 assert.equal(ai.count(),0)
 assert.equal(h.calls.length,0)
 assert.match(await h.run('选第一个'),/Google Chrome/)
 assert.equal(await h.run('第一个'),'NEXT')
 assert.equal(h.calls.filter(c=>c[0]==='launch').length,1)
})

test('different topic, compound instructions and out-of-range numbers cannot select a pending app',async()=>{
 for(const text of ['明天是星期二','第九个','订单号1','打开微信发给张三','不选了']){
  const h=setup()
  await h.run('打开google')
  assert.equal(await h.run(text),'NEXT')
  assert.equal(await h.run('第二个'),'NEXT')
  assert.equal(h.calls.length,0)
 }
})

test('refresh between prompt and selection invalidates removed apps',async()=>{
 const h=setup()
 await h.run('打开google')
 h.api.apps=async()=>[entries[2]]
 assert.match(await h.run('第二个'),/列表已变更/)
 assert.deepEqual(h.calls,[])
})

test('same name with two targets cannot be resolved by an automatic model vote',async()=>{
 const ai=mockLLM(1),h=setup({llm:ai.llm})
 h.api.apps=async()=>['A','B'].map(d=>({name:'Demo',source:'start-menu',target:'C:\\'+d+'\\Demo.exe'}))
 h.api.listApps=async()=>({ok:true,data:{apps:[{name:'Demo.exe'}]}})
 h.api.startSearch=async()=>{h.calls.push(['search']);return {ok:true}}
 assert.match(await h.run('打开Demo'),/多个可能/)
 assert.equal(ai.count(),0)
 assert.equal(h.calls.length,0)
 await h.run('第二个')
 assert.deepEqual(h.calls.map(c=>c.slice(0,2)),[['launch','C:\\B\\Demo.exe']])
 await h.run('打开Demo')
 assert.equal(h.calls[1][1],'C:\\B\\Demo.exe')
})

test('后台运行与未确认启动分开提示，不重复发起或记忆',async()=>{
 for(const [evidence,expected] of [[{state:'running',app:'WeChat.exe'},/后台运行/],[{state:'unknown'},/暂时无法确认/],[false,/暂时无法确认/]]){
  const h=setup({llm:mockLLM(1).llm})
  h.api.verify=async()=>evidence
  const reply=await h.run('打开那个用来聊天的绿色应用')
  assert.match(reply,expected)
  assert.doesNotMatch(reply,/系统拦截|已打开/)
  assert.deepEqual(h.saved,{})
  assert.equal(h.calls.filter(c=>c[0]==='launch').length,1)
 }
})
