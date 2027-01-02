// Persistent per-plugin model override for SkyDive. The file is local-only and
// holds no credentials: when absent, SkyDive follows the main window selection.
import {mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync} from 'node:fs'
import {dirname} from 'node:path'

/** Normalize untrusted persisted/RPC input to the only fields SkyDive forwards. */
export function normalizeModelChoice(value){
 if(!value||typeof value!=='object'||Array.isArray(value))return null
 const provider=typeof value.provider==='string'?value.provider.trim():''
 const model=typeof value.model==='string'?value.model.trim():''
 if(!provider||!model||provider.length>256||model.length>512)return null
 if(value.reasoningEffort!==undefined&&value.reasoningEffort!==null&&typeof value.reasoningEffort!=='string')return null
 const effort=typeof value.reasoningEffort==='string'?value.reasoningEffort.trim():''
 if(effort.length>128)return null
 return {provider,model,...(effort?{reasoningEffort:effort}:{})}
}

/** Read one override; fire-and-forget callers treat invalid/missing as follow-main. */
export function readModelChoice(file){
 const result=readModelChoiceResult(file)
 return result.ok?result.model:null
}

/** Distinguish a genuinely absent preference from an unreadable or corrupt one. */
export function readModelChoiceResult(file){
 try{
  const text=readFileSync(file,'utf8').replace(/^\uFEFF/,'')
  const parsed=JSON.parse(text)
  if(parsed===null)return {ok:true,model:null}
  const normalized=normalizeModelChoice(parsed)
  if(!normalized)return {ok:false,model:null,error:'模型选择配置损坏：请重新选择模型'}
  return {ok:true,model:normalized}
 }catch(error){
  if(error?.code==='ENOENT')return {ok:true,model:null}
  if(error instanceof SyntaxError)return {ok:false,model:null,error:'模型选择配置不是有效的 JSON，请重新选择模型'}
  return {ok:false,model:null,error:'读取模型选择失败：'+(error?.message||error)}
 }
}

/**
 * Persist an override, or remove it when value is null/undefined.
 * Uses a same-directory rename so a crash cannot leave a half-written selection.
 */
export function writeModelChoice(file,value){
 if(value===null||value===undefined){
  try{unlinkSync(file)}catch(error){if(error?.code!=='ENOENT')throw error}
  return null
 }
 const choice=normalizeModelChoice(value)
 if(!choice)throw new Error('模型选择无效：需要 provider 与 model')
 mkdirSync(dirname(file),{recursive:true})
 const temp=file+'.tmp-'+process.pid
 writeFileSync(temp,JSON.stringify(choice,null,2)+'\n','utf8')
 renameSync(temp,file)
 return choice
}
