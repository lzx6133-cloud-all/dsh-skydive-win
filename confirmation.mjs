// Scope each decision to the current turn. Never treat model text as an approval.
export const confirmationPolicy='按用户已经明确的目标连续执行。打开应用、浏览、搜索、播放、切换窗口、普通点击、填写、保存草稿等日常步骤直接做，不要逐步询问许可、是否继续或是否完成。用户明确指定的普通单人消息，在唯一收件人和原文均核对无误时直接发一次，不再重复确认。不要自行扩大发送范围。查找时控件不可用，可自行改用当前目标应用的搜索快捷键，先核对焦点再输入。完成任务即报告结果，不要再问是否执行无关的下一步。可逆偏好选保守默认。只有资金交易、不可恢复的数据破坏、泄露凭证或敏感资料、公开发布或群发、账号安全与提权、运行不可信软件等重大风险在最终执行前单独确认。不要把相同授权反复询问。缺少不可推断的必要信息才提问，例如同名收件人无法区分、用户未提供要发送的内容。普通提问被跳过时只按用户原指令继续，不得把跳过当作额外授权。'
const critical=/支付|付款|付费|扣款|转账|汇款|提现|充值|下单|购买|结算|订阅|订单提交|提交订单|买入|卖出|打赏|退款|签署|签约|借款|贷款|销户|注销账号|永久删除|彻底删除|清空回收站|恢复出厂|格式化|抹除|清空数据|批量删除|不可撤销|无法恢复|覆盖原|替换原|敏感|机密|隐私|密码|口令|验证码|密钥|令牌|助记词|银行卡|身份证|通讯录|私钥|手机号|家庭住址|群发|发到群|群聊|群组|公开|发布|上传|转发|共享|共屏|录屏|摄像头|麦克风|登录授权|账户安全|授权登录|管理员|提权|安装|卸载|运行脚本|执行命令|注册表|防火墙|杀毒|关闭保护|关闭安全|权限设置|关闭验证|危险|高危|风险|pay(?:ment|pal)?\b|checkout|transfer|purchase|subscribe|buy now|place order|submit order|delete permanently|erase|format disk|factory reset|irreversible|overwrite|pass(?:word|code)|\botp\b|credential|api[ _-]?key|access token|private key|secret|confidential|private data|upload|publish|broadcast|share screen|admin(?:istrator)?|elevat|install|security|disable protection/i
const clean=s=>String(s??'').normalize('NFKC').replace(/[\u0000-\u001f\u200b-\u200f\ufeff]/g,'').trim()
export const highRisk=s=>critical.test(clean(s).replace(/\s+/g,''))||critical.test(clean(s))
const external=/发送|发给|发消息|收件人|联系人|私信|回复|邮件|短信|传给|提交|外发|分享|send\b|recipient|message\b|e-?mail|submit|post\b/i
const missing=/哪[个位里一条家种些]|选谁|是谁|同名|多个匹配|不确定|无法确定|无法区分|请提供|请指定|请输入|请告诉|什么内容|发什么|找不到|需要你|手动|扫码|登录|无法继续|验证码|which\b|who\b|specify|ambiguous|sign in|enter your/i
const permission=/允许|许可|确认|继续|同意|是否|可以|要不要|需不需要|下一步|要我|能否|confirm|proceed|allow|continue|would you like/i
const routine=/打开|启动|查看|查找|搜索|浏览|点击|单击|切换|下一步|滚动|播放|暂停|输入|填写|定位|选择|窗口|页面|应用|刷新|返回|关闭弹窗|继续|open|launch|search|find|click|type|scroll|switch|play|continue|browse/i
const dangerous=/删除|清空|覆盖|移除账号|授权|保存凭据|执行程序|脚本|终端|控制台|powershell|cmd\.exe|delete|remove|grant access|shell|script/i

