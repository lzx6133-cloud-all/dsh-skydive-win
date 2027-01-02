// 浮窗里的 SDK 子进程只负责 Agent 循环；模型调用借道主进程的 llm 服务。
// 这样主进程支持的账号、OAuth、自定义网关和第三方 provider 插件都能直接复用，
// 不需要在插件里维护 provider 白名单，也不需要复制密钥或配置。
export const HOST_BRIDGE_PROVIDER='skydive-host'
import {appendFileSync} from 'node:fs'
const BLOG=(process.env.USERPROFILE||'.')+'/.dsh/skydive-bridge.log'
function blog(...parts){try{if(process.env.SKYDIVE_DEBUG!=='1')return;appendFileSync(BLOG,new Date().toISOString()+' '+parts.join(' ')+'\n')}catch{}}

function abortError(){
 const error=new Error('模型请求已取消')
 error.name='AbortError';error.code='ABORT_ERR'
 return error
}

export function errorPayload(error,fallback='模型调用失败'){
 const source=error&&typeof error==='object'?error:{}
 const payload={name:typeof source.name==='string'?source.name:'Error',message:String(source.message??error??fallback)}
 for(const key of ['code','status','providerRetryAfterMs','requestId']){
  const value=source[key]
  if(typeof value==='string'||typeof value==='number')payload[key]=value
 }
 return payload
}

export function reviveError(payload,fallback='浮窗模型调用失败'){
 const error=new Error(String(payload?.message||fallback))
 if(typeof payload?.name==='string')error.name=payload.name
 for(const key of ['code','status','providerRetryAfterMs','requestId']){
  if(payload&&payload[key]!==undefined)error[key]=payload[key]
 }
 return error
}

export function wireOptions(options){
 const {signal,...rest}=options||{}
 try{return JSON.parse(JSON.stringify(rest))}
 catch(error){throw new Error('模型请求含有无法跨进程传递的数据：'+String(error?.message||error))}
}

class ChunkQueue{
 constructor(){this.buffer=[];this.ended=false;this.failure=null;this.waiting=null}
 push(value){
  if(this.ended||this.failure)return
  if(this.waiting){const wake=this.waiting;this.waiting=null;wake.resolve({value,done:false})}
  else this.buffer.push(value)
 }
 end(){
  if(this.ended||this.failure)return
  this.ended=true
  if(this.waiting){const wake=this.waiting;this.waiting=null;wake.resolve({value:undefined,done:true})}
 }
 fail(error){
  if(this.ended||this.failure)return
  this.failure=error;this.buffer=[]
  if(this.waiting){const wake=this.waiting;this.waiting=null;wake.reject(error)}
 }
 next(){
  if(this.buffer.length)return Promise.resolve({value:this.buffer.shift(),done:false})
  if(this.failure)return Promise.reject(this.failure)
  if(this.ended)return Promise.resolve({value:undefined,done:true})
  return new Promise((resolve,reject)=>{this.waiting={resolve,reject}})
 }
}

/**
 * SDK 子进程一侧的转发适配器。只注册一个内部路由 skydive-host；
 * 父进程收到请求后换成用户真正选中的 provider，从主进程的 llm 服务取流。
 */
