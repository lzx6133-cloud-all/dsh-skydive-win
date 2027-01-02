// A frame reaches the SDK only on a tool request. The continuous preview
// never crosses IPC. The panel is the sole authority for the selected HWND.
import {randomUUID} from 'node:crypto'
// Narrow the model's tool catalog, never the runtime authorization checks.
// The actual DSH bridge carries a flat parameter DSL (not JSON Schema).
export function visualCatalog(options,active,strict=false){
 if(!Array.isArray(options?.tools))return options
 // The float session only needs desktop + ask_user_question. Shell/file/agent
 // tools fail inside the SDK worker (subprocess-local / ripgrep provider
 // errors) and derail multi-step tasks, so they are not advertised to the model.
 const allowed=options.tools.filter(tool=>tool?.name==='desktop'||tool?.name==='ask_user_question')
 return {...options,tools:allowed.map(tool=>{
  if(tool?.name!=='desktop'||!Array.isArray(tool.parameters?.action?.enum))return tool
  const parameters={...tool.parameters}
  const hidden=new Set(active?['screenshot']:['pointer','screen_frame'])
  if(strict)for(const op of ['raw','search','fill_field'])hidden.add(op)
  if(strict)delete parameters.launchFirst
  const values=parameters.action.enum.filter(x=>!hidden.has(x))
  parameters.action={...parameters.action,enum:values,description:values.join(' | ')}
  if(!active){
   for(const field of ['frameId','detail','gesture','x','y','endX','endY','ticks'])delete parameters[field]
   if(parameters.waitMs)parameters.waitMs={...parameters.waitMs,description:'find 等待控件出现，1 到 2000 毫秒，指定 windowId。'}
  }else if(parameters.text)parameters.text={...parameters.text,description:'需要输入或搜索的文字'}
  let description=tool.description||''
  if(!active)description=description.replace(/仅在浮窗明确授权共屏后.*?停止并重新观察。/,'当前无共屏。优先使用窗口元素，不能绕过用户拒绝。')
  if(strict)description=description.replace(/优先用 search .*?恢复期间不能用这两项。/,'')
  return {...tool,description,parameters}
 })}
}

export const pointerKinds=['move','click','double_click','right_click','scroll','drag','mark']
// Use the selected provider's own model metadata, never a name heuristic.
export async function mediaInfo(llm,choice,ms=1800){
 const signal=AbortSignal.timeout(ms)
 try{
  const work=async()=>{
   const p=choice.provider,id=choice.model
   let info=await llm?.resolveModelInfo?.(p,id,signal)
   if(!Array.isArray(info?.input??info?.inputModalities))info=(await llm?.listModels?.(p))?.find?.(v=>v.id===id)??info
   const modes=info?.input??info?.inputModalities
   const known=Array.isArray(modes)&&modes.length>0&&modes.every(x=>typeof x==='string')
   return {vision:known?(modes.includes('image')?'image':'unsupported'):'unknown',video:known&&modes.includes('video'),audio:known&&modes.includes('audio')}
  }
  return await Promise.race([work(),new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}))])
 }catch{return {vision:'unknown',video:false,audio:false}}
}
const fail=(code,message)=>({ok:false,error:{code,message}})
const inactive=()=>fail('SCREEN_INACTIVE','共屏未授权或已暂停。请用户从浮窗选择窗口并授权，不要用其他工具绕过。')
export function validPoint(q,w,h){
 const inside=(x,y)=>Number.isInteger(x)&&Number.isInteger(y)&&x>=0&&y>=0&&x<w&&y<h
 return pointerKinds.includes(q.gesture)&&inside(q.x,q.y)
  &&(q.gesture!=='drag'||inside(q.endX,q.endY))
  &&(q.gesture!=='scroll'||(Number.isInteger(q.ticks)&&q.ticks!==0&&Math.abs(q.ticks)<=8))
}

