// SDK-side observer. Never serialize CUA arguments or input events.
const labels={click:'点击',drag:'拖动',mouseMove:'移动指针',scroll:'滚动',pressKey:'按键',typeText:'输入文本',paste:'粘贴',setValue:'填写内容',activate:'激活窗口',show:'显示窗口',launchApp:'启动应用',screenshot:'截取窗口',getScreenshot:'截取窗口',getAXState:'读取界面',getState:'查看桌面',windows:'查看窗口',apps:'查看应用'}
export function observe(ctx,write){
 ctx.on('cua/operation-submit',({sessionId,method,target})=>{
  const app=String(target?.appName||'').replace(/[\u0000-\u001f]/g,'').slice(0,36)
  const label=Object.hasOwn(labels,method)?labels[method]:'操作电脑'
  write({sessionId,app,label,icon:method==='click'?'click':'screen'})
 })
 ctx.on('cua/operation-prepare',({sessionId,input})=>{
  if(input?.type==='pointer'&&Number.isFinite(input.x)&&Number.isFinite(input.y)){
   write({sessionId,x:Math.round(input.x),y:Math.round(input.y)})
  }
 })
}
export function apply(ctx){
 const emit=payload=>process.stderr.write('SKYDIVE_EVENT '+JSON.stringify(payload)+'\n')
 observe(ctx,emit)
 emit({ready:true})
}
