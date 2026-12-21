import {join} from 'node:path'
import {homedir} from 'node:os'
import {readFileSync,writeFileSync,mkdirSync,existsSync} from 'node:fs'
import {createRequire} from 'node:module'
export const home=join(homedir(),'.dsh'), work=join(home,'skydive-private')
const local=process.env.LOCALAPPDATA||join(homedir(),'AppData','Local')
export const cli=join(local,'Programs','DeepSeek Harness','resources','app','dsh','node_modules','@deepseek-ai','dsh','lib','bin.js')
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
  if(!existsSync(cli))throw Error('找不到 DSH 命令行（'+cli+'），请确认主程序安装位置。')
  const yaml=loadYaml()
 const raw=readFileSync(join(profile,'cordis.patch.yml'),'utf8')
 const section=id=>{
   const block=raw.split(/(?=^- id: )/m).find(x=>x.startsWith('- id: '+id+'\n')||x.startsWith('- id: '+id+'\r\n'))
   return block?yaml.load(block.split(/^# >>>/m)[0])[0]:null
 }
 return {section,yaml}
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
 if(!source?.provider||!source?.model)throw Error('没有可用的模型配置：请先在主程序里选好模型（agent-default-model 或自定义 provider）。')
 const {provider,model,reasoningEffort}=source
 const cua=section('ui-cua')
 const enabled=cua?.disabled!==true&&cua?.config?.enabled!==false
 const config=section('llm-pi-ai')?.config?.providers?.[provider]
 if(!config)throw Error('浮窗暂不支持当前模型（provider: '+(provider||'未指定')+'）：只支持在主程序里配置为 llm-pi-ai 自定义 provider 的模型。')
 const patches=[]
 const {baseURL,models,apiKeyEnv,api}=config
 if(!apiKeyEnv||!/^[A-Z_0-9]+$/.test(apiKeyEnv))throw Error('模型 '+provider+' 使用凭据引用而非环境变量（apiKeyEnv），浮窗暂不支持。')
 patches.push({id:'llm-pi-ai',config:{providers:{[provider]:{baseURL,models,apiKeyEnv,api}}}})
 patches.push({id:'session-persistence-jsonl',config:{root:join(work,'sessions')}},
  {id:'sandbox-policy',config:{mode:'workspace-write'}},{id:'approval',config:{policy:'ask'}},
  {id:'session-title-llm',disabled:true})
 if(enabled)patches.push({insert:[{id:'skydive-observer',name:new URL('./observer.mjs',import.meta.url).href},
   ...(cua?.config?.blockAnimations!==true&&existsSync(join(cli,'../../../dsh-cua-animations/native/bin/win32-x64/dsh-cua-animator.exe'))?
    [{id:'skydive-preview',name:'@deepseek-ai/dsh-cua-animations',config:{timeoutMs:1200}}]:[]),
   {id:'cua-provider-registry',name:'@deepseek-ai/dsh-computer-use'},
   {id:'cua-windows',name:'@deepseek-ai/dsh-cua-windows',config:{blockSystemInput:cua?.config?.blockSystemInput!==false,requireSystemInputApproval:true,approvalTimeoutMs:120000,
    inputGap:{activate:{quietForMs:750,maxWaitMs:2500,events:'all'},useSystemInput:{quietForMs:500,maxWaitMs:2000,events:'all'}}}}]})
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
