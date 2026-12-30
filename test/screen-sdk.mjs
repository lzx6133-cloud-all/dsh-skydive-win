// Real SDK, local-only mock vision endpoint, synthetic solid-color JPEG. No real mouse.
import {execFileSync,spawn} from 'node:child_process'
import {once} from 'node:events'
import {createServer} from 'node:http'
import {createInterface} from 'node:readline'
import {join,resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {tmpdir} from 'node:os'
import fs from 'node:fs'
import assert from 'node:assert/strict'
const root=resolve(process.argv[2]||'.')
const mod=name=>pathToFileURL(join(root,name)).href
const config=await import(mod('config.mjs'))
const {nodeEnv}=config
const layout=process.env.SKYDIVE_TEST_LAYOUT
const executable=layout?join(process.env.LOCALAPPDATA,'Programs','DeepSeek Harness','DeepSeek Harness.exe'):process.execPath
const cli=layout?config.cliCandidates().find(p=>p.split(/[\\/]/).includes(layout)):config.cli
assert.ok(cli,'missing CLI for '+layout)
if(layout)execFileSync(executable,['-e',`const p=process.argv[1];if(!require('fs').statSync(p).size)process.exit(1);require('module').createRequire(p)('js-yaml')`,cli],{env:nodeEnv,windowsHide:true,timeout:15000})
console.log('SDK entry:',cli)
const {DesktopTask}=await import(mod('desktop.mjs'))
const jpeg=execFileSync('powershell.exe',['-NoProfile','-Command',
 'Add-Type -AssemblyName System.Drawing; $b=New-Object System.Drawing.Bitmap 320,200; $g=[System.Drawing.Graphics]::FromImage($b); $g.Clear([System.Drawing.Color]::RoyalBlue); $s=New-Object IO.MemoryStream; $b.Save($s,[Drawing.Imaging.ImageFormat]::Jpeg); [Convert]::ToBase64String($s.ToArray())'
],{windowsHide:true,encoding:'utf8'}).trim()
const provider='demo-local',model='mock-vision',frameId='test-frame'
const verifyQuestions=process.argv.includes('--questions')
let skipped=0,asked=0
let seen=false,arrived=false,hits=0,requests=0,registered=false,diagnostic=''
const server=createServer(async(req,res)=>{
 let data=''
 for await(const chunk of req)data+=chunk
 const q=JSON.parse(data)
 registered||=q.tools?.some(t=>t.function?.name==='desktop')||false
 const count=++hits
 if(count===2){
  seen=data.includes(frameId)&&data.includes('image/jpeg')&&data.includes(jpeg.slice(0,60))
  if(!seen)diagnostic=JSON.stringify(q.messages.at(-1)).slice(0,350)
 }
 const question=verifyQuestions&&count>2
 const guard=verifyQuestions&&count===5
 const args=guard?{action:'click',target:'@nonexistent:e1',reason:'测试永久删除的拒绝路径'}:question?{questions:[{id:'q'+count,question:count===3?'是否继续搜索并播放？':'确认支付 300 元吗？',options:[{label:'确认'},{label:'取消'}]}]}:count===1?{action:'screen_frame'}:{action:'pointer',gesture:'move',x:100,y:50,frameId}
 const call=count===1||count===2&&seen||question&&count<=5
 const delta=call?{role:'assistant',tool_calls:[{index:0,id:'call_'+count,type:'function',function:{name:question&&!guard?'ask_user_question':'desktop',arguments:JSON.stringify(args)}}]}:{role:'assistant',content:'Done'}
 if(verifyQuestions&&count===6)diagnostic=JSON.stringify(q.messages.at(-1)).slice(0,250)
 res.writeHead(200,{'Content-Type':'text/event-stream'})
 for(const [d,finish_reason] of [[delta,null],[{},call?'tool_calls':'stop']]){
  res.write('data: '+JSON.stringify({id:'s'+count,created:123,object:'chat.completion.chunk',model,choices:[{index:0,delta:d,finish_reason}]})+'\n\n')
 }
 res.end('data: [DONE]\n\n')
})
server.listen(0,'127.0.0.1')
await once(server,'listening')
const dir=fs.mkdtempSync(join(tmpdir(),'skydive-screen-'))
const patch=join(dir,'patch.yml')
fs.writeFileSync(patch,JSON.stringify([
 {id:'llm-pi-ai',config:{providers:{[provider]:{baseURL:'http://127.0.0.1:'+server.address().port+'/v1',api:'openai-completions',apiKeyEnv:'SKYDIVE_DEMO_TOKEN',models:[{id:model,name:'Mock',contextWindow:32000,maxTokens:4096,input:['text','image']}]}}}},
 {id:'session-title-llm',disabled:true},{id:'session-persistence-jsonl',config:{root:join(dir,'sessions')}},
 {insert:[{id:'skydive-desktop',name:mod('desktop-tool.mjs')}]}
]))
const p=spawn(executable,[cli,'--profile','sdk','--patch',patch],{cwd:dir,windowsHide:true,stdio:['pipe','pipe','pipe','ipc'],env:{...nodeEnv,USERPROFILE:dir,DSH_HOME:join(dir,'.dsh'),SKYDIVE_DEMO_TOKEN:'dummy'}})
let logs=''
p.stderr.on('data',b=>{logs=(logs+b).slice(-500)})
const task=new DesktopTask(m=>{
 if(m.kind==='question'){
  assert.ok(verifyQuestions)
  asked++
  queueMicrotask(()=>task.answer({token:m.token,...(m.secure?{allow:false}:{cancel:true})}))
  return
 }
 if(m.kind!=='screen-request')return
 requests++
 if(m.args.action==='pointer')arrived=m.args.frameId===frameId&&m.args.x===100&&m.args.y===50
 task.screen.accept({...m,reply:arrived?{ok:true,output:{delivery:'delivered_unverified'}}:{ok:true,jpeg,at:Date.now(),width:320,height:200,frameId}})
},{provider,model},s=>{if(s==='routine-question-skipped')skipped++})
task.text='搜索并播放测试视频'
task.child=p;task.busy=true;task.runId='live';task.screen.set('a'.repeat(32))
p.on('message',m=>task.onMessage(m,p))
let id=0
const rpc=(method,params)=>p.stdin.write(JSON.stringify({jsonrpc:'2.0',id:++id,method,params})+'\n')
const lines=createInterface({input:p.stdout})
const timer=setTimeout(()=>p.kill(),24000)
try{
 rpc('initialize',{cwd:dir,provider,model,approvalRequests:true,capabilities:{userQuestions:true}})
 for await(const line of lines){
  if(!line.startsWith('{'))continue
  const m=JSON.parse(line)
  if(m.method){
   if(verifyQuestions&&['session.event','user-question/ask','user-question.cancelled'].includes(m.method)){task.receive(m);continue}
   if(m.id!=null)throw Error('Unexpected request '+m.method);continue
  }
  if(m.error)throw Error(m.error.message)
  if(m.id===1)rpc('session/prompt',{sessionId:task.sid,contentBlocks:[{type:'text',text:'Check the test fixture.'}]})
  if(m.id===2)rpc('session/wait',{sessionId:m.result.sessionId||task.sid})
  if(m.id===3)break
 }
 console.log({hits,registered,requests,seen,arrived})
 if(verifyQuestions){
  console.log({skipped,asked})
  assert.equal(skipped,1);assert.equal(asked,2,diagnostic)
  assert.match(diagnostic,/高危操作未获明确同意/)
 }
 assert.ok(registered&&seen&&arrived&&requests===2&&hits===(verifyQuestions?6:3),diagnostic||logs)
 console.log('DSH SDK: desktop -> relay -> JPEG attachment -> local vision HTTP -> pointer OK')
}finally{
 task.clearWatch()
 clearTimeout(timer)
 if(p.exitCode===null&&p.signalCode===null){p.kill();await once(p,'exit')}
 server.close()
 fs.rmSync(dir,{recursive:true,force:true,maxRetries:6,retryDelay:200})
}
