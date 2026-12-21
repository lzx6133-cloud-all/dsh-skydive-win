// 端到端耗时探针：冷启动、首句延迟、以及「打开X」快速通道的决策耗时。
// 需要宿主已配好可用模型：
//   $env:ELECTRON_RUN_AS_NODE=1
//   & "$env:LOCALAPPDATA\Programs\DeepSeek Harness\DeepSeek Harness.exe" test/speed.mjs
import {DesktopTask} from '../desktop.mjs'
import {prepare} from '../config.mjs'
import {appArguments, instantApp, policy} from '../instant.mjs'

const choice=prepare(undefined)
const marks={}
const now=()=>Number(process.hrtime.bigint()/1000000n)
const t0=now()
marks.spawn=t0

// 快速通道本身不该有任何 IO：把生成程序的时间量出来，作为下限参考。
const q=policy+'\n用户指令：打开记事本'
const r0=now()
const hit=instantApp(q)
const args=appArguments(hit||'记事本')
marks.instantDecision=now()-r0
marks.instantHit=Boolean(hit)
marks.instantArgsBytes=args.length

const finish=(code,note)=>{
  const total=now()-t0
  console.log('RESULT '+note)
  console.log('TIMES '+JSON.stringify({...marks,total}))
  process.exit(code)
}

let ready=false,replied=false
const task=new DesktopTask(m=>{
  if(m.kind!=='state')return
  if(m.status==='执行中断'){console.log('FAILED '+m.reply);finish(1,'failed')}
  if(!ready&&(m.status==='就绪'||m.status==='正在处理…')){
    if(m.status==='就绪'){marks.ready=now()-t0;ready=true;send()}
    return
  }
  if(ready&&!replied&&m.reply){replied=true;marks.reply=now()-t0;task.close();setTimeout(()=>finish(0,'ok'),200)}
},{...choice},s=>console.error('LOG '+s))

function send(){
  marks.promptAt=now()-t0
  task.send('只回两个字：收到')
}

task.warm(choice)
setTimeout(()=>finish(2,'timeout ready='+ready+' replied='+replied),120000)
