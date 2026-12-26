import {run} from '../agent-desktop.mjs'
const start=()=>run(['-e','setTimeout(()=>{},15000)'],{binary:process.execPath,timeoutMs:5000})
const first=start()
setTimeout(()=>process.send({ready:true}),120)
const a=await first,b=await start()
process.send({first:a.error?.code,next:b.error?.code},()=>process.disconnect())
