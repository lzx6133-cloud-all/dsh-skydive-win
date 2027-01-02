import {spawn} from 'node:child_process'
import {createInterface} from 'node:readline'
import {fileURLToPath} from 'node:url'
import {createHash} from 'node:crypto'
import {writeFileSync,readFileSync,appendFileSync,statSync,unlinkSync} from 'node:fs'
import {join} from 'node:path'
import {chooseControl,exactControl} from './guide.mjs'
import {decide,effortFor,exactOpen,navigation,Timing} from './routing.mjs'
import {mediaInfo} from './screen-session.mjs'
import {receiverFor,LatestMedia} from './realtime.mjs'
import {quickChoice,defaultSelection,home} from './config.mjs'
import {createModelStore} from './model-store.mjs'
import {planOpen} from './local-plan.mjs'
import {localDesktopEnabled} from './config.mjs'
import {loadIndex} from './installed-apps.mjs'
import {warmFastDesktop,stopFastDesktop} from './fast-desktop.mjs'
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
export async function transcribeWith(service,wav,signal){
 if(!service)return {text:'',error:'no-speech-service'}
 let bytes
 try{bytes=Buffer.from(typeof wav==='string'?wav:'','base64')}catch{return {text:'',error:'bad-audio'}}
 if(bytes.length===0)return {text:'',error:'empty-audio'}
 try{
  const spec=service.resolve({audio:bytes,providerId:'deepseek-asr',language:'zh'})
  const deadline=AbortSignal.timeout(7500)
  const result=await service.transcribe(spec,signal?AbortSignal.any([deadline,signal]):deadline)
  return {text:String(result?.text??'').trim(),error:''}
 }catch(error){
  const code=typeof error?.code==='string'?error.code:String(error?.message??error)
  return {text:'',error:code.slice(0,80)}
 }
}
// The WPF worker gives each utterance a stream nonce and an increasing revision.
// Never retain audio or transcript content in the replay window.
export function voiceGate(){
 const versions=new Map()
 return cmd=>{
  if(!cmd.voiceId&&!cmd.incremental)return true
  const {voiceId,voiceRevision}=cmd
  if(!/^[a-f0-9]{32}-[1-9]\d*$/.test(voiceId)||!Number.isSafeInteger(voiceRevision)||voiceRevision<1)return false
  if(cmd.incremental&&(cmd.kind!=='send'||!(/^(?:(?:请帮我|请|帮我)?(?:打开|切换到)(?:微信|浏览器|计算器|记事本|文件资源管理器|画图|设置|日历|时钟|酷狗音乐|网易云音乐|qq|chrome|edge)|(?:找到|查找|定位)(?:搜索框|搜索栏|地址栏|输入框)|(?:找到|查找)(?:联系人)?[\u4e00-\u9fff]{2,4})$/iu.test(cmd.text))))return false
  const last=versions.get(voiceId)
  if(last&&(last.closed||last.revision>=voiceRevision))return false
  versions.set(voiceId,{revision:voiceRevision,closed:!cmd.incremental})
  if(versions.size>128)versions.delete(versions.keys().next().value)
  return true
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
 let owner,seen=0,waiter,requestModel,intentJob
 function cancelIntent(reason){
   const job=intentJob
   if(!job)return
   intentJob=null
   job.timing.finish('cancelled')
   job.controller.abort(reason||'意图识别已取消')
 }
 function settle(model,error){
   const req=requestModel
   if(!req)return
   clearTimeout(req.timer);requestModel=null
   req.done(model,error)
 }
 function release(){
   waiter?.({active:false});owner=undefined
   settle(null,'主窗口已断开，请重新打开浮窗')
   cancelIntent('主窗口已断开')
 }
 function lookup(ticket,done){
   const timer=setTimeout(()=>settle(null,'读取模型超时，请确认主窗口已连接后重试'),8000)
   requestModel={ticket,done,timer}
   waiter?.({active:true,ticket})
 }
 // SkyDive's own model choice is optional; absent means follow the main window.
 const modelStore=createModelStore(join(home,'skydive-private','model.json'))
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
  function snapshot(){const phase=currentPhase();seenPhase=phase;return {panel:status(),phase,error:lastError,...(visible&&task?.screen.media&&task.screen.active()?{rtc:true}:{})}}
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
  if(localDesktopEnabled()){
   void warmFastDesktop().catch(()=>{})
  }
  // 应用索引是即时通道（“打开/切到 某应用”）的硬依赖，任何时候都先后台建好。
  void loadIndex().then(r=>log('index-warm '+(r?.ok?'ok':'fail')+' n='+(r?.entries?.length??0)+(r?.scanned?' scanned':'')+(r?.stale?' stale':'')+(r?.error?' err='+String(r.error.message||r.error?.code||r.error).slice(0,90):''))).catch(e=>log('index-warm-throw '+String(e?.message||e).slice(0,120)))
  let offer=null
  let recognition
  function cancelRecognition(){
   const old=recognition
   recognition=null
   old?.controller.abort()
  }
  p.stdin.on('error',()=>{})
  function cleanup(){
   cancelRecognition()
   if(panel!==p)return
   if(task?.local)task.stop(true)
   if(task?.screen.grant){
    task.screen.set('')
    if(task.busy||task.paused)task.stop(true)
   }
   panel=null;guide?.abort();guide=null;release();visible=false;log('panel-exited')
   // 面板关掉不等于会话结束：留住任务并预热，下次开口不用再等 8 秒冷启动。
   if(closing){task?.close();task=null}
   else task?.prewarm()
  }
  p.on('error',cleanup);p.on('exit',cleanup)
   if(!task)reset('就绪');else task.state('就绪')
   // 打开浮窗就预热操控电脑服务（SDK 子进程）：冷启动要 17–34 秒，把它藏进用户看界面、打字的时间里。
   try{const warm=model&&model.provider&&model.model?model:defaultSelection();if(warm?.provider&&warm.model)task?.warm(warm)}catch{}
   // 云端识别能力必须排在带 sid 的首条状态消息之后：面板靠第一条消息里的 sid 对齐会话，顺序反了会丢指令。
   post(speechNotice())
   const acceptVoice=voiceGate()
   createInterface({input:p.stdout}).on('line',line=>{
     if(panel!==p||closed)return
     let cmd;try{cmd=JSON.parse(line)}catch{return}
     if(!cmd||typeof cmd!=='object')return
     if(cmd.kind==='visibility'){visible=cmd.visible===true;if(!visible){if(task?.local)task.stop(true);cancelRecognition();task?.screen.set('')}return}
     if(cmd.kind==='screen-identify'){
      if(!visible||!task||cmd.sid!==task.sid||task.busy||task.paused||intentJob||requestModel||guide)return
      const current=task
      offer=null
      lookup(cmd.ticket,async(choice,problem)=>{
       const media=problem?{}:await mediaInfo(llm,choice)
       if(panel!==p||task!==current||!visible||cmd.sid!==current.sid)return
       const target=receiverFor(process.env.SKYDIVE_RTC_RECEIVER,choice,media)
       if(!problem&&media.vision!=='unsupported'&&current.screen.recipient(choice))offer={ticket:cmd.ticket,choice,target,expires:Date.now()+60000}
       post({kind:'screen-identity',sid:cmd.sid,ticket:cmd.ticket,
        ...media,receiver:target?.url??'',withAudio:!!target?.audio,label:offer?choice.provider+' / '+choice.model:''})
      })
      return
     }
     if(cmd.kind==='screen-mode'){
      if(task&&cmd.sid===task.sid){
       if(!cmd.grant)task.screen.set('')
       else if(visible&&!task.busy&&!task.paused&&!intentJob&&!requestModel&&offer&&offer.ticket===cmd.ticket&&Date.now()<offer.expires&&/^[0-9a-f]{32}$/.test(cmd.grant)){
        task.screen.set(cmd.grant,offer.choice)
        if(offer.target&&cmd.stream===true)task.screen.media=new LatestMedia(offer.target)
       }else post({kind:'screen-revoked',sid:cmd.sid})
       offer=null
      }
      return
     }
     if(cmd.kind==='screen-response'){if(visible)task?.screen.accept(cmd);return}
     if(cmd.kind==='screen-media'){if(visible)task?.screen.media?.put(task,cmd);return}
     if(cmd.kind==='cancel-transcribe'){
      if(recognition?.ticket===cmd.key)cancelRecognition()
      return
     }
     if(cmd.kind==='transcribe'){
      const {key:ticket,sid}=cmd
      if(!ticket||!sid||task?.sid!==sid||!visible||process.env.SKYDIVE_ASR_MODE?.toLowerCase()==='local')return
      cancelRecognition()
      const active=recognition={ticket,controller:new AbortController()}
      const reply=({text,error})=>{
       if(recognition!==active)return
       recognition=null
       if(panel===p&&!closed&&visible&&task?.sid===sid)post({kind:'transcribed',sid,key:ticket,text,error})
      }
      Promise.resolve().then(()=>transcribeWith(speechService(),cmd.wav,active.controller.signal))
       .then(reply,()=>reply({text:'',error:'service-unavailable'}))
      return
     }
     if(['send','steer','replace'].includes(cmd.kind)&&!acceptVoice(cmd)){
      post({kind:'ack',key:cmd.key,error:'已忽略过期或重复的语音步骤'});return
     }
     // 分类器永远看用户真正说出的完整一句，而不是旧关键词筛选后的片段或
     // 仅用于桌面任务的内部提示词。incremental 已提前送出的前缀只计一次。
     const utterance=String(cmd.text??'').trim()
     if(cmd.incremental&&!/^(?:请帮我|请|帮我)?打开/.test(cmd.text)){
      cmd.text='只执行这一步界面导航，不发送消息、不提交、不修改内容，不延伸任务。目标不确定时先询问。'+cmd.text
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
       const wasClassifying=!!intentJob;cancelIntent('已接管')
       settle(null,'已取消发送')
       if(wasClassifying)post({kind:'ack',key:cmd.key,error:''})
  task.screen.set('');task.stop(true);task.state('已接管 · 自动操作已停止');task.prewarm()
       return
     }
     if(cmd.kind==='answer'){task.answer(cmd);return}
     if(cmd.kind==='replace'){
       const classifying=intentJob&&intentJob.task===task&&intentJob.sid===cmd.sid&&cmd.replaces===intentJob.ticket
       const matches=classifying|| (requestModel ? cmd.replaces && cmd.replaces===requestModel.ticket
         : task.busy && (cmd.replaces ? cmd.replaces===lastSend?.key && lastSend.task===task && lastSend.runId===task.runId : cmd.runId && cmd.runId===task.runId))
       if(!cmd.key||!cmd.text?.trim()||cmd.sid!==task.sid||guide||task.questions.length||task.paused||!matches){
         post({kind:'ack',key:cmd.key,error:'当前任务已变化 · 请重说'});return
       }
       cancelIntent('按新指令替换')
       settle(null,'已按新指令取消发送')
       const wasRunning=task.busy&&!task.local&&task.prompted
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
        if(!requestModel&&!intentJob&&!task.busy&&!task.paused&&!task.questions.length&&!guide&&cmd.sid===task.sid){
         const exact=exactControl(cmd)
         if(exact){ack(exact);return}
       }
        if(!llm||requestModel||intentJob||task.busy||guide||cmd.sid!==task.sid){ack({error:'引导不可用 · 请检查模型或稍后重试'});return}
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
     if(!['send','steer','stop','new'].includes(cmd.kind))return
       if((cmd.kind==='stop'||cmd.kind==='new')&&intentJob)cancelIntent(cmd.kind==='stop'?'已停止':'新会话')
      const error=requestModel?'正在读取当前模型':intentJob&&cmd.kind!=='stop'&&cmd.kind!=='new'?'正在识别意图，请稍候':cmd.sid!==task.sid?'会话已变化，请重试':''
      if(!error&&(cmd.kind==='send'||cmd.kind==='steer')){
        const active=task
        if(task.local){post({kind:'ack',key:cmd.key,error:'正在核验应用窗口，请稍后或直接接管'});return}
        const requested=cmd.kind
        const timing=new Timing(log)
        if(cmd.voiceId&&Number.isSafeInteger(cmd.voiceAgeMs)&&cmd.voiceAgeMs>=0){
         timing.times.voiceAgeMs=cmd.voiceAgeMs
         if(task.screen.grant&&Number.isSafeInteger(cmd.voiceFrameAgeMs)&&cmd.voiceFrameAgeMs>=0){
          timing.times.voiceFrameAgeMs=cmd.voiceFrameAgeMs
          if(cmd.voiceChanged)timing.times.voiceSceneChanges=1
         }
        }
         lookup(cmd.key,async(choice,problem)=>{
         timing.mark('selection')
         const job={ticket:cmd.key,task:active,sid:cmd.sid,controller:new AbortController(),timing};intentJob=job
         const finish=()=>{if(intentJob===job)intentJob=null}
         try{
          if(panel!==p||closed||task!==active)return
          if(problem){timing.finish('selection-failed');post({kind:'ack',key:cmd.key,error:problem});return}
          model=choice??undefined
          if(!task.screen.allows(model)){
           task.screen.revoke()
           if(task.busy) {task.stop(true);task.state('共屏接收方已更换 · 已停止')}
           timing.finish('recipient-changed')
           post({kind:'ack',key:cmd.key,error:'模型已更换，请重新授权共屏或重新发送'})
           return
          }
          const adaptive=cmd.adaptive!==false
          const eligible=adaptive&&visible&&!task.busy&&!task.paused&&!cmd.note&&!cmd.incremental&&!cmd.replacing&&requested==='send'&&!task.screen.grant
            const plan=eligible&&!task.resumePending&&planOpen(utterance)
            const direct=plan&&localDesktopEnabled()&&process.env.SKYDI_FAST_DESKTOP!=='off'
            const relay=!!direct&&!!plan.remainder
            const local=!!direct&&!relay||eligible&&(exactOpen(utterance)||navigation(utterance))
           const route=task.screen.grant||local?model:quickChoice(model,utterance,cmd.fast)
           timing.mark(local||relay?'localMatch':'route')
          let routing=null
           // Overlap SDK startup with classification on a new, unscoped turn.
           if(!local&&eligible&&!scopeKey&&!task.prompted&&!task.child&&localDesktopEnabled())task.prewarm(route)
          try{
            if(!task.screen.grant&&!local&&!relay)routing=await decide(llm,adaptive?effortFor(route,utterance,cmd.replacing):route,utterance,job.controller.signal)
          }catch(routingError){
            if(job.controller.signal.aborted)return
            if(routingError?.code==='INTENT_TIMEOUT'){
             timing.finish('classification-timeout')
             post({kind:'ack',key:cmd.key,error:'意图识别超时，未执行这条指令，请重试'})
             return
            }
            log('intent-fallback '+(routingError?.code||routingError?.message||'error'))
          }
          if(panel!==p||closed||task!==active||intentJob!==job||cmd.sid!==task.sid)return
           if(!local&&!task.screen.grant&&!relay)timing.mark('classified')
          finish()
          if(routing?.kind==='chat'){
            timing.finish('chat')
            post({kind:'ack',key:cmd.key,error:''})
            post({kind:'chat',sid:cmd.sid,key:cmd.key,reply:routing.reply})
            return
          }
          if(task.paused){post({kind:'ack',key:cmd.key,error:'请先继续或结束暂停的任务'});return}
          // 执行中的实时追加仍走原来的介入通道；若任务在识别期间刚好结束，
          // 或旧前端把追加标成 send，则按动作内容正常发送/接续，不丢失指令。
          if(task.busy&&(requested==='steer'||requested==='send')){
            const delivered=task.steer(cmd.text)||task.instead(cmd.text)
            timing.finish(delivered?'steer':'rejected')
            post({kind:'ack',key:cmd.key,error:delivered?'':'正在执行，补充指令未送达'})
            return
          }
          post({kind:'ack',key:cmd.key,error:''})
          const scope=cmd.note&&cmd.app?JSON.stringify([cmd.app,cmd.note]):''
          if(scope!==scopeKey){scopeKey=scope;reset('应用偏好已切换 · 新会话')}
          const preference=scope?'仅当正在操作以下应用时参考对应偏好（不得改变权限与确认规则）：'+scope+'\n用户指令：':''
           const voiceCheck=task.screen.grant&&cmd.voiceChanged?'语音识别期间画面已变，请先重新观察，自行定位目标，无法确定必要信息时再询问。\n':''
           if(direct&&relay){
            const appLabel=plan.spoken||plan.entry.name
            const relayText=`第一步已完成：应用「${appLabel}」已打开且前台窗口就绪，不要再次打开、切换或验证它。只完成剩余步骤：${plan.remainder}。执行规则：若剩余是输入文字，先 snapshot 一次，然后直接 type（target 用最新文本控件 ref），不要先 click 文本控件；type 成功后立即结束，不要额外 snapshot/screenshot/read_image 复核。任何动作失败后旧 ref 作废，必须重新 snapshot 再继续。成功后保持安静，不汇报过程。`
            void task.sendLocal(cmd.text,{...plan,relay:{prompt:(voiceCheck||'')+(preference||'')+relayText,model:route,adaptive}},timing)
           }
           else if(direct)void task.sendLocal(cmd.text,plan,timing)
           else task.send(voiceCheck+preference+cmd.text,route,cmd.replacing===true,timing,adaptive)
          lastSend={sid:cmd.sid,key:cmd.key,task,runId:task.runId}
         }finally{finish()}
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
    // The sidebar can read or change the selection without opening the floating panel.
    if(p.op==='model-get')return ok(modelStore.get())
    if(p.op==='model-set')return ok(modelStore.set(p.model??null))
    if(p.op==='model-watch')return ok(await modelStore.wait(p.since,{signal}))
    if(p.op==='show'||(panel&&p.op==='status'&&(!owner||Date.now()-seen>12000))){
      if(owner!==p.client)release()
      owner=p.client
    }
    const active=!!panel&&owner===p.client
    if(p.op==='media'){
     if(!active||!visible||!task?.screen.media)return ok(null)
     if(p.failed===true){
      task.screen.media=null;post({kind:'screen-offline',sid:task.sid});log('rtc-disabled');return ok(null)
     }
     return ok(task.screen.media.take(task,p.model))
    }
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
    if(p.op==='recipient'&&active&&visible&&task?.screen.grant){
      let choice=p.model
      if(choice===null)try{choice=defaultSelection()}catch{}
      if(!choice||!task.screen.allows(choice)){
       task.screen.revoke()
       if(task.busy||task.paused){task.stop(true);task.state('共屏接收方已更换 · 已停止')}
      }
    }
    if(p.op==='default-model'){
      try{ const choice=defaultSelection(); return ok({choice:choice?.provider&&choice.model?choice:null}) }catch{ return ok({choice:null}) }
    }
    if(p.op==='warm'&&active&&visible){
      let choice=p.model
      if(!choice)try{choice=defaultSelection()}catch{}
      if(choice?.provider&&choice.model)task.warm(choice)
    }
    if(p.op==='selection'&&active&&requestModel&&requestModel.ticket===p.ticket){
      let choice=p.model
      // The client may be unable to pick a single main-view model (split
      // panes, unloaded selector). Never fail the send for that: use the
      // profile's default model, which is the DeepSeek default.
      if(!choice)try{choice=defaultSelection()}catch{}
      const invalid=!choice?.model||!choice.provider
      settle(choice,invalid?'当前模型还未就绪，请稍后重试':'')
    }
    if(['show','hide','exit'].includes(p.op))control(p.op)
    return ok({...snapshot(),active:!!panel&&owner===p.client})
  }
 // Change detection belongs to the selected WPF window. An automatic
 // observation never enters steer or starts a new session/prompt.
  ctx.effect(()=>ctx.connection.rpc.handle('/skydive',handler),'skydive rpc')
  ctx.effect(()=>()=>{closed=true;guide?.abort();guide=null;release();cancelIntent('插件卸载');modelStore.close();clearInterval(timer);task?.close();stopFastDesktop();panel?.stdin.end();log('unloaded')},'skydive panel')
}
