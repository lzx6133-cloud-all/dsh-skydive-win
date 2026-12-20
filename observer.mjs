// SDK-side observer. Never serialize CUA arguments or input events.
import {randomUUID} from 'node:crypto'
const labels={click:'点击',drag:'拖动',mouseMove:'移动指针',scroll:'滚动',pressKey:'按键',typeText:'输入文本',paste:'粘贴',setValue:'填写内容',activate:'激活窗口',show:'显示窗口',launchApp:'启动应用',screenshot:'截取窗口',getScreenshot:'截取窗口',getAXState:'读取界面',getState:'查看桌面',windows:'查看窗口',apps:'查看应用'}
// cordis 的服务必须先声明 inject，直接读 ctx.sessionController 会抛 "cannot get property without inject"；
// 但 SDK 精简 profile 未必提供该服务，inject 不满足会让整个插件不 apply（连 cua 事件都停）。
// 所以这里不声明 inject，全部用 ctx.get() 试探，取不到再走 SDK server 认的解析钩子。
export const inject=[]
export function observe(ctx,write){
 ctx.on('cua/operation-submit',({sessionId,method,target})=>{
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
  const liveIds=[]
  try{ctx.on('session/event',(session,event)=>{const id=String(session?.id||'');if(id&&!liveIds.includes(id))liveIds.unshift(id);if(liveIds.length>4)liveIds.pop();void event})}catch{}
  const findAgent=async(sid,trace)=>{
   for(const candidate of [sid,...liveIds.slice(0,2)]){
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
  process.on('message',message=>{control(message,payload=>{try{process.send(payload)}catch{}}).catch(error=>{
   try{process.send({op:message?.op,ok:false,reason:'control-failed: '+String(error?.message||error).slice(0,120),id:message?.id})}catch{}
  })})
 process.on('disconnect',()=>{})
}
export function apply(ctx){
 const emit=payload=>process.stderr.write('SKYDIVE_EVENT '+JSON.stringify(payload)+'\n')
 observe(ctx,emit)
 emit({ready:true})
}
