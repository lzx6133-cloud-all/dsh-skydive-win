window.__ModuleLoader__.load({
 id:'dsh-skydive-win',
 factory(require){
  // Experimental sender. Frames originate only in the authorized WPF window.
  // No getDisplayMedia, microphone request, remote track or command channel.
  function mediaSender(call,selected){
   let current,active=false,generation=0,timer
   function close(){
    const s=current;current=null
    if(!s)return
    s.abort.abort();s.pc.close()
    for(const track of s.stream.getTracks())track.stop()
    if(s.audio)s.audio.close().catch(()=>{})
    if(s.resource)fetch(s.resource,{method:'DELETE',redirect:'error',credentials:'omit'}).catch(()=>{})
   }
   function enable(on){
    if(on===active)return
    active=on;generation++;clearTimeout(timer);close()
    if(on)void pull(generation)
   }
   function failed(s){
    if(current!==s)return
    enable(false)
    void call('panel',{op:'media',failed:true}).catch(()=>{})
   }
   async function connect(s){
    const {pc,stream,abort}=s
    for(const track of stream.getTracks())pc.addTransceiver(track,{direction:'sendonly',streams:[stream]})
    await pc.setLocalDescription(await pc.createOffer())
    if(pc.iceGatheringState!=='complete')await new Promise(resolve=>{
     const timeout=setTimeout(resolve,2400)
     pc.onicegatheringstatechange=()=>{if(pc.iceGatheringState==='complete'){clearTimeout(timeout);resolve()}}
    })
    if(current!==s)return
    const res=await fetch(s.url,{method:'POST',body:pc.localDescription.sdp,headers:{'Content-Type':'application/sdp'},
     credentials:'omit',redirect:'error',signal:abort.signal})
    if(res.status!==201)throw Error('WHIP negotiation failed')
    const loc=res.headers.get('location')
    if(loc){
     const endpoint=new URL(loc,s.url)
     if(endpoint.origin!==new URL(s.url).origin||endpoint.username||endpoint.password)throw Error('invalid resource')
     s.resource=endpoint.href
    }
    const sdp=await res.text()
    if(current!==s)return
    if(sdp.length>131072||/^m=application/im.test(sdp))throw Error('unexpected answer')
    await pc.setRemoteDescription({type:'answer',sdp})
    pc.onconnectionstatechange=()=>{if(pc.connectionState==='failed')failed(s)}
   }
   async function pull(epoch){
    if(!active||generation!==epoch)return
    try{
     const model=selected()
     const packet=await call('panel',{op:'media',model})
     if(!active||generation!==epoch)return
     if(!packet||!model||JSON.stringify(model)!==JSON.stringify(selected())){enable(false);return}
     if(current&&current.run!==packet.run)close()
     if(!current){
      if(!/^http:\/\/127\.0\.0\.1:\d+\/[a-z0-9/_-]+$/i.test(packet.url))throw Error('local endpoint required')
      const canvas=document.createElement('canvas');canvas.width=800;canvas.height=600
      const stream=canvas.captureStream(5)
      const s=current={pc:new RTCPeerConnection({iceServers:[]}),canvas,stream,run:packet.run,url:packet.url,abort:new AbortController()}
      if(packet.audio){
       s.audio=new AudioContext();const dest=s.audio.createMediaStreamDestination()
       s.out=dest;stream.addTrack(dest.stream.getAudioTracks()[0]);await s.audio.resume()
      }
      if(current!==s)return
      void connect(s).catch(()=>failed(s))
      setTimeout(()=>{if(current===s&&s.pc.connectionState!=='connected')failed(s)},12000)
     }
     const s=current
     const decode=str=>Uint8Array.from(atob(str),c=>c.charCodeAt(0))
     if(packet.jpeg&&Date.now()-packet.at<1000){
      const pic=await createImageBitmap(new Blob([decode(packet.jpeg)],{type:'image/jpeg'}))
      try{
       if(current!==s||JSON.stringify(model)!==JSON.stringify(selected())){if(current===s)enable(false);return}
       const k=Math.min(800/pic.width,600/pic.height),w=k*pic.width,h=k*pic.height
       const g=s.canvas.getContext('2d')
       g.fillStyle='black';g.fillRect(0,0,800,600);g.drawImage(pic,(800-w)/2,(600-h)/2,w,h)
      }finally{pic.close()}
     }
     if(packet.wav&&s.audio){
      const buf=await s.audio.decodeAudioData(decode(packet.wav).buffer)
      if(current!==s||JSON.stringify(model)!==JSON.stringify(selected())){if(current===s)enable(false);return}
      const node=s.audio.createBufferSource();node.buffer=buf;node.connect(s.out);node.start()
     }
     if(current===s)timer=setTimeout(()=>pull(epoch),200)
    }catch{if(generation===epoch)failed(current)}
   }
   return enable
  }
  function apply(ctx){
   ctx.effect(()=>{
    const conn=ctx.connection, sessions=ctx.sessions
    if(conn.isLoopback===false)return ()=>{}
    const abort=new AbortController()
    const client=crypto.randomUUID()
    // 空闲不再用固定 2500ms 轮询：状态由主进程推送，轮询只在推送失联时兜底。
    const IDLE_MS=4000,BUSY_MS=2500
    const selectedModel=()=>{
      try{
        const rows=Object.values(sessions.list.getSnapshot().byId).filter(r=>r.retainedBy?.mainView>0)
        if(rows.length===0)return null
        if(rows.length!==1)return undefined
        const dir=ctx.modelDirectories.directoryFor(rows[0].id).store.getSnapshot()
        if(dir.pending||dir.status==="selecting")return undefined
        const current=dir.current
        if(current)return {cwd:rows[0].cwd,model:current.model,provider:current.provider,reasoningEffort:current.reasoningEffort,accountId:current.accountId}
      }catch{}
    }
    const call=async(method,data)=>{
      // 只有真正发指令时才带上模型：状态轮询不再参与选中模型，避免多窗口互相覆盖。
      const payload={...data,client}
      const result=await conn.rpc.call('/skydive',method,payload,abort.signal)
      if(!result.ok)throw Error('电脑助手暂不可用')
      return result.value
    }
    // Only the window owning the panel answers a model request. No prompt crosses this boundary.
    const media=mediaSender(call,selectedModel)
    let polling=false,warmedAt=0,lastPush=0
    // 推送：wait 的返回值里直接带 {panel,phase,error}，一次状态变化不再多打一轮 status。
    let publish=()=>{}
    function apply(info){
      if(!info||info.panel===undefined)return
      media(info.active===true&&info.rtc===true)
      lastPush=Date.now()
      publish(info)
    }
    async function listen(){
      if(polling)return
      polling=true
      try{
        const model=selectedModel()
        // 预热不占关键路径：30 秒内只发一次，且不 await，别挡住 wait 的挂起。
        if(model!==undefined&&Date.now()-warmedAt>30000){
          warmedAt=Date.now()
          void call('panel',{op:'warm',model}).catch(()=>{})
        }
        while(!abort.signal.aborted){
          const info=await call('panel',{op:'wait'})
          if(!info.active){media(false);break}
          apply(info)
          if(info.ticket){
            const model=selectedModel()
            await call('panel',{op:'selection',ticket:info.ticket,model,unavailable:model===undefined})
          }
        }
      }catch{media(false)}finally{polling=false}
    }
    const React=require('react'), h=React.createElement
    const logo='data:image/png;base64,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'
    function Sidebar({wide}){
      const button=React.useRef(null),menu=React.useRef(null)
      const [phase,setPhase]=React.useState('loading')
      const [error,setError]=React.useState(false)
      const [taskPhase,setTaskPhase]=React.useState('idle')
      const activity={connecting:'正在连接',checking:'重新观察',running:'正在执行',approval:'等待授权',question:'等待回答',paused:'已暂停',error:'执行异常'}[taskPhase]
      const phaseText={visible:'浮窗已显示',hidden:'浮窗已隐藏',off:'已退出',loading:'正在连接'}
      async function update(op){
        try{
          const res=await call('panel',{op})
          apply(res);if(res.active)void listen()
        }catch{setError(true)}
      }
      React.useEffect(()=>{
        publish=info=>{setPhase(info.panel);setTaskPhase(info.phase);setError(!!info.error)}
        return ()=>{publish=()=>{}}
      },[])
      React.useEffect(()=>{
        const ms=taskPhase==='idle'?IDLE_MS:BUSY_MS
        let lastRecipient
        const checkRoute=setInterval(()=>{
          if(!polling)return
          const model=selectedModel()
          const identity=JSON.stringify([model?.provider,model?.model,model?.accountId,model===undefined])
          if(identity===lastRecipient)return
          lastRecipient=identity
          void call('panel',{op:'recipient',model}).catch(()=>{lastRecipient=undefined})
        },1000)
        const timer=setInterval(()=>{
          // 推送已经到了就跳过这一轮：执行期间基本不再发 status。
          if(Date.now()-lastPush<ms)return
          update('status')
        },ms)
        update('status')
        return ()=>{clearInterval(timer);clearInterval(checkRoute)}
      },[taskPhase])
      const toggle=e=>{
        e.preventDefault();e.stopPropagation()
        const el=menu.current,rect=button.current.getBoundingClientRect()
        if(el.matches(':popover-open')){el.hidePopover();return}
        el.style.left=Math.max(8,rect.right-196)+'px'
        el.style.bottom=(window.innerHeight-rect.top+6)+'px'
        el.showPopover()
        update('status')
      }
      function item(op,text,path){
        return h('button',{type:'button',key:op,className:'sky-action',onClick:async()=>{
          menu.current.hidePopover()
          await update(op)
          setTimeout(()=>update('status'),450)
        }},h('svg',{width:16,height:16,viewBox:'0 0 24 24',fill:'none',stroke:'currentColor',strokeWidth:1.8,strokeLinecap:'round',strokeLinejoin:'round','aria-hidden':true},h('path',{d:path})),text)
      }
      return h('div',{'data-sky-foot':wide?'wide':'rail',style:{position:'relative',width:wide?'100%':36,height:wide?0:38,flex:'1 1 auto'}},
        h('style',null,`
          .sky-icon,.sky-action{border:0;background:transparent;color:inherit;font:inherit;cursor:pointer;display:flex;align-items:center;box-sizing:border-box}
          .sky-icon{height:36px;width:36px;justify-content:center;padding:4px;position:absolute;right:0;top:0;z-index:3;border-radius:10px}
          [data-sky-foot=wide] .sky-icon{top:7px;right:4px}
          .sky-icon:hover,.sky-action:hover,.sky-icon:focus-visible,.sky-action:focus-visible{background:var(--dsw-alias-interactive-bg-hover,#8882)}
          .sky-action{width:100%;height:34px;gap:10px;font-size:13px;padding:0 10px;border-radius:7px}
          .sky-menu{position:fixed;inset:auto;margin:0;padding:5px;box-sizing:border-box;width:196px;max-width:96vw;border-radius:14px;border:1px solid #8883;background:var(--dsw-specific-sidebar-fill,Canvas);color:var(--dsw-alias-label-primary,CanvasText);box-shadow:0 6px 24px #0002;backdrop-filter:blur(24px)}
          .sky-title{padding:6px 9px 9px;display:flex;align-items:center;justify-content:space-between;font-size:13px;font-weight:600;border-bottom:1px solid #8883;margin-bottom:4px}
        `),
        h('button',{ref:button,type:'button',className:'sky-icon',title:'电脑助手 · '+(activity||phaseText[phase]),'aria-label':'电脑助手','aria-haspopup':'menu',onClick:e=>phase==='visible'?toggle(e):update('show'),onContextMenu:toggle},
          h('img',{width:28,height:28,draggable:false,alt:'',src:logo,style:{opacity:phase==='off'?.55:1}}),
          activity&&h('span',{'aria-hidden':true,style:{position:'absolute',bottom:2,right:2,width:8,height:8,borderRadius:'50%',border:'1px solid Canvas',background:taskPhase==='running'?'#24a374':taskPhase==='error'?'#db453b':'#e69723'}})),
        h('div',{ref:menu,popover:'auto',className:'sky-menu','aria-label':'电脑助手菜单'},
          h('div',{className:'sky-title'},'电脑助手',h('span',{style:{opacity:.65,fontWeight:400,fontSize:11}},error?'连接中断':activity||phaseText[phase])),
          phase==='off'?item('show','打开浮窗','M12 4v16M4 12h16'):phase==='hidden'?item('show','显示浮窗','M2 12Q12 -3 22 12Q12 27 2 12Z M15 12a3 3 0 1 1 -6 0a3 3 0 1 1 6 0'):item('hide','隐藏浮窗','M4 12h16'),
          phase!=='off'&&item('exit','退出电脑助手','M12 2v10 M6 5a9 9 0 1 0 12 0')))
    }
    ctx.slots.inject('sidebar.footer.action',()=>ctx.slots.register({name:'sidebar.footer.action',id:'skydive-panel',order:100,label:'电脑助手'},props=>h(Sidebar,{wide:props.wide})))
    return ()=>{media(false);abort.abort()}
   },'skydive launcher')
  }
  return {inject:['slots','connection','sessions','modelDirectories'],apply}
 },
 meta:()=>({stylesheets:{}})
})
