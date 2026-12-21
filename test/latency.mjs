import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {dirname,join} from 'node:path'
import {DesktopTask} from '../desktop.mjs'

/*
 * 三段延迟基准：
 *  ① 已决定执行 → 子进程真的收到 session/prompt（真实计时，假子进程，沿用 test/protocol.mjs 的 mock）
 *  ② 子进程回状态 → 宿主侧（侧边栏）看见（推送=实测；轮询=按周期相位的闭式模型，不睡真时间）
 *  ③ 空闲一分钟的唤醒/RPC 次数（由源码常量推算，常量直接从 client.js / index.js 读，避免测试和实现各写一份）
 */

const here=dirname(fileURLToPath(import.meta.url))
const clientSrc=readFileSync(join(here,'..','client.js'),'utf8')
const indexSrc=readFileSync(join(here,'..','index.js'),'utf8')

/** 从源码里读出常量；还没引入常量时退回旧值（=改前基线）。 */
function constant(source,name,fallback){
 const hit=source.match(new RegExp('[^A-Za-z0-9_]'+name+'\\s*=\\s*(\\d+)'))
 return hit?Number(hit[1]):fallback
}
const IDLE_MS=constant(clientSrc,'IDLE_MS',2500)
const BUSY_MS=constant(clientSrc,'BUSY_MS',2500)
const WAIT_MS=constant(indexSrc,'WAIT_MS',4500)
const LEGACY_IDLE=2500
const LEGACY_WAIT=4500

const pct=(xs,p)=>{
 const s=[...xs].sort((a,b)=>a-b)
 return s[Math.min(s.length-1,Math.max(0,Math.round((s.length-1)*p)))]
}
const mean=xs=>xs.reduce((a,b)=>a+b,0)/xs.length
const now=()=>performance.now()
const us=ms=>(Math.round(ms*1000)/1000).toFixed(3)+'ms'
const call=ms=>Math.round(60000/ms)

/** 假子进程：只记录写出去的 JSON-RPC 行，其余方法给空实现。 */
function child(){
 const sent=[]
 return {sent,stdin:{writable:true,write(chunk){sent.push(JSON.parse(String(chunk).trim()))},end(){}},exitCode:null,kill(){}}
}

test('① 发送 → 子进程收到 session/prompt',async t=>{
 const runs=[],serialize=[]
 for(let i=0;i<30;i++){
  const posted=[],fake=child()
  const task=new DesktopTask(m=>posted.push(m),{provider:'demo',model:'demo-model'},()=>{})
  task.child=fake
  task.ready=true
  try{
   const start=now()
   task.send('打开微信并找到文件传输助手')
   runs.push(now()-start)
  }finally{task.stop(true)}
  const prompt=fake.sent.find(x=>x.method==='session/prompt')
  assert.ok(prompt,'决定执行之后必须立刻发出 session/prompt')
  assert.ok(prompt.params?.sessionId,'prompt 必须带 sessionId')
  assert.equal(fake.sent.filter(x=>x.method==='initialize').length,0,'已有子进程时不能重发 initialize')
  const state=posted.find(m=>m.kind==='state')
  assert.ok(state,'send 必须先把状态推给面板')
  const t0=now()
  for(let k=0;k<200;k++)JSON.stringify(state)
  serialize.push((now()-t0)/200)
 }
 const p95=pct(runs,0.95)
 t.diagnostic('① 发送→prompt 均值 '+us(mean(runs))+' / p95 '+us(p95)+'（样本 '+runs.length+'）')
 t.diagnostic('① 同一路径上一次状态序列化 '+us(mean(serialize)))
 assert.ok(p95<10,'决定执行到真正执行的空转必须是个位数毫秒，实测 p95 '+us(p95))
})

