import {spawn} from 'node:child_process'
import {createInterface} from 'node:readline'
import {fileURLToPath} from 'node:url'
import {createHash} from 'node:crypto'
import {writeFileSync,readFileSync,appendFileSync,statSync,unlinkSync} from 'node:fs'
import {join} from 'node:path'
import {homedir} from 'node:os'
import {chooseControl,exactControl} from './guide.mjs'
import {quickChoice,defaultSelection} from './config.mjs'
import {DesktopTask} from './desktop.mjs'
import {ensureVoicePack} from './voice-pack.mjs'
import {mountSpeech,speechBridgeState,hostSpeechService} from './speech-bridge.mjs'
const dir=fileURLToPath(new URL('.',import.meta.url))
// 长轮询等的是「有东西可说」而不是定时器；状态由 post 唤醒，空闲时一条都不多发。
const WAIT_MS=15000
/** 发布包自带 integrity.json；面板 exe 被替换或截断时拒绝启动，而不是照跑。 */
export function verifyPanel(base=dir){
 let want
 try{want=JSON.parse(readFileSync(join(base,'integrity.json'),'utf8').replace(/^\uFEFF/,''))}catch{return {ok:false,error:'缺少有效的面板校验清单'}}
 if(!want||typeof want!=='object')return {ok:false,error:'缺少有效的面板校验清单'}
 const entries=Object.entries(want)
 if(!entries.length)return {ok:false,error:'缺少面板摘要'}
 for(const [name,digest] of entries){
  if(typeof digest!=='string'||!/^([a-f0-9]{64})$/.test(digest))return {ok:false,error:'发布清单里 '+name+' 的摘要无效'}
  let got
  try{got=createHash('sha256').update(readFileSync(join(base,name))).digest('hex')}
  catch(e){return {ok:false,error:'面板校验失败：读不到 '+name+'（'+e.message+'），已拒绝启动。'}}
  if(got!==digest)return {ok:false,error:'面板校验失败：'+name+' 与发布清单不符（'+got.slice(0,12)+'… ≠ '+digest.slice(0,12)+'…），已拒绝启动。'}
 }
 return {ok:true}
}
/**
 * 把一整句 16 kHz 单声道 PCM16 WAV（base64）交给用户 DSH 里配的语音识别 provider。
 * 不自己连 API、不存凭据：provider、endpoint、登录态都由宿主提供；取不到就回报原因，让面板落回本地。
 */
