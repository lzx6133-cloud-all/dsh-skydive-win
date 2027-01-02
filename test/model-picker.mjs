// Model-picker helpers and per-plugin override persistence.
import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync, readFileSync, writeFileSync, existsSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {normalizeModelChoice, readModelChoice, readModelChoiceResult, writeModelChoice} from '../model-choice.mjs'

const here=fileURLToPath(new URL('.',import.meta.url))
let loaded
const fakeWindow={__ModuleLoader__:{load(module){loaded=module}}}
new Function('window',readFileSync(join(here,'..','client.js'),'utf8'))(fakeWindow)
const client=loaded.factory(()=>({}))
const {modelChoiceFor,modelDisplayName,visibleModelGroups}=client.__test

test('the client keeps its original hard dependencies; catalog access is optional',()=>{
 assert.deepEqual(client.inject,['slots','connection','sessions','modelDirectories'])
 const pkg=JSON.parse(readFileSync(join(here,'..','package.json'),'utf8'))
 assert.ok(pkg.files.includes('docs/model-picker.png'))
})

const groups=[
 {id:'deepseek-account',name:'DeepSeek 账号',models:[{id:'deepseek-v4',name:'DeepSeek V4'},{id:'deepseek-reasoner',name:'DeepSeek Reasoner'}]},
 {id:'opencode-go',name:'opencode-go',models:[
  {id:'claude-haiku-5.5',name:'Claude Haiku 5.5'},
  {id:'minimax-m3',name:'MiniMax M3',reasoning:{defaultEffort:'high',efforts:[{id:'low',name:'Low'},{id:'high',name:'High'}]}},
  {id:'deepseek-v4-pro',name:'DeepSeek V4 Pro',description:'reasoning and tools'},
 ]},
]

test('override normalizes only the fields SkyDive forwards',()=>{
 assert.deepEqual(normalizeModelChoice({provider:' opencode-go ',model:' MiniMax-M3 ',reasoningEffort:' high ',apiKey:'never persisted'}),{provider:'opencode-go',model:'MiniMax-M3',reasoningEffort:'high'})
 assert.deepEqual(normalizeModelChoice({provider:'opencode-go',model:'MiniMax-M3',reasoningEffort:''}),{provider:'opencode-go',model:'MiniMax-M3'})
 assert.equal(normalizeModelChoice(null),null)
 assert.equal(normalizeModelChoice({provider:'opencode-go'}),null)
 assert.equal(normalizeModelChoice({provider:'',model:'x'}),null)
 assert.equal(normalizeModelChoice({provider:'x',model:'y',reasoningEffort:7}),null)
})

test('override file round-trips, survives BOM and clears to follow-main',()=>{
 const dir=mkdtempSync(join(tmpdir(),'skydive-model-choice-'))
 const file=join(dir,'private','model.json')
 try{
  assert.equal(readModelChoice(file),null)
  const saved=writeModelChoice(file,{provider:'opencode-go',model:'minimax-m3',reasoningEffort:'high',apiKey:'secret'})
  assert.deepEqual(saved,{provider:'opencode-go',model:'minimax-m3',reasoningEffort:'high'})
  assert.deepEqual(readModelChoice(file),saved)
  assert.equal(readFileSync(file,'utf8').includes('secret'),false)
  writeFileSync(file,'\uFEFF'+JSON.stringify({provider:'opencode-go',model:'deepseek-v4-pro'}))
  assert.deepEqual(readModelChoice(file),{provider:'opencode-go',model:'deepseek-v4-pro'})
  writeFileSync(file,'{broken')
  assert.equal(readModelChoice(file),null)
  assert.equal(readModelChoiceResult(file).ok,false)
  assert.match(readModelChoiceResult(file).error,/JSON/)
  assert.equal(writeModelChoice(file,null),null)
  assert.equal(existsSync(file),false)
  assert.equal(writeModelChoice(file,null),null)
  assert.throws(()=>writeModelChoice(file,{provider:'opencode-go'}),/无效/)
  assert.equal(existsSync(file),false)
 }finally{rmSync(dir,{recursive:true,force:true})}
})

test('choosing a model stores its default effort without forcing one where none exists',()=>{
 assert.deepEqual(modelChoiceFor(groups[1],groups[1].models[1]),{provider:'opencode-go',model:'minimax-m3',reasoningEffort:'high'})
 assert.deepEqual(modelChoiceFor(groups[1],groups[1].models[0]),{provider:'opencode-go',model:'claude-haiku-5.5'})
})

test('display name resolves from the chosen group and falls back safely',()=>{
 assert.equal(modelDisplayName(groups,{provider:'opencode-go',model:'minimax-m3'}),'MiniMax M3')
 assert.equal(modelDisplayName(groups,{provider:'opencode-go',model:'removed-model'}),'removed-model')
 assert.equal(modelDisplayName(groups,null),'跟随主窗口')
 assert.equal(modelDisplayName(null,null),'跟随主窗口')
})

test('model search groups by provider and matches name, id or description across terms',()=>{
 assert.equal(visibleModelGroups(groups,'').length,2)
 const byProvider=visibleModelGroups(groups,'OPENCODE')
 assert.deepEqual(byProvider.map(group=>group.id),['opencode-go'])
 assert.equal(byProvider[0].models.length,3)
 assert.deepEqual(visibleModelGroups(groups,'mini opencode').flatMap(group=>group.models.map(model=>model.id)),['minimax-m3'])
 assert.deepEqual(visibleModelGroups(groups,'tools').flatMap(group=>group.models.map(model=>model.id)),['deepseek-v4-pro'])
 assert.deepEqual(visibleModelGroups(groups,'deepseek 账号').flatMap(group=>group.models.map(model=>model.id)),['deepseek-v4','deepseek-reasoner'])
 assert.deepEqual(visibleModelGroups(groups,'no-such-model'),[])
})
