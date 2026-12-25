import {test} from 'node:test'
import assert from 'node:assert/strict'
import {existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {spawnSync} from 'node:child_process'
import {pathToFileURL} from 'node:url'
import {DesktopTask,childModelChoice} from '../desktop.mjs'
import {cli} from '../config.mjs'
import {HOST_BRIDGE_PROVIDER,createHostBridge,proxyLLMResolve,proxyLLMStream,wireOptions} from '../provider-bridge.mjs'

const tick=()=>new Promise(resolve=>setImmediate(resolve))
const abortable=signal=>new Promise((_,reject)=>{
 if(signal.aborted)return reject(Object.assign(new Error('aborted'),{name:'AbortError'}))
 signal.addEventListener('abort',()=>reject(Object.assign(new Error('aborted'),{name:'AbortError'})),{once:true})
})
async function connected(llm,provider='third-party-route'){
 const task=new DesktopTask(()=>{},{provider,model:'vendor-model'},()=>{},()=>llm)
 const bridge=createHostBridge({send:message=>setImmediate(()=>task.onMessage(message,child))})
 const child={connected:true,send:(message,callback)=>{setImmediate(()=>{callback?.(null);bridge.handleMessage(message)})}}
 task.child=child
 return {task,bridge,close(){bridge.dispose();task.shutdown(true)}}
}
async function collect(iterable){
 const out=[]
 for await(const chunk of iterable)out.push(chunk)
 return out
}

test('subprocess wire options keep request data but never clone AbortSignal',()=>{
 assert.deepEqual(wireOptions({provider:HOST_BRIDGE_PROVIDER,model:'x',messages:[{role:'user',content:[{type:'text',text:'你好'}]}],signal:new AbortController().signal}),{
  provider:HOST_BRIDGE_PROVIDER,model:'x',messages:[{role:'user',content:[{type:'text',text:'你好'}]}],
 })
 const cyclic={};cyclic.self=cyclic
 assert.throws(()=>wireOptions(cyclic),/无法跨进程/)
})

test('SDK subprocess starts on the registered bridge alias while the host keeps the selected route',()=>{
 for(const provider of ['deepseek-official','deepseek-account','future-vendor/custom']){
  const host={provider,model:'vendor-model',reasoningEffort:'high',cwd:'D:/work'}
  const child=childModelChoice(host)
  assert.deepEqual(child,{provider:HOST_BRIDGE_PROVIDER,model:'vendor-model',reasoningEffort:'high',cwd:'D:/work'})
  assert.equal(host.provider,provider)
 }
})

test('unknown provider and model run on the host service and metadata keeps reasoning and context',async()=>{
 const original='future-vendor/account-plan',model='future-model-alpha'
 let seen=[]
 const llm={
  async resolveModelInfo(provider,id,signal){
   seen.push({provider,id,isSignal:signal instanceof AbortSignal});await tick()
   return {provider,id,name:'Future Alpha',context:{window:262144,maxOutput:32768},inputModalities:['text','image'],reasoning:{efforts:[{id:'minimal'},{id:'ultra'}],defaultEffort:'minimal'}}
  },
  stream(options){
   seen.push({provider:options.provider,model:options.model,messages:options.messages,tools:options.tools})
   return (async function*(){
    yield {type:'block-start',index:0,block:{type:'reasoning'}}
    yield {type:'reasoning-delta',index:0,delta:'先检查'}
    yield {type:'block-end',index:0,block:{type:'reasoning',text:'先检查'}}
    yield {type:'block-start',index:1,block:{type:'text'}}
    yield {type:'text-delta',index:1,delta:'完成'}
    yield {type:'block-end',index:1,block:{type:'text',text:'完成'}}
    yield {type:'finish',reason:'stop',replayState:{opaque:'host-private'}}
   })()
  },
 }
 const {bridge,close}=await connected(llm,original)
 try{
  const prepared=await bridge.adapter.prepareCall(HOST_BRIDGE_PROVIDER,model)
  assert.equal(prepared.model.provider,HOST_BRIDGE_PROVIDER)
  assert.equal(prepared.model.id,model)
  assert.equal(prepared.model.name,'Future Alpha')
  assert.deepEqual(prepared.model.context,{window:262144,maxOutput:32768})
  assert.deepEqual(prepared.model.reasoning.efforts.map(e=>e.id),['minimal','ultra'])
  assert.deepEqual(prepared.model.inputModalities,['text','image'])
  assert.deepEqual(seen[0],{provider:original,id:model,isSignal:true})
  const messages=[{role:'user',content:[{type:'text',text:'打开记事本'}]}],tools=[{name:'desktop',description:'x',parameters:{}}]
  const chunks=await collect(prepared.stream({provider:HOST_BRIDGE_PROVIDER,model,messages,tools,reasoningEffort:'ultra'}))
  assert.equal(chunks.length,7)
  assert.equal(chunks[1].delta,'先检查')
  assert.deepEqual(chunks.at(-1),{type:'finish',reason:'stop',replayState:{opaque:'host-private'}})
  assert.equal(seen[1].provider,original)
  assert.equal(seen[1].model,model)
  assert.deepEqual(seen[1].messages,messages)
  assert.deepEqual(seen[1].tools,tools)
 }finally{close()}
})

test('upstream structured error crosses IPC without losing code or status',async()=>{
 const llm={stream(){return (async function*(){
  yield {type:'block-start',index:0,block:{type:'text'}}
  throw Object.assign(new Error('额度不足'),{code:'INSUFFICIENT_QUOTA',status:429})
 })()}}
 const {bridge,close}=await connected(llm,'error-provider')
 try{
  await assert.rejects(collect(bridge.adapter.stream({provider:HOST_BRIDGE_PROVIDER,model:'m',messages:[]})),error=>error.message==='额度不足'&&error.code==='INSUFFICIENT_QUOTA'&&error.status===429)
 }finally{close()}
})

test('AbortSignal cancels the real host stream and releases the child iterator',async()=>{
 let hostSignal,startedResolve
 const started=new Promise(resolve=>{startedResolve=resolve})
 const llm={stream(options){
  hostSignal=options.signal
  return (async function*(){
   startedResolve();yield {type:'text-delta',index:0,delta:'A'}
   await abortable(options.signal)
  })()
 }}
 const {bridge,close}=await connected(llm,'cancel-provider')
 try{
  const controller=new AbortController()
  const iterator=bridge.adapter.stream({provider:HOST_BRIDGE_PROVIDER,model:'m',messages:[],signal:controller.signal})[Symbol.asyncIterator]()
  assert.deepEqual((await iterator.next()).value,{type:'text-delta',index:0,delta:'A'})
  await started
  controller.abort()
  await assert.rejects(iterator.next(),error=>error.name==='AbortError')
  for(let i=0;i<4&&!hostSignal?.aborted;i++)await tick()
  assert.equal(hostSignal?.aborted,true)
 }finally{close()}
})

test('stopping consumption early also aborts the host request',async()=>{
 let hostSignal
 const llm={stream(options){
  hostSignal=options.signal
  return (async function*(){
   yield {type:'text-delta',index:0,delta:'first'}
   await abortable(options.signal)
  })()
 }}
 const {bridge,close}=await connected(llm,'early-return-provider')
 try{
  const it=bridge.adapter.stream({provider:HOST_BRIDGE_PROVIDER,model:'m',messages:[]})[Symbol.asyncIterator]()
  await it.next()
  await it.return()
  for(let i=0;i<4&&!hostSignal?.aborted;i++)await tick()
  assert.equal(hostSignal?.aborted,true)
 }finally{close()}
})

test('host llm not ready returns a stable retryable error for both metadata and stream',async()=>{
 const {bridge,close}=await connected(null,'not-ready-provider')
 try{
  await assert.rejects(bridge.adapter.prepareCall(HOST_BRIDGE_PROVIDER,'m'),error=>error.code==='HOST_LLM_UNAVAILABLE')
  await assert.rejects(collect(bridge.adapter.stream({provider:HOST_BRIDGE_PROVIDER,model:'m',messages:[]})),error=>error.code==='HOST_LLM_UNAVAILABLE')
 }finally{close()}
})

test('proxy helpers also report missing service and request cancellation directly',async()=>{
 let events=[]
 await proxyLLMStream(null,'p','s',{model:'m'},new AbortController().signal,event=>events.push(event))
 assert.equal(events.at(-1).op,'llm-end')
 assert.equal(events.at(-1).error.code,'HOST_LLM_UNAVAILABLE')
 events=[]
 const controller=new AbortController()
 const llm={stream(){return (async function*(){yield {type:'text-delta',index:0,delta:'x'}})()}}
 // Direct helper must stop forwarding once its caller has aborted.
 controller.abort()
 await proxyLLMStream(llm,'p','s',{model:'m'},controller.signal,event=>events.push(event))
 assert.equal(events.length,0)
 events=[]
 await proxyLLMResolve(null,'p','m','r',new AbortController().signal,event=>events.push(event))
 assert.equal(events[0].ok,false)
 assert.equal(events[0].error.code,'HOST_LLM_UNAVAILABLE')
})

test('prepare writes no provider credentials, endpoints or route overrides into the child patch',{skip:!process.env.LOCALAPPDATA||!existsSync(cli)},()=>{
 const temp=mkdtempSync(join(tmpdir(),'skydive-bridge-config-'))
 try{
  const profile=join(temp,'.dsh','profiles','desktop');mkdirSync(profile,{recursive:true})
  writeFileSync(join(profile,'cordis.patch.yml'),[
   '- id: agent-default-model','  config:','    provider: deepseek-official','    model: deepseek-chat',
   '- id: llm-pi-ai','  config:','    providers:','      legacy:','        baseURL: https://legacy.invalid/v1','        apiKeyEnv: LEGACY_SECRET_REF','        models:','          - id: legacy-model',
   '- id: ui-cua','  config:','    enabled: true','',
  ].join('\n'),'utf8')
  const configUrl=pathToFileURL(join(process.cwd(),'config.mjs')).href
  const code=[
   "import {readFileSync} from 'node:fs'",
   `import {prepare} from ${JSON.stringify(configUrl)}`,
   "const out=[];for(const choice of [{provider:'deepseek-official',model:'deepseek-chat'},{provider:'deepseek-account',model:'deepseek-v4-pro',reasoningEffort:'high'},{provider:'future-vendor/custom',model:'next-alpha'},{provider:'legacy',model:'legacy-model'}]){const plan=prepare(choice);out.push({...plan,text:readFileSync(plan.patch,'utf8')})}",
   'process.stdout.write(JSON.stringify(out))',
  ].join(';')
  const run=spawnSync(process.execPath,['--input-type=module','-e',code],{encoding:'utf8',timeout:30000,env:{...process.env,USERPROFILE:temp,HOME:temp}})
  assert.equal(run.status,0,run.stderr)
  const plans=JSON.parse(run.stdout)
  assert.deepEqual(plans.map(item=>item.provider),['deepseek-official','deepseek-account','future-vendor/custom','legacy'])
  assert.deepEqual(plans.map(item=>item.model),['deepseek-chat','deepseek-v4-pro','next-alpha','legacy-model'])
  assert.equal(plans[1].reasoningEffort,'high')
  for(const plan of plans){
   assert.match(plan.text,/skydive-observer/)
   assert.match(plan.text,/skydive-desktop/)
   assert.doesNotMatch(plan.text,/apiKeyEnv|baseURL|providers:|llm-pi-ai|llm-deepseek/)
  }
  assert.ok(readFileSync(plans[0].patch).length>0)
 }finally{rmSync(temp,{recursive:true,force:true})}
})
