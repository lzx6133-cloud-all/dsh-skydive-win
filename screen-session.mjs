// A frame reaches the SDK only on a tool request. The continuous preview
// never crosses IPC. The panel is the sole authority for the selected HWND.
import {randomUUID} from 'node:crypto'
export const pointerKinds=['move','click','double_click','right_click','scroll','drag']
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
 cancel(){
  if(this.pending){clearTimeout(this.pending.timer);this.pending=null}
 }
 set(grant){
  if(this.grant===grant)return
  this.finish(inactive())
  this.grant=grant
 }
 finish(reply){
  const p=this.pending
  this.cancel()
  if(p&&p.worker===this.task.child){
   try{p.worker.send({op:'screen-reply',id:p.id,reply},()=>{})}catch{}
  }
 }
 active(){const t=this.task;return this.grant&&t.busy&&!t.paused&&!t.cancelled&&!t.questions.length&&t.runId}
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
  this.pending={id:m.id,worker,sid:t.sid,runId:t.runId,timer}
  t.post({kind:'screen-request',id:m.id,sid:t.sid,runId:t.runId,grant:this.grant,deadline:Date.now()+3000,args:m.args})
 }
 accept(m){
  const p=this.pending
  if(!p||p.id!==m.id||p.sid!==m.sid||p.runId!==m.runId||m.grant!==this.grant)return
  this.finish(this.active()&&p.sid===this.task.sid&&p.runId===this.task.runId?m.reply:inactive())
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
  function done(response){
   clearTimeout(timer);process.off('message',receive);process.off('disconnect',abort)
   signal?.removeEventListener('abort',abort);resolve(response)
  }
  process.on('message',receive);process.once('disconnect',abort)
  signal?.addEventListener('abort',abort,{once:true})
  try{process.send({op:'screen-request',id,args},error=>{if(error)done(inactive())})}catch{done(inactive())}
 })
}

export function visualActions(ctx,send=request){
 let frame
 const perform=async (q,signal)=>{
  const prev=frame
  frame=null
  if(signal?.aborted)return inactive()
  const {action,gesture,frameId,x,y,endX,endY,ticks}=q
  if(action==='pointer'){
   if(!prev||prev.frameId!==frameId||Date.now()-prev.at>15000)return fail('STALE_FRAME','画面已失效，请重新 screen_frame。')
   if(!validPoint(q,prev.width,prev.height))return fail('BAD_POINT','请使用图像内的整数像素坐标，滚动量限 ±1 至 ±8 格。')
   return send({action,gesture,frameId,x,y,endX,endY,ticks},signal)
  }
  const store=ctx.get?.('attachments')
  if(!store?.saveImage)return fail('NO_IMAGE_STORE','当前 SDK 不支持图像附件，保留本机预览。')
  const r=await send({action},signal)
  if(!r?.ok||signal?.aborted)return signal?.aborted?inactive():r
  const {jpeg,width,height,at}=r
  if(typeof jpeg!=='string'||!jpeg.startsWith('/9j/')||jpeg.length>4000000||!r.frameId||!Number.isFinite(at)||Date.now()-at>3000||
     !Number.isInteger(width)||!Number.isInteger(height)||width<1||height<1||width>1152||height>864)return fail('STALE_FRAME','窗口画面不可用，请重取。')
  const attachment=await store.saveImage({data:Buffer.from(jpeg,'base64'),mediaType:'image/jpeg'})
  if(signal?.aborted)return inactive()
  if(attachment.width!==width||attachment.height!==height)return fail('FRAME_RESIZED','宿主改变了图像尺寸，禁止按原图操作。')
  frame={frameId:r.frameId,width,height,at}
  return {ok:true,output:{...frame,attachment}}
 }
 perform.reset=()=>{frame=null}
 return perform
}
