// 真机端到端：长任务执行中插入补充指令，验证 agent.steer 走通、回复里真的包含新要求。
//   $env:ELECTRON_RUN_AS_NODE=1; & "$env:LOCALAPPDATA\Programs\DeepSeek Harness\DeepSeek Harness.exe" test/e2e-steer.mjs
import {DesktopTask} from '../desktop.mjs'
import {prepare} from '../config.mjs'

const {model,provider,reasoningEffort}=prepare(undefined)
const started=Date.now()
let steered=false,turnDone=false
const finish=(code,note)=>{console.log('RESULT',note,'in',Math.round((Date.now()-started)/1000)+'s');process.exit(code)}

const task=new DesktopTask(m=>{
 if(m.kind!=='state')return
 console.log('STATE',m.status,'busy='+m.busy,'reply='+String(m.reply||'').length+'ch')
 if(m.status==='执行中断'){console.log('FAILED',m.reply);console.log('STDERR',task.stderr);finish(1,'failed')}
 if(!steered&&Date.now()-started>800&&task.busy){
  steered=true
  const ok=task.steer('补一条硬要求：最后一行只写"舵令已生效"，然后再写一个数字 7391。')
  console.log('steer accepted',ok,'sid',task.sid)
  if(!ok){finish(1,'steer rejected');return}
 }
 if(m.reply&&/7391/.test(m.reply)&&!turnDone){
  turnDone=true
  console.log('reply',JSON.stringify(m.reply.slice(-80)))
  finish(0,'steer-visible')
 }
},{model,provider,reasoningEffort},s=>console.error('LOG',s))

task.warm({model,provider,reasoningEffort})
const deliver=task.onMessage.bind(task)
task.onMessage=(msg,p)=>{if(msg&&msg.op==='steer')console.log('ACK',JSON.stringify(msg));return deliver(msg,p)}
task.send('用 bash 依次 echo 10 到 1，每行一个数字，全部执行完再总结。')
setTimeout(()=>{console.log('TIMEOUT status=',task.status,'busy=',task.busy,'reply=',JSON.stringify(String(task.reply).slice(-200)));finish(2,'timeout steered='+steered)},120000)