test('② 子进程回状态 → 宿主侧看见（推送实测 + 轮询模型）',async t=>{
 // 推送通道：wait 挂起，post 立刻唤醒；与 index.js 的 wait/waiter 语义一致。
 let waiter=null,last=null
 const post=m=>{last=m;waiter?.()}
 const wait=()=>new Promise(resolve=>{
  let settled=false
  const timer=setTimeout(()=>done(),WAIT_MS)
  function done(){
   if(settled)return
   settled=true
   clearTimeout(timer)
   if(waiter===done)waiter=null
   resolve({active:true,panel:'visible',phase:last?.phase||'idle'})
  }
  waiter=done
 })
 const samples=[]
 for(let i=0;i<200;i++){
  const pending=wait()
  const start=now()
  post({kind:'state',phase:i%2?'running':'idle'})
  const info=await pending
  assert.equal(info.phase,i%2?'running':'idle','唤醒必须带回最新相位，不能只叫醒不给数据')
  samples.push(now()-start)
 }
 const pushed=pct(samples,0.95)
 // 轮询模型：事件落在周期里的相位均匀分布，延迟 = 周期 - 相位。
 const pollDelay=interval=>Array.from({length:200},(_,i)=>interval-(i*Math.floor(interval/200))%interval)
 const legacyMean=mean(pollDelay(LEGACY_IDLE)),legacyP95=pct(pollDelay(LEGACY_IDLE),0.95)
 const nowMean=mean(pollDelay(IDLE_MS)),nowP95=pct(pollDelay(IDLE_MS),0.95)
 t.diagnostic('② 旧：固定轮询 '+LEGACY_IDLE+'ms → 均值 '+us(legacyMean)+' / p95 '+us(legacyP95)+'（模型）')
 t.diagnostic('② 新：主进程推送 → 均值 '+us(mean(samples))+' / p95 '+us(pushed)+'（实测）；推送失效时退回轮询 '+IDLE_MS+'ms 均值 '+us(nowMean))
 t.diagnostic('② 执行中退回轮询 '+BUSY_MS+'ms → 均值 '+us(mean(pollDelay(BUSY_MS)))+'（仅兜底）')
 assert.ok(pushed<20,'推送路径 p95 必须远小于一帧，实测 '+us(pushed))
 assert.ok(legacyMean>legacyP95/2,'模型自检：轮询均值应约为周期一半')
})

test('③ 空闲一分钟的唤醒次数',async t=>{
 const legacyCalls=call(LEGACY_IDLE)+call(LEGACY_WAIT)
 const nowCalls=call(IDLE_MS)+call(WAIT_MS)
 const legacyBusyCalls=call(LEGACY_IDLE)+call(LEGACY_WAIT)
 const nowBusyCalls=call(BUSY_MS)+call(WAIT_MS)
 t.diagnostic('③ 空闲：旧 '+legacyCalls+' 次/分（status '+call(LEGACY_IDLE)+' + wait '+call(LEGACY_WAIT)+'）→ 新 '+nowCalls+' 次/分')
 t.diagnostic('③ 执行中：旧 '+legacyBusyCalls+' 次/分 → 新 '+nowBusyCalls+' 次/分（相位变化才唤醒，轮询只是兜底）')
 assert.ok(nowCalls<=legacyCalls,'空闲唤醒次数不能比改前更多')
 assert.ok(nowBusyCalls<=legacyBusyCalls,'执行中的唤醒次数不能比改前更多')
 assert.ok(IDLE_MS>=LEGACY_IDLE,'空闲轮询不能比 2500ms 更密')
 assert.ok(WAIT_MS>=LEGACY_WAIT,'长轮询不能比 4500ms 更短，否则纯增空转')
})

test('④ 唤醒契约：只认相位变化，且两次 wait 的空隙里变过就立刻回',async t=>{
 // 与 index.js 的 wake()/wait 分支一一对应的最小通道：seenPhase 记「宿主侧已知的相位」。
 let waiter=null,seenPhase='idle',phase='idle',wakes=0
 const snap=()=>{seenPhase=phase;return {active:true,panel:'visible',phase}}
 const wake=()=>{if(!waiter||phase===seenPhase)return;wakes++;waiter(snap())}
 const wait=()=>{
  if(phase!==seenPhase)return Promise.resolve(snap())
  return new Promise(resolve=>{
   let settled=false
   const timer=setTimeout(()=>done(),WAIT_MS)
   function done(){if(settled)return;settled=true;clearTimeout(timer);if(waiter===done)waiter=null;resolve(snap())}
   waiter=done
  })
 }
 // 同相位刷 200 条状态：一次都不叫醒（否则 wait 就是忙轮询）。
 const steady=await Promise.resolve().then(()=>{for(let i=0;i<200;i++)wake();return wakes})
 assert.equal(steady,0,'同一相位下的重复状态不能逐条唤醒')
 // 空隙：wait 已经回来、还没挂上下一条时相位变了 → 下一条立刻回，不等 WAIT_MS。
 const first=wait()
 phase='running';wake()
 const a=await first
 assert.equal(a.phase,'running')
 phase='paused'
 const started=now()
 const b=await wait()
 const gap=now()-started
 assert.equal(b.phase,'paused','空隙里变过的相位必须在下一条 wait 立刻带回')
 t.diagnostic('④ 空隙内相位变化 → 下一条 wait 立即返回 '+us(gap)+'（旧行为：等满 '+WAIT_MS+'ms 超时）')
 assert.ok(gap<20,'空隙补发必须接近 0，实测 '+us(gap))
})
