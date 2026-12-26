import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,readFileSync,writeFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {applicationId,rankApplications,matchApplications,rememberApplication,memoryFor,forgetApplication,resetApplications,chooseApplication,verifyRunning,verifyLaunch} from '../app-ai.mjs'

const chrome={id:applicationId('C:\\Apps\\chrome.exe'),name:'Google Chrome',target:'C:\\Apps\\chrome.exe',productName:'Google Chrome',publisher:'Google LLC',source:'shortcut'}
const edge={id:applicationId('C:\\Apps\\msedge.exe'),name:'Microsoft Edge',target:'C:\\Apps\\msedge.exe',defaultBrowser:true,source:'shortcut'}
const wechat={id:applicationId('C:\\Apps\\WeChat.exe'),name:'微信',target:'C:\\Apps\\WeChat.exe',productName:'WeChat',description:'微信，是一个生活方式',source:'app-paths'}
const rows=[chrome,edge,wechat]
test('应用评分：完整名、别名、缩写、默认浏览器',()=>{
 assert.equal(matchApplications(rankApplications(rows,'chrome')).entry.name,'Google Chrome')
 assert.equal(matchApplications(rankApplications(rows,'谷歌浏览器')).entry.name,'Google Chrome')
 assert.equal(matchApplications(rankApplications(rows,'Visual Studio Code')).status,'unknown')
 assert.equal(matchApplications(rankApplications([{name:'Visual Studio Code',target:'C:\\Apps\\Code.exe',description:'Visual Studio Code'}],'VSCode')).entry.name,'Visual Studio Code')
 assert.equal(matchApplications(rankApplications(rows,'默认浏览器')).entry.name,'Microsoft Edge')
})
test('相近名称不猜：多个候选留给模型/用户消歧',()=>{
 const ranked=rankApplications([...rows,{name:'Google Drive',target:'C:\\Apps\\drive.exe'}],'google')
 assert.equal(matchApplications(ranked).status,'ambiguous')
 assert.ok(ranked.length>=2)
})
test('用户记忆按用户隔离、可删除重置、只记短语和应用 id',()=>{
 const dir=mkdtempSync(join(tmpdir(),'sky-memory-'));const old=process.env.SKYDI_APP_MEMORY;process.env.SKYDI_APP_MEMORY=join(dir,'memory.json')
 try{
  rememberApplication('打开 谷歌浏览器。',chrome,'alice');rememberApplication('谷歌浏览器',chrome,'alice')
  assert.equal(memoryFor('alice')['谷歌浏览器'].count,2)
  assert.equal(memoryFor('bob')['谷歌浏览器'],undefined)
  assert.equal(matchApplications(rankApplications(rows,'谷歌浏览器',memoryFor('alice'))).reason,'memory')
  assert.match(readFileSync(process.env.SKYDI_APP_MEMORY,'utf8'),/chrome\.exe/)
  assert.equal(forgetApplication('打开 谷歌浏览器。','alice'),true)
  assert.equal(forgetApplication('不存在','alice'),false)
  rememberApplication('谷歌浏览器',chrome,'alice');assert.equal(resetApplications('alice'),true)
 }finally{if(old===undefined)delete process.env.SKYDI_APP_MEMORY;else process.env.SKYDI_APP_MEMORY=old;rmSync(dir,{recursive:true,force:true})}
})
test('语义选择只返回合法候选 id，拒绝路径/越界/异常输出',async()=>{
 const route={provider:'skydive-host',model:'demo'};const ranked=[chrome,wechat].map(entry=>({entry,score:1,reason:'fuzzy'}))
 let reply='{"id":2}',seen='',closed=false
 const llm={prepareCall:async()=>({config:{provider:'skydive-host',model:'demo'},async *stream(args){seen=JSON.stringify(args);assert.equal(args.tools.length,0);assert.match(args.system,/不可信/);yield {type:'text-delta',text:reply};yield {type:'finish',reason:{kind:'stop'}}}})}
 const chosen=await chooseApplication(llm,route,ranked,'打开那个用来聊天和发消息的绿色图标')
 assert.equal(chosen.entry.name,'微信');assert.match(seen,/candidates/);assert.doesNotMatch(seen,/C:\\\\Apps/)
 reply='{"id":0}';assert.equal(await chooseApplication(llm,route,ranked,'打开软件'),null)
 for(const answer of ['{"id":99}','{"id":1.5}','{"id":"C:\\\\evil.exe"}','not json']){reply=answer;await assert.rejects(()=>chooseApplication(llm,route,ranked,'打开软件'))}
})
test('启动验证报告真实进程，不把已派发说成已打开',async()=>{
 let n=0
 assert.equal(await verifyRunning(chrome,{listApps:async()=>({ok:true,data:{apps:++n>=2?[{name:'chrome.exe'}]:[]}})},{attempts:3,interval:1}),true)
 assert.equal(await verifyRunning(chrome,{listApps:async()=>({ok:true,data:{apps:[{name:'notepad.exe'}]}})},{attempts:2,interval:1}),false)
})

