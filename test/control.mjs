import {test} from 'node:test'
import assert from 'node:assert/strict'
import {fork} from 'node:child_process'
import {once} from 'node:events'
import {DesktopTask} from '../desktop.mjs'
import {resumeFence} from '../observer.mjs'

const target={appId:'demo',windowId:'A'}
function observation(f,id='s',callId='read'){
 f.event(id,{type:'tool/call',data:{name:'cua_run_code',callId}})
 f.admit({sessionId:id,method:'getState',target})
 return failed=>f.event(id,{type:'tool/result',data:{message:{source:{callId},isError:failed}}})
}
test('恢复前必须有同一会话和窗口的独立成功读取，切换或过期后重新读取',()=>{
 let now=0
 const f=resumeFence(()=>now)
 const click=(overrides={})=>f.admit({sessionId:'s',method:'click',target,...overrides})
 for(const method of ['typeText','scroll','pressKey','selectText','drag','invoke','unknown'])assert.equal(click({method}),false)
 assert.equal(click({method:'toggleMouse'}),true)
 assert.equal(click({method:'toggleMouse',useSystemInput:true}),false)
 const finish=observation(f)
 assert.equal(click(),false)
 finish(true);assert.equal(click(),false)
 observation(f)(false)
 assert.ok(click())
 assert.equal(click({sessionId:'other'}),false)
 assert.equal(click({target:{...target,windowId:'B'}}),false)
 assert.equal(click({target:undefined}),false)
 assert.equal(click({target:{...target,appId:'other'}}),false)
 now=30000;assert.equal(click(),false)
 observation(f)(false)
 assert.ok(click({method:'activate'}))
 assert.equal(click(),false)
 const pending=observation(f)
 click({method:'show'});pending(false);assert.equal(click(),false)
})
test('旧进程回包和重复继续不会重放任务，恢复失败不重新提交',()=>{
 const events=[],task=new DesktopTask(x=>events.push(x),{provider:'demo',model:'demo'})
 const ops=[]
 function child(){return {exitCode:null,stdin:{writable:true,write(s){ops.push(JSON.parse(s))},end(){}},kill(){this.killed=true}}}
 const old=task.child=child()
 task.ready=true;task.send('test')
 const id=task.runId
 assert.equal(task.phase,'running')
 assert.ok(task.pause('click'));assert.ok(old.killed)
 assert.equal(task.phase,'paused')
 assert.equal(task.continueRun(id,true),false)
 assert.equal(task.continueRun('stale'),false)
 task.start=()=>{task.child=child();task.rpc('init','initialize',{})}
 assert.ok(task.continueRun(id))
 assert.notEqual(task.runId,id)
 assert.equal(task.continueRun(id),false)
 task.handleLine(JSON.stringify({id:1,result:{sessionId:'late'}}),old)
 assert.notEqual(task.serverSid,'late')
 task.handleLine(JSON.stringify({id:ops.at(-1).id,result:{}}))
 assert.equal(ops.at(-1).method,'session/resume')
 task.handleLine(JSON.stringify({id:ops.at(-1).id,error:{message:'gone'}}))
 assert.equal(task.phase,'error')
 assert.equal(ops.filter(x=>x.method==='session/prompt').length,1)
 task.close()
})
test('只有普通移动允许自动继续，授权中拒绝暂停，未启用窗口检查不能提交',()=>{
 const t=new DesktopTask(()=>{},null)
 t.runId='one';t.prompted=true;t.ready=true;t.busy=true;t.accepted=true;t.text='original-unsafe-to-repeat'
 t.questions=[{secure:true}]
 assert.equal(t.phase,'approval');assert.equal(t.pause('move'),false)
 t.questions=[];assert.ok(t.pause('move'));assert.ok(t.autoAllowed)
 const records=[]
 t.start=()=>{t.ready=true;t.write=x=>records.push(x);t.prompt()}
 assert.ok(t.continueRun('one',true))
 assert.equal(records.length,0)
 t.operation({ready:true,guard:true})
 assert.equal(records[0].method,'session/prompt')
 assert.match(records[0].params.contentBlocks[0].text,/旧画面/)
 assert.doesNotMatch(records[0].params.contentBlocks[0].text,/original-unsafe-to-repeat/)
 t.pause('move');assert.equal(t.autoAllowed,false)
 t.close()
})
for(const method of ['click','toggleMouse','typeText'])test('恢复进程在模拟原生派发前拦截 '+method,async()=>{
 const p=fork(new URL('./stale-child.mjs',import.meta.url),[method],{silent:true,env:{...process.env,SKYDIVE_RECHECK:'1'},windowsHide:true})
 const output=[]
 p.on('message',m=>output.push(m))
 const [code]=await once(p,'exit')
 assert.equal(code,78)
 assert.deepEqual(output,[])
})
