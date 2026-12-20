// Manual UI smoke test. No microphone or model is started.
import {spawn} from 'node:child_process'
import {createInterface} from 'node:readline'
import {resolve} from 'node:path'
const dir=resolve(process.argv[2]||'.')
const child=spawn(resolve(dir,'HarnessPanel.exe'),['--plugin'],{cwd:dir,stdio:['pipe','pipe','ignore']})
const post=m=>child.stdin.write(JSON.stringify(m)+'\n')
const state={kind:'state',sid:'fixture',title:'界面测试',model:'demo',reply:'',steps:2}
const timer=setTimeout(()=>post({kind:'control',op:'exit'}),120000)
child.on('exit',()=>clearTimeout(timer))
post({...state,status:'正在点击',busy:true,activity:{icon:'click',label:'演示 · 点击 (125, 86)',step:2}})
createInterface({input:child.stdout}).on('line',line=>{
 const m=JSON.parse(line)
 if(m.kind==='takeover'){
  console.log('takeover',m.sid)
  post({...state,status:'已接管 · 自动操作已停止',busy:false})
  setTimeout(()=>child.stdin.end(),2500)
 }
})
