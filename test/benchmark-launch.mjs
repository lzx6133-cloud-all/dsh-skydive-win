// Launch only disposable fixtures. --activate also tests actual foreground changes.
import {mkdtempSync,rmSync,copyFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {spawnSync} from 'node:child_process'
import {setTimeout as sleep} from 'node:timers/promises'
import assert from 'node:assert/strict'
const base=resolve(process.argv.slice(2).find(arg=>!arg.startsWith('--'))||join(import.meta.dirname,'..'))
const load=f=>import(pathToFileURL(join(base,f)))
const ad=await load('fast-desktop.mjs')
const ai=await load('app-ai.mjs')
const tmp=mkdtempSync(join(tmpdir(),'sky-launch-'))
const names=['Silent','Exit','ViaLauncher','Actual','Untitled','Late','CrashLauncher','CrashReporter','Tray','Minimized','ColdStart','Headless']
const exe=n=>join(tmp,n+'.exe')
const stats=items=>{
 const sorted=items.slice().sort((a,b)=>a-b)
 return {n:items.length,p50:+sorted[Math.floor((items.length-1)*.5)].toFixed(3),p95:+sorted[Math.floor((items.length-1)*.95)].toFixed(3)}
}
try{
 const build=spawnSync(join(process.env.SystemRoot,'Microsoft.NET','Framework64','v4.0.30319','csc.exe'),['/nologo','/target:winexe','/out:'+exe('Silent'),'/r:System.Windows.Forms.dll',join(import.meta.dirname,'fixtures','launch-fixture.cs')],{windowsHide:true,encoding:'utf8'})
 assert.equal(build.status,0,build.stdout)
 for(const name of names.slice(1))copyFileSync(exe('Silent'),exe(name))
 assert.ok(await ad.warmFastDesktop())
 const dispatch=[],query=[]
 for(let i=0;i<64;i++){
  const start=performance.now()
  assert.ok((await ad.fastListApps()).ok)
  query.push(performance.now()-start)
 }
 for(let i=0;i<17;i++){
  const start=performance.now()
  const r=await ad.fastLaunch(exe('Silent'))
  assert.ok(r.ok&&r.data.pid)
  if(i>0)dispatch.push(performance.now()-start)
  await sleep(90)
 }
 console.log('dispatch-ms',stats(dispatch),'list-ms',stats(query))
 await sleep(1800)
 const api={listApps:ad.fastListApps,probe:ad.probeLaunch}
 const activate=process.argv.includes('--activate')
 for(const name of ai.verifyLaunch?['Silent','ViaLauncher','Untitled','Late','Exit','CrashLauncher',...(activate?['Tray','Minimized','ColdStart','Headless']:[])]:['Silent']){
  const target=exe(name),start=performance.now()
  const opened=await ad.fastLaunch(target)
  assert.ok(opened.ok)
  const verdict=ai.verifyLaunch ? await ai.verifyLaunch({target},api,{opened,activate:activate&&name!=='Silent'}) : await ai.verifyRunning({target},api)
  console.log(name,verdict,Math.round(performance.now()-start)+'ms')
  if(ai.verifyLaunch){
   if(activate&&['ViaLauncher','Untitled','Late','Tray','Minimized','ColdStart'].includes(name)){
    assert.equal(verdict.state,'window',name)
    assert.equal(verdict.foreground,true,name)
    const check=await ad.probeLaunch(target,{...opened.data,full:true})
    assert.equal(check.foreground,true,name+' foreground readback')
   }
   if(name==='Headless')assert.equal(verdict.state,'running')
   if(name==='Silent'){
    assert.equal(verdict.state,'running')
    assert.equal(verdict.source,'pid')
    const {pid,instance}=opened.data
    assert.ok(BigInt(instance)>0n)
    assert.equal((await ad.probeLaunch(exe('Exit'),{pid,instance})).state,'unknown')
    assert.equal((await ad.probeLaunch(target,{pid,instance:String(BigInt(instance)+1n),full:true})).state,'unknown')
    assert.equal((await ad.probeLaunch(target,{full:true})).source,'path')
   }
   if(name==='ViaLauncher'){
    assert.equal(verdict.state,'window')
    assert.equal(verdict.source,'child')
    assert.equal(verdict.app,'Actual.exe')
   }
   if(name==='Untitled'||name==='Late'){
    // PID confirmation may precede the first frame. Independently verify
    // the visible window, even with an empty title or delayed startup.
    assert.ok(['window','running'].includes(verdict.state))
    let final=verdict
    while(final.state!=='window'&&performance.now()-start<6500){
     await sleep(40)
     final=await ad.probeLaunch(target,opened.data)
    }
    assert.equal(final.state,'window')
    console.log(name,'visible',Math.round(performance.now()-start)+'ms')
   }
   if(['Exit','CrashLauncher'].includes(name))assert.equal(verdict.state,'unknown')
  }
 }
}finally{
 ad.stopFastDesktop()
 await sleep(1800)
 rmSync(tmp,{recursive:true,force:true,maxRetries:25,retryDelay:200})
}
