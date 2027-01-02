// Persistent accelerator for the two latency-critical desktop primitives used by
// the instant app channel. The helper is additive: every unsupported, uncertain
// or failed request transparently uses the original agent-desktop adapter.
import {spawn} from 'node:child_process'
import {desktopEnvironment} from './launch-env.mjs'
import {existsSync} from 'node:fs'
import {dirname, isAbsolute, join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {listApps as slowListApps, focus as slowFocus, launch as slowLaunch, cancelled, currentSignal} from './agent-desktop.mjs'

let worker=null, sequence=0
const pending=new Map()
const here=dirname(fileURLToPath(import.meta.url))
export function fastBinary(){return process.env.SKYDI_FAST_BINARY||join(here,'vendor','skydive-fast.exe')}
function enabled(){return process.env.SKYDI_FAST_DESKTOP!=='off'&&existsSync(fastBinary())}

function unavailable(code){
 return {ok:false,transport:true,error:{code,message:code==='CANCELLED'?'operation cancelled':'fast desktop worker unavailable'}}
}
function failWorker(instance,code='FAST_WORKER_STOPPED'){
 if(worker!==instance)return
 worker=null
 const result=unavailable(code)
 for(const item of [...pending.values()])item.finish(result)
 pending.clear()
 try{instance.kill()}catch{}
}
function start(){
 if(!enabled())return null
 if(worker&&!worker.killed)return worker
 let instance
 try{
  const binary=fastBinary(), script=/\.[cm]?js$/i.test(binary)
  const env=desktopEnvironment()
  // Only an internal JS test helper needs Electron in Node mode.
  if(script&&process.versions.electron)env.ELECTRON_RUN_AS_NODE='1'
  instance=spawn(script?process.execPath:binary,script?[binary]:[],{windowsHide:true,stdio:['pipe','pipe','ignore'],env})
 }catch{return null}
 worker=instance
 const c=instance
 let buffered=''
 c.stdout.setEncoding('utf8')
 c.stdout.on('data',chunk=>{
  buffered+=chunk
  let end
  while((end=buffered.indexOf('\n'))>=0){
   const line=buffered.slice(0,end).trim();buffered=buffered.slice(end+1)
   if(!line||worker!==c)continue
   let message;try{message=JSON.parse(line)}catch{continue}
   const item=pending.get(message?.id)
   if(!item)continue
   item.finish(message)
  }
  if(buffered.length>256*1024)failWorker(c)
 })
 c.stdin.on('error',()=>failWorker(c))
 c.on('error',()=>failWorker(c))
  c.on('exit',()=>failWorker(c))
  return c
}
function request(command,args={},timeoutMs=800){
 const c=start()
 if(!c)return Promise.resolve(null)
 const signal=args.signal||currentSignal()
 delete args.signal
 if(signal?.aborted||cancelled())return Promise.resolve({...unavailable('CANCELLED'),cancelled:true})
 const id=++sequence
 return new Promise(resolve=>{
   let settled=false
   const item={
    id,
    finish(value){
     if(settled)return
     settled=true
     clearTimeout(timer)
     signal?.removeEventListener('abort',item.abort)
     if(pending.get(id)===item)pending.delete(id)
     resolve(value)
    },
    abort(){item.finish({...unavailable('CANCELLED'),cancelled:true})},
   }
   // This deadline covers response delivery only. launch is never replayed after
   // dispatch: a lost acknowledgement is reported to the caller as uncertain.
   const timer=setTimeout(()=>failWorker(c,'FAST_TIMEOUT'),timeoutMs)
   pending.set(id,item)
   signal?.addEventListener('abort',item.abort,{once:true})
   if(signal?.aborted){item.abort();return}
   try{c.stdin.write(JSON.stringify({id,cmd:command,...args})+'\n')}catch{failWorker(c)}
  })
}

/** Warm the worker during plugin startup so the first real command skips .NET startup. */
export async function warmFastDesktop(){
 // 慢机上首次启动 .NET helper 可能接近 4 秒；3 秒超时会杀掉刚启动的 worker，导致首个真正请求又冷启动。
 const ping=await request('ping',{},8000)
 if(!ping?.ok)return false
 const probe=await request('running',{},3000)
 return !!probe?.ok
}
export function stopFastDesktop(){if(worker)failWorker(worker)}

/**
 * Open an indexed Start/Store app through Windows' own local search. Only called
 * after a desktop shortcut was ruled out. Never retried here: after the helper
 * sends Enter, an unconfirmed result is uncertain rather than permission to
 * launch a second copy.
 */
export async function fastStartSearch(query,options={}){
 if(typeof query!=='string'||!query.trim()||!enabled())return null
 const result=await request('startSearch',{query:query.trim(),signal:options.signal},8000)
 if(!result)return null
 if(result.ok)return {ok:true,command:'start-search',data:result.data,error:null}
 if(result.cancelled)return {ok:false,command:'start-search',data:{dispatched:null},error:result.error,cancelled:true}
 return {
  ok:false,command:'start-search',data:{dispatched:result.uncertain?true:null},
  error:result.error||{code:'START_SEARCH_FAILED',message:'Windows Start search unavailable'},
  uncertain:!!result.uncertain||!!result.transport,
 }
}

/** Running-process names for instant matching and post-launch verification. */
export async function fastListApps(app,options={}){
 if(!app&&enabled()){
  const result=await request('running',{signal:options.signal},900)
  if(result?.ok&&Array.isArray(result.data?.apps))return {ok:true,command:'list-apps',data:{apps:result.data.apps.map(name=>({name}))},error:null}
  if(result?.cancelled)return {ok:false,command:'list-apps',data:null,error:result.error}
 }
 return slowListApps(app,options)
}

/** Only this post-dispatch path may inspect non-windowed processes. */
export async function probeLaunch(target,{pid,instance,full,signal,activate=false,restoreHidden=false}={}){
 if(!enabled()||typeof target!=='string'||!isAbsolute(target)||!target.toLowerCase().endsWith('.exe'))return null
 const result=await request('probe',{app:target,pid:Number.isInteger(pid)&&pid>0?pid:0,instance:String(instance||''),full:!!full,activate,restoreHidden,signal},2200)
 if(result?.cancelled)return {state:'cancelled'}
 return result?.ok&&['window','running','unknown'].includes(result.data?.state)?result.data:null
}

/** Switch to a known running app; the helper confirms that the OS foreground handle changed. */
export async function fastFocus(app,options={}){
 if(typeof app==='string'&&app&&enabled()){
  const result=await request('focus',{app,signal:options.signal},900)
  if(result?.ok)return {ok:true,command:'focus-window',data:result.data,error:null}
  if(result?.cancelled)return {ok:false,command:'focus-window',data:null,error:result.error}
  if(process.env.SKYDI_DEBUG_FAST)console.error('fastFocus fallback:',result?.error||result)
 }
 return slowFocus(app,options)
}

/** Start a concrete indexed executable. Store apps, arguments and non-exe targets keep the original path. */
export async function fastLaunch(app,options={}){
 const plain=typeof app==='string'&&isAbsolute(app)&&/\.exe$/i.test(app)
 const compatible=!(options.args?.length)&&!(options.env&&Object.keys(options.env).length)&&!options.noAttach&&!(options.launchTimeout>0)
 if(plain&&compatible&&enabled()){
  const timeout=Math.max(500,Math.min(Number.isFinite(options.timeoutMs)?options.timeoutMs:4000,20000))
  const result=await request('launch',{app,cwd:options.cwd||dirname(app),signal:options.signal},timeout)
  if(result?.ok)return {ok:true,command:'launch',data:result.data,error:null}
  if(result?.error?.code==='LAUNCH_FAILED')return {ok:false,command:'launch',error:result.error}
  if(result?.transport)return {ok:false,command:'launch',data:{dispatched:null},error:result.error,uncertain:!result.cancelled}
 }
 return slowLaunch(app,options)
}

/** Type single-line Unicode text into the foreground app, only when its process name matches `expect`. */
export async function fastTypeText(text,{expect,signal}={}){
 if(typeof text!=='string'||!text||text.length>400||/[\r\n\t\0]/.test(text)||!expect||!enabled())return null
 // helper 在 SDK 子进程里可能是冷启动（慢机约 2–3 秒），超时放宽到 5 秒；失败仍回退原路径。
 const result=await request('typeText',{text,expect:String(expect),signal},5000)
 if(result?.ok)return {ok:true,data:result.data}
 if(result?.cancelled)return {ok:false,cancelled:true,error:result.error}
 return {ok:false,error:result?.error||{code:'TYPE_FAILED'}}
}
