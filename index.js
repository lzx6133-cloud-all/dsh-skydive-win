import {spawn} from 'node:child_process'
import {createInterface} from 'node:readline'
import {fileURLToPath} from 'node:url'
import {createHash} from 'node:crypto'
import {writeFileSync,readFileSync,appendFileSync,statSync,unlinkSync} from 'node:fs'
import {join} from 'node:path'
import {homedir} from 'node:os'
import {DesktopTask} from './desktop.mjs'
const dir=fileURLToPath(new URL('.',import.meta.url))
/** 发布包自带 integrity.json；面板 exe 被替换或截断时拒绝启动，而不是照跑。 */
export function verifyPanel(base=dir){
 const exe=join(base,'HarnessPanel.exe')
 let want
 try{want=JSON.parse(readFileSync(join(base,'integrity.json'),'utf8').replace(/^\uFEFF/,''))?.['HarnessPanel.exe']}catch{return {ok:true,skipped:true}}
 if(!want)return {ok:true,skipped:true}
 try{
  const got=createHash('sha256').update(readFileSync(exe)).digest('hex')
  if(got===want)return {ok:true}
  return {ok:false,error:'面板校验失败：HarnessPanel.exe 与发布清单不符（'+got.slice(0,12)+'… ≠ '+want.slice(0,12)+'…），已拒绝启动。'}
 }catch(e){return {ok:false,error:'面板校验失败：'+e.message}}
}
export const inject=['connection','webServer']
export function apply(ctx){
 let panel,task,visible=false,model,closed=false,lastError=''
 const home=join(homedir(),'.dsh')
 // 追加写 + 8KB 上限：以前每次覆盖，出问题时只能看到最后一行，没法回溯。
 const log=s=>{
  try{
   const f=join(home,'skydive-health.txt'),line=new Date().toISOString()+' '+s+'\n'
   appendFileSync(f,line)
   if((statSync(f,{throwIfNoEntry:false})?.size||0)>8192)writeFileSync(f,line)
  }catch{}
 }
 function post(m){if(panel?.stdin.writable)panel.stdin.write(JSON.stringify(m)+'\n')}
 function status(){return panel?(visible?'visible':'hidden'):'off'}
 function reset(label){
  task?.close();task=new DesktopTask(post,model,log);task.state(label)
 }
 function control(op){
  if(closed)return
  if(op==='show'&&!panel){open();return}
  post({kind:'control',op})
 }
 function open(){
  const check=verifyPanel()
  if(check.skipped)log('integrity-skipped')
  if(!check.ok){lastError=check.error;log('integrity-reject');return}
  lastError=''
  const p=spawn(join(dir,'HarnessPanel.exe'),['--plugin'],{cwd:dir,windowsHide:true,stdio:['pipe','pipe','ignore']})
  panel=p;visible=true;log('panel-open')
  p.stdin.on('error',()=>{})
  function cleanup(){if(panel===p){panel=null;task?.close();task=null;visible=false;log('panel-exited')}}
  p.on('error',cleanup);p.on('exit',cleanup)
  reset('就绪')
   createInterface({input:p.stdout}).on('line',line=>{
     if(panel!==p||closed)return
     let cmd;try{cmd=JSON.parse(line)}catch{return}
     if(cmd.kind==='visibility'){visible=cmd.visible===true;return}
     if(cmd.kind==='answer'){task.answer(cmd);return}
     if(!['send','stop','new'].includes(cmd.kind))return
     const error=cmd.sid!==task.sid?'会话已变化，请重试':task.busy&&cmd.kind!=='stop'?'正在执行，请先停止':''
     post({kind:'ack',key:cmd.key,error})
     if(error)return
      if(cmd.kind==='send'){if(model)task.choice=model;task.send(cmd.text)}
      else if(cmd.kind==='stop'){task.stop();task.state('已停止 · 上下文已保留')}
      else reset('就绪')
   })
 }
 log('sidebar-ready')
 const request=join(home,'skydive-open.request')
 const timer=setInterval(()=>{
   const item=statSync(request,{throwIfNoEntry:false})
   if(item?.isFile())try{unlinkSync(request);if(Date.now()-item.mtimeMs<30000)control('show')}catch{}
 },800)
  const handler=async(method,p,signal,peer)=>{
    if(peer.principal.kind!=='owner'||method!=='panel')return {ok:false,error:{code:'skydive/denied',message:'Owner required',details:{}}}
    // 只有真正要发指令时才更新模型，避免多窗口轮询互相覆盖。
    if(p?.op==='send'&&p?.model?.model&&p.model.provider)model=p.model
    if(['show','hide','exit'].includes(p?.op))control(p.op)
    return {ok:true,value:{panel:status(),error:lastError}}
  }
  ctx.effect(()=>ctx.connection.rpc.handle('/skydive',handler),'skydive rpc')
 ctx.effect(()=>()=>{closed=true;clearInterval(timer);task?.close();panel?.stdin.end();log('unloaded')},'skydive panel')
}
