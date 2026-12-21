import {test} from 'node:test'
import assert from 'node:assert/strict'
import {DesktopTask,fold} from '../desktop.mjs'

/** 假子进程：只记录写出去的 JSON-RPC 行，其余方法给空实现。 */
function harness(){
 const sent=[];const posted=[]
 const child={stdin:{writable:true,write(chunk){sent.push(JSON.parse(String(chunk).trim()))},end(){}},exitCode:null,kill(){}}
 const task=new DesktopTask(m=>posted.push(m),{provider:'demo',model:'demo-model'},()=>{})
 task.child=child
 return {task,sent,posted}
}
const reply=(sent,label)=>sent.find(x=>x.method===label)

test('ids 单调递增，响应按 label 归属',()=>{
 const {task,sent}=harness()
 task.rpc('init','initialize',{cwd:'C:/x'})
 assert.equal(sent.at(-1).id,1)
 task.handleLine(JSON.stringify({jsonrpc:'2.0',id:1,result:{}}))
 assert.equal(reply(sent,'session/prompt').id,2,'initialize 之后发 prompt')
 task.handleLine(JSON.stringify({jsonrpc:'2.0',id:2,result:{}}))
 assert.equal(reply(sent,'session/wait').id,3,'prompt 之后发 wait')
 task.handleLine(JSON.stringify({jsonrpc:'2.0',id:3,result:{}}))
 assert.equal(task.busy,false)
 assert.equal(task.status,'就绪')
})

test('第二轮请求不会复用旧 id',()=>{
 const {task,sent}=harness()
 task.ready=true
 task.send('第一句');task.handleLine(JSON.stringify({jsonrpc:'2.0',id:1,result:{}}))
 task.handleLine(JSON.stringify({jsonrpc:'2.0',id:2,result:{}}))
 task.handleLine(JSON.stringify({jsonrpc:'2.0',id:3,result:{}}))
 task.send('第二句')
 const prompts=sent.filter(x=>x.method==='session/prompt')
 assert.equal(prompts.length,2)
 assert.ok(prompts[1].id>prompts[0].id,'第二轮的 prompt 必须拿到更大的 id')
 assert.notEqual(prompts[0].id,prompts[1].id)
})

test('resume 失败回退到新会话而不是卡住',()=>{
 const {task,sent}=harness()
 task.ready=true;task.resume=true;task.prompted=true
 const oldSid=task.sid
 task.rpc('resume','session/resume',{sessionId:oldSid})
 task.handleLine(JSON.stringify({jsonrpc:'2.0',id:1,error:{code:'x',message:'unknown session'}}))
 assert.notEqual(task.sid,oldSid,'应换一个会话 id')
 assert.equal(task.resume,false)
 assert.ok(reply(sent,'session/prompt'),'回退后要真的发 prompt')
})

test('未知 id 的响应被忽略，不会误判为初始化完成',()=>{
 const {task}=harness()
 task.ready=false
 task.handleLine(JSON.stringify({jsonrpc:'2.0',id:99,result:{}}))
 assert.equal(task.ready,false)
})

test('resume 成功后必须真的继续发 prompt',()=>{
 const {task,sent}=harness()
 task.ready=true;task.resume=true
 task.rpc('resume','session/resume',{sessionId:task.sid})
 task.handleLine(JSON.stringify({jsonrpc:'2.0',id:1,result:{}}))
 assert.equal(task.resume,false)
 assert.ok(reply(sent,'session/prompt'),'resume 成功后要接着发 prompt，否则第二轮永远不开始')
})

test('长回复折叠且保留尾段',()=>{
 const {task,posted}=harness()
 task.ready=true
 const long='甲'.repeat(5000)
 task.handleLine(JSON.stringify({jsonrpc:'2.0',method:'session.event',params:{event:{type:'assistant/message',data:{message:{content:[{type:'text',text:long}]}}}}}))
 const state=posted.filter(m=>m.kind==='state').at(-1)
 assert.ok(state.reply.length<5000)
 assert.ok(state.reply.includes('已折叠'))
 assert.ok(fold('短').length===1)
})

test('提示词看门狗会收尾而不是一直转圈',async()=>{
 const {task,posted}=harness()
 task.ready=true
 task.send('会卡住的指令')
 task.arm(30)
 await new Promise(r=>setTimeout(r,120))
 const state=posted.filter(m=>m.kind==='state').at(-1)
 assert.equal(state.status,'执行中断')
 assert.match(state.reply,/没有响应/)
})

import {verifyPanel} from '../index.js'
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'

test('missing, broken and mismatched manifests cannot start a panel',()=>{
 const dir=mkdtempSync(join(tmpdir(),'skydive-'))
 try{
  writeFileSync(join(dir,'HarnessPanel.exe'),'invalid')
  assert.equal(verifyPanel(dir).ok,false)
  for(const value of ['{','{}',JSON.stringify({'HarnessPanel.exe':'0'.repeat(64)})]){
   writeFileSync(join(dir,'integrity.json'),value)
   assert.equal(verifyPanel(dir).ok,false)
  }
 }finally{rmSync(dir,{recursive:true,force:true})}
})

