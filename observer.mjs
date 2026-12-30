// SDK-side observer. Never serialize CUA arguments or input events.
import {installInstant} from './instant.mjs'
import {createHostBridge} from './provider-bridge.mjs'
import {randomUUID} from 'node:crypto'
const labels={click:'点击',drag:'拖动',mouseMove:'移动指针',scroll:'滚动',pressKey:'按键',typeText:'输入文本',paste:'粘贴',setValue:'填写内容',activate:'激活窗口',show:'显示窗口',launchApp:'启动应用',screenshot:'截取窗口',getScreenshot:'截取窗口',getAXState:'读取界面',getState:'查看桌面',windows:'查看窗口',apps:'查看应用'}
// agent-desktop 的动作表：面板每一步都要有中文名和应用名，否则只剩一行“操控电脑”。
const desktopLabels={search:'应用内搜索',fill_field:'填写并核对',screen_frame:'查看共屏',pointer:'操作指针',status:'查看状态',list_apps:'查看应用',list_windows:'查看窗口',snapshot:'查看界面',find:'查找控件',click:'点击控件',double_click:'双击控件',type:'输入文本',set_value:'填写内容',key:'按键',scroll:'滚动',launch:'启动应用',focus:'激活窗口',screenshot:'截取窗口',raw:'操作电脑'}
const desktopRead=new Set(['screen_frame','status','list_apps','list_windows','snapshot','find','screenshot'])
// cordis 的服务必须先声明 inject，直接读 ctx.sessionController 会抛 "cannot get property without inject"；
// 但 SDK 精简 profile 未必提供该服务，inject 不满足会让整个插件不 apply（连 cua 事件都停）。
// 所以这里不声明 inject，全部用 ctx.get() 试探，取不到再走 SDK server 认的解析钩子。
export const inject=[]
export function observe(ctx,write){
 const guarded=process.send&&process.env.SKYDIVE_RECHECK==='1'
 const fence=guarded?resumeFence():null
 if(fence)ctx.on('session/event',(session,e)=>fence.event(session.id,e))
 ctx.on('cua/operation-submit',({sessionId,method,target,useSystemInput})=>{
  // DSH catches listener exceptions. End only the dedicated SDK worker
  // synchronously, before client.request can dispatch the stale input.
  if(fence&&!fence.admit({sessionId,method,target,useSystemInput}))process.exit(78)
  const app=String(target?.appName||'').replace(/[\u0000-\u001f]/g,'').slice(0,36)
  const label=Object.hasOwn(labels,method)?labels[method]:'操作电脑'
  write({sessionId,app,label,icon:method==='click'?'click':'screen'})
 })
 ctx.on('cua/operation-prepare',({sessionId,input})=>{
  if(input?.type==='pointer'&&Number.isFinite(input.x)&&Number.isFinite(input.y)){
   write({sessionId,x:Math.round(input.x),y:Math.round(input.y)})
  }
 })
  // 按 id 找回 SDK 创建的那个 Agent：三条路依次探，任何一条通就够了。trace 只用于诊断。
  // SDK server 会把 session/event 再抛到 ctx 上，这里顺手记下它真正在用的会话 id。
  const agents=new Map()
  ctx.on('agent/created',({agent})=>{if(agent?.id)agents.set(agent.id,agent)})
  ctx.on('agent/disposed',({agent})=>{if(agent&&agents.get(agent.id)===agent)agents.delete(agent.id)})
 const liveIds=[]
  try{ctx.on('session/event',(session,event)=>{const id=String(session?.id||'');if(id&&!liveIds.includes(id))liveIds.unshift(id);if(liveIds.length>4)liveIds.pop();void event})}catch{}
  // cua 退场后 operation-submit 不再触发，步骤名改从会话的 tool/call 里取。
  try{ctx.on('session/event',(session,event)=>{
   if(event?.type!=='tool/call'||String(event.data?.name||'')!=='desktop')return
   let args=event.data?.arguments
   if(typeof args==='string')try{args=JSON.parse(args)}catch{args=null}
   const action=String(args?.action||'').toLowerCase()
   if(!action)return
   const app=String(args?.app||'').replace(/[\u0000-\u001f]/g,'').slice(0,36)
   write({sessionId:String(session?.id||''),app,label:desktopLabels[action]||'操控电脑',icon:desktopRead.has(action)?'screen':'click'})
  })}catch{}
  const findAgent=async(sid,trace)=>{
   if(agents.has(sid))return agents.get(sid)
   for(const candidate of [sid]){
    try{trace.bail=typeof ctx.bail;if(typeof ctx.bail==='function'){const agent=await ctx.bail('schedule/resolve-agent',candidate);trace.bailr=agent?'ok':'nil';if(agent){trace.via='bail:'+candidate;return agent}}}catch(error){trace.bail='throw:'+String(error?.message||error).slice(0,60)}
   }
   try{const sc=ctx.get('sessionController');trace.sc=sc?'yes':'no';if(sc&&typeof sc.resolveAgent==='function'){const found=await sc.resolveAgent(sid);trace.rs=found?('error'in found?('err:'+String(found.error?.code||'')):'ok'):'nil';if(found&&!('error'in found)&&found.agent)return found.agent}}catch(error){trace.sc='throw:'+String(error?.message||error).slice(0,60)}
   try{const agent=ctx.get('agents')?.get?.(sid);trace.ag=agent?'ok':'nil';if(agent)return agent}catch(error){trace.ag='throw:'+String(error?.message||error).slice(0,60)}
   if(liveIds.length)trace.live=liveIds.slice(0,2)
   return null
  }
  // 实时指令通道：只有会话真的在跑时才 steer，否则让宿主回退成普通 prompt。
  const control=async(msg,ack)=>{
   if(!msg||typeof msg!=='object'||!msg.sid||!msg.op)return
   try{
   const trace={}
   const agent=await findAgent(msg.sid,trace)
   if(!agent)return ack({op:msg.op,ok:false,reason:'no-session',id:msg.id,trace})
   if(msg.op==='cancel'){
    agent.cancel({kind:'user'})
    return ack({op:'cancel',ok:true,id:msg.id})
   }
   if(agent.status!=='running')return ack({op:'steer',ok:false,reason:'idle',id:msg.id})
   const text=String(msg.text||'').replace(/[\u0000-\u001f]/g,' ').trim().slice(0,1200)
   if(!text)return ack({op:'steer',ok:false,reason:'empty',id:msg.id})
   agent.steer({id:randomUUID(),role:'user',content:[{type:'text',text}],source:{kind:'user'}})
   ack({op:'steer',ok:true,id:msg.id,text})
  }catch(error){
   ack({op:msg.op,ok:false,reason:String(error?.message||error).slice(0,160),id:msg.id})
  }
 }
  // 模型调用借用主进程的 llm 服务。它在 SDK 内只占一个内部路由；
  // 用户真正选中的 provider/model 由父进程在转发时还原，子进程从不接触凭据。
  const bridge=process.send?createHostBridge({send:payload=>{
   if(!process.connected)throw new Error('主窗口连接已断开')
   process.send(payload,error=>{if(error)bridge?.disconnect()})
  }}):null
  let bridgeRegistered=false
  const attachLLM=scope=>{
   if(bridgeRegistered||!bridge)return
   try{
    const service=scope?.get?.('llm')??scope?.llm??ctx.get?.('llm')
    if(typeof service?.registerAdapter!=='function')return
    service.registerAdapter([bridge.provider],bridge.adapter)
    bridgeRegistered=true
   }catch(error){write({code:'SKYDIVE_BRIDGE_REGISTER_FAILED',message:String(error?.message||error).slice(0,160)})}
  }
  attachLLM(ctx)
  if(!bridgeRegistered&&typeof ctx.inject==='function'){
   try{ctx.inject(['llm'],scope=>attachLLM(scope))}catch{}
  }
  const onMessage=message=>{
   if(bridge?.handleMessage(message))return
   control(message,payload=>{try{process.send(payload)}catch{}}).catch(error=>{
   try{process.send({op:message?.op,ok:false,reason:'control-failed: '+String(error?.message||error).slice(0,120),id:message?.id})}catch{}
   })
  }
  process.on('message',onMessage)
  const onDisconnect=()=>bridge?.disconnect()
  process.on('disconnect',onDisconnect)
  ctx.effect?.(()=>()=>{
   process.off('message',onMessage)
   process.off('disconnect',onDisconnect)
   bridge?.dispose()
  })
}
export function apply(ctx){
 // The dedicated SDK worker is already running as Node. Stop the startup
 // flag propagating through other SDK subprocesses (including shell tools).
 // Never mutate the desktop host or a standalone import of this module.
 if(process.send&&['0','1'].includes(process.env.SKYDIVE_RECHECK)){
  delete process.env.ELECTRON_RUN_AS_NODE
 }
 const emit=payload=>process.stderr.write('SKYDIVE_EVENT '+JSON.stringify(payload)+'\n')
 if(process.env.SKYDIVE_RECHECK!=='1')installInstant(ctx)
 observe(ctx,emit)
 // Only desktop-tool can attest that its actual dispatch guard is installed.
 if(process.env.SKYDIVE_RECHECK!=='1')emit({ready:true,guard:false})
}
// A resumed SDK process starts with no trusted observations. Only an independently
// completed CUA read can admit input. Never keep screenshots, key values or text.
export function resumeFence(now=()=>performance.now()){
 const sessions=new Map()
 const passive=new Set(['getCapabilities','listApps','findApps','getApp','listWindows','listActions','getActionSchema'])
 function state(id){
  if(!sessions.has(id))sessions.set(id,{calls:new Map(),observed:new Map()})
  return sessions.get(id)
 }
 function event(id,e){
  if(!id||!e?.data)return
  const s=state(id),d=e.data
  if(e.type==='tool/call'&&d.callId&&String(d.name).startsWith('cua'))s.calls.set(d.callId,new Map())
  if(e.type==='tool/result'){
   const call=d.message?.toolCallId??d.message?.source?.callId
   const reads=s.calls.get(call)
   s.calls.delete(call)
   if(!reads||!d.message||d.message.isError||d.message.error)return
   for(const [key,time] of reads)s.observed.set(key,time)
  }
 }
 function admit({sessionId,method,target,useSystemInput}){
  // The provider omits the route for a mouse-up that must release a held button.
  if(method==='toggleMouse'&&useSystemInput===undefined)return true
  const s=state(sessionId)
  const key=target?.windowId?JSON.stringify([target.appId,target.windowId]):null
  if(method==='getState'||method==='screenshot'){
   if(key){
    s.observed.delete(key)
    if(s.calls.size===1)s.calls.values().next().value.set(key,now())
   }
   return true
  }
  if(method==='activate'||method==='show'||method==='launchApp'){
   s.observed.clear();for(const pending of s.calls.values())pending.clear()
   return true
  }
  if(passive.has(method))return true
  const time=key?s.observed.get(key):undefined
  return time!==undefined&&now()-time<30000
 }
 return {event,admit}
}
