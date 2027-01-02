import {join} from 'node:path'
import {homedir} from 'node:os'
import {readFileSync,writeFileSync,mkdirSync,statSync} from 'node:fs'
import {createRequire} from 'node:module'
import {home,dshHome} from './home.mjs'
export {home}
export const work=join(home,'skydive-private')
const local=process.env.LOCALAPPDATA||join(homedir(),'AppData','Local')
// Electron exposes ASAR contents through its own fs implementation. Probe
// the actual entry point, since partial installations can contain both roots.
const resources=[...new Set([process.resourcesPath,join(local,'Programs','DeepSeek Harness','resources')].filter(Boolean))]
export function cliCandidates(roots=resources){
 return roots.flatMap(root=>['app','app.asar'].map(folder=>
  join(root,folder,'dsh','node_modules','@deepseek-ai','dsh','lib','bin.js')))
}
function usable(file){
 try{const s=statSync(file);return s.isFile()&&s.size>0}catch{return false}
}
export function resolveCli(roots=resources){return cliCandidates(roots).find(usable)}
export const cli=resolveCli()||cliCandidates()[0]
// 宿主本身是 Electron：带 ELECTRON_RUN_AS_NODE=1 就会以 Node 运行，不必依赖外部 node.exe。
export const node=process.execPath||'node'
export const nodeEnv={...process.env,ELECTRON_RUN_AS_NODE:'1'}
const profile=join(home,'profiles','desktop')
// js-yaml 随主程序一起安装；profile 里不一定有它，所以先从 CLI 目录解析，再退回 profile。
function loadYaml(){
  for(const base of [cli,join(profile,'package.json')])try{return createRequire(base)('js-yaml')}catch{}
  throw Error('缺少 YAML 解析器 js-yaml，请重新安装 DeepSeek Harness。')
}
function readProfile(){
  if(!usable(cli))throw Error('找不到 DSH 命令行，已检查 '+cliCandidates().join('、')+'。请确认主程序安装位置。')
  const yaml=loadYaml()
 const raw=readFileSync(join(profile,'cordis.patch.yml'),'utf8')
 const section=id=>{
   const block=raw.split(/(?=^- id: )/m).find(x=>x.startsWith('- id: '+id+'\n')||x.startsWith('- id: '+id+'\r\n'))
   return block?yaml.load(block.split(/^# >>>/m)[0])[0]:null
 }
 return {section,yaml}
}
// The parent path must honor the same desktop switch as the SDK.
export function localDesktopEnabled(){
 // Never trust a cached desktop profile after the host switches users.
 if(dshHome()!==home)return false
 try{
  const cua=readProfile().section('ui-cua')
  return cua?.disabled!==true&&cua?.config?.enabled!==false
 }catch{return false}
}
export function defaultSelection(){
 const {section}=readProfile()
 const {provider,model,reasoningEffort}=section('agent-default-model')?.config||{}
 return {provider,model,reasoningEffort}
}
export function prepare(choice){
 const {section,yaml}=readProfile()
 const defaultModel=section('agent-default-model')?.config
 const source=choice?.provider&&choice.model?choice:defaultModel
 if(!source?.provider||!source?.model)throw Error('没有可用的模型配置：请先在主程序里选好模型。')
 const {provider,model,reasoningEffort}=source
 const cua=section('ui-cua')
 const enabled=cua?.disabled!==true&&cua?.config?.enabled!==false
 const patches=[]
 // 模型不再复制到 SDK 子进程：observer 通过 IPC 借用主进程的 llm 服务，
 // 所以任何在主程序里注册并能调用的 provider（内置、账号、自定义、第三方插件）都原样可用。
 patches.push({id:'session-persistence-jsonl',config:{root:join(work,'sessions')}},
  {id:'sandbox-policy',config:{mode:'workspace-write'}},{id:'approval',config:{policy:'ask'}},
  {id:'session-title-llm',disabled:true})
 // ui-cua 开关仍然管整块：关掉就一个都不插。会话内不再有 cua 注册表，
 // 因此 cua_run_code 自然消失，界面操作只走 skydive-desktop 的 desktop 工具。
 if(enabled)patches.push({insert:[{id:'skydive-observer',name:new URL('./observer.mjs',import.meta.url).href},
   {id:'skydive-desktop',name:new URL('./desktop-tool.mjs',import.meta.url).href}]})
 mkdirSync(work,{recursive:true})
 const patch=join(work,'panel.yml')
 writeFileSync(patch,yaml.dump(patches,{noRefs:true,lineWidth:-1}))
 return {patch,model,provider,reasoningEffort}
}

export function quickChoice(choice,text,enabled,models){
 if(!enabled||!choice?.provider||!choice.model||!isSimple(text))return choice
 if(!models)try{models=readProfile().section('llm-pi-ai')?.config?.providers?.[choice.provider]?.models}catch{return choice}
 if(!Array.isArray(models))return choice
 const fast=models.find(m=>typeof m.id==='string'&&/(?:^|[-_.])(flash|turbo|mini|lite)(?:$|[-_.])/i.test(m.id))
 if(!fast)return choice
 const next={...choice,model:fast.id}
 if(fast.id!==choice.model)delete next.reasoningEffort
 else if(['max','xhigh','high','medium'].includes(next.reasoningEffort))next.reasoningEffort='low'
 return next
}
export function isSimple(text){
 return /^(?:打开|启动|切换到|点击|单击|滚动|向上滚动|向下滚动|放大|缩小|最小化|最大化)[\p{L}\p{N} ._-]{0,18}$/u.test(String(text).trim())&&!/并|然后|再|发送|提交|购买|支付|确认|删除|安装|转账|授权|同意|允许|密码|保存|覆盖|发布|付款|下单/.test(text)
}