test('new model, provider or reasoning effort restarts SDK with same session',()=>{
 for(const change of [{model:'other'},{provider:'other'},{reasoningEffort:'high'}]){
  const {task,sent}=harness(),sid=task.sid
  task.ready=true
  task.choice.cwd='original'
  task.send('one',{...task.choice})
  assert.equal(sent[0].method,'session/prompt')
  task.handleLine(JSON.stringify({id:1,result:{}}))
  task.handleLine(JSON.stringify({id:2,result:{}}))
  let started=false
  task.start=()=>{started=true}
  task.send('two',{...task.choice,...change,cwd:'other'})
  assert.ok(started&&task.resume)
  assert.equal(task.sid,sid)
  assert.equal(task.choice.cwd,'original')
  assert.equal(sent.at(-1).method,'shutdown')
 }
})

test('stale approval cannot grant access to another request',()=>{
 const {task,sent,posted}=harness()
 task.receive({id:1,method:'approval/request',params:{toolName:'example'}})
 const token=posted.at(-1).token
 task.answer({token,allow:false})
 task.receive({id:2,method:'approval/request',params:{toolName:'second'}})
 task.answer({token,allow:true})
 assert.equal(sent.length,1)
 assert.equal(sent[0].result.outcome,'rejected')
 task.answer({token:posted.at(-1).token,allow:true})
 assert.equal(sent.at(-1).result.outcome,'allowed-once')
 task.close()
})

test('fold counts only omitted text and never duplicates the tail',()=>{
 const result=fold('X'.repeat(4000)+'Z')
 assert.ok(result.length<=4000&&result.endsWith('Z'))
 assert.equal(result.match(/X/g).length+1+Number(result.match(/\d+/)[0]),4001)
})

import {observe} from '../observer.mjs'
test('native observer forwards operation metadata without typed values',()=>{
 const listeners={},messages=[]
 observe({on:(name,fn)=>listeners[name]=fn},m=>messages.push(m))
 listeners['cua/operation-submit']({sessionId:'demo',method:'click',target:{appName:'Notes'}})
 listeners['cua/operation-prepare']({sessionId:'demo',input:{type:'text',text:'secret'}})
 listeners['cua/operation-prepare']({sessionId:'demo',input:{type:'pointer',x:24,y:57}})
 assert.deepEqual(messages,[{sessionId:'demo',app:'Notes',label:'点击',icon:'click'},{sessionId:'demo',x:24,y:57}])
})
test('prewarm never prompts before a user sends and accepts a queued first turn',()=>{
 for(const queued of [false,true]){
  const {task,sent}=harness()
  task.warming=true
  task.rpc('init','initialize',{})
  if(queued)task.send('first')
  assert.equal(sent.length,1)
  task.handleLine(JSON.stringify({id:1,result:{}}))
  assert.equal(sent.length,queued?2:1)
  assert.equal(task.prompted,queued)
  if(!queued)task.send('first')
  assert.equal(sent.at(-1).method,'session/prompt')
  task.close()
 }
})
test('history matches parallel calls, masks arguments, bounds rows and keeps partial results on pause',()=>{
 const {task,posted}=harness()
 task.ready=true;task.send("private goal")
 const event=(type,data)=>task.receive({method:'session.event',params:{sessionId:task.sid,event:{type,data}}})
 const call=(callId,name)=>event('tool/call',{callId,name,arguments:{code:'app.typeText("private text")'}})
 const result=(id,isError)=>event('tool/result',{message:{source:{callId:id},isError,content:'private result'}})
 const rows=()=>posted.at(-1).history
 call('a','cua_run_code')
 const first=rows()
 task.operation({sessionId:task.sid,app:'private title',label:'点击控件',icon:'click'})
 call('b','private tool')
 call('b','duplicate')
 result('b',true);result('b',false)
 assert.deepEqual(rows().map(x=>x.outcome),['running','error'])
 result('a',false)
 assert.equal(first[0].outcome,'running')
 assert.equal(rows()[0].outcome,'returned')
 assert.ok(rows().every(x=>x.elapsed>=0))
 assert.ok(!JSON.stringify(rows()).includes('private'))
 for(let i=0;i<32;i++){call(i,'read');result(i,false)}
 assert.equal(rows().length,30)
 assert.equal(rows()[0].number,5)
 call('pending','edit')
 assert.ok(task.pause('manual'))
 assert.equal(task.autoAllowed,false)
 assert.equal(rows().at(-1).outcome,'unknown')
 const id=task.runId
 assert.equal(task.continueRun(id,true),false)
 task.start=()=>{}
 assert.ok(task.continueRun(id,false))
 call('after','search');result('after',false)
 assert.equal(rows().at(-2).outcome,'unknown')
 assert.equal(rows().at(-1).number,36)
 task.stop(true);task.send('new task')
 assert.deepEqual(rows(),[])
 task.close()
})

