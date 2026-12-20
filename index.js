import {spawn} from 'node:child_process'
import {createInterface} from 'node:readline'
import {fileURLToPath} from 'node:url'
import {writeFileSync,statSync,unlinkSync} from 'node:fs'
import {join} from 'node:path'
import {homedir} from 'node:os'
import {DesktopTask} from './desktop.mjs'
const dir=fileURLToPath(new URL('.',import.meta.url))
export const inject=['connection','webServer']
export function apply(ctx){
 let panel,task,visible=false,model,closed=false
 const home=join(homedir(),'.dsh')
 const log=s=>{try{writeFileSync(join(home,'skydive-health.txt'),new Date().toISOString()+' '+s)}catch{}}
 function post(m){if(panel?.stdin.writable)panel.stdin.write(JSON.stringify(m)+'\n')}
 function status(){return panel?(visible?'visible':'hidden'):'off'}
 function reset(label){
   task?.close();task=new DesktopTask(post,model);task.state(label)
 }
 function control(op){
   if(closed)return
   if(op==='show'&&!panel){open();return}
   post({kind:'control',op})
 }
 function open(){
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
    return {ok:true,value:{panel:status()}}
  }
  ctx.effect(()=>ctx.connection.rpc.handle('/skydive',handler),'skydive rpc')
 ctx.effect(()=>()=>{closed=true;clearInterval(timer);task?.close();panel?.stdin.end();log('unloaded')},'skydive panel')
}
