import {highRisk,commitRisk} from './confirmation.mjs'
import {createHash} from 'node:crypto'
import {setTimeout as delay} from 'node:timers/promises'

const normalize=s=>String(s??'').trim().toLowerCase().replace(/\.exe$/,'')
const searchName=/^(?:搜索|搜索框|搜索栏|查找|search|search box|search field)$/i
const buttonName=/^(搜索|查找|search)$/i
const eligible=n=>!n.offscreen&&!n.states?.some(s=>/disabled|readonly|read.only|protected|password|offscreen/i.test(s))
const fail=(code,message)=>({ok:false,error:{code,message}})
const failed=result=>!result?.ok||['not_delivered','not_applied','no_effect','failed'].includes(result.output?.delivery)
 ||['not_applied','no_effect','failed'].includes(result.output?.effect)
 ||result.output?.steps?.some(s=>['not_delivered','not_applied','no_effect','failed'].includes(s.outcome))

// Only a fresh snapshot can supply a writable ref. Never use global keystrokes,
// guessed coordinates, a second window or a second submission.
export async function fieldPlan(args,execute,signal,bind){
 const start=performance.now()
 const {action,text}=args,search=action==='search'
 let app=args.app
 const target=String(args.target??'').trim()
 const timeout=Math.max(500,Math.min(30000,Number(args.timeoutMs)||(args.launchFirst?28000:10000)))
 let id=args.windowId
 const run=async (op,more={})=>{
  const left=timeout-(performance.now()-start)
  if(signal?.aborted)return fail('CANCELLED','已停止')
  if(left<500)return fail('PLAN_TIMEOUT','操作超时，请核实当前窗口，勿重复提交。')
  return execute({action:op,strict:true,app,windowId:id,timeoutMs:Math.floor(left),...more})
 }
 async function observe(){
  const result=await run('snapshot')
  if(!result.ok)return result
  const o=result.output
  if(!o?.windowId||!o.snapshotId||!normalize(app)||normalize(o.app)!==normalize(app)||id&&id!==o.windowId)
   return fail('WINDOW_CHANGED','窗口身份已变化，已停止。')
  id=o.windowId
  if(o.truncated||o.complete===false||!Array.isArray(o.nodes))return fail('INCOMPLETE_VIEW','无法核实控件唯一性。')
  const fields=o.nodes.filter(n=>/^(edit|textbox|textfield|searchbox|searchfield|text field)$/i.test(n.role)
   &&(target?n.name?.trim().toLowerCase()===target.toLowerCase():searchName.test(n.name)))
  const buttons=search?o.nodes.filter(n=>/^button$/i.test(n.role)&&buttonName.test(n.name)):[]
  if(fields.length>1||buttons.length>1)return fail('AMBIGUOUS_TARGET','存在同名控件，未继续。')
  if(!fields.length||search&&!buttons.length)return fail('ELEMENT_NOT_FOUND','未找到唯一输入框或搜索按钮。')
  for(const node of [...fields,...buttons]){
   if(!eligible(node)||!node.ref?.startsWith('@'+o.snapshotId+':')||highRisk(node.name))
    return fail('UNSAFE_FIELD','控件不可用或需要单独核实。')
  }
  return {ok:true,field:fields[0],button:buttons[0]}
 }
 async function perform(){
  if(typeof app!=='string'||!app.trim()||typeof text!=='string'||!text.trim()||text.length>180||/[\r\n\0]/.test(text)
   ||(search?target&&!searchName.test(target):!target||target.startsWith('@'))||highRisk([app,text,target,args.reason].join(' ')))
   return fail('INVALID_PLAN','需要应用名、精确控件名和普通单行文字。敏感操作请单独核实。')
  if(args.launchFirst===true){
   if(!search||id||!bind||signal?.aborted)return fail('INVALID_PLAN','请分步核实启动目标。')
   const match=await bind(app,signal)
   if(!match?.app||!match.id)return fail('WINDOW_CHANGED','无法绑定已核实的前台进程，未输入。请检查窗口，不要重复启动。')
   app=match.app;id=match.id
  }
  let view=await observe()
  // A loading view may be observed again. Never repeat a dispatched write.
  if(!view.ok&&view.error?.code==='ELEMENT_NOT_FOUND'&&!signal?.aborted){
   await delay(120,undefined,{signal}).catch(()=>{})
   view=await observe()
  }
  if(!view.ok)return view
  if(view.field.value!==text){
   const write=await run('set_value',{target:view.field.ref,text})
   if(failed(write))return write.ok?fail('NO_EFFECT','控件报告写入未生效。'):write
   view=await observe()
   if(!view.ok)return view
   if(view.field.value!==text)return fail('VALUE_MISMATCH','写入后回读不符，已停止，未提交。')
  }
  if(!search)return {ok:true,output:{delivery:'delivered_verified',valueVerified:true}}
  if(commitRisk({...args,action:'click'},view.button.name))return fail('UNSAFE_FIELD','请单独核实按钮。')
  const click=await run('click',{target:view.button.ref})
  if(failed(click))return click.ok?fail('NO_EFFECT','按钮报告未生效，未重复点击。'):click
  return {ok:true,output:{valueVerified:true,delivery:'delivered_unverified'}}
 }
 const result=await perform()
 const final=signal?.aborted?fail('CANCELLED','已停止，请核对窗口。'):result
 return {...final,action,elapsedMs:Math.round(performance.now()-start)}
}

// Keep digests only. An observation may have changed the UI, but cannot turn
// a denied action into an approval. Keep a short per-turn failure history.
export function failureGate(perform,clock=()=>performance.now()){
 const recent=new Map()
 const gate=async(args,ctx)=>{
  if(ctx?.signal?.aborted||ctx?.abortSignal?.aborted)return {...fail('CANCELLED','操作已取消'),action:args.action,elapsedMs:0}
  const {action,app,windowId,target,text,keys,argv}=args
  if(!['search','fill_field','type','set_value','key','click','raw','launch','focus','screen_frame'].includes(action))
   return perform(args,ctx)
  const id=createHash('sha256').update(JSON.stringify([action,app,windowId,target,text,keys,argv,args.frameId,args.detail,args.x,args.y,args.endX,args.endY])).digest('hex')
  const previous=recent.get(id)
  if(previous&&clock()-previous.at<30000)
   return {action,elapsedMs:0,...fail('REPEAT_BLOCKED','同一操作刚刚失败（'+previous.code+'）。停止重发，核实窗口和权限。')}
  const result=await perform(args,ctx)
  if(!result.ok&&!['CANCELLED','ACTION_BUSY','NO_FRAME','STALE_FRAME'].includes(result.error?.code)){
   recent.set(id,{at:clock(),code:result.error?.code||'UNKNOWN'})
   if(recent.size>24)recent.delete(recent.keys().next().value)
  }else if(result.ok&&action!=='screen_frame')recent.clear()
  return result
 }
 gate.reset=()=>recent.clear()
 return gate
}