export async function transcribeWith(service,wav){
 if(!service)return {text:'',error:'no-speech-service'}
 let bytes
 try{bytes=Buffer.from(typeof wav==='string'?wav:'','base64')}catch{return {text:'',error:'bad-audio'}}
 if(bytes.length===0)return {text:'',error:'empty-audio'}
 try{
  const spec=service.resolve({audio:bytes,providerId:'deepseek-asr',language:'zh'})
  const result=await service.transcribe(spec,AbortSignal.timeout(25000))
  return {text:String(result?.text??'').trim(),error:''}
 }catch(error){
  const code=typeof error?.code==='string'?error.code:String(error?.message??error)
  return {text:'',error:code.slice(0,80)}
 }
}
export const inject=['connection','webServer']
export function apply(ctx){
 let panel,task,visible=false,model,closed=false,lastError='',closing=false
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
  let seenPhase
  function currentPhase(){return task?.phase??'off'}
  function snapshot(){const phase=currentPhase();seenPhase=phase;return {panel:status(),phase,error:lastError}}
  /**
   * 面板刚收到新状态就把宿主侧挂着的 wait 叫醒，免得它等到超时才看见。
   * 只在相位真的变了时叫醒：一次执行里状态会刷上百条，但宿主侧只画一个「正在执行」，
   * 逐条叫醒等于把 wait 变成忙轮询，反而更贵。
   */
  function wake(){
   if(!waiter)return
   if(currentPhase()===seenPhase)return
   waiter({active:true,...snapshot()})
  }
  function post(m){
   if(panel?.stdin.writable)panel.stdin.write(JSON.stringify(m)+'\n')
   if(m?.kind==='state')wake()
  }
  /**
   * 云端识别走 DSH 自己的语音服务：provider、baseURL、登录态全由宿主管，
   * 面板只送来一整句 16 kHz 单声道 PCM16 WAV。取不到服务就明确回报，面板落回本地。
   */
  function speechService(){
   return hostSpeechService(ctx)
  }
  async function transcribe(wav,done){
   const result=await transcribeWith(speechService(),wav)
   done(result.text,result.error)
  }
 function status(){return panel?(visible?'visible':'hidden'):'off'}
 function reset(label){
  lastSend=null;task?.close();task=new DesktopTask(post,model,log,()=>llm);task.state(label)
 }
 function control(op){
  if(closed)return
  if(op==='exit')closing=true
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
  function cleanup(){
   if(panel!==p)return
   panel=null;guide?.abort();guide=null;release();visible=false;log('panel-exited')
   // 面板关掉不等于会话结束：留住任务并预热，下次开口不用再等 8 秒冷启动。
   if(closing){task?.close();task=null}
   else task?.prewarm()
  }
  p.on('error',cleanup);p.on('exit',cleanup)
  if(!task)reset('就绪');else task.state('就绪')
   // 云端识别能力必须排在带 sid 的首条状态消息之后：面板靠第一条消息里的 sid 对齐会话，顺序反了会丢指令。
   post(speechNotice())
   createInterface({input:p.stdout}).on('line',line=>{
     if(panel!==p||closed)return
     let cmd;try{cmd=JSON.parse(line)}catch{return}
     if(!cmd||typeof cmd!=='object')return
     if(cmd.kind==='visibility'){visible=cmd.visible===true;return}
     if(cmd.kind==='transcribe'){
      const ticket=cmd.key
      transcribe(cmd.wav,(text,error)=>{if(panel===p&&!closed)post({kind:'transcribed',key:ticket,text,error})})
      return
     }
     if(cmd.kind==='pause'||cmd.kind==='continue'){
       if(guide||cmd.sid!==task.sid||!cmd.runId||cmd.runId!==task.runId)return
       if(cmd.kind==='pause')task.pause(cmd.reason)
       else task.continueRun(cmd.runId,cmd.automatic===true)
       return
     }
     if(cmd.kind==='takeover'){
       // A preference change can rotate the session while the send ACK is in flight.
       const matchingSend=cmd.key&&cmd.key===lastSend?.key&&cmd.sid===lastSend.sid&&task===lastSend.task&&task.runId===lastSend.runId
       if(!matchingSend&&(cmd.sid!==task.sid||(cmd.runId&&cmd.runId!==task.runId)))return
       guide?.abort();guide=null
       settle(null,'已取消发送')
  task.stop(true);task.state('已接管 · 自动操作已停止');task.prewarm()
       return
     }
     if(cmd.kind==='answer'){task.answer(cmd);return}
     if(cmd.kind==='replace'){
       const matches=requestModel ? cmd.replaces && cmd.replaces===requestModel.ticket
         : task.busy && (cmd.replaces ? cmd.replaces===lastSend?.key && lastSend.task===task && lastSend.runId===task.runId : cmd.runId && cmd.runId===task.runId)
       if(!cmd.key||!cmd.text?.trim()||cmd.sid!==task.sid||guide||task.questions.length||task.paused||!matches){
         post({kind:'ack',key:cmd.key,error:'当前任务已变化 · 请重说'});return
       }
       settle(null,'已按新指令取消发送')
       const wasRunning=task.busy&&task.prompted
       if(task.busy)task.stop(true)
       cmd={...cmd,kind:'send',replacing:wasRunning,text:'用户纠正了刚才的指令，停止旧目标，按这句执行：'+cmd.text}
     }
     if(task.paused&&cmd.kind==='send'){
       post({kind:'ack',key:cmd.key,error:'请先继续或结束暂停的任务'});return
     }
     if((cmd.kind==='steer'||cmd.kind==='interrupt')&&(task.paused||(cmd.runId&&cmd.runId!==task.runId))){
       post({kind:'ack',key:cmd.key,error:'任务已切换 · 旧指令已取消'});return
     }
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
       if(!requestModel&&!task.busy&&!task.paused&&!task.questions.length&&!guide&&cmd.sid===task.sid){
         const exact=exactControl(cmd)
         if(exact){ack(exact);return}
       }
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
         task.send(preference+cmd.text,quickChoice(model,cmd.text,cmd.fast),cmd.replacing===true)
         lastSend={sid:cmd.sid,key:cmd.key,task,runId:task.runId}
       })
       return
     }
     post({kind:'ack',key:cmd.key,error})
     if(error)return

  if(cmd.kind==='stop'){task.stop();task.state('已停止 · 上下文已保留');task.prewarm()}
      else reset('就绪')
   })
 }
  // 宿主语音是可选增强：探测/挂载失败只记日志、回报 degraded，面板落回本地识别；
  // 不把宿主私有模块写进 cordis.patch.yml，插件卡片不会因此显示「异常」。
  function speechNotice(){
   const s=speechBridgeState()
   return {kind:'asr',cloud:s.phase==='ready'&&Boolean(speechService()),degraded:s.phase==='degraded',reason:s.reason||''}
  }
  void mountSpeech(ctx,s=>{
   if(s.phase==='degraded')log('speech-degraded '+s.reason)
   else if(s.phase==='ready')log('speech-ready')
   if(panel&&!closed&&(s.phase==='degraded'||s.phase==='ready'))post(speechNotice())
  })
  log('sidebar-ready')
  // 轻量包不带识别运行时：缺 voice/ 就后台拉一次语音包，失败只写日志，绝不阻塞浮窗。
  // 2.4 起同时检查 SenseVoice 模型：老用户装着 2.3 的 Whisper 包时也会补拉一次。
  const hasPython=statSync(join(dir,'voice','runtime','python.exe'),{throwIfNoEntry:false})
  const hasSense=statSync(join(dir,'voice','sensevoice','model.int8.onnx'),{throwIfNoEntry:false})
  const voiceOptedOut=()=>statSync(join(home,'skydive-private','no-voice-pack'),{throwIfNoEntry:false})!==undefined
  const voiceReady=()=>Boolean(statSync(join(dir,'voice','runtime','python.exe'),{throwIfNoEntry:false})&&statSync(join(dir,'voice','sensevoice','model.int8.onnx'),{throwIfNoEntry:false}))
  if((!hasPython||!hasSense)&&!voiceOptedOut()){
   // 主动兜底：断网或连接被掐断时 half 文件留在磁盘上，下次自动续传；这里按 1→2→4→8→16→30 分钟退避重试，
   // 装好或用户写了 no-voice-pack 就停。全程后台，失败只写日志，不阻塞浮窗。
   const runVoice=async()=>{
    let wait=60000
    for(let i=0;i<24;i++){
     if(voiceOptedOut()||voiceReady())return
     try{
      const force=hasPython&&Boolean(statSync(join(dir,'voice','runtime','python.exe'),{throwIfNoEntry:false}))
      const r=await ensureVoicePack(dir,{force,log:line=>log('voice-pack '+line)})
      log('voice-pack '+r.status+(r.detail?' '+r.detail:''))
      if(r.status!=='failed'||r.detail==='busy')return
     }catch(e){log('voice-pack error '+(e?.message||e))}
     await new Promise(r=>setTimeout(r,wait))
     wait=Math.min(wait*2,30*60000)
    }
   }
   void runVoice()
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
      if(requestModel)return ok({active:true,ticket:requestModel.ticket,...snapshot()})
      // 变化发生在「上一条 wait 刚回来、这一条还没挂上」的空隙里：立刻回，别让它白等到超时。
      if(currentPhase()!==seenPhase)return ok({active:true,...snapshot()})
      waiter?.({active:false})
      return new Promise(resolve=>{
        const cancel=()=>finish({active:false})
        const timeout=setTimeout(()=>finish({active:true,...snapshot()}),WAIT_MS)
        function finish(value){
          clearTimeout(timeout);signal.removeEventListener('abort',cancel)
          if(waiter===finish)waiter=null
          resolve(ok(value))
        }
        waiter=finish
        if(signal.aborted)cancel();else signal.addEventListener('abort',cancel,{once:true})
      })
    }
    if(p.op==='warm'&&active&&visible){
      let choice=p.model
      if(choice===null)try{choice=defaultSelection()}catch{}
      if(choice?.provider&&choice.model)task.warm(choice)
    }
    if(p.op==='selection'&&active&&requestModel&&requestModel.ticket===p.ticket){
      let choice=p.model
      if(choice===null)try{choice=defaultSelection()}catch{}
      const invalid=p.unavailable||!choice?.model||!choice.provider
      settle(choice,invalid?'当前模型还未就绪，请稍后重试':'')
    }
    if(['show','hide','exit'].includes(p.op))control(p.op)
    return ok({...snapshot(),active:!!panel&&owner===p.client})
  }
  ctx.effect(()=>ctx.connection.rpc.handle('/skydive',handler),'skydive rpc')
 ctx.effect(()=>()=>{closed=true;guide?.abort();guide=null;release();clearInterval(timer);task?.close();panel?.stdin.end();log('unloaded')},'skydive panel')
}
