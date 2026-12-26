// Windows integration: check only the presence of runtime flags, never log their values.
import {mkdtempSync,readFileSync,existsSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {spawnSync} from 'node:child_process'
import {setTimeout as sleep} from 'node:timers/promises'
import assert from 'node:assert/strict'
const root=resolve(process.argv[2]||join(import.meta.dirname,'..'))
const load=file=>import(pathToFileURL(join(root,file)))
const fast=await load('fast-desktop.mjs')
const ad=await load('agent-desktop.mjs')
const mcp=await load('mcp-resident.mjs')
const dir=mkdtempSync(join(tmpdir(),'sky-env-'))
const csc=join(process.env.SystemRoot,'Microsoft.NET','Framework64','v4.0.30319','csc.exe')
try{
 Object.assign(process.env,{ELECTRON_RUN_AS_NODE:'1',ELECTRON_NO_ASAR:'1',NODE_OPTIONS:'--no-warnings',NODE_PATH:dir})
 for(const route of ['native','cli','mcp']){
  const file=join(dir,'EnvCheck-'+route+'.exe')
  const built=spawnSync(csc,['/nologo','/target:winexe','/out:'+file,'/r:System.Windows.Forms.dll',join(import.meta.dirname,'fixtures','launch-fixture.cs')],{windowsHide:true,encoding:'utf8'})
  assert.equal(built.status,0,built.stdout)
  const result=route==='native'?await fast.fastLaunch(file):await ad.launch(file,{headed:true,noAttach:true,mcp:route==='mcp'})
  const receipt=file+'.result'
  for(let i=0;i<100&&!existsSync(receipt);i++)await sleep(50)
  assert.ok(existsSync(receipt),route+': '+JSON.stringify(result.error))
  assert.equal(readFileSync(receipt,'utf8'),'clean')
  assert.equal(process.env.ELECTRON_RUN_AS_NODE,'1')
  if(route==='mcp')assert.ok(mcp.residentStats().completed>0)
  console.log(route,'isolated, SDK flag preserved')
 }
}finally{
 fast.stopFastDesktop()
 mcp.shutdownResident()
 await sleep(250)
 rmSync(dir,{recursive:true,force:true,maxRetries:4})
}