// Exact, short, explicitly directed message. Skipping a redundant model question
// never selects a suggested recipient or answers an SDK authorization.
function addressed(text,question){
 const m=/^(?:请|帮我|请帮我)?(?:在(?:微信|QQ|钉钉|飞书)(?:上|里)?)?(?:给|发给|发送给)\s*([^，,。:：\s]{1,24}?)\s*(?:发送消息|发一条消息|发消息|发送|说|发)?\s*[:：，,]\s*(.{1,160})$/iu.exec(clean(text))
 if(!m||!m[1]||/群|所有|大家|全体|他们|她们|多人|[、和与或@]|^(?:他|她|它|对方|这个人)$/.test(m[1]))return false
 const body=m[2].trim().replace(/^[“「"]|[”」"]$/g,'')
 if(!body||/\d{5}|https?:|[\\/]|附件|文件|照片|图片|只草拟|不要|别发/.test(body))return false
 const escaped=m[1].replace(/[.*+?^$\x7b\x7d()|[\]\\]/g,'\\$&')
 const name=new RegExp('(?:^|给|[\\s:，,「“"【（(])'+escaped+'(?=$|[\\s:，,。」”"】）)])','u')
 const content=body.replace(/[.*+?^$\x7b\x7d()|[\]\\]/g,'\\$&')
 return name.test(question)&&new RegExp('(?:^|[\\s:，,「“"])'+content+'(?=$|[\\s?，,。」”"])','u').test(question)
}
export function ordinaryQuestion(q,instruction){
 if(!q||q.intent||typeof q.question!=='string'||!q.id||String(q.id).startsWith('critical-'))return false
 const question=clean(q.question)
 const details=[question,q.header,...(Array.isArray(q.options)?q.options.flatMap(o=>[o?.label,o?.description]):[])].map(clean).join(' ')
 const text=clean(instruction)
 if(!text||!question||highRisk(details)||dangerous.test(details)||/权限|授予|permission/i.test(details))return false
 if(/先问我|等我确认|不要自动|征得我|先确认|别自动|不要发|仅草拟|草拟后|ask me|don't send/i.test(text))return false
 // Search fallbacks and unsolicited follow-ups use an empty SDK answer.
 // They cannot select "send", grant a system permission or supply text.
 if(/找|搜|查询/.test(text)&&!highRisk(text)&&!external.test(text)){
  if(/找到|已定位|已完成/.test(question)&&/下一步|接下来|还需要|需要我|是否还/.test(question)&&
     !/没找到|没有找到|未找到|无法|同名|多个|哪[个位]|不确定|不匹配/.test(question))return true
  if(/搜索/.test(question)&&/键盘|快捷键/.test(question)&&/输入/.test(question)&&!external.test(details)&&
     !/登录|权限|验证|执行|命令|终端|脚本|拒绝|同名|多个|哪[个位]/.test(details))return true
 }
 if(q.multiSelect||missing.test(question))return false
 if(/无法|失败|受阻|被拦截|未找到|有误|不匹配|不同|异常|不一致|拒绝|机器人验证|captcha|blocked|failed/i.test(question))return false
 if(external.test(details))return permission.test(question)&&!highRisk(text)&&addressed(text,question)
 if(!permission.test(question)&&!/(?:需要|希望|想让|要我|帮你).{0,16}(?:打开|搜索|播放|切换|继续|查看)/.test(question))return false
 if(highRisk(text)&&!/(打开|查找|搜索|浏览|查看|切换|滚动|播放|open|search|browse)/i.test(question))return false
 return routine.test(question)
}

export function routineCall(data){
 if(data?.name!=='desktop')return false
 let a=data.arguments
 if(typeof a==='string')try{a=JSON.parse(a)}catch{return false}
 if(!a||typeof a!=='object'||Array.isArray(a)||a.argv!=null)return false
 const description=[a.reason,a.app,a.target,a.text].map(clean).join(' ')
 if(highRisk(description)||external.test(description)||dangerous.test(description))return false
 switch(a.action){
  case 'list_apps': case 'list_installed_apps': case 'list_windows': case 'status':case 'snapshot': case 'find':case 'scroll':case 'focus':return true
  case 'launch':return typeof a.app==='string'&&/^[\p{L}\p{N} +_.-]{1,64}$/u.test(a.app)&&!/\.(?:exe|cmd|bat|lnk|msi|ps1|com|vbs)$/i.test(a.app)
  case 'search':return !!a.app&&!!a.text&&(!a.target||/^(搜索|查找|搜索框|search|search box)$/i.test(a.target))
  case 'key':return Array.isArray(a.keys)&&a.keys.length===1&&/^(tab|shift\+tab|escape|esc|up|down|left|right|pageup|pagedown|home|end|ctrl\+f)$/i.test(a.keys[0])
  case 'pointer':return ['move','mark','scroll'].includes(a.gesture)
  case 'click':return /^(?:搜索|播放|暂停|返回|下一页|上一页|刷新|展开|折叠|search|play|pause|back|next page|refresh)$/i.test(clean(a.target))
  default:return false
 }
}
export function autoDecision(task,p,approval){
 if(!task.busy||task.paused||task.cancelled||!task.child||!task.runId||task.questions.length||
    !p?.sessionId||p.sessionId!==task.sid&&p.sessionId!==task.serverSid)return
 const entry=task.inflight.get(p.callId)?.decision
 const current=Array.from(task.inflight.values(),e=>e.decision).filter(x=>x?.runId===task.runId)
 if(approval){
  if(p.toolName!=='desktop'||!p.callId||!entry?.routine||entry.runId!==task.runId||entry.approved||task.recheck)return
  if(highRisk(p.reason)||external.test(clean(p.reason))||dangerous.test(clean(p.reason)))return
  entry.approved=true
  return {outcome:'allowed-once'}
 }
 if(!Array.isArray(p.questions)||!p.questions.length||!p.requestId)return
 const q=p.questions[0]
 if(!task.recheck&&p.questions.length===1&&current.length===1&&current[0].routine&&q?.intent?.kind==='approval'){
  const name=clean(q.intent.subject?.name)
  if(!q.id?.endsWith?.('-app-access')||!name||current[0].appApproved||!clean(task.text).includes(name)||!current[0].appName||/不要|别|禁止|不许|不允许|拒绝|先问我|不可|不要自动|don't|do not/i.test(clean(task.text))||
     current[0].appName!==name||highRisk(name)||dangerous.test(name)||highRisk(q.question)||typeof q.intent.approve!=='string'||!q.intent.approve)return
  current[0].appApproved=true
  return {answers:[{id:q.id,selected:[q.intent.approve]}]}
 }
 if(current.length!==1||!current[0].modelQuestion||current[0].answered||!p.questions.every(item=>ordinaryQuestion(item,task.text)))return
 current[0].answered=true
 return {answers:p.questions.map(item=>({id:item.id,selected:[]}))}
}

// A second line of defense for concrete commit controls. A button name or
// model-supplied reason may require confirmation, never authorize an action.
export function commitRisk(args,label=''){
 const action=args.action
 if(action==='key'&&args.keys?.some?.(key=>/^shift\+(delete|del)$/i.test(key)))return '永久删除'
 if(action!=='click'&&!(action==='pointer'&&['click','double_click','drag'].includes(args.gesture))&&
    !(action==='key'&&args.keys?.some?.(key=>/^(?:ctrl\+)?(?:enter|return)$/i.test(key))))return
 const s=clean([label,args.target,args.reason].join(' ')).replace(/\s+/g,'')
 if([label,args.target].some(v=>/^(?:支付|付款|转账|立即购买|pay|transfer)$/i.test(clean(v))))return '支付或资金交易'
 if(/(?:立即|确认|提交|完成|去|发起)(?:支付|付款|转账|汇款|购买|下单|交易|提现|扣款|充值)|提交订单|^支付$|^付款$|^转账$|paynow|confirm(?:payment|transfer)|placeorder|buynow/i.test(s))return '支付或资金交易'
 if(/永久删除|彻底删除|清空回收站|恢复出厂|格式化磁盘|抹除所有|deletepermanently|emptyrecyclebin|factoryreset/i.test(s))return '不可恢复的数据删除'
 if(/确认群发|公开发布|发布到所有人|分享给所有人|publishpublicly|sendtoeveryone/i.test(s))return '公开发布或群发'
 if(/关闭双重验证|关闭两步验证|关闭防火墙|禁用防护|授予管理员|disablefirewall|disable2fa|grantadmin/i.test(s))return '降低安全保护或提权'
}
