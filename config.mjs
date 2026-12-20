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
   {id:'cua-provider-registry',name:'@deepseek-ai/dsh-computer-use'},
   {id:'cua-windows',name:'@deepseek-ai/dsh-cua-windows',config:{blockSystemInput:cua?.config?.blockSystemInput!==false,requireSystemInputApproval:true,approvalTimeoutMs:120000}}]})
 mkdirSync(work,{recursive:true})
 const patch=join(work,'panel.yml')
 writeFileSync(patch,yaml.dump(patches,{noRefs:true,lineWidth:-1}))
 return {patch,model,provider,reasoningEffort}
}
