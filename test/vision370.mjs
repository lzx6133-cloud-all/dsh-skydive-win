import test from 'node:test'
import assert from 'node:assert/strict'
import {mediaInfo,visualActions,ScreenRelay} from '../screen-session.mjs'
import {LatestMedia,receiverFor} from '../realtime.mjs'
import {waitForElement} from '../desktop-tool.mjs'

const choice={provider:'fixture',model:'mock',accountId:'a'}
const image=()=>({ok:true,at:Date.now(),jpeg:'/9j/EQ==',width:80,height:40,frameId:'f'})
const store={get:()=>({saveImage:async()=>({width:80,height:40})})}
const frame={action:'screen_frame'}
const point={action:'pointer',frameId:'f',gesture:'mark',x:40,y:20}
const crop={...frame,frameId:'f',x:0,y:0,endX:79,endY:39}
test('media declaration, unknown, provider timeout and catalog fallback',async()=>{
 const caps=await mediaInfo({resolveModelInfo:async()=>({input:['text','image','video','audio']})},choice)
 assert.deepEqual(caps,{vision:'image',video:true,audio:true})
 assert.equal((await mediaInfo({listModels:async()=>[{id:'mock',input:['text']}]},choice)).vision,'unsupported')
 assert.equal((await mediaInfo({},choice)).vision,'unknown')
 const keep=setTimeout(()=>{},1000)
 try{assert.equal((await mediaInfo({resolveModelInfo:()=>new Promise(()=>{})},choice,20)).vision,'unknown')}
 finally{clearTimeout(keep)}
})
test('explicit, local, matching RTC receiver only',()=>{
 const config={...choice,url:'http://127.0.0.1:8080/whip',audio:true}
 const caps={vision:'image',video:true,audio:false}
 const check=(extra,flags=caps)=>receiverFor(JSON.stringify({...config,...extra}),choice,flags)
 assert.deepEqual(check({}),{url:config.url,audio:false})
 for(const patch of [{accountId:'b'},{provider:'another'},{model:'other'},{url:'http://localhost:8080/test'},{url:'http://127.0.0.1:1234@host/path'},{url:'https://host/test'},{url:'http://127.0.0.1:67890/a'}])assert.equal(check(patch),null)
 assert.equal(check({},{vision:'image'}),null)
})
test('latest frame only, no audio without opt-in, run boundaries and pause',()=>{
 const task={choice,busy:true,runId:'a',sid:'s',questions:[]}
 task.screen=new ScreenRelay(task);task.screen.set('g')
 const m=task.screen.media=new LatestMedia({audio:false})
 const p={grant:'g',sid:'s',runId:'a',jpeg:'/9j/abc',at:Date.now(),wav:'UklGAAA'}
 m.put(task,p);m.put(task,{...p,jpeg:'/9j/def'})
 assert.equal(m.take(task,{...choice,accountId:'b'}),null)
 const hit=m.take(task,choice)
 assert.equal(hit.jpeg,'/9j/def');assert.ok(!hit.wav&&!m.take(task,choice).jpeg)
 m.put(task,p);task.runId='b';assert.equal(m.take(task,choice).jpeg,undefined)
 m.put(task,{...p,runId:'b',at:Date.now()-2000})
 assert.equal(m.take(task,choice).jpeg,undefined)
 task.paused=true;assert.equal(m.take(task,choice),null)
 task.screen.set('');assert.equal(task.screen.media,null)
})
test('invalid crop, mismatched frame, malformed wait, oversized images and future timestamps',async()=>{
 const send=visualActions(store,async()=>image())
 for(const patch of [{x:-1},{x:NaN},{endX:80},{endY:40},{x:79},{endX:undefined},{waitMs:2001},{waitMs:1.1},{detail:'foo'},{frameId:'old'}]){
  await send(frame);assert.equal((await send({...crop,...patch})).ok,false)
 }
 await send(frame);assert.ok((await send(crop)).ok)
 for(const patch of [{width:1153},{at:Date.now()+9999},{height:865}]){
  assert.equal((await visualActions(store,async()=>({...image(),...patch}))(frame)).ok,false)
 }
})
test('static wait emits no attachment and invalidates the earlier proof',async()=>{
 const run=visualActions(store,async q=>q.waitMs?{ok:true,output:{effect:'unchanged'}}:image())
 await run(frame)
 assert.deepEqual((await run({...frame,waitMs:400,frameId:'f'})).output,{effect:'unchanged'})
 assert.equal((await run(point)).error.code,'STALE_FRAME')
})
test('late attachment cannot revive a canceled or replaced action',async()=>{
 let resume
 const run=visualActions({get:()=>({saveImage:()=>new Promise(r=>resume=r)})},async()=>image())
 const pending=run(frame)
 await new Promise(setImmediate);run.reset();resume({width:80,height:40})
 assert.equal((await pending).ok,false)
 assert.equal((await run(point)).error.code,'STALE_FRAME')
})
test('bounded target wait only retries missing elements in a named window',async()=>{
 let calls=0
 const missing={error:{code:'ELEMENT_NOT_FOUND'}}
 const find=async()=>++calls===2?{ref:'here'}:missing
 assert.equal((await waitForElement({waitMs:500},1000,find)).error.code,'BAD_WAIT')
 const args={waitMs:1000,windowId:'A'}
 assert.equal((await waitForElement(args,1000,find)).ref,'here')
 assert.equal(calls,2)
 const c=new AbortController()
 setTimeout(()=>c.abort(),25)
 assert.equal((await waitForElement(args,1000,find,c.signal)).error.code,'CANCELLED')
 assert.equal(calls,3)
})
test('visual telemetry has no JPEG, window title, coordinates or identifier',()=>{
 const lines=[],posts=[]
 const t={choice,busy:true,runId:'a',sid:'s',questions:[],post:m=>posts.push(m),log:m=>lines.push(m),child:{send(){}}}
 const s=t.screen=new ScreenRelay(t)
 s.set('g');s.request({id:'secret',args:frame},t.child)
 s.accept({...posts[0],reply:{...image(),title:'secret',x:45,encodeMs:8}})
 assert.match(lines[0],/"encodeMs":8/)
 assert.doesNotMatch(lines[0],/secret|jpeg|\/9j|frameId|"x"/)
})
