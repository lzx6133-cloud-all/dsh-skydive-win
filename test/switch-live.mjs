// Test with an incompatible effort followed by the second model's default.
import {DesktopTask} from '../desktop.mjs'
import {defaultSelection} from '../config.mjs'
import assert from 'node:assert/strict'
const first=defaultSelection(),second={provider:first.provider,model:process.argv[2]}
assert.ok(second.model,'pass the second model id')
let step=0
const task=new DesktopTask(m=>{
 if(m.kind!=='state'||m.busy||!m.reply)return
 console.log(step,m.status,m.model,m.reply.slice(0,100))
 assert.equal(task.sid,sid)
 switch(step++){
 case 0:
  assert.match(m.reply,/OK/i)
  setImmediate(()=>task.send('不要调用工具，只回复 OK',{...second,reasoningEffort:'max'}))
  break
 case 1:
  assert.match(m.reply,/does not support reasoning effort/)
  setImmediate(()=>task.send('上轮记住的数字是多少？不调用工具，只回数字。',second))
  break
 case 2:
  assert.equal(m.reply.trim(),'8532')
  task.close()
  clearTimeout(timer)
  console.log('model switch and recovery OK')
 }
},first)
const sid=task.sid
const timer=setTimeout(()=>{task.close();process.exitCode=1},130000)
task.send('联调测试，记住数字 8532，不调用工具，只回复 OK。')
