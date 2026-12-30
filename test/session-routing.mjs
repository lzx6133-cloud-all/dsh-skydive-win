import test from 'node:test'
import assert from 'node:assert/strict'
import {setImmediate as tick} from 'node:timers/promises'
import {DesktopTask} from '../desktop.mjs'
import {ScreenWatcher} from '../screen-watch.mjs'
import {decide,effortFor,exactOpen,Timing} from '../routing.mjs'

const model={provider:'mock',model:'alpha',reasoningEffort:'high'}
test('fast path requires an unambiguous whole installed name',()=>{
 const apps=[{name:'Test',target:'a.exe'},{name:'测试应用',target:'b.exe'}]
 for(const q of ['打开Test','请帮我打开测试应用','切换到test。','启动 Test'])assert.ok(exactOpen(q,apps),q)
 for(const q of ['打开Test然后退出','不要打开Test','打开Test吗','启动Test.exe','打开Test\n再打开别的','打开Te','打开测试应佣','我想问怎么打开Test','切换到未安装','不对，改成打开Test','打开Test和测试应用','打开../Test','打开Test，发送消息'])assert.equal(exactOpen(q,apps),false,q)
 assert.equal(exactOpen('打开Test',[...apps,{name:'Test',target:'c.exe'}]),false)
})
test('reasoning is light only for simple operations, without mutating selection',()=>{
 assert.equal(effortFor(model,'点击搜索框').reasoningEffort,'low')
 for(const q of ['打开微信然后查找文件','不要点击','点击删除','打开支付页面','比较两个应用的设置'])assert.equal(effortFor(model,q),model)
 assert.equal(effortFor(model,'点击搜索框',true),model)
 assert.equal(model.reasoningEffort,'high')
})
test('model bridge adapts the first simple step and honors opt-out, original effort and takeover',async()=>{
 const seen=[]
 const t=new DesktopTask(()=>{},model,()=>{},()=>({async *stream(q){seen.push(q.reasoningEffort);yield {type:'text-delta',text:'ok'}}}))
 t.child={connected:true,send(){}}
 t.text='点击搜索框';t.adaptive=true
 const ask=async (options={})=>{
  t.startModel({id:'step',options:{model:model.model,...options}},t.child)
  await tick()
  assert.equal(t.modelRequests.size,0)
 }
 await ask()
 await ask({reasoningEffort:'minimal'})
 t.steps=1;await ask({reasoningEffort:'high'})
 t.steps=0;t.recheck=true;await ask({reasoningEffort:'high'})
 t.recheck=false;t.adaptive=false;await ask({reasoningEffort:'high'})
 t.adaptive=true;t.screen.set('yes');await ask({reasoningEffort:'high'})
 assert.deepEqual(seen,['low','minimal','high','high','high','high'])
})
test('stuck classification times out even if provider ignores abort',async()=>{
 let signal
 const llm={prepareCall:(_,s)=>{signal=s;return new Promise(()=>{})}}
 await assert.rejects(decide(llm,model,'确认',new AbortController().signal,20),{code:'INTENT_TIMEOUT'})
 assert.ok(signal.aborted)
 const c=new AbortController()
 const job=decide(llm,model,'x',c.signal)
 c.abort()
 await assert.rejects(job,{name:'AbortError'})
})
test('old observation cannot reach new task or create an idle prompt',async()=>{
 let resolve,focused='A'
 const notices=[]
 const watcher=new ScreenWatcher({
  busy:()=>true,listWindows:async()=>({ok:true,data:[{id:focused,is_focused:true}]}),
  snapshot:()=>new Promise(r=>resolve=r),notify:s=>notices.push(s),setLater:()=>1,clearLater:()=>{}
 })
 await watcher.tick();focused='B';await watcher.tick()
 const old=watcher.flush(watcher.generation)
 await tick()
 watcher.pause()
 await watcher.tick()
 resolve({ok:true,data:'old-marker'});await old
 assert.deepEqual(notices,[])
})
test('model, account and provider changes revoke sharing and isolate image history',()=>{
 for(const change of [{model:'new'},{provider:'other'},{accountId:'second'}]){
  const posts=[],responses=[]
  const t=new DesktopTask(m=>posts.push(m),model)
  const sid=t.sid
  t.child={send:m=>responses.push(m),exitCode:0};t.runId='one';t.busy=true;t.screen.set('grant')
  t.onMessage({op:'screen-request',args:{action:'screen_frame'},id:1})
  const req=posts.at(-1)
  t.screen.accept({...req,reply:{ok:true,jpeg:'fake'}})
  t.start=()=>{t.child={send:m=>responses.push(m)}}
  t.send('new request',{...model,...change})
  assert.notEqual(t.sid,sid);assert.equal(t.screen.grant,'')
  t.onMessage({op:'screen-request',args:{action:'screen_frame'},id:2})
  assert.equal(responses.at(-1).reply.error.code,'SCREEN_INACTIVE')
  assert.equal(posts.filter(m=>m.kind==='screen-request').length,1)
 }
})
test('fresh grant survives isolation without transferring the prior conversation',()=>{
 const events=[]
 const t=new DesktopTask(m=>events.push(m),model)
 const next={...model,model:'new'}
 const previousSid=t.sid
 t.screen.historyRecipient=t.screen.recipient(model)
 t.screen.set('new-grant',next)
 t.serverSid='old';t.prompted=t.resume=true
 t.start=()=>{}
 t.send('next',next)
 assert.equal(t.resume,false)
 assert.equal(t.serverSid,null)
 assert.notEqual(t.sid,previousSid)
 assert.deepEqual(events.find(m=>m.kind==='screen-rebind'),{kind:'screen-rebind',previousSid,sid:t.sid,grant:'new-grant'})
 assert.equal(t.screen.allows(model),false)
})
test('model switch during image acquisition invalidates pending reply',()=>{
 const replies=[],sent=[]
 const t=new DesktopTask(m=>sent.push(m),model)
 t.child={send:m=>replies.push(m)};t.busy=true;t.runId='live';t.screen.set('grant')
 t.onMessage({op:'screen-request',id:4,args:{action:'screen_frame'}})
 t.choice={...model,model:'beta'}
 t.screen.accept({...sent[0],reply:{ok:true,jpeg:'never'}})
 assert.equal(replies[0].reply.error.code,'SCREEN_INACTIVE')
 assert.equal(t.screen.historyRecipient,undefined)
})
test('timing records one bounded entry per completed trace',()=>{
 const lines=[]
 const t=new Timing(x=>lines.push(x));t.mark('selection');t.mark('classified')
 t.finish('chat');t.finish('done')
 assert.equal(lines.length,1)
 assert.deepEqual(Object.keys(JSON.parse(lines[0].split(' ')[2])),['selection','classified','total'])
})
