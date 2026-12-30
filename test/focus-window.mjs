// Disposable form and real WPF panel with isolated profile. No user window input.
import {execFileSync,spawn} from 'node:child_process'
import {setTimeout as delay} from 'node:timers/promises'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import fs from 'node:fs'
import assert from 'node:assert/strict'
const root=resolve(process.argv[2]||'.')
const dir=fs.mkdtempSync(join(tmpdir(),'sky-focus-'))
const mod=f=>import(pathToFileURL(join(root,f)))
const ad=await mod('agent-desktop.mjs')
const {apply}=await mod('desktop-tool.mjs')
const children=[]
let tool
const act=args=>tool.execute(args,{})
const list=async()=>{
 const r=await ad.listWindows(null,{mcp:true})
 assert.ok(r.ok,r.error?.code)
 return Array.isArray(r.data)?r.data:r.data.windows
}
async function create(name){
 const path=join(dir,name+'.exe')
 execFileSync('C:/Windows/Microsoft.NET/Framework64/v4.0.30319/csc.exe',['/nologo','/target:winexe','/r:System.Windows.Forms.dll','/out:'+path,join(import.meta.dirname,'fixtures/search400.cs')],{windowsHide:true})
 const p=spawn(path,[],{windowsHide:true})
 children.push(p)
 for(let i=0;i<12;i++){
  await delay(110)
  const row=(await list()).find(w=>w.pid===p.pid&&w.visible&&w.accessible)
  if(row)return row
 }
 throw Error('missing fixture')
}
async function bring(row){
 const r=await ad.focus(null,{headed:true,windowId:row.id})
 assert.ok(r.ok,r.error?.code)
 assert.equal((await list()).find(w=>w.is_focused)?.pid,row.pid,'fixture must have focus')
}
try{
 apply({tools:{register:t=>tool=t}})
 const target=await create('FocusTarget'+process.pid)
 const panel=spawn(join(root,'HarnessPanel.exe'),['--plugin'],{cwd:root,windowsHide:true,env:{...process.env,USERPROFILE:dir}})
 children.push(panel)
 const post=q=>panel.stdin.write(JSON.stringify(q)+'\n')
 post({kind:'state',sid:'fixture',model:'test',title:'test',steps:0,busy:false,status:'ready'})
 let decoy
 for(let i=0;i<20&&!decoy;i++){
  await delay(130)
  decoy=(await list()).find(w=>w.pid===panel.pid&&w.visible&&w.accessible)
 }
 assert.ok(decoy,'temporary test panel not visible')
 await bring(target)
 for(let i=0;i<3;i++){post({kind:'dismiss'});await delay(140)}
 const lost=(await list()).find(w=>w.is_focused)?.pid===panel.pid
 console.log({dismissStoleFocus:lost})
 await bring(decoy)
 const snap=await act({action:'snapshot'})
 const autoPanel=snap.output?.windowId===decoy.id
 const focus=await act({action:'focus',windowId:target.id})
 const focused=(await list()).find(w=>w.is_focused)?.pid===target.pid
 console.log({autoPanel,implicit:snap.error?.code,focus:focus.error?.code??focus.outcome,focused})
 if(process.argv.includes('--baseline'))process.exitCode=0
 else{
  assert.equal(lost,false);assert.equal(autoPanel,false);assert.equal(snap.error?.code,'TARGET_REQUIRED')
  assert.ok(focus.ok&&focused)
  const panelRead=await act({action:'snapshot',windowId:decoy.id})
  assert.equal(panelRead.error?.code,'TARGET_REQUIRED')
  const good=await act({action:'snapshot'})
  assert.equal(good.output?.windowId,target.id)
  const key=await act({action:'key',windowId:target.id,keys:['tab']})
  console.log({key:key.error?.code??key.outcome})
  assert.ok(key.ok)
  assert.equal((await list()).find(w=>w.is_focused)?.pid,target.pid)
  const cli=await ad.press(['tab'],{app:target.app_name,windowId:target.id,mcp:false})
  console.log({cli:cli.ok||cli.error?.code})
  assert.ok(cli.ok,cli.error?.message)
  assert.equal((await list()).find(w=>w.is_focused)?.pid,target.pid)
  assert.ok((await act({action:'snapshot',windowId:target.id})).ok)
  await bring(decoy)
  const stale=await act({action:'key',app:target.app_name,windowId:target.id,keys:['tab']})
  assert.equal(stale.error?.code,'STALE_REF')
  const bad=await act({action:'focus',app:decoy.app_name,windowId:target.id})
  assert.equal(bad.error?.code,'STALE_REF')
  assert.equal((await list()).find(w=>w.is_focused)?.pid,decoy.pid)
  console.log('Changed focus and mismatched app rejected without moving focus')
 }
}finally{
 ad.shutdownResident()
 for(const p of children)p.kill()
 await delay(300)
 fs.rmSync(dir,{recursive:true,force:true,maxRetries:6,retryDelay:300})
}
