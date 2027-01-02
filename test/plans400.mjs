import test from 'node:test'
import assert from 'node:assert/strict'
import {planOpen} from '../local-plan.mjs'
import {DesktopTask} from '../desktop.mjs'
import {Timing,navigation} from '../routing.mjs'
import {guardedDispatch,measure} from '../desktop-tool.mjs'
import {fieldPlan,failureGate} from '../field-plan.mjs'
import {visualCatalog,visualActions} from '../screen-session.mjs'
import {LatestMedia} from '../realtime.mjs'
const entry={name:'哔哩哔哩',target:'C:\\Apps\\bili.exe',source:'desktop'}
const noMemory=()=>null
const resolve=(text,entries=[entry])=>planOpen(text,entries,noMemory)
test('voice aliases resolve only an entire unique local command',()=>{
 for(const q of ['打开哔哩哔哩','帮我开一下B站','启动bilibili','打开小破站','帮我把B站调出来','切换到哔哩哔哩','打开哔站','启动 blbl','打开比哩比哩。']){
  assert.equal(resolve(q)?.entry.target,entry.target,q)
 }
 assert.equal(resolve('切换到B站').focusOnly,true)
 assert.equal(resolve('打开B站').focusOnly,false)
 for(const q of ['不打开B站','打开B站吗','打开B站\n再点播放','打开B站.exe','打开B站&&calc','启动B站，给我付款','打开B站?','打开B','启动B站/..','切换到B站或微信'])assert.equal(resolve(q),undefined,q)
 // 复合指令只本地发射应用，剩余步骤交模型接力
 assert.equal(resolve('打开B站并搜索').entry.target,entry.target)
 assert.equal(resolve('打开B站并搜索').remainder,'搜索')
 assert.equal(resolve('打开B站再关闭').remainder,'关闭')
 for(const row of [{...entry,name:'B站',target:'D:\\B.exe'},{...entry,target:'D:\\other.exe'}])assert.equal(resolve('打开B站',[entry,row]),undefined)
 for(const target of ['app.exe','\\\\server\\bili.exe','C:\\setup.msi','C:\\uninstall.exe','C:\\a.exe:stream.exe'])assert.equal(resolve('打开B站',[{...entry,target}]),undefined)
 assert.equal(resolve('打开B站',[{...entry,launch:'store'}]),undefined)
 assert.equal(planOpen('打开B站',[entry],()=>({target:'D:\\other.exe'})),undefined)
})
test('notepad compound typing stays local only for pure single-line input',()=>{
 const note={name:'记事本',target:'C:\\Windows\\system32\\notepad.exe',source:'desktop'}
 const local=q=>planOpen(q,[note],noMemory)
 assert.deepEqual(local('打开记事本并输入你好').typing,{text:'你好'})
 assert.equal(local('打开记事本并输入你好').remainder,undefined)
 assert.equal(local('打开记事本并输入"Hello World"').typing.text,'Hello World')
 assert.equal(local('打开记事本并输入你好并保存').typing,undefined)
 assert.equal(local('打开记事本并输入你好并保存').remainder,'输入你好并保存')
})
test('deterministic navigation never accepts arbitrary labels or multiple intents',()=>{
 assert.ok(navigation('请点击下一页。'))
 for(const q of ['点击支付','不要向上滚动','单击搜索框并付款','如何点击下一页','点击保存','点击删除','点击播放吗'])assert.ok(!navigation(q))
})
test('takeover, pause and cancellation retire delayed local completions',async()=>{
 for(const end of [t=>t.stop(true),t=>t.close(),t=>t.pause('manual')]){
  const states=[]
  const t=new DesktopTask(e=>states.push(e),{})
  let resume,signal
  const p=t.sendLocal('test',{},new Timing(()=>{}),(_,s)=>new Promise(r=>{resume=r;signal=s}))
  assert.equal(t.phase,'running')
  end(t)
  assert.ok(signal.aborted)
  resume({verified:true,reply:'late'})
  await p
  assert.ok(!t.busy&&!t.finished&&!states.some(e=>e.reply==='late'))
 }
})
test('SDK ready during local run cannot replay the local command',async()=>{
 const t=new DesktopTask(()=>{},{}),lines=[]
 t.warming=true;t.child={stdin:{writable:true,write:s=>lines.push(s)}}
 t.pending.set(1,'init')
 let done
 const pending=t.sendLocal('synthetic',{},new Timing(()=>{}),()=>new Promise(r=>done=r))
 t.handleLine('{"id":1,"result":{}}')
 done({verified:true,reply:'ok'});await pending
 assert.equal(lines.length,0);assert.equal(t.phase,'done')
 assert.equal(t.history[0].outcome,'verified')
})
const args={action:'search',app:'demo',text:'中文测试'}
function fixture(change=()=>{}){
 let writes=0,clicks=0,reads=0
 const execute=async q=>{
  if(q.action==='snapshot'){
   reads++
   const o={app:'demo.exe',windowId:'a',snapshotId:'s'+reads,nodes:[
    {name:'搜索框',role:'textfield',ref:'@s'+reads+':e1',value:writes?args.text:''},
    {name:'搜索',role:'button',ref:'@s'+reads+':e2'}
   ]}
   change(o,reads)
   return {ok:true,output:o}
  }
  assert.equal(q.windowId,'a')
  if(q.action==='set_value'){assert.ok(q.target.startsWith('@s'+reads+':'));writes++}
  if(q.action==='click'){assert.equal(q.target,'@s'+reads+':e2');clicks++}
  return {ok:true,output:{delivery:'delivered_verified'}}
 }
 return {execute,counts:()=>[reads,writes,clicks]}
}
test('one tool call performs a bounded plan and never reports verified search results',async()=>{
 const f=fixture()
 const r=measure(await guardedDispatch(f)(args))
 assert.equal(r.outcome,'delivered');assert.deepEqual(f.counts(),[2,1,1])
 const fill=fixture()
 const s=measure(await guardedDispatch(fill)({...args,action:'fill_field',target:'搜索框'}))
 assert.equal(s.outcome,'verified');assert.deepEqual(fill.counts(),[2,1,0])
 assert.equal((await guardedDispatch({...f,strict:true})(args)).error.code,'RECHECK_REQUIRED')
})
test('a late field can be observed again without replaying input',async()=>{
 const f=fixture((o,n)=>{if(n===1)o.nodes=[]})
 assert.ok((await fieldPlan(args,f.execute)).ok)
 assert.deepEqual(f.counts(),[3,1,1])
})
test('window mismatch, ambiguous or offscreen controls, stale refs and failed readback stop submission',async()=>{
 for(const mutate of [o=>o.nodes.push(o.nodes[1]),o=>o.nodes[0].offscreen=true,o=>o.nodes[0].states=['password'],o=>o.truncated=true,o=>o.nodes[0].ref='@old:e1',
  (o,n)=>{if(n===2)o.windowId='b'},(o,n)=>{if(n===2)o.nodes[0].value='other'},o=>o.app='other']){
  const f=fixture(mutate)
  assert.equal((await fieldPlan(args,f.execute)).ok,false);assert.equal(f.counts()[2],0)
 }
})
test('risk, cancellation and ambiguous writes never issue a second write',async()=>{
 const f=fixture()
 for(const text of ['','支付','a\nb','x'.repeat(181)])assert.equal((await fieldPlan({...args,text},f.execute)).ok,false)
 assert.deepEqual(f.counts(),[0,0,0])
 const c=new AbortController()
 const run=async q=>{const r=await f.execute(q);if(q.action==='set_value')c.abort();return r}
 assert.equal((await fieldPlan(args,run,c.signal)).error.code,'CANCELLED')
 assert.deepEqual(f.counts(),[1,1,0])
})
test('identical failed action is suppressed within a turn, then expires',async()=>{
 let n=0,now=0
 const gate=failureGate(async()=>{n++;return {ok:false,error:{code:'POLICY_DENIED'}}},()=>now)
 await gate(args)
 assert.equal((await gate({...args,reason:'another reason'})).error.code,'REPEAT_BLOCKED')
 assert.equal(n,1)
 now=31000;await gate(args);assert.equal(n,2)
 gate.reset();await gate(args);assert.equal(n,3)
})
test('model catalog follows the current grant, leaves the original SDK definition unchanged',()=>{
 const actions=['screen_frame','pointer','search','screenshot','fill_field','raw','snapshot']
 const base={tools:[{name:'desktop',parameters:{action:{enum:actions},frameId:{}}}]}
 const list=(active,strict)=>visualCatalog(base,active,strict).tools[0].parameters.action.enum
 assert.deepEqual(list(true,true),['screen_frame','pointer','snapshot'])
 assert.deepEqual(list(false,false),['search','screenshot','fill_field','raw','snapshot'])
 assert.equal(base.tools[0].parameters.action.enum.length,7)
})
test('identical image attachment may be reused, never its pointer ticket',async()=>{
 let saves=0,replies=0
 const store={saveImage:async()=>{saves++;return {width:20,height:30}}}
 const read=visualActions({get:()=>store},async()=>({ok:true,jpeg:'/9j/AA==',width:20,height:30,at:Date.now(),frameId:String(++replies)}))
 const q={action:'screen_frame'}
 await read(q);const b=await read(q)
 assert.equal(saves,1);assert.equal(b.output.frameId,'2')
 assert.equal((await read({action:'pointer',gesture:'click',x:0,y:0,frameId:'1'})).ok,false)
 read.reset();await read(q);assert.equal(saves,2)
})
test('late RTP input cannot replace or resurrect a newer frame',()=>{
 const m=new LatestMedia({})
 const task={sid:'s',runId:'r',screen:{active:()=>true,allows:()=>true,grant:'g'}}
 const p={sid:'s',runId:'r',grant:'g',jpeg:'/9j/new',at:Date.now()}
 const old={...p,at:p.at-50,jpeg:'/9j/old'}
 m.put(task,p);m.put(task,old);assert.equal(m.take(task,{}).jpeg,p.jpeg)
 m.put(task,old);assert.equal(m.take(task,{}).jpeg,undefined)
})
