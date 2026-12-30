// Synthetic window only. Always clean up the child and its isolated directory.
import {execFileSync,spawn} from 'node:child_process'
import {setTimeout as delay} from 'node:timers/promises'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import fs from 'node:fs'
import assert from 'node:assert/strict'
const root=resolve(process.argv[2]||'.')
const dir=fs.mkdtempSync(join(tmpdir(),'sky-search-'))
const app=(process.argv.includes('--launch-first')?'StandaloneSearch':'SkySearch')+process.pid
const exe=join(dir,app+'.exe')
const mod=f=>import(pathToFileURL(join(root,f)))
const launchFirst=process.argv.includes('--launch-first')
process.env.SKYDI_APP_INDEX=join(dir,'index.json')
process.env.SKYDI_APP_MEMORY=join(dir,'memory.json')
fs.writeFileSync(process.env.SKYDI_APP_INDEX,JSON.stringify({version:2,at:Date.now(),entries:[{target:exe,name:app,source:'desktop'}]}))
const helper=await mod('fast-desktop.mjs')
const ad=await mod('agent-desktop.mjs')
const {apply}=await mod('desktop-tool.mjs')
let child,tool
try{
 execFileSync('C:/Windows/Microsoft.NET/Framework64/v4.0.30319/csc.exe',['/nologo','/target:winexe','/r:System.Windows.Forms.dll','/out:'+exe,join(import.meta.dirname,'fixtures/search400.cs')],{windowsHide:true})
 if(!launchFirst){child=spawn(exe,[],{windowsHide:true});await delay(950)}
 apply({tools:{register:t=>tool=t}})
 const act=args=>tool.execute({app,...args},{})
 let windowId
 if(!launchFirst){
  const initial=await act({action:'snapshot'})
  assert.ok(initial.ok,JSON.stringify(initial.error))
  windowId=initial.output.windowId
 }
 const compound=tool.parameters.action.enum.includes('search')
 const count=launchFirst?1:Number(process.argv[3]||10)
 const times=[]
 let passed=0,calls=0
 for(let i=0;i<count;i++){
  const text='样本'+i
  const start=performance.now()
  const run=async args=>{calls++;return act({...args,windowId})}
  let result
  if(compound)result=await run({action:'search',target:'Search',text,launchFirst})
  else{
   const before=await run({action:'snapshot'})
   const field=before.output?.nodes.find(n=>n.role==='textfield'&&n.name==='Search')
   const write=field&&await run({action:'set_value',target:field.ref,text})
   const after=write?.ok&&await run({action:'snapshot'})
   const button=after?.output?.nodes.find(n=>n.role==='button'&&n.name==='Search')
   if(button&&after.output.nodes.some(n=>n.role==='textfield'&&n.value===text))
    result=await run({action:'click',target:button.ref})
  }
  const ms=Math.round(performance.now()-start)
  await delay(60)
  const records=fs.existsSync(exe+'.result')?fs.readFileSync(exe+'.result','utf8').trim().split(/\r?\n/):[]
  const ok=result?.ok&&records.length===i+1&&records.at(-1)===text
  if(ok)passed++
  times.push(ms)
  console.log(JSON.stringify({i,ms,ok:!!ok,error:result?.error?.code}))
  if(!ok&&i===0){console.log(result);break}
 }
 console.log({passed,count,calls})
 assert.equal(passed,count)
}finally{
 helper.stopFastDesktop()
 ad.shutdownResident()
 if(launchFirst)await delay(7000)
 child?.kill()
 await delay(300)
 fs.rmSync(dir,{recursive:true,force:true,maxRetries:6,retryDelay:300})
}
