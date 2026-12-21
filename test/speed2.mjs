// 验证「回合结束/停止后预热」是否真的把 8 秒冷启动藏起来了。
//   $env:ELECTRON_RUN_AS_NODE=1
//   & "$env:LOCALAPPDATA\Programs\DeepSeek Harness\DeepSeek Harness.exe" test/speed2.mjs
import {DesktopTask} from '../desktop.mjs'
import {prepare} from '../config.mjs'

const choice=prepare(undefined)
const now=()=>Number(process.hrtime.bigint()/1000000n)
let t0=now(),phase='warm',sentAt=0,replies=0
const out={}

const task=new DesktopTask(m=>{
 if(m.kind!=='state')return
 if(m.status==='执行中断'){console.log('FAILED '+m.reply);process.exit(1)}
 if(phase==='warm'&&m.status==='就绪'){
  phase='turn1';out.cold=now()-t0;sentAt=now();task.send('只回 OK');return
 }
 if(replies===0&&m.reply&&/OK/i.test(m.reply)){
  replies++;out.turn1=now()-sentAt
  phase='cooling'
  task.stop(true);task.prewarm()
  setTimeout(()=>{phase='turn2';sentAt=now();task.send('只回收到')},10000)
  return
 }
 if(replies===1&&m.reply&&m.reply.includes('收到')){
  replies++;out.turn2=now()-sentAt
  task.close()
  setTimeout(()=>{console.log('TIMES '+JSON.stringify(out));process.exit(0)},200)
 }
},{...choice},s=>console.error('LOG '+s))

task.warm(choice)
setTimeout(()=>{console.log('TIMEOUT '+JSON.stringify({phase,replies,...out}));process.exit(2)},150000)
