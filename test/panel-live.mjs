// Interactive smoke test, with a simulated sidebar and the installed WPF + SDK.
import {pathToFileURL} from 'node:url'
import {resolve} from 'node:path'
import assert from 'node:assert/strict'
const installed=pathToFileURL(resolve(process.argv[2]||'.')+'/')
const {apply}=await import(new URL('index.js',installed))
const {defaultSelection}=await import(new URL('config.mjs',installed))
const base=defaultSelection()
let route=base, handler,launch,client,turn=0
const cleanup=[]
const effect=f=>cleanup.push(f())
apply({effect,connection:{rpc:{handle(path,f){handler=f;return ()=>{}}}}})
const React={createElement(type,props){if(typeof type==='function')return type(props)
 if(props?.className==='sky-icon')launch=props.onClick},useState:x=>[x,()=>{}],useRef:()=>({}),useEffect:effect}
globalThis.window={__ModuleLoader__:{load(m){client=m.factory(()=>React)}}}
await import(new URL('client.js',installed))
client.apply({effect,slots:{inject:(name,f)=>f(),register:(meta,f)=>f({wide:true})},
 sessions:{list:{getSnapshot:()=>({byId:{one:{id:'one',retainedBy:{mainView:1}}}})}},
 modelDirectories:{directoryFor:()=>({store:{getSnapshot:()=>({current:route})}})},
 connection:{rpc:{async call(path,method,p,signal){
  assert.equal(p.text,undefined)
  if(p.op==='selection'){
    assert.deepEqual(p.model,{...route,cwd:undefined})
    console.log('selection',++turn,p.model.model,p.model.reasoningEffort)
    route=process.argv[3]?{provider:base.provider,model:process.argv[3],reasoningEffort:turn===1?process.argv[4]:undefined}:base
  }
  const result=await handler(method,p,signal,{principal:{kind:'owner'}})
  if(p.op==='status'&&result.value.panel==='off'&&turn)finish()
  return result
 }}}})
function finish(){for(const f of cleanup.reverse())f?.();process.exit(turn>=(process.argv[4]?3:2)?0:1)}
setTimeout(finish,240000)
await launch()
