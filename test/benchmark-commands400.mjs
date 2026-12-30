// Route selection in isolation. No actual applications are launched.
import {resolve,join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {existsSync} from 'node:fs'
import assert from 'node:assert/strict'
const root=resolve(process.argv[2]||'.')
const mod=f=>import(pathToFileURL(join(root,f)))
const plan=existsSync(join(root,'local-plan.mjs'))?(await mod('local-plan.mjs')).planOpen:null
const {exactOpen}=await mod('routing.mjs')
const names=['哔哩哔哩','微信','计算器','记事本','网易云音乐','Google Chrome','Microsoft Edge','Visual Studio Code','飞书']
const entries=names.map((name,i)=>({name,target:'C:\\Test\\program'+i+'.exe',source:'desktop'}))
const phrases=[
 ['打开哔哩哔哩','帮我开一下B站','打开小破站','启动bilibili','帮我把B站调出来','切换到哔哩哔哩','打开哔站','启动blbl','打开比哩比哩'],
 ['打开微信','切换到WeChat','打开weixin','打开WX'],
 ['启动计算器','打开calculator','打开jisuanqi'],
 ['打开记事本','启动notepad','打开jishiben'],
 ['打开网易云音乐','打开网易云'],
 ['启动Google Chrome','打开谷歌浏览器','切换到Chrome'],
 ['打开Microsoft Edge','启动Edge'],
 ['打开Visual Studio Code','打开 VS Code'],
 ['启动飞书','切到Lark']]
const negative=['打开B站，然后搜索','帮我打开网易云并播放','打开微信发消息','打开计算器吗','不要打开记事本','打开微信.exe','打开微信或飞书','请问怎么打开微信','关闭微信','我喜欢B站','把B站删除','启动C:\\Test.exe','打开未安装应用','切到微信然后发送','打开微信\n点击','打开小破站吗','启动B站;calc','打开微信并付款','启动Calculator.exe','现在几点']
let total=0,correct=0,wrong=0,unsafe=0
for(const [i,group] of phrases.entries())for(const q of group){
 total++
 if(plan){
  const p=plan(q,entries,()=>null)
  if(p?.entry.target===entries[i].target)correct++
  else if(p)wrong++
 }else if(exactOpen(q,entries))correct++
}
for(const q of negative)if(plan?plan(q,entries,()=>null):exactOpen(q,entries))unsafe++
const dup=[...entries,{name:'微信',target:'D:\\other.exe'}]
if(plan?plan('打开微信',dup,()=>null):exactOpen('打开微信',dup))unsafe++
console.log({path:plan?'local-plan':'skip-classification',correct,total,wrong,unsafe,negatives:negative.length+1})
assert.equal(unsafe+wrong,0)
if(plan)assert.equal(correct,total)
