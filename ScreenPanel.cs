using System;
using System.IO;
using System.Diagnostics;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Interop;
using System.Windows.Media;
using System.Windows.Threading;

partial class PanelApp {
 enum ScreenStage{Off,Preview,Manual,Shared,Acting,Paused,Blocked}
 IntPtr sharedWindow;
 uint sharedPid;
 string sharedName="",grant="",screenHint="";
 long screenEpoch,frameCount,hintUntil,lastShown;
 bool capturingFrame,screenPaused,manual,screenReady;
 LiveFrame latest,issued,pressed;
 int pressX,pressY;
 string screenTicket="";
 int stillFrames;
 bool preferWgc,reduceTraffic;
 bool streamEnabled,streamAudio,streamBusy;
 long nextMedia;
 WindowSource captureSource;
 long frameRequest,sourceGeneration;
 void RetireSource(){
  sourceGeneration++;
  var old=captureSource;captureSource=null;
  if(old!=null)Task.Run(()=>{try{old.Dispose();}catch{}});
 }
 long visualRevision;
 readonly DispatcherTimer frameTimer=new DispatcherTimer(DispatcherPriority.Background){Interval=TimeSpan.FromMilliseconds(150)};
 bool Sharing{get{return sharedWindow!=IntPtr.Zero;}}
 ScreenStage Stage{
  get{
   if(!Sharing)return ScreenStage.Off;
   if(closing||!w.IsVisible||Guiding||token!=""||phase=="approval"||phase=="question"||compactTask||
      (welcome!=null&&welcome.Visibility==Visibility.Visible))return ScreenStage.Blocked;
   if(screenPaused||paused||pauseSent!=""||mousePending)return ScreenStage.Paused;
   if(grant!="")return busy?ScreenStage.Acting:ScreenStage.Shared;
   return manual&&!Pending()?ScreenStage.Manual:ScreenStage.Preview;
  }
 }
 static bool Suspended(ScreenStage s){return s==ScreenStage.Blocked||s==ScreenStage.Paused||s==ScreenStage.Off;}
 void SetupScreen(ContextMenu menu){
  screenReady=true;
  var pick=UI<Button>("ScreenPick");
  pick.Click+=(o,a)=>{var choices=new ContextMenu{PlacementTarget=pick};FillWindows(choices);choices.IsOpen=true;};
  var item=new MenuItem{Header="共屏预览 · 选择窗口"};
  menu.Items.Add(item);
  var graphics=new MenuItem{Header="优先使用 Windows Graphics Capture",IsCheckable=true};
  try{graphics.IsEnabled=WindowSource.Supported();}catch{graphics.IsEnabled=false;}
  menu.Items.Add(graphics);
  graphics.Click+=(o,e)=>{preferWgc=graphics.IsChecked;RetireSource();DropFrame();};
  menu.Opened+=(o,e)=>{graphics.IsChecked=preferWgc;graphics.IsEnabled=!Pending()&&!paused&&WindowSource.Supported();};
  menu.Opened+=(o,e)=>{item.Items.Clear();item.Items.Add(new MenuItem{Header="选择窗口…"});item.IsEnabled=!Guiding&&!Pending()&&!paused;};
  item.SubmenuOpened+=(o,e)=>{if(e.OriginalSource==item)FillWindows(item);};
  UI<Button>("EndScreenButton").Click+=(o,e)=>StopScreen();
  UI<Button>("ScreenPause").Click+=(o,e)=>{
   if(paused){ContinueTask(false);return;}
   if(busy){PauseTask("manual");ScreenLayout();return;}
   if(Pending()){TakeOver();return;}
   screenPaused=!screenPaused;if(screenPaused)SetGrant("");DropFrame();ScreenLayout();
  };
  UI<Button>("ScreenManual").Click+=(o,e)=>{
   if(Pending()||paused)return;
   DropFrame();SetGrant("");manual=!manual;screenPaused=false;ScreenLayout();
  };
  UI<Button>("ScreenShare").Click+=(o,e)=>{
   if(grant!=""){if(Pending()||paused)TakeOver();else{DropFrame();SetGrant("");ScreenLayout();}return;}
   if(!Sharing||Pending()||paused||latest==null||sid=="")return;
   screenTicket=Guid.NewGuid().ToString("N");
   try{output.WriteLine(json.Serialize(new{kind="screen-identify",sid,ticket=screenTicket}));HintScreen("正在确认当前模型…");}
   catch(IOException){screenTicket="";HintScreen("无法确认模型，请重新连接");}
  };
  var view=UI<Grid>("Viewport");
  view.MouseDown+=(o,e)=>{
   if(Stage!=ScreenStage.Manual||latest==null)return;
   int x,y;if(!Project(e.GetPosition(view),out x,out y))return;
   e.Handled=true;
   if(pressed!=null||(e.ChangedButton!=MouseButton.Left&&e.ChangedButton!=MouseButton.Right))return;
   pressed=latest;pressX=x;pressY=y;view.CaptureMouse();
  };
  view.MouseUp+=(o,e)=>{
   var f=pressed;pressed=null;view.ReleaseMouseCapture();
   int x,y;if(f==null||Stage!=ScreenStage.Manual||!Project(e.GetPosition(view),out x,out y))return;
   e.Handled=true;
   bool drag=Math.Abs(pressX-x)+Math.Abs(pressY-y)>6;
   if(e.ChangedButton==MouseButton.Right){if(!drag)ManualInput(f,"right_click",x,y,x,y,0);return;}
   if(e.ChangedButton!=MouseButton.Left)return;
   ManualInput(f,drag?"drag":"click",pressX,pressY,x,y,0);
  };
  view.LostMouseCapture+=(o,e)=>pressed=null;
  view.PreviewMouseWheel+=(o,e)=>{
   if(Stage!=ScreenStage.Manual||latest==null)return;
   int x,y;if(Project(e.GetPosition(view),out x,out y)){e.Handled=true;ManualInput(latest,"scroll",x,y,x,y,Math.Sign(e.Delta));}
  };
  frameTimer.Tick+=(o,e)=>TickScreen();
  w.IsVisibleChanged+=(o,e)=>{if(!w.IsVisible&&Sharing)EndScreen();};
  w.Closed+=(o,e)=>EndScreen();
 }
 delegate bool EachWindow(IntPtr h,IntPtr p);
 [DllImport("user32.dll")] static extern bool EnumWindows(EachWindow callback,IntPtr p);
 [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr h,System.Text.StringBuilder text,int size);
 void FillWindows(ItemsControl list){
  list.Items.Clear();
  if(Guiding||Pending()||paused||token!="")return;
  int self=Process.GetCurrentProcess().Id;
  EnumWindows(delegate(IntPtr h,IntPtr p){
   uint pid;GetWindowThreadProcessId(h,out pid);
   if(pid==self||!Owns(h,pid)||GetAncestor(h,2)!=h)return true;
   var text=new System.Text.StringBuilder(96);
   if(GetWindowText(h,text,text.Capacity)==0)return true;
   try{
    using(var proc=Process.GetProcessById((int)pid)){
     var name=proc.ProcessName;
     if(name=="ShellExperienceHost"||name=="LockApp"||name=="CredentialUIBroker"||text.ToString()=="Program Manager")return true;
     var button=new MenuItem{Header=new TextBlock{Text=name+"  ·  "+text,MaxWidth=385,TextTrimming=TextTrimming.CharacterEllipsis}};
     button.Click+=(o,e)=>BeginScreen(h,pid,name);
     list.Items.Add(button);
    }
   }catch(Exception){}
   return true;
  },IntPtr.Zero);
  if(list.Items.Count==0)list.Items.Add(new MenuItem{Header="请先显示要共享的窗口",IsEnabled=false});
 }
 void BeginScreen(IntPtr h,uint pid,string label){
  if(!Owns(h,pid)||Guiding||Pending()||paused||token!="")return;
  EndScreen();ExpandTask();sharedWindow=h;sharedPid=pid;sharedName=label;frameCount=0;visualRevision=0;reduceTraffic=false;
  UI<TextBlock>("ScreenHeading").Text=label+"  ·  本机预览";
  Layout();TickScreen();
 }
 void ConfirmScreen(object m){
  var ticket=S(m,"ticket");var label=S(m,"label");
  if(!Sharing||sid!=S(m,"sid")||ticket==""||ticket!=screenTicket||Pending()||Suspended(Stage))return;
  screenTicket="";
  if(S(m,"vision")=="unsupported"){HintScreen("该模型未声明图片输入 · 请换用视觉模型");return;}
  if(label==""){HintScreen("未取得模型信息，请重试");return;}
  label+=S(m,"vision")=="image"?"（已声明图片输入）":"（图片能力未知）";
  var chosen=sharedWindow;long epoch=screenEpoch;
  if(MessageBox.Show(w,"接收方为 "+label+"。仅共享「"+sharedName+"」窗口。模型可按需读取完整截图并操作真实鼠标，图片可能保存在宿主会话中。请先移开敏感内容。","允许该模型查看并操作？",MessageBoxButton.OKCancel,MessageBoxImage.Information,MessageBoxResult.Cancel)!=MessageBoxResult.OK)return;
  if(chosen!=sharedWindow||epoch!=screenEpoch||!Owns(chosen,sharedPid)||Pending()||Suspended(Stage)||latest==null)return;
  string receiver=S(m,"receiver");
  bool audio=true.Equals(Get(m,"withAudio"));
  bool share=receiver!=""&&MessageBox.Show(w,"另行允许向本机接收器 "+receiver+" 连续发送所选窗口画面"+(audio?"和云端转写模式下的语音片段":"")+"？接收器可能转发给模型。仅在任务执行时生效。选择否仍可按需截图。","实验性 WebRTC",MessageBoxButton.YesNo,MessageBoxImage.Warning,MessageBoxResult.No)==MessageBoxResult.Yes;
  if(chosen!=sharedWindow||epoch!=screenEpoch||!Owns(chosen,sharedPid)||Pending()||Suspended(Stage)||latest==null)return;
  streamEnabled=share;streamAudio=share&&audio;
  manual=false;DropFrame();SetGrant(Guid.NewGuid().ToString("N"),ticket);Layout();
 }
 void SetGrant(string next,string ticket=""){
  if(grant==next)return;
  grant=next;
  if(next=="")streamEnabled=streamAudio=false;
  try{if(output!=null)output.WriteLine(json.Serialize(new{kind="screen-mode",sid,grant,ticket,stream=streamEnabled}));}catch(IOException){grant="";streamEnabled=streamAudio=false;}
 }
 void StopScreen(){
  if(Pending()||paused||token!="")TakeOver();
  EndScreen();Layout();
 }
 void EndScreen(){
  if(!Sharing)return;
  RetireSource();
  SetGrant("");frameTimer.Stop();sharedWindow=IntPtr.Zero;sharedPid=0;manual=screenPaused=false;
  DropFrame();ScreenLayout();
 }
 void DropFrame(){
  screenEpoch++;frameRequest++;issued=latest=pressed=null;hintUntil=0;screenTicket="";stillFrames=0;
  frameTimer.Interval=TimeSpan.FromMilliseconds(125);
  if(!screenReady)return;
  UI<Image>("FrameView").Source=null;
  UI<Canvas>("PointerTrail").Children.Clear();
  UI<Grid>("ScreenCursor").Visibility=Visibility.Collapsed;
  UI<TextBlock>("ScreenEmpty").Visibility=Visibility.Visible;
 }
 void ScreenLayout(){
  if(!screenReady)return;
  var s=Stage;
  UI<Border>("ScreenBox").Visibility=Sharing&&s!=ScreenStage.Blocked?Visibility.Visible:Visibility.Collapsed;
  UI<Button>("ScreenPick").IsEnabled=!Guiding&&!Pending()&&!paused&&token=="";
  if(!Sharing)return;
  double height=SystemParameters.WorkArea.Height-(historyOpen?575:440);
  UI<Grid>("Viewport").Height=Math.Min(226,Math.Max(110,height));
  bool stopped=Suspended(s);
  if(stopped){
   frameTimer.Stop();
   RetireSource();
   if(latest!=null||issued!=null)DropFrame();
  }else if(!frameTimer.IsEnabled)frameTimer.Start();
  var lamp=UI<System.Windows.Shapes.Ellipse>("ScreenLamp");
  lamp.Fill=stopped?Brushes.Orange:grant!=""?Brushes.DeepSkyBlue:Brushes.MediumAquamarine;
  var mode=s==ScreenStage.Paused?"已暂停":s==ScreenStage.Blocked?"已遮蔽":s==ScreenStage.Acting?"模型操作中":
    s==ScreenStage.Shared?"已授权模型":s==ScreenStage.Manual?"手动指针":"本机预览";
  UI<TextBlock>("ScreenHeading").Text=sharedName+"  ·  "+mode;
  UI<TextBlock>("ScreenEmpty").Text=stopped?"已暂停采集，恢复后重新取帧":"等候窗口画面";
  UI<Button>("ScreenPause").Content=paused||screenPaused?"继续":"暂停";
  UI<Button>("ScreenPause").IsEnabled=token==""&&pauseSent=="";
  UI<Button>("ScreenShare").Content=grant==""?"允许模型共屏":"停止共享";
  UI<Button>("ScreenShare").IsEnabled=grant!=""||(!stopped&&!Pending()&&sid!=""&&latest!=null);
  UI<Button>("ScreenManual").Content=manual?"退出手动":"手动指针";
  UI<Button>("ScreenManual").IsEnabled=!Pending()&&!paused&&!stopped;
  UI<Grid>("Viewport").Cursor=s==ScreenStage.Manual?Cursors.Cross:Cursors.Arrow;
  if(stopped)UI<TextBlock>("ScreenStatus").Text="旧帧和坐标已失效";
 }
 bool Project(Point point,out int x,out int y){
  x=y=-1;if(latest==null)return false;
  var box=UI<Grid>("Viewport");double scale=Math.Min(box.ActualWidth/latest.width,box.ActualHeight/latest.height);
  if(scale<=0)return false;
  x=(int)Math.Floor((point.X-(box.ActualWidth-latest.width*scale)/2)/scale);
  y=(int)Math.Floor((point.Y-(box.ActualHeight-latest.height*scale)/2)/scale);
  return latest.Inside(x,y);
 }
 void TickScreen(){
  if(Suspended(Stage)){ScreenLayout();return;}
  if(latest!=null&&Millis()-lastShown>1400){DropFrame();UI<TextBlock>("ScreenStatus").Text="画面超时，已停止指针操作";}
  if(capturingFrame)return;
  var window=sharedWindow;var owner=sharedPid;
  uint pid;
  if(GetWindowThreadProcessId(window,out pid)==0||pid!=owner){StopScreen();State("共屏窗口已关闭");return;}
  var epoch=screenEpoch;capturingFrame=true;
  bool useWgc=preferWgc,keepDetail=grant!=""&&Stage==ScreenStage.Acting;
  long generation=sourceGeneration;
  var source=captureSource;captureSource=null;
  Task.Run(()=>{
   LiveFrame f=null;
   try{
    if(useWgc&&source==null){source=new WindowSource();source.Start(window);}
    f=CapturePixels(window,owner,source,keepDetail);
    if(source!=null&&f!=null&&(f.rect.right-f.rect.left!=source.width||f.rect.bottom-f.rect.top!=source.height)){
     source.Dispose();source=null;useWgc=false;
    }
   }catch(Exception){
    if(source!=null)try{source.Dispose();}catch{}
    source=null;useWgc=false;
    try{f=CapturePixels(window,owner,null,keepDetail);}catch{}
   }
   w.Dispatcher.BeginInvoke(DispatcherPriority.Background,new Action(()=>{
    capturingFrame=false;
    if(generation!=sourceGeneration||window!=sharedWindow||Suspended(Stage)){
     if(source!=null)Task.Run(()=>{try{source.Dispose();}catch{}});
     return;
    }
    captureSource=source;
    if(!useWgc&&preferWgc){preferWgc=false;HintScreen("已回退至 PrintWindow");}
    if(epoch!=screenEpoch)return;
    if(f==null||Millis()-f.at>1200){
     DropFrame();ScreenLayout();frameTimer.Interval=TimeSpan.FromMilliseconds(600);
     UI<TextBlock>("ScreenStatus").Text="窗口最小化、受保护或不支持捕获";return;
    }
    if(latest!=null&&!SameRect(f.rect,latest.rect)){issued=null;pressed=null;}
    if(f.Changed(latest)){stillFrames=0;visualRevision++;}else stillFrames=Math.Min(stillFrames+1,30);
    latest=f;frameCount++;lastShown=Millis();
    if(streamEnabled&&Stage==ScreenStage.Acting&&!streamBusy&&lastShown>=nextMedia)PublishVideo(f);
    if(stillFrames==0||stillFrames%4==0||stillFrames==30||manual)UI<Image>("FrameView").Source=f.pixels;
    UI<TextBlock>("ScreenEmpty").Visibility=Visibility.Collapsed;
    var view=UI<Grid>("Viewport");var dot=UI<Grid>("ScreenCursor");
    NativePoint pos;
    bool showCursor;
    using(new PhysicalScope())showCursor=GetPhysicalCursorPos(out pos)&&pos.x>=f.rect.left&&pos.x<f.rect.right&&pos.y>=f.rect.top&&pos.y<f.rect.bottom&&Hits(window,pos.x,pos.y);
    if(showCursor){
     double k=Math.Min(view.ActualWidth/f.width,view.ActualHeight/f.height);
     Canvas.SetLeft(dot,(view.ActualWidth-k*f.width)/2+(pos.x-f.rect.left)*k*f.width/(f.rect.right-f.rect.left)-12);
     Canvas.SetTop(dot,(view.ActualHeight-k*f.height)/2+(pos.y-f.rect.top)*k*f.height/(f.rect.bottom-f.rect.top)-12);
     dot.Visibility=Visibility.Visible;
    }else dot.Visibility=Visibility.Collapsed;
    UI<TextBlock>("ScreenStatus").Text=Millis()<hintUntil?screenHint:f.backend+" · "+f.width+" × "+f.height+" · "+(streamEnabled&&Stage==ScreenStage.Acting?(streamAudio?"正在共享画面和语音片段":"正在共享画面"):grant!=""?"按需发送给当前模型":manual?"点击、右击、拖动或滚动":"仅在本机显示");
    ScreenLayout();
    int cadence=manual||stillFrames<5?90:stillFrames<12?220:450;
    frameTimer.Interval=TimeSpan.FromMilliseconds(Math.Max(cadence,Math.Min(500,2*(lastShown-f.at))));
   }));
  });
 }
 void HintScreen(string label){screenHint=label;hintUntil=Millis()+2400;UI<TextBlock>("ScreenStatus").Text=label;}
 void ManualInput(LiveFrame f,string gesture,int x,int y,int x2,int y2,int ticks){
  if(Stage!=ScreenStage.Manual||latest==null)return;
  ReadyForPointer(()=>{
   if(Stage!=ScreenStage.Manual)return;
   string error=Inject(f,latest,gesture,x,y,x2,y2,ticks);
   DropFrame();HintScreen(error==""?"已投递操作，正在更新画面":"未确认操作 · 请检查前台、遮挡及画面变化");
   TickScreen();
  });
 }
 // Activation can finish asynchronously on a different GUI thread. Only
 // transfer focus from our own panel, never from an unrelated application.
 void ReadyForPointer(Action action){
  if(w.IsActive&&Owns(sharedWindow,sharedPid)&&SetForegroundWindow(sharedWindow)&&GetForegroundWindow()!=sharedWindow){
   long until=Millis()+300,epoch=screenEpoch;
   var timer=new DispatcherTimer{Interval=TimeSpan.FromMilliseconds(20)};
   timer.Tick+=(o,e)=>{
    if(epoch==screenEpoch&&GetForegroundWindow()!=sharedWindow&&Millis()<until)return;
    timer.Stop();
    if(epoch==screenEpoch)action();
   };
   timer.Start();
  }else action();
 }
 static int Number(object obj,string key){int n;return Int32.TryParse(S(obj,key),out n)?n:-1;}
 async void PublishVideo(LiveFrame frame){
  string permission=grant,run=runId;long epoch=screenEpoch;
  streamBusy=true;nextMedia=Millis()+(stillFrames>5?700:220);
  try{
   string jpeg=await Task.Run(()=>frame.Ticket(0,0,0,0,true).Jpeg());
   if(epoch==screenEpoch&&streamEnabled&&Stage==ScreenStage.Acting&&permission==grant&&run==runId&&Millis()-frame.at<900)
    output.WriteLine(json.Serialize(new{kind="screen-media",sid,grant,runId,frame.at,jpeg}));
  }catch(Exception){streamEnabled=streamAudio=false;}finally{streamBusy=false;}
 }
 void PaintTarget(LiveFrame frame,int x,int y,int x2,int y2,bool drag){
  var layer=UI<Canvas>("PointerTrail");
  layer.Children.Clear();
  var view=UI<Grid>("Viewport");
  double k=Math.Min(view.ActualWidth/frame.width,view.ActualHeight/frame.height);
  double ox=(view.ActualWidth-k*frame.width)/2,oy=(view.ActualHeight-k*frame.height)/2;
  if(drag)layer.Children.Add(new System.Windows.Shapes.Line{X1=ox+k*x,Y1=oy+k*y,X2=ox+k*x2,Y2=oy+k*y2,Stroke=Brushes.Gold,StrokeThickness=2});
  var ring=new System.Windows.Shapes.Ellipse{Width=22,Height=22,Stroke=Brushes.Gold,StrokeThickness=3};
  Canvas.SetLeft(ring,ox+k*x-11);Canvas.SetTop(ring,oy+k*y-11);layer.Children.Add(ring);
  var t=new DispatcherTimer{Interval=TimeSpan.FromMilliseconds(1000)};
  t.Tick+=(o,e)=>{t.Stop();if(layer.Children.Contains(ring))layer.Children.Clear();};t.Start();
 }
 void ScreenRequest(object m,bool wait=true){
  var id=S(m,"id");var args=Get(m,"args");var cmd=S(args,"action");
  bool sent=false;
  Action<object> replyTo=result=>{
   if(sent)return;sent=true;
   try{output.WriteLine(json.Serialize(new{kind="screen-response",id,sid,runId,grant,reply=result}));}catch(IOException){}
  };
  long deadline;
  if(grant==""||grant!=S(m,"grant")||sid!=S(m,"sid")||runId!=S(m,"runId")||Stage!=ScreenStage.Acting||
     !Int64.TryParse(S(m,"deadline"),out deadline)||Millis()>deadline){
   replyTo(new{ok=false,error=new{code="SCREEN_INACTIVE",message="共屏已暂停或切换，请勿重试动作。"}});return;
  }
  if(cmd=="screen_frame"){
   var req=++frameRequest;
   var parent=issued;
   issued=null;
   // A tool can ask for the result immediately after a gesture. Wait for a
   // new frame without blocking the dispatcher, with all grants rechecked.
   if(wait&&latest==null&&S(args,"frameId")==""){
    var epoch=screenEpoch;long limit=Math.Min(deadline,Millis()+1200);
    var retry=new DispatcherTimer{Interval=TimeSpan.FromMilliseconds(40)};
    retry.Tick+=(o,e)=>{
     if(req==frameRequest&&epoch==screenEpoch&&latest==null&&Millis()<limit&&!Suspended(Stage))return;
     retry.Stop();
     if(req!=frameRequest||epoch!=screenEpoch)replyTo(new{ok=false,error=new{code="NO_FRAME",message="画面已失效，请重新观察。"}});
     else ScreenRequest(m,false);
    };
    retry.Start();TickScreen();return;
   }
   int limitMs=Number(args,"waitMs");
   bool zoom=Get(args,"x")!=null;
   int l=Number(args,"x"),t=Number(args,"y"),r=Number(args,"endX"),b=Number(args,"endY");
   if((zoom||limitMs>0)&&(parent==null||parent.id!=S(args,"frameId")||Millis()-parent.at>15000||
      (zoom&&(!parent.Map(ref l,ref t)||!parent.Map(ref r,ref b)||l>=r||t>=b)))){
    replyTo(new{ok=false,error=new{code="STALE_FRAME",message="请重新获取完整窗口画面。"}});return;
   }
   if(limitMs>0){
    long until=Math.Min(deadline-200,Millis()+Math.Min(2000,limitMs));
    var poll=new DispatcherTimer{Interval=TimeSpan.FromMilliseconds(45)};
    TickScreen();
    poll.Tick+=(o,e)=>{
     if(req!=frameRequest||Stage!=ScreenStage.Acting||grant!=S(m,"grant")||sid!=S(m,"sid")||runId!=S(m,"runId")){
      poll.Stop();replyTo(new{ok=false,error=new{code="SCREEN_INACTIVE",message="已暂停"}});return;
     }
     var current=latest;
     if(current!=null&&current.at>parent.at&&(zoom?current.ChangedRegion(parent,l,t,r,b):current.Changed(parent))){
      poll.Stop();DeliverImage(m,req,deadline,parent,zoom,l,t,r,b,replyTo);return;
     }
     if(Millis()>=until){
      poll.Stop();
      if(current==null||current.at<=parent.at||Millis()-current.at>900)replyTo(new{ok=false,error=new{code="NO_FRAME",message="未取得新画面，无法确认变化。"}});
      else replyTo(new{ok=true,output=new{effect="unchanged"}});
     }
    };poll.Start();return;
   }
   DeliverImage(m,req,deadline,parent,zoom,l,t,r,b,replyTo);return;
  }
  var proof=issued;issued=null;
  if(cmd!="pointer"||proof==null||proof.id!=S(args,"frameId")||mouseHook==IntPtr.Zero||escapeHook==IntPtr.Zero){
   FinishPointer("STALE_FRAME",replyTo);return;
  }
  var gesture=S(args,"gesture");
  int x=Number(args,"x"),y=Number(args,"y"),x2=Number(args,"endX"),y2=Number(args,"endY");
  if(!proof.Map(ref x,ref y)||(gesture=="drag"&&!proof.Map(ref x2,ref y2))){FinishPointer("BAD_POINT",replyTo);return;}
  if(gesture=="mark"){
   if(latest==null||Millis()-latest.at>900||Millis()-proof.at>15000||!proof.Matches(latest,x,y)){FinishPointer("STALE_FRAME",replyTo);return;}
   PaintTarget(proof,x,y,0,0,false);replyTo(new{ok=true,output=new{effect="marked"}});return;
  }
  ReadyForPointer(()=>{
   if(Stage!=ScreenStage.Acting||grant!=S(m,"grant")||sid!=S(m,"sid")||runId!=S(m,"runId")||Millis()>deadline||
      mouseHook==IntPtr.Zero||escapeHook==IntPtr.Zero){FinishPointer("SCREEN_INACTIVE",replyTo);return;}
   var before=latest;
   string failure=Inject(proof,before,gesture,x,y,x2,y2,Number(args,"ticks"));
   if(failure!=""){FinishPointer(failure,replyTo);return;}
   VerifyPointer(before,gesture,x,y,replyTo);
   PaintTarget(proof,x,y,x2,y2,gesture=="drag");
  });
 }
 async void DeliverImage(object m,long req,long deadline,LiveFrame parent,bool zoom,int l,int t,int r,int b,Action<object> reply){
  var f=latest;long revision=visualRevision;
  if(f!=null&&Millis()-f.at<900&&(!zoom||(parent!=null&&SameRect(f.rect,parent.rect)))){
   try{
    bool compact=!zoom&&(reduceTraffic||S(Get(m,"args"),"detail")=="low")&&S(Get(m,"args"),"detail")!="high";
    string jpeg=null;LiveFrame proof=null;
    var clock=Stopwatch.StartNew();
    await Task.Run(()=>{
     proof=f.Ticket(l,t,zoom?r-l+1:0,zoom?b-t+1:0,compact);
     if(proof!=null)jpeg=zoom||compact?proof.Jpeg():f.Jpeg();
    });
    long encodeMs=clock.ElapsedMilliseconds;
    using(new PhysicalScope())if(jpeg!=null&&jpeg.Length<=4000000&&req==frameRequest&&Millis()<deadline&&Millis()-f.at<900&&
      Stage==ScreenStage.Acting&&grant==S(m,"grant")&&sid==S(m,"sid")&&runId==S(m,"runId")&&f.Current()){
     if(!zoom)reduceTraffic=jpeg.Length>440000||(!compact&&encodeMs>80)||(compact&&jpeg.Length>185000);
     issued=proof;
     reply(new{ok=true,frameId=proof.id,width=proof.image.PixelWidth,height=proof.image.PixelHeight,at=f.at,visualRevision=revision,jpeg,
      backend=f.backend,captureMs=f.captureMs,encodeMs,quality=proof.quality});
     HintScreen(f.backend+" · "+proof.image.PixelWidth+" × "+proof.image.PixelHeight+" · 已发送"+(zoom?"局部高清图":"窗口截图"));return;
    }
   }catch(Exception){}
  }
  reply(new{ok=false,error=new{code="NO_FRAME",message="最新帧不可用，请确认窗口可见。"}});
 }
 void FinishPointer(string error,Action<object> replyTo){
  if(error!=""){
   replyTo(new{ok=false,error=new{code=error,message="画面、前台或落点不可确认，请先重新观察，禁止重复派发。"}});
   HintScreen("已拦截未确认操作 · 请检查遮挡或重新取帧");return;
  }
 }
 void VerifyPointer(LiveFrame before,string gesture,int x,int y,Action<object> replyTo){
  DropFrame();HintScreen("模型指针已投递 · 正在本机核对");TickScreen();
  long epoch=screenEpoch,start=Millis();
  string run=runId,permission=grant;
  var timer=new DispatcherTimer{Interval=TimeSpan.FromMilliseconds(40)};
  timer.Tick+=(o,e)=>{
   var f=latest;
   bool valid=epoch==screenEpoch&&Stage==ScreenStage.Acting&&run==runId&&permission==grant;
   long elapsed=Millis()-start;
   string effect="unknown";
   if(valid&&f!=null&&f.at>=start&&SameRect(f.rect,before.rect)){
    if(gesture=="move"){
     NativePoint pos;
     if(GetPhysicalCursorPos(out pos)&&Math.Abs(pos.x-before.X(x))<=2&&Math.Abs(pos.y-before.Y(y))<=2)effect="cursor_reached";
    }else if(!before.Matches(f,x,y))effect="target_changed";
    else if(elapsed>=480)effect=f.Changed(before)?"screen_changed":"unchanged";
   }
   if(valid&&elapsed<750&&effect=="unknown")return;
   timer.Stop();
   if(valid)HintScreen(effect=="cursor_reached"?"指针已到达":effect=="target_changed"?"落点画面已变化":effect=="screen_changed"?"窗口画面已变化":"未确认效果 · 请核对");
   replyTo(new{ok=true,output=new{delivery="delivered_unverified",effect,verifyMs=elapsed}});
  };
  timer.Start();
 }
}
