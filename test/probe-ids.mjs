// 一次性探针：打印 SDK 子进程里第一条 session.event 的 sessionId，确认服务端认的会话 id。
import {spawn} from 'node:child_process'
import {readFileSync} from 'node:fs'
import {randomUUID} from 'node:crypto'
const cfg=JSON.parse(readFileSync(process.argv[2],'utf8'))
const child=spawn(cfg.node,[cfg.cli,'--profile',cfg.profile,'--patch',cfg.patchFile],{env:cfg.nodeEnv,stdio:['pipe','pipe','pipe','ipc']})
const sid='session-'+randomUUID()
let buf='',shown=0
const send=o=>child.stdin.write(JSON.stringify(o)+'\n')
child.stdout.on('data',d=>{
 buf+=String(d)
 let i
 while((i=buf.indexOf('\n'))>=0){
  const line=buf.slice(0,i);buf=buf.slice(i+1)
  if(!line.includes('session.event')||shown>=2)continue
  shown++
  const m=line.match(/"sessionId":"([^"]+)"/)
  console.log('EVENT sid:',m?m[1]:'(none)','| our sid:',sid)
 }
})
child.stderr.on('data',d=>{const t=String(d);if(t.includes('fatal'))console.log('STDERR',t.slice(0,200))})
const call=(id,method,params)=>send({jsonrpc:'2.0',id,method,params})
setTimeout(()=>call(1,'initialize',{protocolVersion:1,clientInfo:{name:'probe',version:'0'},capabilities:{}}),150)
setTimeout(()=>call(2,'session/prompt',{sessionId:sid,contentBlocks:[{type:'text',text:'用 bash 执行 sleep 6，然后回复 done。'}]}),900)
setTimeout(()=>{child.kill();process.exit(0)},9000)