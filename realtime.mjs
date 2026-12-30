// Optional local WHIP gateway. Never infer a media endpoint from a model URL.
// A provider must advertise video, and the user must bind the receiver explicitly.
export function receiverFor(config,choice,caps){
 if(!config||!caps.video||caps.vision!=='image')return null
 try{
  const v=JSON.parse(config)
  if(!choice?.provider||!choice.model||choice.provider!==v.provider||choice.model!==v.model||
    (choice.accountId??null)!==(v.accountId??null))return null
  if(typeof v.url!=='string'||!/^http:\/\/127\.0\.0\.1:[1-9]\d{1,4}\/[a-zA-Z0-9/_-]{1,96}$/.test(v.url))return null
  const url=new URL(v.url)
  if(url.href!==v.url||Number(url.port)<1024)return null
  return {url:v.url,audio:!!caps.audio&&v.audio===true}
 }catch{return null}
}
export class LatestMedia{
 constructor(target){this.target=target}
 put(task,packet){
  if(!task.screen.active()||packet.grant!==task.screen.grant||task.runId!==packet.runId||task.sid!==packet.sid)return
  const at=Date.now()
  if(typeof packet.jpeg==='string'&&packet.jpeg.startsWith('/9j/')&&packet.jpeg.length<1400000&&
     Number.isSafeInteger(packet.at)&&packet.at<=at&&at-packet.at<900&&
     (this.sequenceRun!==task.runId||packet.at>=this.lastAt)){
   this.sequenceRun=task.runId;this.lastAt=packet.at
   this.video={run:packet.runId,at:packet.at,jpeg:packet.jpeg}
  }
  if(this.target.audio&&typeof packet.wav==='string'&&packet.wav.startsWith('UklG')&&packet.wav.length<1200000){
   this.audio={run:packet.runId,at,wav:packet.wav}
  }
 }
 take(task,choice){
  if(!task.screen.active()||!choice||!task.screen.allows(choice))return null
  const run=task.runId,now=Date.now(),v=this.video,a=this.audio
  this.video=this.audio=null
  return {run,...this.target,...(v?.run===run&&now-v.at<900?{jpeg:v.jpeg,at:v.at}:{}),
    ...(a?.run===run&&now-a.at<1200?{wav:a.wav}:{})}
 }
}
