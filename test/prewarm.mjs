import {test} from 'node:test'
import assert from 'node:assert/strict'
import {DesktopTask} from '../desktop.mjs'

const quietTask=()=>new DesktopTask(()=>{},undefined,()=>{})

test('prewarm spawns the next child without touching the visible status',()=>{
 const task=quietTask()
 let started=0
 task.start=()=>{started++}
 task.prewarm({provider:'p',model:'m'})
 assert.equal(started,1)
 assert.equal(task.warming,true)
 // quiet 让 init 不会把「已停止 · 上下文已保留」改成「就绪」。
 assert.equal(task.quiet,true)
})

test('prewarm never spawns while a turn is running or no model is chosen',()=>{
 const busy=quietTask()
 let started=0
 busy.start=()=>{started++}
 busy.busy=true
 busy.prewarm({provider:'p',model:'m'})
 assert.equal(started,0)

 const blind=quietTask()
 blind.start=()=>{started++}
 blind.prewarm({})
 assert.equal(started,0)
})

test('prewarm keeps the existing working directory when the route changes',()=>{
 const task=quietTask()
 task.start=()=>{}
 task.choice={provider:'p',model:'m',cwd:'D:\\work'}
 task.prewarm({provider:'q',model:'n',cwd:'C:\\other'})
 assert.equal(task.choice.cwd,'D:\\work')
 assert.equal(task.choice.model,'n')
})
