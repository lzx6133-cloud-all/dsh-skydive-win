// 真机端到端：发一句 → 停止 → 再发一句，验证 session/resume 接回同一段上下文。
// 需要主程序已配好可用模型；运行方式：
//   $env:ELECTRON_RUN_AS_NODE=1; & "$env:LOCALAPPDATA\Programs\DeepSeek Harness\DeepSeek Harness.exe" test/e2e-live.mjs
import {DesktopTask} from '../desktop.mjs'
import {prepare} from '../config.mjs'

const {model,provider,reasoningEffort}=prepare(undefined)
let turn1=false,turn2=false
const finish=(code,note)=>{console.log('RESULT',note);process.exit(code)}

const task=new DesktopTask(m=>{
 if(m.kind!=='state')return
 if(m.status==='执行中断'){console.log('FAILED',m.reply);finish(1,'failed')}
 if(!m.reply)return
 if(!turn1&&/OK/i.test(m.reply)){
  turn1=true
  console.log('turn1',JSON.stringify(m.reply.slice(0,60)),'sid',task.sid)
  task.stop(true)
  console.log('stopped, resume-flag',task.resume)
  setTimeout(()=>task.send('刚才让你记的数字是多少？只回数字。'),300)
  return
 }
 if(turn1&&!turn2&&m.reply.trim()==='417'){
  turn2=true
  console.log('turn2',JSON.stringify(m.reply.slice(0,60)),'sid',task.sid)
  task.close()
  setTimeout(()=>finish(0,'context-carried'),300)
 }
},{model,provider,reasoningEffort},s=>console.error('LOG',s))

task.warm({model,provider,reasoningEffort})
task.send('记住数字 417。只回一句 OK。')
setTimeout(()=>finish(2,'timeout turn1='+turn1+' turn2='+turn2),180000)
