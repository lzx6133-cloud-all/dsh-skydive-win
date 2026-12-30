// Isolated panel and model, real SDK when routed and a disposable window.
import fs from 'node:fs'
import cp from 'node:child_process'
import {syncBuiltinESMExports} from 'node:module'
import {PassThrough} from 'node:stream'
import {EventEmitter} from 'node:events'
import {setTimeout as delay} from 'node:timers/promises'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import assert from 'node:assert/strict'
const root=resolve(process.argv[2]||'.')
const tmp=fs.mkdtempSync(join(tmpdir(),'skydive-ab-'))
const mod=f=>import(pathToFileURL(join(root,f)))
const target=join(tmp,'SkyProbe.exe')
const entry={name:'SkyProbe',target,source:'app-paths'}
const events=[], cleaners=[]
const oldSpawn=cp.spawn
let helper
try{
 cp.execFileSync('C:/Windows/Microsoft.NET/Framework64/v4.0.30319/csc.exe',['/nologo','/target:winexe','/r:System.Windows.Forms.dll','/out:'+target,join(import.meta.dirname,'fixtures/launch-fixture.cs')],{windowsHide:true})
 process.env.USERPROFILE=tmp
 process.env.DSH_HOME=join(tmp,'.dsh')
 fs.mkdirSync(join(tmp,'.dsh/profiles/desktop'),{recursive:true})
 fs.writeFileSync(join(tmp,'.dsh/profiles/desktop/cordis.patch.yml'),'- id: ui-cua\n  config: {enabled: true}\n')
 process.env.SKYDI_APP_INDEX=join(tmp,'index.json')
 fs.writeFileSync(process.env.SKYDI_APP_INDEX,JSON.stringify({version:2,at:Date.now(),entries:[entry]}))
 fs.mkdirSync(join(tmp,'.dsh/skydive-private'),{recursive:true})
 fs.writeFileSync(join(tmp,'.dsh/skydive-private/no-voice-pack'),'')
 const panel=Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough()})
 panel.stdin.on('data',buf=>events.push(JSON.parse(buf.toString())))
 cp.spawn=(bin,...args)=>String(bin).endsWith('HarnessPanel.exe')?panel:oldSpawn(bin,...args)
 syncBuiltinESMExports()
 const {apply}=await mod('index.js')
 helper=await mod('fast-desktop.mjs')

 let rpc,called=0
 const ctx={effect:f=>cleaners.push(f()),inject:(keys,f)=>f(ctx),llm:{async resolveModelInfo(provider,id){return {id,name:id,provider,input:['text'],contextWindow:64000,maxTokens:4000}},async *stream(){throw Error('unexpected model call')},async prepareCall(){called++;return {config:{},async *stream(){
  await delay(120)
  yield {type:'text-delta',text:'{"intent":"action","reply":""}'}
 }}}},connection:{rpc:{handle:(path,f)=>{rpc=f;return ()=>{}}}}}
 const call=async(op,v={})=>(await rpc('panel',{op,client:'test',...v},new AbortController().signal,{principal:{kind:'owner'}})).value
 apply(ctx)
 await call('show')
 let sid=events[0].sid
 const send=(key,text,opts={})=>panel.stdout.write(JSON.stringify({sid,kind:'send',key,text,fast:false,...opts})+'\n')
 const select=async ticket=>call('selection',{ticket,model:{provider:'mock',model:'demo'}})
 const results=[]
 const N=Number(process.argv[3]||10)
 for(let i=0;i<N;i++){
  if(i&&i%5===0){
   panel.stdout.write(JSON.stringify({sid,kind:'new',key:'new'+i})+'\n')
   await delay(60)
   sid=events.filter(e=>e.kind==='state').at(-1).sid
  }
  events.length=0
  const t=performance.now()
  send('s'+i,'打开SkyProbe')
  await select('s'+i)
  let end
  while(performance.now()-t<45000){
   end=events.find(e=>e.kind==='state'&&(e.phase==='done'||e.phase==='error'))
   if(end)break
   await delay(5)
  }
  const ms=Math.round(performance.now()-t)
  const actual=await helper.probeLaunch(target,{full:true})
  const r={i,ms,cold:i%5===0,ok:end?.phase==='done'&&actual?.state==='window'&&!!actual.foreground}
  console.log(JSON.stringify(r));results.push(r)
  if(!r.ok)console.log('diagnostic',events.slice(-2),actual?.state)
  if(!end||!r.ok&&i===0)break
  await delay(2000)
 }
 console.log('classifier',called)
 console.log(fs.readFileSync(join(tmp,'.dsh/skydive-health.txt'),'utf8').split('\n').filter(s=>s.includes('timing-ms')).join('\n'))
 assert.equal(results.filter(v=>v.ok).length,N)
}finally{
 for(const f of cleaners.reverse())if(typeof f==='function')f()
 helper?.stopFastDesktop()
 cp.spawn=oldSpawn;syncBuiltinESMExports()
 await delay(2200)
 fs.rmSync(tmp,{recursive:true,force:true,maxRetries:10,retryDelay:250})
}
