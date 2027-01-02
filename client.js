window.__ModuleLoader__.load({
 id:'dsh-skydive-win',
 factory(require){
  // Model picker helpers. A stored choice wins over the main window's current
  // selection; null/absent keeps the original follow-the-window behaviour.
  function modelChoiceFor(group,model){
   const effort=model?.reasoning?.defaultEffort
   return {provider:group.id,model:model.id,...(typeof effort==='string'&&effort?{reasoningEffort:effort}:{})}
  }
  // An explicit override is a different identity from the main window's
  // selection. Never inherit its accountId: a screen grant bound to account A
  // must not become valid for an override that might route through account B.
  function overrideModelSelection(value,cwd){
   if(!value)return undefined
   return {provider:value.provider,model:value.model,
    ...(typeof value.reasoningEffort==='string'&&value.reasoningEffort?{reasoningEffort:value.reasoningEffort}:{}),
    ...(typeof cwd==='string'&&cwd?{cwd}:{})}
  }
  function modelDisplayName(groups,choice){
   if(!choice)return '跟随主窗口'
   for(const group of Array.isArray(groups)?groups:[]){
    if(group?.id!==choice.provider)continue
    const hit=Array.isArray(group.models)?group.models.find(model=>model?.id===choice.model):null
    if(hit)return hit.name||hit.id||choice.model
   }
   return choice.model||'跟随主窗口'
  }
  function visibleModelGroups(groups,query){
   const terms=String(query||'').trim().toLowerCase().split(/\s+/).filter(Boolean)
   return (Array.isArray(groups)?groups:[]).map(group=>{
    const name=String(group?.name||group?.id||'')
    const models=(Array.isArray(group?.models)?group.models:[]).filter(model=>{
     if(!terms.length)return true
     const hay=[name,group?.id,model?.name,model?.id,model?.description].filter(value=>typeof value==='string').join(' ').toLowerCase()
     return terms.every(term=>hay.includes(term))
    })
    return {...group,name:name||group?.id||'',models}
   }).filter(group=>group.models.length>0)
  }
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
    // The float always prefers DeepSeek. With split main views, pick a main
    // view that is currently on a DeepSeek model; if none is, fall back to the
    // profile's default model (kept in hostDefault) instead of failing.
    let hostDefault=null
    const isDeepSeek=m=>!!m&&(/deepseek/i.test(String(m.provider||''))||/deepseek/i.test(String(m.model||'')))
    const modelScore=m=>{
      let score=0
      const provider=String(m?.provider||''),model=String(m?.model||'')
      if(/deepseek-account/i.test(provider))score+=8
      else if(/deepseek-official|^deepseek$/i.test(provider))score+=4
      if(/^deepseek-flash$/i.test(model))score+=4
      else if(/flash/i.test(model))score+=2
      return score
    }
    const deepSeekFromCatalog=()=>{
      try{
        const groups=ctx.modelDirectories.catalogState?.getSnapshot?.()?.value?.groups||[]
        const all=[]
        for(const group of groups)for(const model of(group.models||[]))all.push({provider:group.id,model:model.id})
        const deep=all.filter(isDeepSeek)
        deep.sort((a,b)=>modelScore(b)-modelScore(a))
        return deep[0]||null
      }catch{return null}
    }
    // The host owns the preference and its revision. Keeping "loading/error"
    // distinct from a confirmed follow-main state prevents silent fallback when
    // model-get fails. All sidebar windows watch the same host store.
    let modelOverride=null,modelOverrideStatus='loading',modelOverrideError='',modelRevision=null,modelWatchGeneration=0,modelWatchRunning=false
    const modelListeners=new Set()
    function notifyModelListeners(){for(const listener of [...modelListeners])try{listener()}catch{}}
    function publishModelOverride(value,revision=modelRevision){
      modelOverride=value&&typeof value==='object'&&typeof value.provider==='string'&&typeof value.model==='string'
        ?{provider:value.provider,model:value.model,...(typeof value.reasoningEffort==='string'&&value.reasoningEffort?{reasoningEffort:value.reasoningEffort}:{})}:null
      modelOverrideStatus='ready';modelOverrideError='';modelRevision=revision
      notifyModelListeners()
    }
    function publishModelFailure(error){
      modelOverrideStatus='error'
      modelOverrideError=String(error?.message||error||'读取模型选择失败')
      notifyModelListeners()
    }
    function publishModelLoading(){modelOverrideStatus='loading';modelOverrideError='';notifyModelListeners()}
    function applyModelState(info){
      if(!info||typeof info!=='object'||!Number.isSafeInteger(info.revision)||!('model' in info)){
        publishModelFailure('读取模型选择失败：电脑助手返回了无效数据');return false
      }
      if(info.error){publishModelFailure(String(info.error));return false}
      publishModelOverride(info.model??null,info.revision);return true
    }
    const mainSelectedModel=()=>{
      try{
        const rows=Object.values(sessions.list.getSnapshot().byId).filter(r=>r.retainedBy?.mainView>0)
        if(rows.length===0)return null
        const candidates=[]
        for(const row of rows){
          try{
            const dir=ctx.modelDirectories.directoryFor(row.id).store.getSnapshot()
            if(dir.pending||dir.status==="selecting")continue
            const current=dir.current
            if(current&&current.provider&&current.model)candidates.push({cwd:row.cwd,model:current.model,provider:current.provider,reasoningEffort:current.reasoningEffort,accountId:current.accountId})
          }catch{}
        }
        const deep=candidates.filter(isDeepSeek)
        deep.sort((a,b)=>modelScore(b)-modelScore(a))
        if(deep.length)return deep[0]
        if(isDeepSeek(hostDefault)){
          return {cwd:candidates[0]?.cwd??rows[0]?.cwd,model:hostDefault.model,provider:hostDefault.provider,reasoningEffort:hostDefault.reasoningEffort,accountId:hostDefault.accountId}
        }
        if(candidates.length)return candidates[0]
        const fallback=deepSeekFromCatalog()
        if(fallback)return {cwd:rows[0]?.cwd,provider:fallback.provider,model:fallback.model}
        return undefined
      }catch{}
    }
    const selectedModel=()=>{
      if(modelOverrideStatus!=='ready')return undefined
      if(modelOverride){
        let cwd
        try{
          const rows=Object.values(sessions.list.getSnapshot().byId).filter(r=>r.retainedBy?.mainView>0)
          if(rows.length===1)cwd=rows[0].cwd
        }catch{}
        return overrideModelSelection(modelOverride,cwd)
      }
      return mainSelectedModel()
    }
    const call=async(method,data)=>{
      // 只有真正发指令时才带上模型：状态轮询不再参与选中模型，避免多窗口互相覆盖。
      const payload={...data,client}
      const result=await conn.rpc.call('/skydive',method,payload,abort.signal)
      if(!result.ok)throw Error('电脑助手暂不可用')
      return result.value
    }
    async function fetchModelOverride(generation=modelWatchGeneration){
      let info
      try{info=await call('panel',{op:'model-get'})}
      catch(error){
        if(!abort.signal.aborted&&generation===modelWatchGeneration)publishModelFailure('读取模型选择失败：'+String(error?.message||error))
        return false
      }
      // A retry may supersede an earlier read while it is still in flight; a
      // stale success or failure must never overwrite the newer state.
      if(abort.signal.aborted||generation!==modelWatchGeneration)return false
      return applyModelState(info)
    }
    async function refreshModelOverride(){return fetchModelOverride(modelWatchGeneration)}
    async function startModelSync(showLoading=true){
      const generation=++modelWatchGeneration
      modelWatchRunning=true
      if(showLoading)publishModelLoading()
      try{
        if(!await fetchModelOverride(generation)||generation!==modelWatchGeneration)return
        while(generation===modelWatchGeneration&&!abort.signal.aborted){
          let info
          try{info=await call('panel',{op:'model-watch',since:modelRevision})}
          catch(error){
            if(!abort.signal.aborted&&generation===modelWatchGeneration)publishModelFailure('读取模型选择失败：'+String(error?.message||error))
            return
          }
          if(generation!==modelWatchGeneration||abort.signal.aborted)return
          if(!applyModelState(info))return
        }
      }finally{if(generation===modelWatchGeneration)modelWatchRunning=false}
    }
    async function saveModelOverride(model){
      let result
      try{result=await call('panel',{op:'model-set',model})}
      catch(error){publishModelFailure('保存模型选择失败：'+String(error?.message||error));throw error}
      if(result&&typeof result==='object'&&result.error)throw Error(String(result.error))
      // Only trust the host's normalized copy and revision.
      if(!applyModelState(result))throw Error(modelOverrideError||'模型选择未保存')
      if(!modelWatchRunning)void startModelSync(false)
      return modelOverride
    }
    void startModelSync()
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
        if(!hostDefault)try{const d=await call('panel',{op:'default-model'});if(d&&d.choice)hostDefault=d.choice}catch{}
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
            if(!hostDefault)try{const d=await call('panel',{op:'default-model'});if(d&&d.choice)hostDefault=d.choice}catch{}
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
      const [preference,setPreference]=React.useState(modelOverride)
      const [modelStatus,setModelStatus]=React.useState(modelOverrideStatus)
      const [modelReadError,setModelReadError]=React.useState(modelOverrideError)
      const [pane,setPane]=React.useState('root')
      const [catalog,setCatalog]=React.useState(null)
      const [catalogLoading,setCatalogLoading]=React.useState(false)
      const [catalogError,setCatalogError]=React.useState('')
      const [modelError,setModelError]=React.useState('')
      const [saving,setSaving]=React.useState(false)
      const [query,setQuery]=React.useState('')
      const [,redraw]=React.useState(0)
      const activity={connecting:'正在连接',checking:'重新观察',running:'正在执行',approval:'等待授权',question:'等待回答',paused:'已暂停',error:'执行异常'}[taskPhase]
      const phaseText={visible:'浮窗已显示',hidden:'浮窗已隐藏',off:'已退出',loading:'正在连接'}
      async function update(op){
        try{
          const res=await call('panel',{op})
          apply(res);if(res.active)void listen()
        }catch{setError(true)}
      }
      function positionMenu(){
        const el=menu.current,b=button.current
        if(!el||!b||!el.matches(':popover-open'))return
        const rect=b.getBoundingClientRect()
        el.style.left=Math.max(8,rect.right-(el.offsetWidth||196))+'px'
        el.style.bottom=(window.innerHeight-rect.top+6)+'px'
      }
      async function loadCatalog(){
        setCatalogLoading(true);setCatalogError('')
        try{
          // Optional catalog capability: never make it a hard load dependency
          // of the plugin, so older hosts without this service still activate.
          let models
          try{models=typeof ctx.get==='function'?(ctx.get('remote:models')??ctx.get('remote.models')):undefined}catch{}
          if(!models?.catalog){try{models=ctx.remote?.models}catch{}}
          if(typeof models?.catalog!=='function')throw Error('模型目录服务不可用')
          const result=await models.catalog()
          if(!result?.ok)throw Error(result?.error?.message||result?.error?.code||'读取模型目录失败')
          setCatalog(result.value)
        }catch(e){setCatalogError(String(e?.message||e))}
        finally{setCatalogLoading(false)}
      }
      React.useEffect(()=>{
        publish=info=>{setPhase(info.panel);setTaskPhase(info.phase);setError(!!info.error)}
        return ()=>{publish=()=>{}}
      },[])
      React.useEffect(()=>{
        const sync=()=>{setPreference(modelOverride);setModelStatus(modelOverrideStatus);setModelReadError(modelOverrideError)}
        modelListeners.add(sync);sync()
        return ()=>modelListeners.delete(sync)
      },[])
      React.useEffect(()=>{
        void refreshModelOverride()
        void loadCatalog()
      },[])
      React.useEffect(()=>{if(pane==='models')positionMenu()},[pane])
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
        setPane('root');setQuery('');setModelError('')
        el.style.left=Math.max(8,rect.right-196)+'px'
        el.style.bottom=(window.innerHeight-rect.top+6)+'px'
        el.showPopover();redraw(n=>n+1)
        update('status')
      }
      function openModels(){
        setPane('models');setQuery('');setModelError('')
        void refreshModelOverride()
        if(!catalog&&!catalogLoading)void loadCatalog()
      }
      function retryModel(){void startModelSync(true)}
      async function chooseModel(choice){
        setModelError('');setSaving(true)
        try{
          await saveModelOverride(choice)
          menu.current?.hidePopover()
          setPane('root');setQuery('')
        }catch(e){setModelError(String(e?.message||e))}
        finally{setSaving(false)}
      }
      function item(op,text,path){
        return h('button',{type:'button',key:op,className:'sky-action',onClick:async()=>{
          menu.current.hidePopover()
          await update(op)
          setTimeout(()=>update('status'),450)
        }},h('svg',{width:16,height:16,viewBox:'0 0 24 24',fill:'none',stroke:'currentColor',strokeWidth:1.8,strokeLinecap:'round',strokeLinejoin:'round','aria-hidden':true},h('path',{d:path})),text)
      }
      const readError=modelStatus==='error'?modelReadError:''
      const following=modelStatus==='ready'&&!preference
      const current=modelStatus==='ready'?(preference||mainSelectedModel()):undefined
      const label=modelStatus==='loading'?'正在读取模型选择…':modelStatus==='error'?'读取失败':modelDisplayName(catalog?.groups,current)
      const q=String(query||'').trim().toLowerCase()
      const showFollow=!q||['跟随主窗口','跟随','主窗口','自动','默认','follow main','follow','main'].some(term=>term.includes(q)||q.includes(term))
      const groups=visibleModelGroups(catalog?.groups,q)
      const options=[]
      if(showFollow)options.push(h('button',{key:'follow-main',type:'button',className:'sky-model-option',role:'option','aria-selected':following,disabled:saving,onClick:()=>{void chooseModel(null)}},
        h('span',{className:'sky-model-optionCopy'},h('span',{className:'sky-model-name'},'跟随主窗口'),h('span',{className:'sky-model-sub'},'使用主窗口当前选择的模型')),
        following&&h('span',{className:'sky-check','aria-hidden':true},'✓')
      ))
      for(const group of groups){
        options.push(h('div',{key:'group:'+group.id,className:'sky-group',role:'group','aria-label':group.name||group.id},
          h('div',{className:'sky-groupTitle'},group.name||group.id),
          group.models.map(model=>{
            const selected=!!(preference&&preference.provider===group.id&&preference.model===model.id)
            const name=model.name||model.id
            return h('button',{key:'model:'+group.id+':'+model.id,type:'button',className:'sky-model-option',role:'option','aria-selected':selected,disabled:saving,title:name,'data-provider-id':group.id,'data-model-id':model.id,'data-default-effort':model.reasoning?.defaultEffort||'',onClick:()=>{void chooseModel(modelChoiceFor(group,model))}},
              h('span',{className:'sky-model-optionCopy'},h('span',{className:'sky-model-name'},name)),
              selected&&h('span',{className:'sky-check','aria-hidden':true},'✓')
            )
          })
        ))
      }
      const noticeText=modelError||readError||catalogError
      const canRetry=!!(readError||catalogError)
      const notice=noticeText?h('div',{className:'sky-model-error',role:'alert'},noticeText,
        canRetry&&h('button',{type:'button',className:'sky-retry','data-sky-retry':'model',disabled:catalogLoading||saving||modelStatus==='loading',onClick:()=>{
          if(readError)retryModel()
          if(catalogError)void loadCatalog()
        }},catalogLoading||modelStatus==='loading'?'重试中…':'重试')):null
      const modelsPane=h(React.Fragment,null,
        h('div',{className:'sky-pane-head'},
          h('button',{type:'button',className:'sky-back','aria-label':'返回电脑助手菜单',onClick:()=>{setPane('root');setQuery('');setModelError('');positionMenu()}},'‹'),
          h('span',{className:'sky-pane-title'},'模型')
        ),
        h('input',{className:'sky-search',type:'search',placeholder:'搜索模型…','aria-label':'搜索模型',value:query,autoComplete:'off',spellCheck:false,onChange:e=>setQuery(e.target.value)}),
        notice,
        catalogLoading&&!catalog
          ?h('div',{className:'sky-model-empty',role:'status'},'正在读取模型目录…')
          :catalogError&&!catalog?null
          :h('div',{className:'sky-models',role:'listbox','aria-label':'选择模型','aria-busy':saving||catalogLoading},options.length?options:h('div',{className:'sky-model-empty'},'没有匹配的模型')),
        catalog?.failures?.length?h('div',{className:'sky-model-foot'},'部分供应商目录不可用：'+catalog.failures.map(f=>f.name||f.id).join('、')):null,
        h('div',{className:'sky-model-foot'},'仅作用于电脑助手，不改变主窗口模型；由主进程统一同步所有窗口。'+(saving?' 正在保存…':''))
      )
      const rootPane=h(React.Fragment,null,
        h('div',{className:'sky-title'},'电脑助手',h('span',{style:{opacity:.65,fontWeight:400,fontSize:11}},error?'连接中断':activity||phaseText[phase])),
        h('button',{type:'button',className:'sky-action sky-model-trigger','data-model-status':modelStatus,'aria-label':'选择模型，'+(modelStatus==='ready'?'当前 '+label:modelStatus==='error'?'模型读取失败':'正在读取当前模型'),title:label,onClick:openModels},
          h('svg',{width:16,height:16,viewBox:'0 0 24 24',fill:'none',stroke:'currentColor',strokeWidth:1.8,strokeLinecap:'round',strokeLinejoin:'round','aria-hidden':true},h('path',{d:'M12 3 4 7.5v9L12 21l8-4.5v-9L12 3Z M4 7.5 12 12l8-4.5M12 12v9'})),
          h('span',{className:'sky-model-copy'},h('span',{className:'sky-model-caption'},'模型'),h('span',{className:'sky-model-value'},label)),
          h('svg',{className:'sky-chevron',width:14,height:14,viewBox:'0 0 24 24',fill:'none',stroke:'currentColor',strokeWidth:1.8,strokeLinecap:'round',strokeLinejoin:'round','aria-hidden':true},h('path',{d:'M9 6l6 6-6 6'}))
        ),
        modelStatus==='error'&&h('div',{className:'sky-model-error sky-model-read-error',role:'alert'},h('span',null,'电脑助手模型读取失败：'+modelReadError),
          h('button',{type:'button',className:'sky-retry','data-sky-retry':'model',onClick:retryModel},'重试')),
        h('div',{className:'sky-sep'}),
        phase==='off'?item('show','打开浮窗','M12 4v16M4 12h16'):phase==='hidden'?item('show','显示浮窗','M2 12Q12 -3 22 12Q12 27 2 12Z M15 12a3 3 0 1 1 -6 0a3 3 0 1 1 6 0'):item('hide','隐藏浮窗','M4 12h16'),
        phase!=='off'&&item('exit','退出电脑助手','M12 2v10 M6 5a9 9 0 1 0 12 0')
      )
      return h('div',{'data-sky-foot':wide?'wide':'rail',style:{position:'relative',width:36,height:38,flex:'0 0 36px',alignSelf:'center'}},
        h('style',null,`
          .sky-icon,.sky-action{border:0;background:transparent;color:inherit;font:inherit;cursor:pointer;display:flex;align-items:center;box-sizing:border-box}
          .sky-icon{height:36px;width:36px;justify-content:center;padding:4px;position:absolute;right:0;top:0;z-index:3;border-radius:10px}
          [data-sky-foot=wide] .sky-icon{top:1px;right:0}
          .sky-icon:hover,.sky-action:hover,.sky-icon:focus-visible,.sky-action:focus-visible{background:var(--dsw-alias-interactive-bg-hover,#8882)}
          .sky-action{width:100%;height:34px;gap:10px;font-size:13px;padding:0 10px;border-radius:7px}
          .sky-action.sky-model-trigger{height:auto;min-height:44px;padding:6px 9px;text-align:left;gap:9px}
          .sky-model-trigger>svg:first-child{flex:none;opacity:.78}
          .sky-chevron{margin-left:auto;flex:none;opacity:.6}
          .sky-model-copy{display:flex;flex-direction:column;gap:1px;min-width:0;flex:1}
          .sky-model-caption{font-size:11px;line-height:1.4;opacity:.65}
          .sky-model-value{font-size:13px;line-height:1.4;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:160px}
          .sky-menu{position:fixed;inset:auto;margin:0;padding:5px;box-sizing:border-box;width:196px;max-width:96vw;border-radius:14px;border:1px solid #8883;background:var(--dsw-specific-sidebar-fill,Canvas);color:var(--dsw-alias-label-primary,CanvasText);box-shadow:0 6px 24px #0002;backdrop-filter:blur(24px)}
          .sky-menu[data-pane="models"]{width:min(320px,calc(100vw - 16px));max-height:min(560px,calc(100vh - 16px))}
          .sky-menu[data-pane="models"]:popover-open{display:flex;flex-direction:column;overflow:hidden}
          .sky-title{padding:6px 9px 9px;display:flex;align-items:center;justify-content:space-between;font-size:13px;font-weight:600;border-bottom:1px solid #8883;margin-bottom:4px}
          .sky-sep{height:1px;background:#8883;margin:4px}
          .sky-pane-head{display:flex;align-items:center;gap:4px;padding:2px 4px 4px;flex:none}
          .sky-back{appearance:none;border:0;background:transparent;color:inherit;font:inherit;font-size:22px;line-height:1;width:30px;height:30px;border-radius:8px;cursor:pointer;display:grid;place-items:center;padding:0 0 3px}
          .sky-back:hover,.sky-back:focus-visible{background:var(--dsw-alias-interactive-bg-hover,#8882);outline:none}
          .sky-pane-title{font-size:13px;font-weight:600}
          .sky-search{appearance:none;box-sizing:border-box;flex:none;margin:6px 5px 4px;width:calc(100% - 10px);border-radius:9px;border:1px solid #8885;background:#8881;color:inherit;font:inherit;font-size:13px;line-height:1.5;padding:7px 10px;outline:none}
          .sky-search::placeholder{color:inherit;opacity:.55}
          .sky-search:focus{border-color:var(--dsw-alias-brand-primary,#7aa2ff);box-shadow:0 0 0 2px #7aa2ff33}
          .sky-models{overflow-y:auto;min-height:0;flex:1 1 auto;max-height:min(360px,calc(100vh - 190px));padding:1px 2px 3px;scrollbar-width:thin}
          .sky-groupTitle{font-size:11px;line-height:1.6;font-weight:600;opacity:.55;letter-spacing:.02em;padding:8px 8px 3px}
          .sky-model-option{appearance:none;border:0;background:transparent;color:inherit;font:inherit;font-size:13px;line-height:1.45;width:100%;display:flex;align-items:center;gap:8px;text-align:left;padding:8px 8px;border-radius:8px;cursor:pointer;box-sizing:border-box}
          .sky-model-option:hover,.sky-model-option:focus-visible{background:var(--dsw-alias-interactive-bg-hover,#8882);outline:none}
          .sky-model-option[aria-selected="true"]{background:var(--dsw-alias-interactive-bg-hover,#8882);font-weight:600}
          .sky-model-option:disabled{opacity:.55;cursor:default}
          .sky-model-optionCopy{display:flex;flex-direction:column;gap:1px;min-width:0;flex:1}
          .sky-model-name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:100%}
          .sky-model-sub{font-size:11px;line-height:1.45;opacity:.62;font-weight:400}
          .sky-check{flex:none;font-size:12px;opacity:.9}
          .sky-model-empty{padding:22px 12px;text-align:center;font-size:12px;opacity:.72}
          .sky-model-error{margin:4px 5px;padding:8px 9px;border-radius:8px;font-size:12px;line-height:1.6;background:#db453b1f;border:1px solid #db453b55;overflow-wrap:anywhere;flex:none}
          .sky-model-foot{flex:none;padding:7px 10px 4px;border-top:1px solid #8883;font-size:11px;line-height:1.55;opacity:.62}
          .sky-retry{appearance:none;border:1px solid #8885;background:transparent;color:inherit;font:inherit;font-size:12px;border-radius:7px;padding:3px 9px;cursor:pointer;margin-left:8px}
        `),
        h('button',{ref:button,type:'button',className:'sky-icon',title:'电脑助手 · '+(activity||phaseText[phase]),'aria-label':'电脑助手','aria-haspopup':'menu',onClick:e=>phase==='visible'?toggle(e):update('show'),onContextMenu:toggle},
          h('img',{width:28,height:28,draggable:false,alt:'',src:logo,style:{opacity:phase==='off'?.55:1}}),
          activity&&h('span',{'aria-hidden':true,style:{position:'absolute',bottom:2,right:2,width:8,height:8,borderRadius:'50%',border:'1px solid Canvas',background:taskPhase==='running'?'#24a374':taskPhase==='error'?'#db453b':'#e69723'}})),
        h('div',{ref:menu,popover:'auto',className:'sky-menu','data-pane':pane,'aria-label':'电脑助手菜单'},pane==='models'?modelsPane:rootPane))
    }
    ctx.slots.inject('sidebar.footer.action',()=>ctx.slots.register({name:'sidebar.footer.action',id:'skydive-panel',order:100,label:'电脑助手'},props=>h(Sidebar,{wide:props.wide})))
    return ()=>{media(false);abort.abort()}
   },'skydive launcher')
  }
    return {inject:['slots','connection','sessions','modelDirectories'],apply,__test:{modelChoiceFor,modelDisplayName,visibleModelGroups,overrideModelSelection}}
 },
 meta:()=>({stylesheets:{}})
})
