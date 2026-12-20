// 真机冒烟：启动 asr.py，开 stream，安静 5 秒，收 stream，检查协议顺序。
import {spawn} from 'node:child_process'
import {readFileSync} from 'node:fs'
import {join} from 'node:path'
import {homedir} from 'node:os'

const py=readFileSync(join(homedir(),'.dsh','skydive-private','python.txt'),'utf8').trim()
const p=spawn(py,['-I','-B','-u','-X','utf8','asr.py'],{cwd:join(import.meta.dirname,'..')})
const lines=[]
p.stdout.on('data',chunk=>{
 for(const line of String(chunk).split('\n'))if(line.trim()){lines.push(line);console.log('OUT',line.slice(0,180))}
})
let err=''
p.stderr.on('data',c=>{err=(err+String(c)).slice(-800)})
p.on('exit',code=>{
 const kinds=lines.map(l=>{try{return JSON.parse(l).kind}catch{return 'bad'}})
 const stopped=kinds.includes('state')&&lines.some(l=>{try{return JSON.parse(l).listening===false}catch{return false}})
 const ok=code===0&&kinds.includes('ready')&&kinds.includes('state')&&stopped&&kinds.filter(k=>k==='final').length===0
 console.log('kinds',JSON.stringify(kinds))
 if(!ok)console.log('stderr',err||'(empty)')
 console.log(ok?'RESULT stream-ok':'RESULT stream-failed exit='+code)
 process.exit(ok?0:1)
})
p.stdin.write('stream\n')
setTimeout(()=>p.stdin.write('finish\n'),5000)
// 收流之后进程会留在原地等下一句（保持暖态），协议对了就主动结束。
setTimeout(()=>{
 const kinds=lines.map(l=>{try{return JSON.parse(l).kind}catch{return 'bad'}})
 const ok=kinds.includes('ready')&&kinds.filter(k=>k==='final').length===0&&lines.some(l=>{try{return JSON.parse(l).listening===false}catch{return false}})
 console.log('RESULT',ok?'stream-ok (worker kept warm)':'timeout')
 p.kill();process.exit(ok?0:2)
},12000)