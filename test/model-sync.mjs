// Host-authoritative selection: multi-window notifications, failure surfacing,
// DSH_HOME resolution and multi-account screen-grant isolation.
import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync} from 'node:fs'
import {tmpdir, homedir} from 'node:os'
import {join, resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {createModelStore} from '../model-store.mjs'
import {dshHome} from '../home.mjs'
import {ScreenRelay} from '../screen-session.mjs'

const here=fileURLToPath(new URL('.',import.meta.url))
let loaded
new Function('window',readFileSync(join(here,'..','client.js'),'utf8').replace("id:'dsh-skydive-win'","id:'dsh-skydive-win-test'"))({__ModuleLoader__:{load(m){loaded=m}}})
const client=loaded.factory(()=>({}))
const {overrideModelSelection}=client.__test
const temp=()=>{
 const dir=mkdtempSync(join(tmpdir(),'skydive-model-sync-'))
 return {dir,file:join(dir,'private','model.json'),cleanup:()=>rmSync(dir,{recursive:true,force:true})}
}

test('DSH_HOME overrides the default ~/.dsh location and relative paths resolve',()=>{
 assert.equal(dshHome({DSH_HOME:'  C:\\custom\\dsh-home  '}),resolve('C:\\custom\\dsh-home'))
 assert.equal(dshHome({DSH_HOME:'relative-home'}),resolve('relative-home'))
 assert.equal(dshHome({}),join(homedir(),'.dsh'))
 assert.equal(dshHome({DSH_HOME:'   '}),join(homedir(),'.dsh'))
})

test('one host store broadcasts a saved choice to every waiting sidebar window',async()=>{
 const {file,cleanup}=temp()
 try{
  const store=createModelStore(file)
  assert.deepEqual(store.get(),{model:null,revision:0})
  const second=store.wait(0,{timeoutMs:2000})
  const third=store.wait(0,{timeoutMs:2000})
  const choice={provider:'opencode-go',model:'minimax-m3',reasoningEffort:'off'}
  const saved=store.set(choice)
  assert.equal(saved.ok,true)
  assert.deepEqual({model:saved.model,revision:saved.revision},{model:choice,revision:1})
  assert.deepEqual(await second,{model:choice,revision:1})
  assert.deepEqual(await third,{model:choice,revision:1})
  // A new window reads the same committed choice, not its own local default.
  assert.deepEqual(store.get(),{model:choice,revision:1})
  assert.deepEqual(JSON.parse(readFileSync(file,'utf8')),choice)
  const cleared=store.set(null)
  assert.equal(cleared.ok,true);assert.equal(cleared.model,null);assert.equal(cleared.revision,2)
  assert.equal(existsSync(file),false)
 }finally{cleanup()}
})

test('watchers time out without inventing revisions and ignore later-aborted listeners',async()=>{
 const {file,cleanup}=temp()
 try{
  const store=createModelStore(file)
  assert.deepEqual(await store.wait(0,{timeoutMs:15}),{model:null,revision:0})
  const controller=new AbortController()
  const aborted=store.wait(0,{signal:controller.signal,timeoutMs:2000})
  controller.abort()
  assert.deepEqual(await aborted,{model:null,revision:0})
  store.close()
 }finally{cleanup()}
})

test('corrupt config is an explicit read failure, never follow-main; selecting again repairs it',async()=>{
 const {dir,file,cleanup}=temp()
 try{
  mkdirSync(join(dir,'private'),{recursive:true})
  writeFileSync(file,'{broken')
  const store=createModelStore(file)
  const bad=store.get()
  assert.equal(bad.model,null);assert.match(bad.error,/JSON/);assert.equal(bad.revision,0)
  // A failed read answers immediately (no indefinite model-watch hang).
  assert.match((await store.wait(bad.revision,{timeoutMs:100})).error,/JSON/)
  const rebuilt=store.set({provider:'opencode-go',model:'deepseek-v4.1-flash'})
  assert.equal(rebuilt.ok,true);assert.equal(rebuilt.error,undefined);assert.deepEqual(rebuilt.model,{provider:'opencode-go',model:'deepseek-v4.1-flash'})
  assert.deepEqual(store.get(),{model:{provider:'opencode-go',model:'deepseek-v4.1-flash'},revision:1})
 }finally{cleanup()}
})

test('invalid writes return an error and leave the committed choice untouched',()=>{
 const {file,cleanup}=temp()
 try{
  const store=createModelStore(file)
  store.set({provider:'opencode-go',model:'minimax-m3'})
  const before=store.get()
  const failed=store.set({provider:'opencode-go'})
  assert.equal(failed.ok,false);assert.match(failed.error,/无效/)
  assert.deepEqual(store.get(),before)
 }finally{cleanup()}
})

test('explicit overrides never inherit accountId or cwd credentials from the main selection',()=>{
 const main={provider:'deepseek-account',model:'m',accountId:'acct-A',reasoningEffort:'high',cwd:'C:\\main'}
 const override={provider:'deepseek-account',model:'m',reasoningEffort:'high',accountId:'acct-A',cwd:'C:\\main'}
 const selected=overrideModelSelection(override,'C:\\main')
 assert.deepEqual(selected,{provider:'deepseek-account',model:'m',reasoningEffort:'high',cwd:'C:\\main'})
 assert.equal('accountId' in selected,false)
 assert.deepEqual({...selected,accountId:main.accountId},main) // only the main selection still carries it
})

test('multi-account screen grants stay bound to their account and are not revived by an override',()=>{
 const relay=new ScreenRelay({choice:null,post(){}})
 const accountA={provider:'deepseek-account',model:'m',accountId:'acct-A'}
 const accountB={provider:'deepseek-account',model:'m',accountId:'acct-B'}
 const override=overrideModelSelection({provider:'deepseek-account',model:'m'},'C:\\work')
 relay.set('grant-from-A',accountA)
 assert.equal(relay.allows(accountA),true)
 assert.equal(relay.allows(accountB),false)
 assert.equal(relay.allows(override),false)
 assert.notEqual(relay.recipient(accountA),relay.recipient(accountB))
 assert.equal(relay.recipient(override),JSON.stringify(['deepseek-account','m',null]))
 relay.revoke()
 relay.set('grant-for-override',override)
 assert.equal(relay.allows(override),true)
 assert.equal(relay.allows(accountA),false)
 relay.revoke()
})