export function createHostBridge({provider=HOST_BRIDGE_PROVIDER,send}={}){
 if(typeof send!=='function')throw new Error('缺少进程间发送通道')
 let seq=0,disposed=false
 const pending=new Map()
 function emit(payload){
  if(disposed)throw new Error('主窗口连接已断开')
  send(payload)
 }
 function sendCancel(record){
  if(record.cancelled)return
  record.cancelled=true
  try{emit({op:'llm-cancel',id:record.id})}catch{}
 }
 function removePending(record){if(pending.get(record.id)===record)pending.delete(record.id)}
 function failAll(error){
  for(const record of [...pending.values()]){
   pending.delete(record.id)
   record.cleanup?.()
   if(record.kind==='stream')record.queue.fail(error)
   else record.reject(error)
  }
 }
 const adapter={
  providerInfo(id){return {id,name:'SkyDive · 主程序模型'}},
  // LlmAdapter 的默认能力。SDK 精简 profile 不保证从插件目录能直接 import 它的基类，
  // 因此按公开契约补齐；真实 HTTP、重试、鉴权与 attribution 都由主进程适配器完成。
  providerRetryPolicy(){},
  imageRequestPricing(){},
  imageRequestTarget(_route,_model,image){return {width:image.width,height:image.height,maxImageBytes:image.bytes,imageTargetBytes:image.bytes}},
  listModels(){return Promise.resolve([])},
  async prepareCall(route,model,signal){
   blog('prepareCall.start',String(route),String(model))
   const info=await this.resolveModel(route,model,signal)
   blog('prepareCall.resolved',String(info?.id||''),String(info?.provider||''))
   return {model:info,stream:options=>this.stream(options)}
  },
  async resolveModel(route,model,signal){
   blog('resolveModel.start',String(route),String(model))
   if(disposed)throw new Error('主窗口连接已断开')
   if(signal?.aborted)throw abortError()
   const id='resolve-'+(++seq),record={kind:'resolve',id,cancelled:false}
   return new Promise((resolve,reject)=>{
    pending.set(id,record)
    const abort=()=>{
     if(pending.get(id)!==record)return
     pending.delete(id);sendCancel(record);reject(abortError())
    }
    record.cleanup=()=>signal?.removeEventListener('abort',abort)
    signal?.addEventListener('abort',abort,{once:true})
    record.resolve=result=>{
     if(pending.get(id)!==record)return
     pending.delete(id);record.cleanup()
     // 子进程内的历史路由必须属于注册给适配器的这个别名；能力元数据沿用主进程的解析结果。
     resolve({...result,provider:route,id:model})
    }
    record.reject=error=>{
     if(pending.get(id)!==record)return
     pending.delete(id);record.cleanup();reject(error)
    }
    try{emit({op:'llm-resolve',id,model})}
    catch(error){record.reject(error)}
   })
  },
  async *stream(options){
   blog('stream.enter')
   if(disposed)throw new Error('主窗口连接已断开')
   const {signal}=options||{}
   if(signal?.aborted)throw abortError()
   const id='stream-'+(++seq),queue=new ChunkQueue()
   const record={kind:'stream',id,queue,cancelled:false}
   pending.set(id,record)
   const abort=()=>{queue.fail(abortError());sendCancel(record)}
   record.cleanup=()=>signal?.removeEventListener('abort',abort)
   signal?.addEventListener('abort',abort,{once:true})
   try{emit({op:'llm-start',id,options:wireOptions(options)});blog('stream.emitted',id)}
   catch(error){pending.delete(id);record.cleanup();throw error}
   try{
    while(true){
     const next=await queue.next()
     if(next.done)return
     yield next.value
    }
   }finally{
    record.cleanup()
    // 消费方提前停读或子进程取消时，显式中止主进程里的真实请求。
    if(pending.get(id)===record){pending.delete(id);sendCancel(record);queue.fail(abortError())}
   }
  }
 }
 return {
  provider,
  adapter,
  handleMessage(message){
   blog('handleMessage',String(message?.op||''))
   if(!message||typeof message!=='object'||!String(message.op||'').startsWith('llm-'))return false
   const record=pending.get(message.id)
   if(!record)return true
   if(record.kind==='stream'){
    if(message.op==='llm-chunk'){
     if(message.chunk&&typeof message.chunk==='object')record.queue.push(message.chunk)
    }else if(message.op==='llm-end'){
     pending.delete(record.id);record.cleanup()
     if(message.error)record.queue.fail(reviveError(message.error))
     else record.queue.end()
    }
   }else if(record.kind==='resolve'&&message.op==='llm-result'){
    if(message.ok)record.resolve(message.result||{provider,id:message.model||'',name:message.model||''})
    else record.reject(reviveError(message.error))
   }
   return true
  },
  disconnect(){failAll(new Error('主窗口连接已断开，请重新发送指令'))},
  dispose(){if(disposed)return;disposed=true;failAll(new Error('模型转发已停止'))}
 }
}

/** 父进程一侧：把子进程的请求交给当前 DSH 的真正 llm 服务，再逐分片回传。 */
export async function proxyLLMStream(llm,provider,id,options,signal,emit){
 try{
  if(!llm||typeof llm.stream!=='function')throw Object.assign(new Error('主程序的模型服务尚未就绪，请稍后重试'),{code:'HOST_LLM_UNAVAILABLE'})
  if(!provider||!options||typeof options!=='object'||typeof options.model!=='string')throw Object.assign(new Error('模型请求缺少 provider 或 model'),{code:'INVALID_MODEL_REQUEST'})
  const stream=llm.stream({...options,provider,signal})
  for await(const chunk of stream){
   if(signal.aborted)break
   if(emit({op:'llm-chunk',id,chunk})===false){break}
  }
  if(!signal.aborted)emit({op:'llm-end',id})
 }catch(error){
  emit({op:'llm-end',id,error:errorPayload(error)})
 }
}

export async function proxyLLMResolve(llm,provider,model,id,signal,emit,route=HOST_BRIDGE_PROVIDER){
 try{
  if(!llm||typeof llm.resolveModelInfo!=='function'){
   if(!llm||typeof llm.listModels!=='function')throw Object.assign(new Error('主程序的模型服务尚未就绪，请稍后重试'),{code:'HOST_LLM_UNAVAILABLE'})
   const catalog=await llm.listModels(provider)
   const hit=Array.isArray(catalog)?catalog.find(item=>item?.id===model):null
   const base=hit?{...hit}:{provider,id:model,name:model}
   emit({op:'llm-result',id,ok:true,result:{...base,provider:route,id:model}})
   return
  }
  const info=await llm.resolveModelInfo(provider,model,signal)
  emit({op:'llm-result',id,ok:true,result:{...info,provider:route,id:model}})
 }catch(error){
  blog('resolve.error',String(error?.message||error).slice(0,160))
  emit({op:'llm-result',id,ok:false,error:errorPayload(error)})
 }
}
