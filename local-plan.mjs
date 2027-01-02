import {statSync} from 'node:fs'
import {win32} from 'node:path'
import {cachedEntries,appKey} from './installed-apps.mjs'
import {resolveMemory} from './app-ai.mjs'
import {routineCall,highRisk} from './confirmation.mjs'
import {withSignal} from './agent-desktop.mjs'
import {openApp,instantReply} from './instant.mjs'
import {probeLaunch,fastTypeText,fastFocus} from './fast-desktop.mjs'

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

const NAME_RE=/^([\p{Script=Han}a-z0-9][\p{Script=Han}a-z0-9 ._+#-]*)$/iu
const REJECT_NAME=/\.exe$|\.\.|不|别|请|吗|呢|吧|取消|如果|是否|然后|并|之后|再|接着|顺便|发送|输入|消息|搜索|点击|更新|关闭|设置|下载|安装|退出|删除|付款|转账|确认|授权|提交|执行|保存|上传|发布|密码|的|帮我/i
function resolveTarget(name,entries,memory){
 if(!name||name.length>40||!NAME_RE.test(name)||REJECT_NAME.test(name)||highRisk(name))return null
 const key=normalize(name), names=aliases.get(key)
 const hits=new Map()
 for(const e of entries){
  const n=normalize(e.name)
  if(n===key||names?.has(n))hits.set(appKey(e),e)
 }
 if(hits.size>1)return null
 let remembered
 try{remembered=memory(name,entries)}catch{return null}
 let entry=hits.values().next().value
 if(remembered&&entry&&appKey(entry)!==appKey(remembered))return null
 entry??=remembered
 if(!entry||entry.appId||entry.launch==='store'||!/^([a-z]:\\)[^:\r\n]*\.exe$/i.test(entry.target)
  ||highRisk(win32.basename(entry.target))||!routineCall({name:'desktop',arguments:{action:'launch',app:entry.name}}))return null
 return entry
}
export function planOpen(text,entries=cachedEntries(),memory=resolveMemory){
 if(typeof text!=='string'||/[\r\n\t]/.test(text)||text.length>90)return
 const q=text.trim().replace(/^(?:请帮我|帮我|请)\s*/,'').replace(/[。！!]$/,'').trim()
 const m=/^(打开一下|开一下|打开|启动|切换到|切到|切换至)\s*(.+)$/.exec(q)
 const bring=/^把\s*(.+?)\s*(调出来|打开|切到前台)$/.exec(q)
 const name=(m?.[2]??bring?.[1]??'').trim()
 const entry=resolveTarget(name,entries,memory)
 if(entry)return {entry:{...entry,directOnly:true},focusOnly:!!m?.[1].startsWith('切')||bring?.[2]==='切到前台',spoken:name}
 // 复合指令：先本地发射“打开/启动 X”，后面的步骤（输入、点击…）交给模型接力。
 // 只认带明确连接词的句子，避免把应用名里正常出现的字当分隔符。
 if(m&&['打开一下','开一下','打开','启动'].includes(m[1])){
  const rest=m[2].trim()
  const connector=/(?:[，,]\s*)?(?:并且|并|然后|接着|之后|顺便|再)\s*/gu
  let hit
  while((hit=connector.exec(rest))){
   const candidate=rest.slice(0,hit.index).trim()
   const remainder=rest.slice(hit.index+hit[0].length).trim()
   if(!candidate||!remainder||remainder.length>200)continue
   const hitEntry=resolveTarget(candidate,entries,memory)
   if(hitEntry){
    // 记事本 + 纯“输入/键入/填写/写 <文本>”：本机启动确认后直接输入，零模型。
    if(/notepad\.exe$/i.test(String(hitEntry.target||''))){
     const typed=/^(?:输入|键入|填写|写)\s*[:：]?\s*(.+)$/u.exec(remainder)
     if(typed){
      let text=typed[1].trim()
      const quoted=/^["'“「](.*)["'”」]$/u.exec(text)
      if(quoted)text=quoted[1].trim()
      if(text&&text.length<=200&&!/[\r\n\t\0]/.test(text)&&!/并|然后|接着|之后|顺便|再|保存|关闭|发送|提交|删除|确认|点击|按下|回车/.test(text))
       return {entry:{...hitEntry,directOnly:true},focusOnly:false,spoken:candidate,typing:{text}}
     }
    }
    return {entry:{...hitEntry,directOnly:true},focusOnly:false,spoken:candidate,remainder}
   }
  }
 }
 return
}

export async function executeOpen(plan,signal){
 const {entry,focusOnly,typing,spoken}=plan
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
 let verified=result.ok&&result.evidence?.state==='window'&&result.evidence.foreground===true
 // 偶尔系统前台锁让新窗口停在后面：确认到窗口就先主动切前台，再继续输入/接力。
 if(result.ok&&result.evidence?.state==='window'&&!verified){
  try{const f=await fastFocus(result.evidence.app||win32.basename(String(target)),{headed:true,signal});if(f?.ok)verified=true}catch{}
 }
 // 启动确认偶尔会比窗口出现晚；只要 launch 已成功派发，就在短窗口内等前台切到目标进程再输入。
 // typeText 自己会校验前台进程名，不是目标就拒绝，绝不会把字敲进别的窗口。
 if(result.ok&&typing?.text){
  for(let i=0;i<24;i++){
   const typed=await fastTypeText(typing.text,{expect:win32.basename(String(target)),signal})
   if(typed?.ok)return {verified:true,pid:result.evidence?.pid,reply:'已打开'+(spoken||name)+'并输入了「'+typing.text+'」。'}
   if(typed?.cancelled||signal?.aborted)return {verified:false,reply:'已取消输入。'}
   if(typed?.error?.code!=='FOREGROUND_MISMATCH')break
   await new Promise(resolve=>setTimeout(resolve,150))
  }
  return {verified:false,pid:result.evidence?.pid,reply:'已打开'+(spoken||name)+'，但自动输入未确认，请核对窗口或手动输入。'}
 }
 return {verified,pid:result.evidence?.pid,reply:instantReply(name,result)}
}
