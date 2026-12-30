// Isolated panel and model. --live launches only the compiled disposable fixture.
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
const root=resolve(process.argv[2]||'.'),live=process.argv.includes('--live')
const tmp=fs.mkdtempSync(join(tmpdir(),'skydive-ab-'))
const mod=f=>import(pathToFileURL(join(root,f)))
const target=join(tmp,'SkyProbe.exe')
const entry={name:'SkyProbe',target,source:'app-paths'}
const events=[], sent=[], cleaners=[]
const oldSpawn=cp.spawn
let helper
try{
 if(live)cp.execFileSync('C:/Windows/Microsoft.NET/Framework64/v4.0.30319/csc.exe',['/nologo','/target:winexe','/r:System.Windows.Forms.dll','/out:'+target,join(import.meta.dirname,'fixtures/launch-fixture.cs')],{windowsHide:true})
 else fs.writeFileSync(target,'inert')
 process.env.USERPROFILE=tmp
 process.env.SKYDI_APP_INDEX=join(tmp,'index.json')
 fs.writeFileSync(process.env.SKYDI_APP_INDEX,JSON.stringify({version:2,at:Date.now(),entries:[entry]}))
 fs.mkdirSync(join(tmp,'.dsh/skydive-private'),{recursive:true})
 fs.writeFileSync(join(tmp,'.dsh/skydive-private/no-voice-pack'),'')
 const panel=Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough()})
 panel.stdin.on('data',buf=>events.push(JSON.parse(buf.toString())))
 cp.spawn=(bin,...args)=>String(bin).endsWith('HarnessPanel.exe')?panel:oldSpawn(bin,...args)
 syncBuiltinESMExports()
 const {apply}=await mod('index.js')
 const {DesktopTask}=await mod('desktop.mjs')
 const {openApp}=await mod('instant.mjs')
 helper=await mod('fast-desktop.mjs')
 DesktopTask.prototype.send=function(text){sent.push({text,at:performance.now()})}
 let rpc,called=0,slow=false,resume
 const ctx={effect:f=>cleaners.push(f()),inject:(keys,f)=>f(ctx),llm:{async prepareCall(){called++;return {config:{},async *stream(){
  if(slow)await new Promise(r=>resume=r)
  else await delay(120)
  yield {type:'text-delta',text:'{"intent":"action","reply":""}'}
 }}}},connection:{rpc:{handle:(path,f)=>{rpc=f;return ()=>{}}}}}
 const call=async(op,v={})=>(await rpc('panel',{op,client:'test',...v},new AbortController().signal,{principal:{kind:'owner'}})).value
 apply(ctx)
 await call('show')
 const sid=events[0].sid
 const send=(key,text,opts={})=>panel.stdout.write(JSON.stringify({sid,kind:'send',key,text,fast:false,...opts})+'\n')
 const select=async ticket=>call('selection',{ticket,model:{provider:'mock',model:'demo',reasoningEffort:'high'}})
 const wait=async f=>{const start=Date.now();while(!f()){if(Date.now()-start>4000)throw Error('No response');await delay(1)}}
 const times=[],windows=[]
 if(live)await helper.warmFastDesktop()
 for(let i=0;i<20;i++){
  const t=performance.now()
  send('s'+i,'打开SkyProbe')
  await select('s'+i)
  await wait(()=>sent.length>i)
  assert.equal(sent[i].text,'打开SkyProbe')
  times.push(sent[i].at-t)
  if(live&&i<3){
   const r=await openApp(entry.name,undefined,{...entry,directOnly:true})
   windows.push({ms:Math.round(performance.now()-t),state:r.evidence?.state,foreground:r.evidence?.foreground})
   assert.equal(r.evidence?.state,'window')
   await delay(2100)
  }
 }
 times.sort((a,b)=>a-b)
 console.log({routeMsP50:times[9].toFixed(2),routeMsP95:times[18].toFixed(2),classified:called,n:times.length,windows})
 let corrected=0,old=0
 for(let i=0;i<10;i++){
  const count=sent.length
  slow=true;resume=null
  send('a'+i,'请定位测试窗口')
  await select('a'+i)
  await wait(()=>!!resume)
  slow=false
  send('b'+i,'不对，改成打开记事本',{kind:'replace',replaces:'a'+i})
  await select('b'+i)
  resume()
  await wait(()=>sent.length>count)
  await delay(5)
  const result=sent.slice(count)
  if(result.length===1&&result[0].text.includes('记事本'))corrected++
  old+=result.filter(r=>r.text.includes('测试窗口')).length
 }
 console.log({corrected,old,n:10})
 if(process.argv.includes('--check')){assert.equal(corrected,10);assert.equal(old,0);assert.equal(called,20)}
}finally{
 for(const f of cleaners.reverse())if(typeof f==='function')f()
 helper?.stopFastDesktop()
 cp.spawn=oldSpawn;syncBuiltinESMExports()
 if(live)await delay(2000)
 fs.rmSync(tmp,{recursive:true,force:true,maxRetries:10,retryDelay:250})
}
