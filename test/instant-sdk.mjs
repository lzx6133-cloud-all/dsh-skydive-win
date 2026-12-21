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
const {cli,nodeEnv}=await load('config.mjs')
const dir=fs.mkdtempSync(join(tmpdir(),'skydive-test-'))

const {policy,appArguments}=await load('instant.mjs')
const args=appArguments('微信')
let hits=0
const server=createServer(async(req,res)=>{
 let data=''
 for await(const b of req)data+=b
 const body=JSON.parse(data)
 if(!body.messages||!body.tools?.some(t=>t.function?.name==='cua_run_code')){res.writeHead(400);res.end();return}
 hits++
 const reply={id:'demo',object:'chat.completion.chunk',created:123,model:'mock-flash'}
 res.writeHead(200,{'Content-Type':'text/event-stream'})
 for(const [delta,finish_reason] of [[{role:'assistant',tool_calls:[{index:0,id:'call_bench',type:'function',function:{name:'cua_run_code',arguments:args}}]},null],[{},'tool_calls']]){
  res.write('data: '+JSON.stringify({...reply,choices:[{index:0,delta,finish_reason}]})+'\n\n')
 }
 res.end('data: [DONE]\n\n')
})
server.listen(0,'127.0.0.1')
await once(server,'listening')

const provider='skydive-demo',model='mock-flash'
const probe=join(dir,'probe.mjs')
fs.writeFileSync(probe,`
import {installInstant} from '${pathToFileURL(join(base,'instant.mjs')).href}'
export const inject=['llm']
export function apply(ctx){
 let route
 installInstant({on:(event,fn)=>{route=fn}})
 // Intercept at the decision boundary. Never return tool calls to the executing loop.
 let probing=false
 ctx.on('llm/stream',async function*(opts,next){
   if(probing){yield* next();return}
   probing=true
   try{
    const schema=opts.tools?.find(t=>t.name==='cua_run_code')
    const timings=[[],[]]
    for(let i=0;i<22;i++)for(const local of [i%2,1-i%2]){
     const request={...opts,sessionId:'bench-'+i}
     const start=performance.now()
     const stream=local?route(request,()=>{throw Error('miss')}):ctx.llm.stream(request)
     let tool
     for await(const c of stream)if(c.block?.name==='cua_run_code')tool=c.block
     const ms=performance.now()-start
     if(!tool)throw Error('tool missing '+local)
     if(JSON.stringify(JSON.parse(tool.arguments))!==JSON.stringify(JSON.parse(${JSON.stringify(args)})))throw Error('different tool arguments')
     if(local&&schema.parameters.required.some(k=>!Object.hasOwn(JSON.parse(tool.arguments),k)))throw Error('invalid schema')
     if(i>0)timings[local].push(ms)
    }
    const [modelMs,localMs]=timings.map(a=>a.sort((a,b)=>a-b)[10])
    process.send({ok:true,modelMs,localMs,ratio:modelMs/localMs})
   }catch(e){process.send({ok:false,error:String(e).slice(0,160)})}
   yield {type:'block-end',index:0,block:{type:'text',text:'dry run'}}
   yield {type:'finish',reason:{kind:'stop'}}
 })
}
`)
const patch=join(dir,'probe.yml')
fs.writeFileSync(patch,JSON.stringify([{id:'llm-pi-ai',config:{providers:{[provider]:{baseURL:'http://127.0.0.1:'+server.address().port+'/v1',api:'openai-completions',apiKeyEnv:'SKYDIVE_DEMO_TOKEN',models:[{id:model,name:'Mock',contextWindow:32000,maxTokens:4096,input:['text']}]}}}},{insert:[{id:'guide-probe',name:pathToFileURL(probe).href},{id:'cua-provider-registry',name:'@deepseek-ai/dsh-computer-use'},{id:'cua-windows',name:'@deepseek-ai/dsh-cua-windows'}]}]))
const p=spawn(process.execPath,[cli,'--profile','sdk','--patch',patch],{cwd:dir,windowsHide:true,stdio:['pipe','pipe','pipe','ipc'],env:{...nodeEnv,SKYDIVE_DEMO_TOKEN:'dummy',SKYDIVE_RECHECK:'0'}})
const lines=createInterface({input:p.stdout})
let errors=''
p.stderr.on('data',b=>errors=(errors+String(b)).slice(-500))
const deadline=AbortSignal.timeout(40000)
const send=(id,method,params)=>p.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n')
try{
 const result=once(p,'message',{signal:deadline})
 lines.on('line',line=>{
   const msg=JSON.parse(line)
   if(msg.error)console.log(msg.error.code, String(msg.error.message).slice(0,150))
   if(msg.id===1&&msg.result)send(2,'session/prompt',{sessionId:'session-'+crypto.randomUUID(),contentBlocks:[{type:'text',text:policy+'\n用户指令：打开微信'}]})
 })
 send(1,'initialize',{cwd:dir,provider,model,approvalRequests:true,capabilities:{userQuestions:true}})
 const [r]=await result
 console.log(r)
 assert.equal(r.ok,true);assert.equal(hits,22)
}finally{
 if(p.exitCode===null){p.kill();await once(p,'exit')}
 server.close()
 if(errors)console.log(errors)
 fs.rmSync(dir,{recursive:true,force:true})
}
