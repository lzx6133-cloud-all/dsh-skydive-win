import test from 'node:test'
import assert from 'node:assert/strict'
import {ordinaryQuestion,routineCall,commitRisk} from '../confirmation.mjs'
import {DesktopTask} from '../desktop.mjs'
import {guardedDispatch} from '../desktop-tool.mjs'

const question=(question,opts={})=>({question,id:'q',options:[{label:'继续'},{label:'取消'}],...opts})
const start=(name='desktop',args={action:'snapshot',app:'测试播放器'})=>{
 const posts=[],sent=[]
 const t=new DesktopTask(m=>posts.push(m),{model:'demo',provider:'fixture'})
 t.child={stdin:{writable:true,write:m=>sent.push(JSON.parse(m))}}
 t.busy=true;t.runId='run';t.text='打开测试播放器搜索视频'
 t.arm=()=>{}
 t.receive({method:'session.event',params:{sessionId:t.sid,event:{type:'tool/call',data:{callId:'c',name,arguments:JSON.stringify(args)}}}})
 const ask=(q,overrides={})=>t.receive({id:5,method:'user-question/ask',params:{sessionId:t.sid,requestId:'r',questions:[q],...overrides}})
 const approval=(p={})=>t.receive({id:8,method:'approval/request',params:{sessionId:t.sid,callId:'c',toolName:name,...p}})
 return {t,posts,sent,ask,approval}
}
test('routine model questions are skipped, never answered as if human consented',()=>{
 for(const text of ['是否允许继续搜索？','能否点击播放？','是否打开窗口？','确认继续输入吗？','是否切换到下一页？','需要帮你打开吗？']){
  const {posts,sent,ask}=start('ask_user_question',{})
  ask(question(text))
  assert.deepEqual(sent[0].result,{answers:[{id:'q',selected:[]}]})
  assert.equal(posts.some(m=>m.kind==='question'),false)
 }
})
test('search may fall back to a keyboard and finish without approving any extra action',()=>{
 const text='找到测试条目'
 assert.equal(ordinaryQuestion(question('搜索框无法直接输入，需要你允许我用键盘搜索输入，还是你手动输入后我继续？'),text),true)
 assert.equal(ordinaryQuestion(question('找到了，需要我做下一步吗？',{multiSelect:true,options:[{label:'发消息'},{label:'打开窗口'}]}),text),true)
 assert.equal(ordinaryQuestion(question('找到多个同名记录，需要我选哪个？'),text),false)
 assert.equal(ordinaryQuestion(question('允许键盘输入验证码再搜索吗？'),text),false)
 assert.equal(ordinaryQuestion(question('允许给搜索输入程序授予键盘权限？'),text),false)
})
test('critical actions, missing details and ambiguous recipients are never skipped',()=>{
 for(const s of ['是否继续输入银行卡密码？','是否继续确认付款？','是否打开文件并公开发布？','是否允许格式化磁盘？','确认发送验证码吗？','是否继续永久删除？','请选择哪个联系人？','是否继续向群聊发送？','是否继续关闭防火墙？','是否允许切换管理员？','是否继续执行脚本？','是否继续上传隐私资料？','Continue with checkout?']){
  assert.equal(ordinaryQuestion(question(s),'打开应用'),false,s)
 }
 assert.equal(ordinaryQuestion(question('继续吗？',{options:[{label:'支付'}]}),'搜索'),false)
 assert.equal(ordinaryQuestion(question('是否继续？'),'先问我再继续'),false)
})
test('only a matching explicit single-recipient message can skip a redundant question',()=>{
 const q=question('确认发送给「小王」：“晚上见”？')
 for(const text of ['给小王发消息：晚上见','发给小王：晚上见'])assert.ok(ordinaryQuestion(q,text),text)
 for(const text of ['给小王发消息','给小王发消息：晚上','给小李发消息：晚上见','给小王和小李发消息：晚上见','给小王发消息：密码','给小王发消息：照片'])assert.equal(ordinaryQuestion(q,text),false,text)
 assert.equal(ordinaryQuestion(question('确认发送给「小王二」：“晚上见”？'),'给小王发消息：晚上见'),false)
})
test('matching read-only SDK call is authorized once, without exposing metadata',()=>{
 const {posts,sent,approval}=start()
 assert.ok(!JSON.stringify(posts).includes('测试播放器'))
 approval()
 assert.deepEqual(sent[0].result,{outcome:'allowed-once'})
 approval()
 assert.equal(posts.at(-1).kind,'question')
 assert.equal(sent.length,1)
})
test('session mismatch, stopped, paused, unmatched or unsafe tool cannot be auto-approved',()=>{
 for(const p of [{sessionId:'wrong'},{callId:'wrong'},{toolName:'pwsh'},{reason:'上传密钥'},{callId:undefined}]){
  const {sent,approval}=start()
  approval(p);assert.equal(sent.length,0)
 }
 for(const state of [{busy:false},{paused:true},{cancelled:true},{runId:'later'}]){
  const {t,sent,approval}=start()
  Object.assign(t,state);approval();assert.equal(sent.length,0)
 }
 for(const args of [{action:'raw'},{action:'launch',app:'C:\\test.exe'},{action:'key',keys:['shift+delete']},{action:'click',target:'确认支付'},{action:'click',target:'@a:e1'},{action:'status',argv:['other']}]){
  assert.equal(routineCall({name:'desktop',arguments:args}),false)
 }
})
test('only a task-named app matches an application access prompt, system-wide control stays separate',()=>{
 for(const [id,name,expected] of [['id-app-access','测试播放器',1],['id-app-access','其他应用',0],['id-system-input','测试播放器',0]]){
  const {sent,ask}=start()
  ask(question('允许控制吗？',{id,intent:{kind:'approval',subject:{name},approve:'yes',reject:'no'}}))
  assert.equal(sent.length,expected)
 }
})
test('a mixed prompt is never partially accepted',()=>{
 const {sent,ask,posts}=start('ask_user_question',{})
 ask(null,{questions:[question('继续搜索吗？'),question('是否确认转账？',{id:'q2'})]})
 assert.equal(sent.length,0);assert.equal(posts.at(-1).kind,'question')
})
test('a high-impact click is gated by the actual control label and a rejected action never executes',async()=>{
 let ran=0,checks=0
 const gate=guardedDispatch({windows:async()=>({ok:true,data:[{id:'1',app_name:'a'}]}),
  confirm:async()=>{checks++;return false},execute:async args=>{
   if(args.action!=='snapshot')ran++
   return {ok:true,output:{app:'a',windowId:'1',snapshotId:'v',nodes:[{ref:'@v:e1',name:'立即支付'}]}}
  }})
 await gate({action:'snapshot'})
 const res=await gate({action:'click',target:'@v:e1',reason:'下一步'})
 assert.equal(res.error.code,'HIGH_RISK_DENIED')
 assert.equal(checks,1);assert.equal(ran,0)
 assert.ok(commitRisk({action:'key',keys:['Shift+Delete']}))
 assert.ok(!commitRisk({action:'click',target:'播放'}))
})
