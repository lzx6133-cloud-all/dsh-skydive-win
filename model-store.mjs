// Host-authoritative model preference registry. Every sidebar window reads,
// changes, and watches this single store; only the main process touches disk.
import {readModelChoiceResult,writeModelChoice} from './model-choice.mjs'

const sameModel=(a,b)=>JSON.stringify(a??null)===JSON.stringify(b??null)

export function createModelStore(file){
 let model=null,readError='',revision=0
 const waiters=new Set()
 const initial=readModelChoiceResult(file)
 if(initial.ok)model=initial.model
 else readError=initial.error

 function snapshot(){
  return {model,revision,...(readError?{error:readError}:{})}
 }
 function finishAll(){
  for(const waiter of [...waiters])waiter.finish()
 }
 function refreshFromDisk(){
  const next=readModelChoiceResult(file)
  if(next.ok){
   if(readError||!sameModel(next.model,model)){
    model=next.model;readError='';revision++
    finishAll()
   }
  }else if(readError!==next.error){
   // Keep the last valid in-memory value, but flag it unavailable so no window
   // silently falls back to the main-window model while the file is broken.
   readError=next.error;revision++
   finishAll()
  }
  return snapshot()
 }
 function get(){
  return refreshFromDisk()
 }
 function set(value){
  try{
   const next=writeModelChoice(file,value??null)
   model=next;readError='';revision++
   finishAll()
   return {ok:true,...snapshot()}
  }catch(error){
   return {ok:false,...snapshot(),error:String(error?.message||error)}
  }
 }
 function wait(since,{signal,timeoutMs=15000}={}){
  const current=refreshFromDisk()
  if(readError||!Number.isSafeInteger(since)||since!==revision)return Promise.resolve(current)
  return new Promise(resolve=>{
   let done=false
   const finish=()=>{
    if(done)return
    done=true;clearTimeout(timer);signal?.removeEventListener('abort',finish)
    waiters.delete(waiter);resolve(snapshot())
   }
   const waiter={finish};waiters.add(waiter)
   const timer=setTimeout(finish,timeoutMs)
   if(signal?.aborted)finish();else signal?.addEventListener('abort',finish,{once:true})
  })
 }
 function close(){finishAll()}
 return {get,set,wait,close}
}
