import {observe} from '../observer.mjs'
const handlers={}
observe({on(name,f){(handlers[name]??=[]).push(f)}},()=>{})
for(const submit of handlers['cua/operation-submit'])submit({method:process.argv[2]||'click',useSystemInput:false,sessionId:'test',target:{appId:'demo',windowId:'B'}})
process.send('dispatched')
process.exit(1)
