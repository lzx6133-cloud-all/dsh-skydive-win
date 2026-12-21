import {resolve,join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {spawn} from 'node:child_process'
import fs from 'node:fs'
import {tmpdir} from 'node:os'
import {createServer} from 'node:http'
import {once} from 'node:events'
import assert from 'node:assert/strict'
import {createInterface} from 'node:readline'
const base=resolve(process.argv[2])
const load=file=>import(pathToFileURL(join(base,file)))
const {verifyPanel}=await load('index.js')
assert.ok(verifyPanel().ok)
const {cli,nodeEnv}=await load('config.mjs')
const dir=fs.mkdtempSync(join(tmpdir(),'skydive-test-'))
const panel=spawn(join(base,'HarnessPanel.exe'),['--plugin'],{cwd:base,windowsHide:true,env:{...process.env,USERPROFILE:dir}})
const lines=createInterface({input:panel.stdout})
async function visible(expected){
 const timer=AbortSignal.timeout(10000)
 while(true){
  const [line]=await once(lines,'line',{signal:timer})
  const msg=JSON.parse(line);console.log('panel',msg.kind,msg.visible)
  if(msg.kind==='visibility'&&msg.visible===expected)return
 }
}
const post=m=>panel.stdin.write(JSON.stringify(m)+'\n')
try{
 post({kind:'state',sid:'test',model:'demo',title:'test',steps:0,busy:false,status:'ready'})
 post({kind:'control',op:'hide'});await visible(false)
 post({kind:'control',op:'show'});await visible(true)
 panel.stdin.end()
 const [code]=await once(panel,'exit',{signal:AbortSignal.timeout(7000)})
 assert.equal(code,0)
 console.log('Packaged WPF launch, hide, show and exit OK')
}finally{if(panel.exitCode===null)panel.kill()}
let hits=0
const server=createServer(async(req,res)=>{
 let data=''
 for await(const b of req)data+=b
 const body=JSON.parse(data)
 if(!body.messages||body.tools?.length||!data.includes('DemoApp')){res.writeHead(400);res.end();return}
 hits++
 const reply={id:'demo',object:'chat.completion.chunk',created:123,model:'mock-flash'}
 res.writeHead(200,{'Content-Type':'text/event-stream'})
 for(const [delta,finish_reason] of [[{role:'assistant',content:'{"id":2,"hint":"File"}'},null],[{},'stop']]){
  res.write('data: '+JSON.stringify({...reply,choices:[{index:0,delta,finish_reason}]})+'\n\n')
 }
 res.end('data: [DONE]\n\n')
})
server.listen(0,'127.0.0.1')
await once(server,'listening')
const provider='skydive-demo',model='mock-flash'
const probe=join(dir,'probe.mjs')
fs.writeFileSync(probe,`
import {observe} from '${pathToFileURL(join(base,'observer.mjs')).href}'
import {chooseControl} from '${pathToFileURL(join(base,'guide.mjs')).href}'
export const inject=['llm']
export function apply(ctx){
 // Synthetic session events must not be stored in DSH session history.
 observe({on:(name,f)=>ctx.on(name==='session/event'?'probe/session':name,f)},()=>{})
 process.on('message',async msg=>{
  if(msg.test==='fence'){
   const sessionId='test-window',target={appId:'fake',windowId:'A',appName:'Demo'}
   const emit=(method,t=target)=>ctx.emit('cua/operation-submit',{sessionId,method,target:t,finished:Promise.resolve({})})
   const event=(type,data)=>ctx.emit('probe/session',{id:sessionId},{type,data})
   event('tool/call',{callId:'one',name:'cua_run_code'})
   emit('screenshot')
   event('tool/result',{message:{source:{callId:'one'},isError:false}})
   emit('click')
   process.send({fence:'fresh'})
   return
  }
  if(msg.test==='stale'){
   ctx.emit('cua/operation-submit',{sessionId:'test-window',method:'click',target:{appId:'fake',windowId:'B'},finished:Promise.resolve({})})
   process.send({fence:'unexpected'})
   return
  }
  if(msg.test!=='guide')return
  try{
   const r=await chooseControl(ctx.llm,msg.route,{text:'Find File',labels:['Help','File','Edit'],app:'DemoApp'},AbortSignal.timeout(8000))
   process.send({index:r.index})
  }catch(e){process.send({error:e.code||e.name})}
 })
 process.send({ready:true})
}`)
const patch=join(dir,'probe.yml')
fs.writeFileSync(patch,JSON.stringify([{id:'llm-pi-ai',config:{providers:{[provider]:{baseURL:'http://127.0.0.1:'+server.address().port+'/v1',api:'openai-completions',apiKeyEnv:'SKYDIVE_DEMO_TOKEN',models:[{id:model,name:'Mock',contextWindow:32000,maxTokens:4096,input:['text']}]}}}},{insert:[{id:'guide-probe',name:pathToFileURL(probe).href}]}]))
const p=spawn(process.execPath,[cli,'--profile','sdk','--patch',patch],{cwd:dir,windowsHide:true,stdio:['pipe','pipe','pipe','ipc'],env:{...nodeEnv,SKYDIVE_DEMO_TOKEN:'dummy',SKYDIVE_RECHECK:'1'}})
p.stdout.resume();p.stderr.resume()
try{
 const signal=AbortSignal.timeout(16000)
 p.stdin.write(JSON.stringify({jsonrpc:'2.0',id:1,method:'initialize',params:{cwd:dir,provider,model,approvalRequests:true,capabilities:{userQuestions:true}}})+'\n')
 const [ready]=await once(p,'message',{signal})
 assert.ok(ready.ready)
 p.send({test:'guide',route:{provider,model}})
 const [result]=await once(p,'message',{signal})
 assert.deepEqual(result,{index:1})
 assert.equal(hits,1)
 console.log('Packaged guide with real DSH SDK and local mock model OK')
 // Synthetic event metadata only. No input goes to a real window or native driver.
 const exit=once(p,'exit',{signal})
 p.send({test:'fence'})
 const answer=await Promise.race([once(p,'message',{signal}),exit])
 assert.equal(answer[0]?.fence,'fresh')
 p.send({test:'stale'})
 assert.equal((await exit)[0],78)
 console.log('SDK event dispatch: fresh target admitted, stale window blocked')
}finally{
 if(p.exitCode===null){p.kill();await once(p,'exit')}
 server.close()
 fs.rmSync(dir,{recursive:true,force:true})
}
