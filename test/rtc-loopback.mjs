// Real browser PeerConnections, synthetic color and silent WAV, local signaling stub.
import {readFileSync,mkdtempSync,rmSync,existsSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {spawn} from 'node:child_process'
import {createServer} from 'node:http'
import {once} from 'node:events'
import assert from 'node:assert/strict'
const client=readFileSync(new URL('../client.js',import.meta.url),'utf8')
const source=client.slice(client.indexOf('function mediaSender('),client.indexOf('function apply(ctx)'))
assert.ok(source)
async function demo(){
 let peer,arrived=false,audio=false,deleted=false
 const real=window.fetch.bind(window)
 const report=result=>real('/result',{method:'POST',body:result})
 const wait=n=>new Promise(r=>setTimeout(r,n))
 const video=document.createElement('video');video.autoplay=true;video.muted=true
 document.body.appendChild(video)
 window.fetch=async(url,options)=>{
  if(options.method==='DELETE'){deleted=true;peer?.close();return new Response(null,{status:204})}
  if(url!==location.origin+'/whip')throw Error('wrong receiver')
  peer=new RTCPeerConnection({iceServers:[]})
  peer.ontrack=e=>{
   if(e.track.kind==='audio')audio=true
   if(e.track.kind==='video'){video.srcObject=e.streams[0];void video.play()}
  }
  await peer.setRemoteDescription({type:'offer',sdp:options.body})
  await peer.setLocalDescription(await peer.createAnswer())
  for(let i=0;i<50&&peer.iceGatheringState!=='complete';i++)await wait(40)
  return new Response(peer.localDescription.sdp,{status:201,headers:{location:'/session'}})
 }
 const sample=document.createElement('canvas');sample.width=320;sample.height=240
 const g=sample.getContext('2d');g.fillStyle='rgb(12,62,210)';g.fillRect(0,0,320,240)
 const jpeg=sample.toDataURL('image/jpeg').split(',')[1]
 let stopped=false
 const bytes=new Uint8Array(3244),v=new DataView(bytes.buffer)
 for(const [i,s] of [[0,'RIFF'],[8,'WAVEfmt '],[36,'data']])bytes.set(new TextEncoder().encode(s),i)
 for(const [i,n] of [[4,3236],[16,16],[20,65537],[24,16000],[28,32000],[32,1048578],[40,3200]])v.setUint32(i,n,true)
 const wav=btoa(String.fromCharCode(...bytes))
 const toggle=mediaSender(async(_,q)=>{
  if(q.failed)stopped=true
  return {run:'demo',url:location.origin+'/whip',audio:true,jpeg,wav,at:Date.now()}
 },()=>({provider:'demo',model:'fixture'}))
 toggle(true)
 for(let i=0;i<105&&!stopped;i++){
  await wait(100)
  if(video.readyState>=2){
   g.drawImage(video,0,0,320,240)
   const [r,,b]=g.getImageData(160,120,1,1).data
   if(b>140&&r<65){arrived=true;break}
  }
 }
 const stats=peer?Array.from((await peer.getStats()).values()).filter(x=>x.type==='inbound-rtp'&&x.bytesReceived>0).map(x=>x.kind):[]
 toggle(false);await wait(150)
 await report(JSON.stringify({audio,arrived,deleted,stopped,stats}))
}
const html='<!DOCTYPE html><body><script>'+source+';('+demo.toString()+')().catch(e=>fetch("/result",{method:"POST",body:String(e)}))</script>'
let done
const result=new Promise(resolve=>done=resolve)
const server=createServer((req,res)=>{
 if(req.url==='/result'){let value='';req.on('data',d=>value+=d);req.on('end',()=>{res.end('ok');done(value)});return}
 res.writeHead(200,{'Content-Type':'text/html'});res.end(html)
})
const browser=[process.env['ProgramFiles(x86)']+'/Microsoft/Edge/Application/msedge.exe',process.env.ProgramFiles+'/Google/Chrome/Application/chrome.exe'].find(existsSync)
assert.ok(browser)
const profile=mkdtempSync(join(tmpdir(),'sky-rtc-'))
server.listen(0,'127.0.0.1');await once(server,'listening')
const proc=spawn(browser,['--headless=new','--disable-background-networking','--no-first-run','--no-default-browser-check','--autoplay-policy=no-user-gesture-required','--user-data-dir='+profile,'http://127.0.0.1:'+server.address().port],{windowsHide:true,stdio:'ignore'})
const limit=setTimeout(()=>done('timeout'),24000)
try{
 const raw=await result;console.log('local RTC',raw)
 const msg=JSON.parse(raw)
 assert.ok(msg.audio&&msg.arrived&&msg.deleted&&!msg.stopped&&['audio','video'].every(x=>msg.stats.includes(x)))
}finally{
 clearTimeout(limit);server.closeAllConnections();server.close()
 if(proc.exitCode==null){proc.kill();await once(proc,'exit')}
 try{rmSync(profile,{recursive:true,force:true,maxRetries:12,retryDelay:100})}catch{console.warn('temporary profile still locked',profile)}
}
