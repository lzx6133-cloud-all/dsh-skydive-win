import test from 'node:test'
import assert from 'node:assert/strict'
import {bindWindow,guardedDispatch} from '../desktop-tool.mjs'
const target={id:'w-1',app_name:'sample.exe',visible:true,accessible:true,is_focused:true}
const windows=(...rows)=>async()=>({ok:true,data:{windows:rows}})
test('host and panel cannot become implicit foreground targets',async()=>{
 for(const app_name of ['DeepSeek Harness.exe','HARNESSPANEL.EXE','DeepSeek Harness']){
  const list=windows({...target,app_name})
  for(const request of [{action:'snapshot'},{action:'key',windowId:'w-1'},{action:'focus',windowId:'w-1'},{action:'find'}]){
   assert.equal((await bindWindow(request,list)).error.code,'TARGET_REQUIRED')
  }
  assert.ok((await bindWindow({action:'focus',app:app_name,windowId:'w-1'},list)).ok)
 }
})
test('stale IDs, wrong app and ambiguous siblings never select a new window',async()=>{
 const row={...target,is_focused:false}
 const list=windows(row,{...row,id:'w-2'})
 for(const request of [{windowId:'w-3'},{app:'wrong',windowId:'w-1'},{app:'sample'}]){
  assert.ok(!(await bindWindow({action:'focus',...request},list)).ok)
 }
 assert.equal((await bindWindow({action:'focus',windowId:'w-2'},list)).args.windowId,'w-2')
 for(const patch of [{visible:false},{accessible:false},{minimized:true},{is_focused:false}])
  assert.equal((await bindWindow({action:'key',windowId:'w-1'},windows({...target,...patch}))).ok,false)
})
test('unscoped keys and key sequences cannot go to the current app',async()=>{
 let count=0
 const gate=guardedDispatch({windows:windows(target),execute:async a=>{count++;return {ok:true}}})
 assert.equal((await gate({action:'key',keys:['tab']})).error.code,'TARGET_REQUIRED')
 assert.equal((await gate({action:'key',keys:['tab','enter'],app:'sample'})).error.code,'ONE_KEY_ONLY')
 assert.equal(count,0)
})
test('keys inherit observed window identity, never replay on foreground loss',async()=>{
 let calls=[]
 const gate=guardedDispatch({windows:windows(target),execute:async q=>{
  if(q.action==='snapshot')return {ok:true,output:{app:'sample',windowId:'w-1',snapshotId:'id',nodes:[]}}
  calls.push(q);return {ok:false,error:{code:'POLICY_DENIED',message:'foreground required'}}
 }})
 await gate({action:'snapshot',app:'sample'})
 await gate({action:'key',app:'sample',keys:['tab']})
 assert.equal(calls.length,1)
 assert.equal(calls[0].windowId,'w-1')
 assert.equal(calls[0].app,'sample')
})
