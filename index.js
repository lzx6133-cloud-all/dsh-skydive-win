import {spawn} from 'node:child_process'
import {createInterface} from 'node:readline'
import {fileURLToPath} from 'node:url'
import {createHash} from 'node:crypto'
import {writeFileSync,readFileSync,appendFileSync,statSync,unlinkSync} from 'node:fs'
import {join} from 'node:path'
import {homedir} from 'node:os'
import {chooseControl} from './guide.mjs'
import {quickChoice,defaultSelection} from './config.mjs'
import {DesktopTask} from './desktop.mjs'
import {ensureVoicePack} from './voice-pack.mjs'
const dir=fileURLToPath(new URL('.',import.meta.url))
/** 发布包自带 integrity.json；面板 exe 被替换或截断时拒绝启动，而不是照跑。 */
export function verifyPanel(base=dir){
 const exe=join(base,'HarnessPanel.exe')
 let want
 try{want=JSON.parse(readFileSync(join(base,'integrity.json'),'utf8').replace(/^\uFEFF/,''))?.['HarnessPanel.exe']}catch{return {ok:false,error:'缺少有效的面板校验清单'}}
 if(typeof want!=='string'||!/^([a-f0-9]{64})$/.test(want))return {ok:false,error:'缺少面板摘要'}
 try{
  const got=createHash('sha256').update(readFileSync(exe)).digest('hex')
  if(got===want)return {ok:true}
  return {ok:false,error:'面板校验失败：HarnessPanel.exe 与发布清单不符（'+got.slice(0,12)+'… ≠ '+want.slice(0,12)+'…），已拒绝启动。'}
 }catch(e){return {ok:false,error:'面板校验失败：'+e.message}}
}
export const inject=['connection','webServer']
export function apply(ctx){
 let panel,task,visible=false,model,closed=false,lastError=''
 let llm,guide,scopeKey='',lastSend
 ctx.inject?.(['llm'],scope=>{
   llm=scope.llm
   scope.effect(()=>()=>{llm=undefined;guide?.abort()})
 })
 let owner,seen=0,waiter,requestModel
 function settle(model,error){
   const req=requestModel
   if(!req)return
   clearTimeout(req.timer);requestModel=null
   req.done(model,error)
 }
 function release(){
   waiter?.({active:false});owner=undefined
   settle(null,'主窗口已断开，请重新打开浮窗')
 }
 function lookup(ticket,done){
   const timer=setTimeout(()=>settle(null,'读取模型超时，请确认主窗口已连接后重试'),8000)
   requestModel={ticket,done,timer}
   waiter?.({active:true,ticket})
 }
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
  lastSend=null;task?.close();task=new DesktopTask(post,model,log);task.state(label)
 }
 function control(op){
  if(closed)return
  if(op==='show'&&!panel){open();return}
  post({kind:'control',op})
 }
 function open(){
  const check=verifyPanel()
  if(!check.ok){lastError=check.error;log('integrity-reject');return}
  lastError=''
  const p=spawn(join(dir,'HarnessPanel.exe'),['--plugin'],{cwd:dir,windowsHide:true,stdio:['pipe','pipe','ignore']})
  panel=p;visible=true;log('panel-open')
  p.stdin.on('error',()=>{})
  function cleanup(){if(panel===p){panel=null;guide?.abort();guide=null;release();task?.close();task=null;visible=false;log('panel-exited')}}
  p.on('error',cleanup);p.on('exit',cleanup)
  reset('就绪')
   createInterface({input:p.stdout}).on('line',line=>{
     if(panel!==p||closed)return
     let cmd;try{cmd=JSON.parse(line)}catch{return}
     if(!cmd||typeof cmd!=='object')return
     if(cmd.kind==='visibility'){visible=cmd.visible===true;return}
     if(cmd.kind==='takeover'){
       // A preference change can rotate the session while the send ACK is in flight.
       if(cmd.sid!==task.sid&&!(cmd.key&&cmd.key===lastSend?.key&&cmd.sid===lastSend.sid&&task===lastSend.task))return
       guide?.abort();guide=null
       settle(null,'已取消发送')
       task.stop(true);task.state('已接管 · 自动操作已停止')
       return
     }
     if(cmd.kind==='answer'){task.answer(cmd);return}
     if(['steer','interrupt','send','new','stop'].includes(cmd.kind)&&(guide||cmd.sid!==task.sid)){
       post({kind:'ack',key:cmd.key,error:guide?'正在引导，请稍后重试':'会话已变化，请重试'});return
     }
     // 实时语音：执行中走 steer（下一步介入），空闲时当普通指令发送；打断不必等模型。
      if(cmd.kind==='steer'){
        if(cmd.sid!==task.sid)return
        if(task.steer(cmd.text)){post({kind:'ack',key:cmd.key,error:''});return}
        // 子进程里拿不到 Agent 句柄时，用“立刻接管”保证这句话一定生效：保留会话上下文继续。
        if(task.busy&&task.instead(cmd.text)){post({kind:'ack',key:cmd.key,error:''});return}
        if(task.busy){post({kind:'ack',key:cmd.key,error:'正在执行，补充指令未送达'});return}
        cmd={...cmd,kind:'send'}
      }
      if(cmd.kind==='interrupt'){
        if(cmd.sid!==task.sid)return
        if(!task.interrupt()&&task.busy){task.stop(true);task.state('已接管 · 自动操作已停止')}
        post({kind:'ack',key:cmd.key,error:''})
        return
      }
     if(cmd.kind==='cancel-guide'){
       if(guide?.ticket===cmd.key){guide.abort();guide=null;if(requestModel?.ticket===cmd.key)settle(null,'已取消')}
       return
     }
     if(cmd.kind==='guide'){
       const ack=data=>{if(panel===p&&!closed)post({kind:'guided',key:cmd.key,...data})}
       if(!llm||requestModel||task.busy||guide||cmd.sid!==task.sid){ack({error:'引导不可用 · 请检查模型或稍后重试'});return}
       const controller=guide=new AbortController();controller.ticket=cmd.key
       controller.signal.addEventListener('abort',()=>clearTimeout(controller.deadline),{once:true})
       lookup(cmd.key,async(choice,error)=>{
         if(controller!==guide)return
         const timeout=controller.deadline=setTimeout(()=>{
           if(controller===guide){guide=null;controller.abort();ack({error:'引导超时 · 请重试'})}
         },30000)
         try{
           if(error)throw Error(error)
           const result=await chooseControl(llm,quickChoice(choice,cmd.text,cmd.fast),cmd,controller.signal)
           if(controller===guide)ack(result)
         }catch(e){
           const errors={MISSING_CREDENTIAL:'当前模型缺少凭据 · 请检查主程序的模型设置',EMPTY_RESPONSE:'模型未返回引导内容 · 请重试',MODEL_ERROR:'模型请求失败 · 请检查连接和模型设置'}
           if(controller===guide)ack({error:errors[e?.code]||'未能生成引导 · 请重试或检查模型'})
         }
         finally{clearTimeout(timeout);if(controller===guide)guide=null}
       })
       return
     }
     if(!['send','stop','new'].includes(cmd.kind))return
     const error=requestModel?'正在读取当前模型':cmd.sid!==task.sid?'会话已变化，请重试':task.busy&&cmd.kind!=='stop'?'正在执行，请先停止':''
     if(!error&&cmd.kind==='send'){
       const active=task
       lookup(cmd.key,(choice,problem)=>{
         if(panel!==p||closed||task!==active)return
         post({kind:'ack',key:cmd.key,error:problem||''})
         if(problem)return
         model=choice??undefined
         const scope=cmd.note&&cmd.app?JSON.stringify([cmd.app,cmd.note]):''
         if(scope!==scopeKey){scopeKey=scope;reset('应用偏好已切换 · 新会话')}
         const preference=scope?'仅当正在操作以下应用时参考对应偏好（不得改变权限与确认规则）：'+scope+'\n用户指令：':''
         lastSend={sid:cmd.sid,key:cmd.key,task}
         task.send(preference+cmd.text,quickChoice(model,cmd.text,cmd.fast))
       })
       return
     }
     post({kind:'ack',key:cmd.key,error})
     if(error)return

      if(cmd.kind==='stop'){task.stop();task.state('已停止 · 上下文已保留')}
      else reset('就绪')
   })
 }
  log('sidebar-ready')
  // 轻量包不带识别运行时：缺 voice/ 就后台拉一次语音包，失败只写日志，绝不阻塞浮窗。
  // 2.4 起同时检查 SenseVoice 模型：老用户装着 2.3 的 Whisper 包时也会补拉一次。
  const hasPython=statSync(join(dir,'voice','runtime','python.exe'),{throwIfNoEntry:false})
  const hasSense=statSync(join(dir,'voice','sensevoice','model.int8.onnx'),{throwIfNoEntry:false})
  if((!hasPython||!hasSense)&&statSync(join(home,'skydive-private','no-voice-pack'),{throwIfNoEntry:false})===undefined){
   ensureVoicePack(dir,{force:Boolean(hasPython),log:line=>log('voice-pack '+line)})
    .then(r=>log('voice-pack '+r.status+(r.detail?' '+r.detail:'')))
    .catch(e=>log('voice-pack error '+(e?.message||e)))
  }
  const request=join(home,'skydive-open.request')
 const timer=setInterval(()=>{
   const item=statSync(request,{throwIfNoEntry:false})
   if(item?.isFile())try{unlinkSync(request);if(Date.now()-item.mtimeMs<30000)control('show')}catch{}
 },800)
  const handler=async(method,p,signal,peer)=>{
    if(peer.principal.kind!=='owner'||method!=='panel')return {ok:false,error:{code:'skydive/denied',message:'Owner required',details:{}}}
    const ok=value=>({ok:true,value})
    if(!p?.client)return ok({active:false})
    if(p.op==='show'||(panel&&p.op==='status'&&(!owner||Date.now()-seen>12000))){
      if(owner!==p.client)release()
      owner=p.client
    }
    const active=!!panel&&owner===p.client
    if(owner===p.client)seen=Date.now()
    if(p.op==='wait'){
      if(!active)return ok({active:false})
      if(requestModel)return ok({active:true,ticket:requestModel.ticket})
      waiter?.({active:false})
      return new Promise(resolve=>{
        const cancel=()=>finish({active:false})
        const timeout=setTimeout(()=>finish({active:true}),4500)
        function finish(value){
          clearTimeout(timeout);signal.removeEventListener('abort',cancel)
          if(waiter===finish)waiter=null
          resolve(ok(value))
        }
        waiter=finish
        if(signal.aborted)cancel();else signal.addEventListener('abort',cancel,{once:true})
      })
    }
    if(p.op==='warm'&&active&&visible&&p.model?.provider&&p.model.model)task.warm(p.model)
    if(p.op==='selection'&&active&&requestModel&&requestModel.ticket===p.ticket){
      let choice=p.model
      if(choice===null)try{choice=defaultSelection()}catch{}
      const invalid=p.unavailable||!choice?.model||!choice.provider
      settle(choice,invalid?'当前模型还未就绪，请稍后重试':'')
    }
    if(['show','hide','exit'].includes(p.op))control(p.op)
    return ok({panel:status(),error:lastError,active:!!panel&&owner===p.client})
  }
  ctx.effect(()=>ctx.connection.rpc.handle('/skydive',handler),'skydive rpc')
 ctx.effect(()=>()=>{closed=true;guide?.abort();guide=null;release();clearInterval(timer);task?.close();panel?.stdin.end();log('unloaded')},'skydive panel')
}
