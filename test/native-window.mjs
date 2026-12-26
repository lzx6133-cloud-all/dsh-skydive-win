import {spawn} from 'node:child_process'
import {once} from 'node:events'
import assert from 'node:assert/strict'
import {resolve,join} from 'node:path'
import {pathToFileURL} from 'node:url'
const root=resolve(process.argv[2]||join(import.meta.dirname,'..'))
const load=file=>import(pathToFileURL(join(root,file)))
const {shutdownResident,listWindows}=await load('agent-desktop.mjs')
const {apply}=await load('desktop-tool.mjs')
const {toolOutcome}=await load('desktop.mjs')
let tool
process.env.SKYDIVE_RECHECK='1'
apply({tools:{register:t=>{tool=t}}})
const p=spawn('powershell.exe',['-NoProfile','-STA','-Command',`
Add-Type -AssemblyName PresentationFramework
$w=New-Object Windows.Window
$w.Title="Skydive-fixture-$PID";$w.Width=220;$w.Height=100;$w.ShowActivated=$false;$w.ShowInTaskbar=$false
$w.Content=New-Object Windows.Controls.TextBox;$w.Content.Text="sample"
$w.add_ContentRendered({[Console]::WriteLine('ready')})
$w.ShowDialog()
`],{windowsHide:true})
try{
 await once(p.stdout,'data',{signal:AbortSignal.timeout(10000)})
 const r=await listWindows('powershell.exe')
 const w=(r.data?.windows||r.data)?.find(w=>w.title==='Skydive-fixture-'+p.pid)
 assert.ok(w && w.pid===p.pid)
 const read=()=>tool.execute({action:'snapshot',windowId:w.id})
 const observed=await read()
 assert.equal(observed.ok,true,JSON.stringify(observed.error))
 assert.equal(observed.output.windowId,w.id)
 const ref=observed.output.nodes.find(x=>x.value==='sample')?.ref
 assert.ok(ref && tool.output.render({},observed)[0].text.includes(ref))
 const edit={action:'set_value',target:ref,text:'testing'}
 const result=await tool.execute(edit)
 assert.equal(result.outcome,'verified',JSON.stringify(result))
 assert.equal(toolOutcome({content:tool.output.render({},result)},true),'verified')
 const repeat=await tool.execute({...edit,text:'forbidden'})
 assert.equal(repeat.error.code,'STALE_REF')
 // A resident snapshot reference is scoped to its MCP session. A separate
 // CLI process cannot resolve it. Inspect the actual textbox again instead.
 const after=await read()
 assert.ok(after.ok && after.output.windowId===w.id)
 const fresh=after.output.nodes.find(x=>x.value==='testing')?.ref
 assert.ok(fresh && !after.output.nodes.some(x=>x.value==='forbidden'))
 assert.equal((await tool.execute({...edit,target:fresh,text:'forbidden',windowId:'wrong'})).error.code,'STALE_REF')
 assert.ok((await read()).output.nodes.some(x=>x.value==='testing'))
 console.log('Native WPF control: fresh edit verified, replay and wrong window rejected')
}finally{p.kill();await shutdownResident()}