function probeScenario(name,probe,api={},options={}){
 let t=0
 const calls=[]
 const opened={data:{pid:73,instance:'133700000000000000'}}
 return verifyLaunch({target:name},{...api,probe:async(target,q)=>{
  calls.push({t,...q})
  return probe(t,q)
 }},{opened,now:()=>t,wait:async ms=>{t+=ms},...options}).then(result=>({t,calls,result}))
}
test('启动后直接命中窗口，无快照、回退或等待',async()=>{
 const {t,calls,result}=await probeScenario('App.exe',()=>({state:'window',foreground:true}))
 assert.equal(t,0);assert.equal(calls.length,1);assert.equal(calls[0].full,false)
 assert.equal(calls[0].instance,'133700000000000000');assert.equal(result.foreground,true)
})
test('慢启动交接只在需要时查快照，单独的启动器不代表成功',async()=>{
 const launcher={state:'running',pid:73}
 const delayed=await probeScenario('GameLauncher.exe',(t,q)=>t>=3500&&q.full?{state:'window',source:'child'}:launcher)
 assert.equal(delayed.result.source,'child')
 assert.ok(delayed.t>=3500&&delayed.t<=5500)
 assert.ok(delayed.calls.filter(c=>c.full).length<delayed.calls.length/2)
 const alone=await probeScenario('GameLauncher.exe',()=>launcher)
 assert.equal(alone.result.state,'unknown')
 assert.equal(alone.t,5500)
})
test('瞬间退出、反复更换的 PID 均不得确认后台运行',async()=>{
 for(const probe of [t=>t<320?{state:'running',pid:73}:{state:'unknown'},t=>({state:'running',pid:t+1})]){
  const run=await probeScenario('Quick.exe',probe)
  assert.equal(run.result.state,'unknown');assert.equal(run.t,1800)
 }
})
test('验证中用户接管立即返回，商店启动不以 explorer 为成功依据',async()=>{
 const c=new AbortController()
 const run=await probeScenario('App.exe',()=>{c.abort();return {state:'window'}},{},{signal:c.signal})
 assert.equal(run.result.state,'cancelled');assert.equal(run.t,0)
 const verdict=await verifyLaunch({target:'explorer.exe',launch:'store'},{probe:async()=>({state:'window'})})
 assert.equal(verdict.state,'unknown')
})
test('原生检查不可用时降级，拒绝只有启动器的名称匹配',async()=>{
 const missing=()=>{throw Error('helper stopped')}
 const listing=name=>({listApps:async()=>({ok:true,data:{apps:[{name}]}})})
 assert.equal((await probeScenario('GameLauncher.exe',missing,listing('GameLauncher.exe'))).result.state,'unknown')
 assert.equal((await probeScenario('GameLauncher.exe',missing,listing('Game.exe'))).result.source,'name')
 assert.equal((await probeScenario('App.exe',missing,{listApps:missing})).result.state,'unknown')
})

test('打开模式继续等慢窗口，出现时立即激活，不把后台 PID 当成完成',async()=>{
 const result=await probeScenario('Late.exe',(t,q)=>t<3400?{state:'running',pid:73}:{state:'window',foreground:q.activate}, {},{activate:true})
 assert.equal(result.result.foreground,true)
 assert.ok(result.t>=3400&&result.t<4100)
 assert.equal(result.calls[0].restoreHidden,false)
 assert.ok(result.calls.some(c=>c.t>=450&&c.restoreHidden))
})
test('系统拒绝切换时最多尝试三轮，不谎报成功',async()=>{
 const {result,calls}=await probeScenario('App.exe',()=>({state:'window',foreground:false}),{},{activate:true})
 assert.equal(result.state,'unfocused')
 assert.equal(calls.filter(c=>c.activate).length,3)
})
test('接管后停止激活，原生不可用时仅切换匹配到的窗口',async()=>{
 const c=new AbortController()
 const run=await probeScenario('App.exe',t=>{if(t>600)c.abort();return {state:'running',pid:73}},{},{activate:true,signal:c.signal})
 assert.equal(run.result.state,'cancelled')
 assert.ok(run.t<900)
 const actions=[]
 const fallback=await probeScenario('App.exe',()=>null,{listApps:async()=>({ok:true,data:{apps:[{name:'other.exe'},{name:'App.exe'}]}}),focus:async name=>{actions.push(name);return {ok:true}}},{activate:true})
 assert.equal(fallback.result.foreground,true)
 assert.deepEqual(actions,['App.exe'])
})
