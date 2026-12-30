import {statSync} from 'node:fs'
import {win32} from 'node:path'
import {cachedEntries,appKey} from './installed-apps.mjs'
import {resolveMemory} from './app-ai.mjs'
import {routineCall,highRisk} from './confirmation.mjs'
import {withSignal} from './agent-desktop.mjs'
import {openApp,instantReply} from './instant.mjs'
import {probeLaunch} from './fast-desktop.mjs'

// Whole phrases only. No fuzzy scoring or arbitrary command-line arguments.
const groups=[
 ['哔哩哔哩','bilibili','b站','小破站','哔站','比哩比哩','blbl'],
 ['微信','wechat','weixin','wx'],['网易云音乐','网易云','wangyiyunyinyue'],
 ['google chrome','chrome','谷歌浏览器'],['microsoft edge','edge','微软浏览器'],
 ['记事本','notepad','jishiben'],['计算器','calculator','jisuanqi'],
 ['visual studio code','vscode','vs code'],['飞书','feishu','lark']
]
const normalize=s=>s.toLowerCase().replace(/ +/g,'')
const aliases=new Map()
for(const group of groups){
 const names=new Set(group.map(normalize))
 for(const name of names)aliases.set(name,names)
}

export function planOpen(text,entries=cachedEntries(),memory=resolveMemory){
 if(typeof text!=='string'||/[\r\n\t]/.test(text)||text.length>90)return
 const q=text.trim().replace(/^(?:请帮我|帮我|请)\s*/,'').replace(/[。！!]$/,'').trim()
 const m=/^(打开一下|开一下|打开|启动|切换到|切到|切换至)\s*(.+)$/.exec(q)
 const bring=/^把\s*(.+?)\s*(调出来|打开|切到前台)$/.exec(q)
 const name=(m?.[2]??bring?.[1]??'').trim()
 if(!name||name.length>40||!/^([\p{Script=Han}a-z0-9][\p{Script=Han}a-z0-9 ._+#-]*)$/iu.test(name)
  ||/\.exe$|\.\.|不|别|请|吗|呢|吧|取消|如果|是否|然后|并|之后|再|接着|顺便|发送|输入|消息|搜索|点击|更新|关闭|设置|下载|安装|退出|删除|付款|转账|确认|授权|提交|执行|保存|上传|发布|密码|的|帮我/i.test(name)
  ||highRisk(name))return
 const key=normalize(name), names=aliases.get(key)
 const hits=new Map()
 for(const e of entries){
  const n=normalize(e.name)
  if(n===key||names?.has(n))hits.set(appKey(e),e)
 }
 if(hits.size>1)return
 let remembered
 try{remembered=memory(name,entries)}catch{return}
 let entry=hits.values().next().value
 if(remembered&&entry&&appKey(entry)!==appKey(remembered))return
 entry??=remembered
 if(!entry||entry.appId||entry.launch==='store'||!/^([a-z]:\\)[^:\r\n]*\.exe$/i.test(entry.target)
   ||highRisk(win32.basename(entry.target))||!routineCall({name:'desktop',arguments:{action:'launch',app:entry.name}}))return
 return {entry:{...entry,directOnly:true},focusOnly:!!m?.[1].startsWith('切')||bring?.[2]==='切到前台'}
}

export async function executeOpen({entry,focusOnly},signal){
 const {name,target}=entry
 const valid=statSync(target,{throwIfNoEntry:false})
 if(!valid?.isFile()||!valid.size)return {verified:false,reply:'应用入口已失效，请刷新应用索引。'}
 signal.throwIfAborted()
 if(focusOnly){
  const result=await probeLaunch(target,{full:true,activate:true,signal})
  const verified=result?.state==='window'&&result.foreground===true
  return {verified,reply:verified?'已切到'+name+'。':'未能切换到「'+name+'」的窗口，未启动新实例。'}
 }
 const result=await withSignal(signal,()=>openApp(name,undefined,entry))
 const verified=result.ok&&result.evidence?.state==='window'&&result.evidence.foreground===true
 return {verified,pid:result.evidence?.pid,reply:instantReply(name,result)}
}
