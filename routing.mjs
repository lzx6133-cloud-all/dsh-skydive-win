import {cachedEntries,appKey} from './installed-apps.mjs'
import {isSimple} from './config.mjs'
import {classifyIntent} from './intent.mjs'

// This gate only skips classification. The SDK still resolves the installed
// target and enforces cancellation, permissions and launch verification.
export function exactOpen(text,entries){
 const match=/^(?:请帮我|帮我|请)?(?:打开一下|打开|启动|切换到|切到)\s*([\p{Script=Han}a-zA-Z0-9][\p{Script=Han}a-zA-Z0-9 ._+#-]{0,39})[。！!]?$/u.exec(text.trim())
 if(!match||/[\r\n]/.test(text))return false
 const name=match[1].trim().toLowerCase()
 if(/\.exe$|\.{2}|不|别|请|吗|呢|吧|取消|如果|是否|可以|然后|并|之后|再|接着|顺便|发送|输入|消息|搜索|点击|更新|关闭|设置|下载|安装|退出|删除|付款|转账|确认|授权|提交|执行|保存|上传|发布|密码|的/.test(name))return false
 const ids=new Set()
 for(const e of entries??cachedEntries()){
  if(e.name.trim().toLowerCase()===name)ids.add(appKey(e))
 }
 return ids.size===1&&!ids.has('')
}

// No arbitrary payloads or inferred targets in the deterministic navigation grammar.
export function navigation(text){
 return typeof text==='string'&&/^(?:请帮我|请|帮我)?(?:(?:点击|单击)(?:搜索框|搜索栏|播放|暂停|返回|刷新|下一页|上一页)|(?:向上|向下)滚动(?:一页|一下)?|(?:查找|定位)(?:搜索框|地址栏|搜索栏))[。！!]?$/.test(text)
}

export function effortFor(choice,text,guarded=false){
 if(guarded||!isSimple(text)||/不|别|取消|修改|失败|重试|纠正|顺便|接着|之后|同时|另外|接管/.test(text))return choice
 return ['medium','high','xhigh','max'].includes(choice?.reasoningEffort)?{...choice,reasoningEffort:'low'}:choice
}

// A provider may ignore cancellation. A late response must never unblock a
// superseded job, and a timeout must not silently grant desktop execution.
export async function decide(llm,choice,text,signal,limit=12000){
 signal.throwIfAborted()
 const controller=new AbortController()
 const timer=setTimeout(()=>controller.abort(Object.assign(Error('intent timeout'),{code:'INTENT_TIMEOUT'})),limit)
 const abort=()=>controller.abort(signal.reason)
 signal.addEventListener('abort',abort,{once:true})
 try{
  const bounded=new Promise((_,reject)=>controller.signal.addEventListener('abort',()=>reject(controller.signal.reason),{once:true}))
  return await Promise.race([classifyIntent(llm,choice,text,{signal:controller.signal}),bounded])
 }finally{
  clearTimeout(timer)
  signal.removeEventListener('abort',abort)
 }
}

// Log only fixed stage names and durations. No text, paths or window titles.
export class Timing{
 constructor(log){this.start=performance.now();this.log=log;this.times={}}
 mark(stage){this.times[stage]??=Math.round(performance.now()-this.start)}
 finish(result){
  if(!this.log)return
  this.mark('total')
  this.log('timing-ms '+result+' '+JSON.stringify(this.times))
  this.log=null
 }
}