test('activity stays local to this turn and takeover ignores late events',()=>{
 const {task,posted}=harness()
 task.busy=true;task.prompted=true
 const child=task.child
 let killed=false
 child.kill=()=>{killed=true}
 const event={method:'session.event',params:{sessionId:task.sid,event:{type:'tool/call',data:{callId:'a',name:'cua_run_code',arguments:JSON.stringify({code:'app.click(1);app.typeText("secret")'})}}}}
 task.receive(event)
 assert.equal(posted.at(-1).activity.icon,'click')
 assert.ok(!JSON.stringify(posted).includes('secret'))
 task.operation({sessionId:task.sid,app:'Notes',label:'Click',icon:'click'})
 assert.equal(posted.at(-1).activity.label,'Notes · Click')
 task.stop(true)
 assert.ok(killed&&task.resume&&!task.busy)
 const count=posted.length
 task.handleLine(JSON.stringify(event),child)
 assert.equal(posted.length,count)
})

// ---- 实时语音：执行中 steer、打断 cancel、空闲回退 ----
function live(){
 const {task,sent,posted}=harness()
 const ops=[]
 task.child.send=m=>ops.push(m)
 task.ready=true;task.busy=true;task.prompted=true
 return {task,sent,posted,ops}
}

test('执行中的补充指令走 steer，绝不另起一轮 prompt',()=>{
 const {task,sent,ops,posted}=live()
 assert.equal(task.steer('找到文件传输助手'),true)
 assert.equal(ops.length,1)
 assert.equal(ops[0].op,'steer')
 assert.equal(ops[0].sid,task.sid)
 assert.equal(ops[0].text,'找到文件传输助手')
 assert.equal(sent.filter(x=>x.method==='session/prompt').length,0,'补充指令不能变成本轮之外的 prompt')
 assert.equal(task.status,'已收到补充指令')
 assert.equal(posted.at(-1).status,'已收到补充指令')
})

test('空闲时没有可插入的回合，steer 直接拒绝',()=>{
 const {task,ops}=live()
 task.busy=false
 assert.equal(task.steer('打开浏览器'),false)
 assert.equal(ops.length,0)
})

test('句柄还没就绪时不发 steer',()=>{
 const {task,ops}=live()
 task.ready=false
 assert.equal(task.steer('打开浏览器'),false)
 assert.equal(ops.length,0)
})

test('steer 回执 idle 时把这句话补成新一轮，不丢话',()=>{
 const {task,sent,ops}=live()
 task.busy=true
 task.steer('找到文件传输助手')
 const ack={op:'steer',ok:false,reason:'idle',id:ops[0].id}
 task.onMessage(ack)
 const prompt=sent.at(-1)
 assert.equal(prompt.method,'session/prompt')
 assert.ok(JSON.stringify(prompt).includes('找到文件传输助手'))
 assert.equal(task.busy,true,'补发之后应该重新进入执行态')
})

test('连续两句补充指令保持先后顺序',()=>{
 const {task,ops}=live()
 task.steer('先打开微信')
 task.steer('再找到文件传输助手')
 assert.deepEqual(ops.map(x=>x.text),['先打开微信','再找到文件传输助手'])
 assert.ok(ops[1].id>ops[0].id,'第二句必须拿到更大的 id')
})

test('打断立刻发 cancel，并把状态标成已暂停',()=>{
 const {task,ops,posted}=live()
 assert.equal(task.interrupt(),true)
 assert.equal(ops[0].op,'cancel')
 assert.equal(ops[0].sid,task.sid)
 assert.equal(task.status,'已暂停')
 assert.equal(posted.at(-1).status,'已暂停')
})

test('打断立刻收尾：子进程结束、busy 归零、会话 id 保留',()=>{
 const {task,posted}=live()
 const sid=task.sid
 task.interrupt()
 assert.equal(task.child,null)
 assert.equal(task.busy,false)
 assert.equal(posted.at(-1).status,'已暂停')
 assert.equal(task.sid,sid)
 // 打断后 wait 即使迟到，也不会再把状态改回“执行失败”。
 const id=task.rpc('wait','session/wait',{sessionId:sid})
 task.handleLine(JSON.stringify({jsonrpc:'2.0',id,result:{}}))
 assert.notEqual(posted.at(-1).status,'执行失败')
})

test('没有子进程时打断是空操作',()=>{
 const {task}=live()
 task.child=null
 assert.equal(task.interrupt(),false)
})

test('补充指令的空文本和换行不会送进子进程',()=>{
 const {task,ops}=live()
 assert.equal(task.steer('  \n '),false)
 assert.equal(task.steer('打开\n微信'),true)
 assert.equal(ops[0].text,'打开 微信')
})