// One in-flight request per active task, scoped to its worker, run and grant.
export class ScreenRelay{
 constructor(task){this.task=task;this.grant='';this.pending=null}
 recipient(choice=this.task.choice){
  return choice?.model&&choice?.provider?JSON.stringify([choice.provider,choice.model,choice.accountId??null]):null
 }
 allows(choice){return !this.grant||!!this.bound&&this.bound===this.recipient(choice)}
 revoke(){
  if(!this.grant)return
  this.set('')
  this.task.post({kind:'screen-revoked',sid:this.task.sid})
 }
 cancel(){
  if(this.pending){clearTimeout(this.pending.timer);this.pending=null}
 }
 set(grant,choice=this.task.choice){
  if(this.grant===grant)return
  this.finish(inactive())
  this.grant=grant
  this.bound=grant?this.recipient(choice):null
  this.lastFrame=null
  this.media=null
 }
 finish(reply){
  // Consume the callback before sending the reply, including reentrant cancellation.
  const p=this.pending
  this.cancel()
  if(p&&p.worker===this.task.child){
   try{p.worker.send({op:'screen-reply',id:p.id,reply},()=>{})}catch{}
  }
 }
 active(){const t=this.task;return this.grant&&this.allows(t.choice)&&t.busy&&!t.paused&&!t.cancelled&&!t.questions.length&&t.runId}
 request(m,worker){
  const t=this.task
  if(worker!==t.child)return
  if(m.op==='screen-cancel'){
   if(this.pending?.id===m.id){t.post({kind:'screen-cancel',id:m.id});this.cancel()}
   return
  }
  if(!this.active()||this.pending||!['screen_frame','pointer'].includes(m.args?.action)){
   try{worker.send({op:'screen-reply',id:m.id,reply:inactive()},()=>{})}catch{}
   return
  }
  const timer=setTimeout(()=>{
   t.post({kind:'screen-cancel',id:m.id})
   this.finish(fail('SCREEN_TIMEOUT','共屏回执超时。请先查看画面，不要重发动作。'))
  },4000)
  timer.unref?.()
  this.pending={id:m.id,worker,sid:t.sid,runId:t.runId,timer,action:m.args.action,start:performance.now()}
  t.post({kind:'screen-request',id:m.id,sid:t.sid,runId:t.runId,grant:this.grant,deadline:Date.now()+3000,args:m.args})
 }
 accept(m){
  const p=this.pending
  if(!p||p.id!==m.id||p.sid!==m.sid||p.runId!==m.runId||m.grant!==this.grant)return
  const valid=this.active()&&p.sid===this.task.sid&&p.runId===this.task.runId
  if(valid){
   const r=m.reply, out=r?.output
   const metrics={ms:Math.round(performance.now()-p.start),ok:!!r?.ok}
   if(r?.ok&&typeof r.jpeg==='string'){
    this.historyRecipient=this.bound
    this.lastFrame={id:r.frameId,at:r.at}
    metrics.bytes=Buffer.byteLength(r.jpeg,'base64')
    metrics.wgc=r.backend==='WGC'
    for(const k of ['quality','captureMs','encodeMs','width','height'])if(Number.isFinite(r[k]))metrics[k]=r[k]
   }else if(p.action==='pointer'&&this.lastFrame){
    metrics.frameAgeMs=Math.max(0,Date.now()-this.lastFrame.at)
    this.lastFrame=null
   }
   if(Number.isFinite(out?.verifyMs))metrics.verifyMs=out.verifyMs
   if(['target_changed','cursor_reached','unchanged','unknown','screen_changed','marked'].includes(out?.effect))metrics.effect=out.effect
   if(['STALE_FRAME','OCCLUDED','WINDOW_CHANGED','SCREEN_INACTIVE','NO_FRAME','USER_INPUT'].includes(r?.error?.code))metrics.rejected=r.error.code
   this.task.log?.('visual '+p.action+' '+JSON.stringify(metrics))
  }
  this.finish(valid?m.reply:inactive())
 }
}

