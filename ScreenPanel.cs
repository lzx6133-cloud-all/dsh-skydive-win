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
   var chosen=sharedWindow;
   if(MessageBox.Show(w,"只共享「"+sharedName+"」这一个窗口。模型可按需读取其完整截图并操作真实鼠标，图片可能保存在宿主会话中。请先移开敏感内容。接管或结束共屏会停止后续操作。","允许当前模型查看并操作？",MessageBoxButton.OKCancel,MessageBoxImage.Information,MessageBoxResult.Cancel)!=MessageBoxResult.OK)return;
   if(chosen!=sharedWindow||!Owns(chosen,sharedPid)||Pending()||Suspended(Stage)||latest==null)return;
   manual=false;DropFrame();SetGrant(Guid.NewGuid().ToString("N"));Layout();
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
  EndScreen();ExpandTask();sharedWindow=h;sharedPid=pid;sharedName=label;frameCount=0;
  UI<TextBlock>("ScreenHeading").Text=label+"  ·  本机预览";
  Layout();TickScreen();
 }
 void SetGrant(string next){
  if(grant==next)return;
  grant=next;
  try{if(output!=null)output.WriteLine(json.Serialize(new{kind="screen-mode",sid,grant}));}catch(IOException){grant="";}
 }
 void StopScreen(){
  if(Pending()||paused||token!="")TakeOver();
  EndScreen();Layout();
 }
 void EndScreen(){
  if(!Sharing)return;
  SetGrant("");frameTimer.Stop();sharedWindow=IntPtr.Zero;sharedPid=0;manual=screenPaused=false;
  DropFrame();ScreenLayout();
 }
 void DropFrame(){
  screenEpoch++;issued=latest=pressed=null;hintUntil=0;
  if(!screenReady)return;
  UI<Image>("FrameView").Source=null;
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
  Task.Run(()=>{
   LiveFrame f=null;
   try{f=CaptureWindow(window,owner);}catch(Exception){}
   w.Dispatcher.BeginInvoke(DispatcherPriority.Background,new Action(()=>{
    capturingFrame=false;
    if(epoch!=screenEpoch||window!=sharedWindow||Suspended(Stage))return;
    if(f==null||Millis()-f.at>1200){
     DropFrame();ScreenLayout();frameTimer.Interval=TimeSpan.FromMilliseconds(600);
     UI<TextBlock>("ScreenStatus").Text="窗口最小化、受保护或不支持捕获";return;
    }
    if(latest!=null&&!SameRect(f.rect,latest.rect)){issued=null;pressed=null;}
    latest=f;frameCount++;lastShown=Millis();
    UI<Image>("FrameView").Source=f.pixels;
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
    UI<TextBlock>("ScreenStatus").Text=Millis()<hintUntil?screenHint:f.width+" × "+f.height+"   ·   第 "+frameCount+" 帧   ·   "+(grant!=""?"按需发送给当前模型":manual?"点击、右击、拖动或滚动":"仅在本机显示");
    ScreenLayout();
    frameTimer.Interval=TimeSpan.FromMilliseconds(Math.Max(125,Math.Min(500,2*(lastShown-f.at))));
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
 void ScreenRequest(object m,bool wait=true){
  var id=S(m,"id");var args=Get(m,"args");var cmd=S(args,"action");
  Action<object> replyTo=result=>{
   try{output.WriteLine(json.Serialize(new{kind="screen-response",id,sid,runId,grant,reply=result}));}catch(IOException){}
  };
  long deadline;
  if(grant==""||grant!=S(m,"grant")||sid!=S(m,"sid")||runId!=S(m,"runId")||Stage!=ScreenStage.Acting||
     !Int64.TryParse(S(m,"deadline"),out deadline)||Millis()>deadline){
   replyTo(new{ok=false,error=new{code="SCREEN_INACTIVE",message="共屏已暂停或切换，请勿重试动作。"}});return;
  }
  if(cmd=="screen_frame"){
   issued=null;
   // A tool can ask for the result immediately after a gesture. Wait for a
   // new frame without blocking the dispatcher, with all grants rechecked.
   if(wait&&latest==null){
    var epoch=screenEpoch;long limit=Math.Min(deadline,Millis()+1200);
    var retry=new DispatcherTimer{Interval=TimeSpan.FromMilliseconds(40)};
    retry.Tick+=(o,e)=>{
     if(epoch==screenEpoch&&latest==null&&Millis()<limit&&!Suspended(Stage))return;
     retry.Stop();
     if(epoch!=screenEpoch)replyTo(new{ok=false,error=new{code="NO_FRAME",message="画面已失效，请重新观察。"}});
     else ScreenRequest(m,false);
    };
    retry.Start();TickScreen();return;
   }
   var f=latest;
   if(f!=null&&Millis()-f.at<900){
    using(new PhysicalScope())if(f.Current()){
     try{
      var jpeg=f.Jpeg();
      issued=f;replyTo(new{ok=true,frameId=f.id,width=f.width,height=f.height,at=f.at,jpeg});
      HintScreen("已向当前模型发送窗口截图");return;
     }catch(Exception){}
    }
   }
   replyTo(new{ok=false,error=new{code="NO_FRAME",message="最新帧不可用，请确认窗口可见。"}});return;
  }
  var proof=issued;issued=null;
  if(cmd!="pointer"||proof==null||proof.id!=S(args,"frameId")||mouseHook==IntPtr.Zero||escapeHook==IntPtr.Zero){
   FinishPointer("STALE_FRAME",replyTo);return;
  }
  ReadyForPointer(()=>{
   if(Stage!=ScreenStage.Acting||grant!=S(m,"grant")||sid!=S(m,"sid")||runId!=S(m,"runId")||Millis()>deadline||
      mouseHook==IntPtr.Zero||escapeHook==IntPtr.Zero){FinishPointer("SCREEN_INACTIVE",replyTo);return;}
   FinishPointer(Inject(proof,latest,S(args,"gesture"),Number(args,"x"),Number(args,"y"),Number(args,"endX"),Number(args,"endY"),Number(args,"ticks")),replyTo);
  });
 }
 void FinishPointer(string error,Action<object> replyTo){
  if(error!=""){
   replyTo(new{ok=false,error=new{code=error,message="画面、前台或落点不可确认，请先重新观察，禁止重复派发。"}});
   HintScreen("已拦截未确认操作 · 请检查遮挡或重新取帧");return;
  }
  DropFrame();HintScreen("模型指针已投递 · 正在更新画面");TickScreen();
  replyTo(new{ok=true,output=new{delivery="delivered_unverified"}});
 }
}