function request(args,signal){
 if(!process.send||!process.connected||signal?.aborted)return Promise.resolve(inactive())
 return new Promise(resolve=>{
  const id=randomUUID()
  const receive=m=>{if(m?.op==='screen-reply'&&m.id===id)done(m.reply)}
  const abort=()=>{
   try{process.send({op:'screen-cancel',id},()=>{})}catch{}
   done(fail('CANCELLED','已停止等待共屏回执，先核对画面再继续。'))
  }
  const timer=setTimeout(abort,4800)
  let settled=false
  function done(response){
   if(settled)return
   settled=true
   clearTimeout(timer);process.off('message',receive);process.off('disconnect',abort)
   signal?.removeEventListener('abort',abort);resolve(response)
  }
  process.on('message',receive);process.once('disconnect',abort)
  signal?.addEventListener('abort',abort,{once:true})
  try{process.send({op:'screen-request',id,args},error=>{if(error)done(inactive())})}catch{done(inactive())}
 })
}

export function visualActions(ctx,send=request){
 let frame,epoch=0,saved
 const perform=async (q,signal)=>{
  const serial=++epoch
  const prev=frame
  frame=null
  if(signal?.aborted)return inactive()
  const {action,gesture,frameId,x,y,endX,endY,ticks}=q
  if(action==='pointer'){
   if(!prev||prev.frameId!==frameId||Date.now()-prev.at>15000)return fail('STALE_FRAME','画面已失效，请重新 screen_frame。')
   if(!validPoint(q,prev.width,prev.height))return fail('BAD_POINT','请使用图像内的整数像素坐标，滚动量限 ±1 至 ±8 格。')
   return send({action,gesture,frameId,x,y,endX,endY,ticks},signal)
  }
  if(action!=='screen_frame')return inactive()
  const zoom=[x,y,endX,endY].some(v=>v!=null)
  const waitMs=q.waitMs??0
  if(!Number.isInteger(waitMs)||waitMs<0||waitMs>2000||q.detail!=null&&!['auto','high','low'].includes(q.detail))return fail('BAD_POINT','等待范围为 0 到 2000 毫秒。')
  if(zoom||waitMs){
   if(!prev||prev.frameId!==frameId||Date.now()-prev.at>15000)return fail('STALE_FRAME','局部图和等待需要上一张图的 frameId。')
   if(zoom&&(!validPoint({gesture:'drag',x,y,endX,endY},prev.width,prev.height)||x>=endX||y>=endY))return fail('BAD_POINT','局部图需要图内左上与右下坐标。')
  }
  const store=ctx.get?.('attachments')
  if(!store?.saveImage)return fail('NO_IMAGE_STORE','当前 SDK 不支持图像附件，保留本机预览。')
  const r=await send({action,...(zoom||waitMs?{frameId,waitMs}:{}),...(zoom?{x,y,endX,endY}:{}),...(q.detail?{detail:q.detail}:{})},signal)
  if(serial!==epoch)return inactive()
  if(!r?.ok||signal?.aborted)return signal?.aborted?inactive():r
  if(waitMs&&r.output?.effect==='unchanged')return {ok:true,output:{effect:'unchanged'}}
  const {jpeg,width,height,at}=r
  if(typeof jpeg!=='string'||!jpeg.startsWith('/9j/')||jpeg.length>4000000||typeof r.frameId!=='string'||!r.frameId||!Number.isFinite(at)||at>Date.now()+100||Date.now()-at>3000||
     !Number.isInteger(width)||!Number.isInteger(height)||width<1||height<1||width>1152||height>864)return fail('STALE_FRAME','窗口画面不可用，请重取。')
  // Only re-use identical pixels for consecutive authorized observations.
  // Every observation still needs a fresh panel reply and a new pointer ticket.
  const attachment=saved?.jpeg===jpeg&&saved.store===store?saved.attachment:
   await store.saveImage({data:Buffer.from(jpeg,'base64'),mediaType:'image/jpeg'})
  if(signal?.aborted||serial!==epoch||Date.now()-at>3000)return inactive()
  if(attachment.width!==width||attachment.height!==height)return fail('FRAME_RESIZED','宿主改变了图像尺寸，禁止按原图操作。')
  saved={store,jpeg,attachment}
  frame={frameId:r.frameId,width,height,at}
  if(Number.isSafeInteger(r.visualRevision)&&r.visualRevision>=0)frame.visualRevision=r.visualRevision
  return {ok:true,output:{...frame,attachment}}
 }
 perform.reset=()=>{saved=null;frame=null;epoch++}
 return perform
}
