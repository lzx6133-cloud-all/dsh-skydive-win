using System;
using System.IO;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Markup;

// Exercise the real panel with an invisible window and an in-memory host.
partial class PanelApp {
 void CheckScreen(MemoryStream stream){
  var surface=new Border{Background=System.Windows.Media.Brushes.OrangeRed};
  var sample=new Window{Content=surface,Title="Skydive capture fixture",Width=330,Height=210,Topmost=true,ShowInTaskbar=true,Left=25,Top=60};
  int clicks=0,rightClicks=0;bool toggle=false;
  surface.MouseLeftButtonUp+=(o,e)=>{clicks++;if(toggle)surface.Background=System.Windows.Media.Brushes.ForestGreen;};surface.MouseRightButtonUp+=(o,e)=>rightClicks++;
  w.Left=SystemParameters.WorkArea.Right-480;w.Top=32;w.ShowActivated=false;welcome.Visibility=Visibility.Collapsed;w.Show();
  try{
   sample.Show();sample.Activate();
   var h=new System.Windows.Interop.WindowInteropHelper(sample).Handle;
   uint pid;GetWindowThreadProcessId(h,out pid);
   BeginScreen(h,pid,"Screen test");
   PumpUntil(()=>latest!=null&&frameCount>=2);
   var first=latest;
   if(first.Changed(first))throw new Exception("static frame");
   int x=first.width/2,y=first.height/2,k=(y*first.width+x)*4;
   if(first.raw[k+2]<230||first.raw[k]>40||Stage!=ScreenStage.Preview||stream.Length!=0)throw new Exception("private capture / color mismatch");
   if(!first.Jpeg().StartsWith("/9j/"))throw new Exception("invalid JPEG");
   var area=UI<Grid>("Viewport");
   var preview=Environment.GetEnvironmentVariable("SKYDIVE_TEST_PREVIEW");
   if(!String.IsNullOrEmpty(preview)){
    w.UpdateLayout();
    var bitmap=new System.Windows.Media.Imaging.RenderTargetBitmap((int)w.ActualWidth,(int)w.ActualHeight,96,96,System.Windows.Media.PixelFormats.Pbgra32);
    bitmap.Render(w);
    var enc=new System.Windows.Media.Imaging.PngBitmapEncoder();
    enc.Frames.Add(System.Windows.Media.Imaging.BitmapFrame.Create(bitmap));
    using(var dest=File.Create(preview))enc.Save(dest);
   }
   int u,v;
   if(!Project(new Point(area.ActualWidth/2,area.ActualHeight/2),out u,out v)||Math.Abs(x-u)>1||Math.Abs(y-v)>1||Project(new Point(-1,0),out u,out v))throw new Exception("projection");
   surface.Background=System.Windows.Media.Brushes.RoyalBlue;
   PumpUntil(()=>latest!=null&&latest.raw[k]>200);
   if(!first.Changed(latest)||first.Matches(latest,x,y)||Inject(first,latest,"click",x,y,x,y,0)!="STALE_FRAME")throw new Exception("changed pixels");
   var before=latest;sample.Left+=18;sample.UpdateLayout();
   if(Inject(before,before,"click",x,y,x,y,0)!="WINDOW_CHANGED")throw new Exception("window moved");
   PumpUntil(()=>latest!=null&&!SameRect(latest.rect,before.rect));
   sample.Activate();SetForegroundWindow(h);
   PumpUntil(()=>GetForegroundWindow()==h&&latest!=null);
   SetGrant(Guid.NewGuid().ToString("N"));busy=true;phase="running";runId="test-live";Layout();
   Action<string,string> request=(cmd,id)=>Receive(new System.Collections.Generic.Dictionary<string,object>{
    {"kind","screen-request"},{"id","one"},{"sid",sid},{"runId",runId},{"grant",grant},{"deadline",Millis()+3000},
    {"args",cmd=="screen_frame"?new System.Collections.Generic.Dictionary<string,object>{{"action",cmd}}:new System.Collections.Generic.Dictionary<string,object>{{"action",cmd},{"gesture","click"},{"frameId",id},{"x",x},{"y",y}}}});
   request("screen_frame","");
   PumpUntil(()=>issued!=null);
   var zoom=issued.Ticket(20,30,40,50,false);
   int zx=39,zy=49;
   if(zoom==null||!zoom.Map(ref zx,ref zy)||zx!=59||zy!=79||zoom.id==issued.id||zoom.Ticket(-1,10,10,10,false)!=null)throw new Exception("crop coordinates");
   zx=40;zy=10;if(zoom.Map(ref zx,ref zy))throw new Exception("crop outside");
   if(issued==null||Stage!=ScreenStage.Acting)throw new Exception("no screen reply");
   Action<object> vision=args=>Receive(new System.Collections.Generic.Dictionary<string,object>{
    {"kind","screen-request"},{"id","test-zoom"},{"sid",sid},{"runId",runId},{"grant",grant},{"deadline",Millis()+3000},{"args",args}});
   vision(new System.Collections.Generic.Dictionary<string,object>{{"action","screen_frame"},{"frameId",issued.id},{"x",20},{"y",20},{"endX",79},{"endY",69}});
   PumpUntil(()=>issued!=null);
   if(issued.image.PixelWidth!=60||issued.image.PixelHeight!=50)throw new Exception("crop dimensions");
   vision(new System.Collections.Generic.Dictionary<string,object>{{"action","pointer"},{"gesture","mark"},{"frameId",issued.id},{"x",10},{"y",10}});
   if(issued!=null||UI<Canvas>("PointerTrail").Children.Count==0||clicks!=0)throw new Exception("mark affected pointer");
   // A focused title bar can keep animating after the window activates.
   long activatedAt=Millis();
   PumpUntil(()=>latest!=null&&latest.at>=activatedAt+400&&stillFrames>=3);
   request("screen_frame","");PumpUntil(()=>issued!=null);
   long saved=stream.Length;
   vision(new System.Collections.Generic.Dictionary<string,object>{{"action","screen_frame"},{"frameId",issued.id},{"waitMs",180}});
   PumpUntil(()=>stream.Length>saved);
   if(!System.Text.Encoding.UTF8.GetString(stream.ToArray()).Contains("unchanged")||issued!=null){
    string desc=System.Text.Encoding.UTF8.GetString(stream.ToArray(),(int)saved,(int)(stream.Length-saved));
    throw new Exception("unchanged wait "+desc.Substring(0,Math.Min(desc.Length,295))+" "+Stage);
   }
   request("screen_frame","");PumpUntil(()=>issued!=null);
   vision(new System.Collections.Generic.Dictionary<string,object>{{"action","screen_frame"},{"frameId",issued.id},{"waitMs",1600}});
   surface.Background=System.Windows.Media.Brushes.SkyBlue;
   PumpUntil(()=>issued!=null);
   Console.WriteLine("Region, mark, stable wait, changed wait OK");
   var proof=issued.id;
   PhysicalInput("click");PumpUntil(()=>pauseSent!="");
   if(issued!=null||latest!=null||Stage!=ScreenStage.Paused)throw new Exception("pause failed");
   request("pointer",proof);
   if(clicks!=0||!System.Text.Encoding.UTF8.GetString(stream.ToArray()).Contains("SCREEN_INACTIVE"))throw new Exception("pause leaked");
   pauseSent="";runId="resumed";Layout();
   PumpUntil(()=>latest!=null);
   request("pointer",proof);
   if(clicks!=0||!System.Text.Encoding.UTF8.GetString(stream.ToArray()).Contains("STALE_FRAME"))throw new Exception("old proof");
   sample.Activate();SetForegroundWindow(h);
   PumpUntil(()=>GetForegroundWindow()==h&&latest!=null);
   int prior=clicks;toggle=true;
   request("screen_frame","");PumpUntil(()=>issued!=null);proof=issued.id;
   using(new PhysicalScope())if(GetForegroundWindow()!=h||!Hits(h,latest.X(x),latest.Y(y)))throw new Exception("fixture foreground="+(GetForegroundWindow()==h)+" on top="+Hits(h,latest.X(x),latest.Y(y)));
   request("pointer",proof);
   if(issued!=null||latest!=null)throw new Exception("delivery failed: "+UI<TextBlock>("ScreenStatus").Text);
   PumpUntil(()=>System.Text.Encoding.UTF8.GetString(stream.ToArray()).Contains("verifyMs"));
   var response=System.Text.Encoding.UTF8.GetString(stream.ToArray()).Trim().Split('\n');
   Console.WriteLine("Post-click verification: "+response[response.Length-1].Substring(Math.Max(0,response[response.Length-1].Length-120))+" clicks="+clicks+" before="+prior);
   if(!response[response.Length-1].Contains("target_changed"))throw new Exception("no target change detected");
   request("screen_frame","");
   try{PumpUntil(()=>clicks==prior+1&&latest!=null&&issued!=null);}
   catch{Console.Error.WriteLine("delivery clicks="+clicks+" before="+prior+" fresh="+(latest!=null)+" issued="+(issued!=null)+" hint="+screenHint);throw;}
   if(issued.id==proof)throw new Exception("post-action replay");
   request("pointer",proof);
   string stableReply=null;
   VerifyPointer(latest,"click",x,y,reply=>stableReply=json.Serialize(reply));
   PumpUntil(()=>stableReply!=null);
   if(!stableReply.Contains("unchanged"))throw new Exception("false change on stable frame "+stableReply);
   Console.WriteLine("Stable frame: "+stableReply);
   TakeOver();
   if(clicks!=prior+1||Sharing||grant!=""||frameTimer.IsEnabled||UI<Image>("FrameView").Source!=null)throw new Exception("replay or takeover");
   busy=paused=false;phase="idle";key="";runId="";
   BeginScreen(h,pid,"Screen test");
   UI<Button>("ScreenManual").RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
   PumpUntil(()=>latest!=null&&Stage==ScreenStage.Manual);
   sample.Activate();SetForegroundWindow(h);
   PumpUntil(()=>GetForegroundWindow()==h&&latest!=null);
   var cover=new Window{Content=new Border{Background=System.Windows.Media.Brushes.White},Width=120,Height=110,Left=sample.Left+100,Top=sample.Top+50,ShowActivated=false,ShowInTaskbar=false,Topmost=true};
   try{
    cover.Show();cover.UpdateLayout();
    using(new PhysicalScope())if(Hits(h,latest.X(x),latest.Y(y)))throw new Exception("fixture cover missing");
    if(Inject(latest,latest,"move",x,y,x,y,0)!="OCCLUDED")throw new Exception("occluded move");
   }finally{cover.Close();}
   ManualInput(latest,"right_click",x,y,x,y,0);
   PumpUntil(()=>rightClicks==1&&latest!=null);
   w.Hide();
   if(Sharing||latest!=null||frameTimer.IsEnabled)throw new Exception("hidden capture");
   Console.WriteLine("LIVE screen OK: private preview, RGB changes, JPEG, projection, moved window, pause/resume, one real click, immediate refresh, replay denied, takeover, occlusion, right click, hide");
  }finally{EndScreen();sample.Close();w.Hide();}
 }
 void PumpUntil(Func<bool> done,[System.Runtime.CompilerServices.CallerLineNumber]int line=0){
  var clock=System.Diagnostics.Stopwatch.StartNew();
  while(!done()&&clock.ElapsedMilliseconds<(Sharing?27000:9000)){
   var frame=new System.Windows.Threading.DispatcherFrame();
   w.Dispatcher.BeginInvoke(System.Windows.Threading.DispatcherPriority.Background,new Action(()=>frame.Continue=false));
   System.Windows.Threading.Dispatcher.PushFrame(frame);
   System.Threading.Thread.Sleep(1);
  }
  if(!done())throw new Exception("timeout at test/stop-panel.cs line "+line+" "+Stage+" "+status.Text);
 }
 void CheckMarker(){
  var btn=new Button{Content="SkyDive test",Margin=new Thickness(24)};
  var sample=new Window{Content=btn,Title="SkyDive test",Width=240,Height=160,ShowInTaskbar=false,ShowActivated=false,Topmost=true,WindowStartupLocation=WindowStartupLocation.CenterScreen};
  bool clicked=false;btn.Click+=(s,e)=>clicked=true;
  try{
   bool rendered=false;sample.ContentRendered+=(s,e)=>rendered=true;sample.Show();PumpUntil(()=>rendered);
   guideWindow=new System.Windows.Interop.WindowInteropHelper(sample).Handle;
   using(var p=System.Diagnostics.Process.GetCurrentProcess())appPath=p.MainModule.FileName;
   Guide("test");
   PumpUntil(()=>targets!=null||key=="");
   if(targets==null)throw new Exception(status.Text);
   int index=targets.FindIndex(t=>t.label=="SkyDive test");
   if(index<0)throw new Exception("button not found");
   Guided(new System.Collections.Generic.Dictionary<string,object>{{"key",key},{"index",index},{"hint","test"}});
   PumpUntil(()=>key=="");
   if(ring==null||clicked)throw new Exception("marker failed "+status.Text);
   Console.WriteLine("UIA marker OK, zero clicks");
  }finally{CloseRing();sample.Close();}
 }
 void CheckSegments(MemoryStream stream){
  BeginSpeech();ClearFlow();key=liveLast=boundary="";busy=paused=false;
  phase="idle";input.Clear();earlyMode.IsChecked=true;wakeOnly.IsChecked=false;
  Action<long,int,string,string> update=(id,v,k,t)=>LocalMessage(new System.Collections.Generic.Dictionary<string,object>{
   {"kind",k},{"segment",id},{"revision",v},{"text",t},{"score",.82}});
  var start=stream.Length;
  update(1,1,"partial","打开微信");
  update(1,1,"partial","打开微信");
  if(stream.Length!=start||partialText.Text!="打开微信")throw new Exception("duplicate partial counted twice");
  update(1,2,"partial","打开微信，找到张三");
  if(submitted!="打开微信"||key=="")throw new Exception("first clause");
  key="";phase="done";busy=false;
  update(1,3,"partial","打开微信，找到张三，看看他");
  update(1,4,"partial","打开微信，找到李四，看看他");
  if(key!="")throw new Exception("stale candidate executed");
  update(1,5,"partial","打开微信，找到李四，看看他昨天");
  if(submitted!="找到李四"||key=="")throw new Exception("second clause "+submitted);
  key="";busy=true;phase="running";
  update(1,6,"final","打开微信，找到李四，看看他昨天发了什么");
  if(voiceQueue.Count!=1||voiceQueue.Peek()!="看看他昨天发了什么")throw new Exception("tail lost or repeated");
  update(1,7,"final","打开画图");
  if(voiceQueue.Count!=1||key!="")throw new Exception("duplicate final");
  ClearFlow();busy=false;liveLast=key="";
  update(2,1,"local","打开微信");
  if(key==""||submitted!="打开微信")throw new Exception("local quick command");
  busy=true;
  update(2,2,"final","打开微信，找到张三，看看昨天的消息");
  update(3,1,"final","不对，是李四");
  if(voiceQueue.Count!=1||voiceQueue.Peek()!="找到李四，看看昨天的消息"||submitted!="打开微信")throw new Exception("pending correction");
  busy=false;key="";phase="done";NextVoice();
  if(submitted!="找到李四，看看昨天的消息")throw new Exception("corrected tail not sent");
  key="";liveLast="";start=stream.Length;
  int testVersion=0;
  foreach(string t in new[]{"发送给张三","付款一元","删除文件","打开微信，然后发送消息","打开微信，不对，是记事本"}){
   update(4,++testVersion,"partial",t);update(4,++testVersion,"partial",t);
  }
  if(stream.Length!=start)throw new Exception("unsafe early dispatch");
  update(4,++testVersion,"empty_segment","");
  update(5,1,"local","打开设置");
  if(submitted!="打开设置"||key=="")throw new Exception("local route");
  key="";busy=true;start=stream.Length;
  update(6,1,"local","停");
  if(stream.Length==start||action!="interrupt"||boundary==""||!liveWanted)throw new Exception("local stop behind slow cloud");
  key="";busy=false;
  LocalMessage(new System.Collections.Generic.Dictionary<string,object>{{"kind","flushed"},{"ticket",boundary}});
  start=stream.Length;
  update(5,3,"final","打开浏览器");
  update(6,3,"final","打开记事本");
  if(stream.Length!=start)throw new Exception("late command escaped stop");
  earlyMode.IsChecked=false;
  update(7,1,"local","打开微信");
  if(key!="")throw new Exception("disabled early mode");
  update(7,2,"final","打开浏览器");
  if(submitted!="打开浏览器"||key=="")throw new Exception("cloud correction");
  key="";liveLast="";earlyMode.IsChecked=true;
  update(8,1,"local","打开微信");
  key="";start=stream.Length;
  update(8,2,"final","打开微信支付");
  if(stream.Length!=start||input.Text!="打开微信支付")throw new Exception("changed prefix must go to draft");
  input.Clear();ClearFlow();BeginSpeech();busy=true;liveLast="";
  Console.WriteLine("Dual channel early clauses, correction, stale revisions, risky actions and emergency stop OK");
 }
 void CheckCards(MemoryStream stream){
  var helper=new System.Diagnostics.ProcessStartInfo("powershell.exe","-NoProfile -Command Start-Sleep -Seconds 30"){RedirectStandardInput=true,UseShellExecute=false,CreateNoWindow=true};
  recognizer=System.Diagnostics.Process.Start(helper);
  liveWanted=live=localActive=returned=capturing=listening=true;
  w.ShowActivated=false;w.Show();busy=true;
  try{
   CheckSegments(stream);
   cloudAsr=true;
   SendAudio("utterance1","QUJD");
   Action<string,string> reply=(id,session)=>Receive(new System.Collections.Generic.Dictionary<string,object>{{"kind","transcribed"},{"key",id},{"sid",session},{"text","选第二个"}});
   reply("old",sid);reply("utterance1","old");
   if(audioKey!="utterance1")throw new Exception("stale cloud reply");
   reply("utterance1",sid);
   if(audioKey!=""||!liveWanted)throw new Exception("cloud reply not dispatched");
   SendAudio("utterance2","QUJD");
   LocalMessage(new System.Collections.Generic.Dictionary<string,object>{{"kind","fallback"}});
   if(audioKey!=""||cloudAsr||!live||!liveWanted)throw new Exception("cloud fallback stopped live");
   reply("utterance2",sid);
   var data=new System.Collections.Generic.Dictionary<string,object>{{"token","card"},{"title","测试"},{"options",new object[]{"回到桌面","浏览器回到主页","DeepSeek Harness 主页","关闭刚打开的终端"}}};
   Action flush=()=>LocalMessage(new System.Collections.Generic.Dictionary<string,object>{{"kind","flushed"},{"ticket",boundary}});
   Action<string> say=text=>LocalMessage(new System.Collections.Generic.Dictionary<string,object>{{"kind","final"},{"text",text},{"score",0.82}});
   var prior=stream.Length;
   Ask(data);say("选第二个");
   if(boundary==""||stream.Length!=prior)throw new Exception("stale audio");
   flush();say("选第九个");
   if(stream.Length!=prior)throw new Exception("out of bounds");
   wakeOnly.IsChecked=true;
   say("选第二个。");if(token=="")throw new Exception("unaddressed answer");
   say("大肥于选第二个。");wakeOnly.IsChecked=false;
   if(token!=""||!live||!liveWanted||!System.Text.Encoding.UTF8.GetString(stream.ToArray()).Contains("浏览器回到主页"))throw new Exception("choice failed");
   var sent=stream.Length;say("选第二个");
   if(stream.Length!=sent)throw new Exception("late answer escaped");
   flush();Dismiss();Work(false);
   if(!live||!liveWanted||!localActive||boundary!="")throw new Exception("task completion stopped mic");
   Work(true);Ask(data);flush();say("回到桌面");
   if(token!="")throw new Exception("label");
   data["multi"]=true;Ask(data);flush();say("选第一和第三");
   if(token==""||options[0].IsChecked!=true||options[2].IsChecked!=true)throw new Exception("multi");
   say("回复");if(token!="")throw new Exception("submit");
   Ask(data);flush();say("我要回到之前的界面");
   if(UI<TextBox>("Free").Text==""||token=="")throw new Exception("draft");
   say("清空");say("回答回到聊天页面");
   if(token!="")throw new Exception("custom");
   Ask(data);flush();say("取消");
   if(token!=""||!live)throw new Exception("cancel");
   data["secure"]=true;Ask(data);flush();prior=stream.Length;
   say("回复");say("确认授权");say("选第二个");
   if(stream.Length!=prior||token==""||!live)throw new Exception("permission leak");
   Dismiss();flush();TakeOver();
   if(!live||!liveWanted)throw new Exception("takeover stopped live");
   LocalError("disconnect");
   if(!reconnect.IsEnabled||!liveWanted||live)throw new Exception("no reconnect");
   StopLive();if(reconnect.IsEnabled||liveWanted)throw new Exception("stop ignored");
   data["secure"]=false;data["multi"]=false;Ask(data);
   recognizer=System.Diagnostics.Process.Start(helper);
   UI<Button>("ReplyMic").RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
   if(!oneQuestion||liveWanted||!live)throw new Exception("one-shot mic did not start");
   say("选第2个");
   if(live||WantsStream||recognizer!=null||token!="")throw new Exception("one-shot mic not released");
   Console.WriteLine("Voice replies, approval isolation, persistence and reconnect OK");
  }finally{StopLive();CloseWorker();busy=false;w.Hide();Layout();}
 }
 void CheckTaskPanel(MemoryStream stream){
  live=liveWanted=false;key="";busy=false;input.Clear();
  wakeOnly.IsChecked=true;earlyMode.IsChecked=false;SaveFlowOptions();
  wakeOnly.IsChecked=false;earlyMode.IsChecked=true;LoadFlowOptions();
  if(!RequireWake||earlyMode.IsChecked)throw new Exception("options lost");
  wakeOnly.IsChecked=false;earlyMode.IsChecked=true;SaveFlowOptions();LoadFlowOptions();
  if(RequireWake||!earlyMode.IsChecked)throw new Exception("option change lost");
  input.Text="draft";PanelEscape();
  if(input.Text!="")throw new Exception("draft kept");
  input.Text="example";SubmitEditor(true);
  var size=stream.Length;var ticket=key;
  SubmitEditor(false);
  if(ticket==""||key!=ticket||stream.Length!=size||UI<Grid>("Strip").Visibility!=Visibility.Collapsed)throw new Exception("repeat enter");
  Receive(new System.Collections.Generic.Dictionary<string,object>{{"kind","ack"},{"key",ticket},{"error","failed"}});
  if(compactTask||input.Text!="example")throw new Exception("send failure lost draft");
  SubmitEditor(true);
  Receive(new System.Collections.Generic.Dictionary<string,object>{{"kind","ack"},{"key",key}});
  var state=new System.Collections.Generic.Dictionary<string,object>{{"kind","state"},{"sid",sid},{"busy",true},{"phase","running"},{"steps",0},{"runId","test-task"},{"status","running"}};
  Receive(state);
  if(!compactTask||input.Text!=""||UI<Button>("Take").Visibility!=Visibility.Visible)throw new Exception("compact");
  // A conversational reply belongs to the intentional model call completed
  // while the original task is still running; busy must not discard it.
  var readWas=readAloud.IsChecked;readAloud.IsChecked=false;
  ChatReply(new System.Collections.Generic.Dictionary<string,object>{{"kind","chat"},{"sid",sid},{"key","busy-chat"},{"reply","任务执行期间的聊天答复"}});
  readAloud.IsChecked=readWas;
  if(reply.Text!="任务执行期间的聊天答复"||status.Text!="已回复")throw new Exception("busy chat reply was dropped");
  var pause=UI<Button>("PauseTaskButton");
  if(pause.Visibility!=Visibility.Visible||!pause.IsEnabled)throw new Exception("pause missing in compact mode");
  state["history"]=new object[]{new System.Collections.Generic.Dictionary<string,object>{{"number",1},{"outcome","error"},{"label","读取文件"},{"elapsed",123}}};
  Receive(state);
  if(UI<Border>("TaskHistory").Visibility==Visibility.Visible)throw new Exception("history covers compact mode");
  size=stream.Length;
  live=true;LiveFinal("查看操作记录",0.82f);live=false;
  if(stream.Length!=size||!historyOpen||compactTask||historyErrors!=1||UI<StackPanel>("HistoryList").Children.Count!=1)throw new Exception("history command");
  UI<Button>("HistoryToggle").RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
  if(historyOpen)throw new Exception("history not folded");
  pause.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
  if(pause.IsEnabled||stream.Length==size||pauseSent!="test-task")throw new Exception("manual pause missing");
  size=stream.Length;PauseTask("manual");
  if(stream.Length!=size)throw new Exception("duplicate pause");
  token="q";secure=true;Layout();
  if(pause.Visibility==Visibility.Visible||UI<Border>("TaskHistory").Visibility==Visibility.Visible)throw new Exception("approval clutter");
  if(UI<TextBlock>("NoticeLabel").Text!="等待手动授权"||UI<StackPanel>("Ask").Visibility!=Visibility.Visible)throw new Exception("approval hidden");
  token="";secure=false;Layout();
  EnqueueVoice("first");EnqueueVoice("second");
  UI<Button>("SkipQueued").RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
  if(!UI<TextBlock>("QueuedText").Text.Contains("second")||!busy||voiceQueue.Count!=1)throw new Exception("queue removal");
  state["phase"]="paused";state["busy"]=false;Receive(state);
  if(compactTask||UI<Border>("QueuedRow").Visibility==Visibility.Visible||UI<TextBlock>("NoticeLabel").Text!="已暂停")throw new Exception("pause");
  state.Remove("history");
  state["phase"]="idle";Receive(state);
  if(historyCount!=0||historyOpen||UI<StackPanel>("HistoryList").Children.Count!=0)throw new Exception("stale history");
  input.Text="next";SubmitEditor(true);
  Receive(new System.Collections.Generic.Dictionary<string,object>{{"kind","ack"},{"key",key}});
  state["phase"]="running";state["busy"]=true;Receive(state);
  state["phase"]="done";state["busy"]=false;Receive(state);
  if(compactTask||UI<Grid>("Strip").Visibility!=Visibility.Visible)throw new Exception("no editor after done");
  phase="idle";hideDetails=false;
  Console.WriteLine("Compact editor, queue, notice, draft and voice settings OK");
 }
 void CheckFlow(MemoryStream stream){
  live=liveWanted=true;key=liveLast="";busy=false;input.Clear();ClearFlow();
  // No local keyword whitelist: clear chatter and colloquial commands all reach
  // the model router intact. Only the model decides chat vs desktop action.
  foreach(string phrase in new[]{"今天天气很好","帮我弄一下网易云","让电脑静音","把音量调高点","谢谢你的陪伴"}){
   key=liveLast="";submitted="";input.Clear();var before=stream.Length;
   LiveFinal(phrase,.82f);
   if(submitted!=phrase||key==""||stream.Length==before||input.Text!="")throw new Exception("speech dropped before model router: "+phrase);
  }
  key=liveLast="";submitted="";input.Clear();
  LiveFinal("打开微信，今天天气很好",.82f);
  if(submitted!="打开微信，今天天气很好"||key=="")throw new Exception("compound speech was clipped locally");
  key=liveLast="";var start=stream.Length;
  wakeOnly.IsChecked=true;
  LiveFinal("打开浏览器",.82f);
  LiveFinal("小鲸打开微信",.82f);
  LiveFinal("大肥鱼？",.7f);
  if(!Awake||stream.Length!=start)throw new Exception("standalone wake");
  wakeUntil=DateTime.UtcNow.AddSeconds(-1);
  LiveFinal("打开微信",.82f);
  if(stream.Length!=start)throw new Exception("expired wake");
  LiveFinal("大肥鱼",.7f);
  LiveFinal("打开浏览器",.82f);
  if(Awake||submitted!="打开浏览器"||key=="")throw new Exception("split wake");
  key=liveLast="";start=stream.Length;
  LiveFinal("打开设置",.82f);
  PreviewVoice("大肥鱼打开微信");
  if(stream.Length!=start||input.Text!="")throw new Exception("background accepted");
  PreviewVoice("大肥鱼打开微信");
  if(stream.Length==start||submitted!="打开微信")throw new Exception("missing early command");
  LiveFinal("大肥鱼，打开微信，今天天气很好",.82f);
  if(voiceQueue.Count!=1||voiceQueue.Peek()!="今天天气很好")throw new Exception("speech after early prefix was dropped");
  key="pending-correction";liveLast="";ClearFlow();input.Clear();
  wakeOnly.IsChecked=false;
  LiveFinal("不对改成打开浏览器",.82f);
  if(action!="replace"||replaceKey=="")throw new Exception("correction");
  key="";busy=true;
  LiveFinal("排队打开设置",.82f);
  LiveFinal("下一项打开画图",.82f);
  busy=false;phase="done";NextVoice();
  if(submitted!="打开设置"||voiceQueue.Count!=1)throw new Exception("queue order");
  LiveFinal("停",1);
  if(voiceQueue.Count!=0)throw new Exception("stop");
  key=liveLast="";live=liveWanted=false;phase="idle";ClearFlow();
 }
 void CheckControl(MemoryStream stream){
  var state=new System.Collections.Generic.Dictionary<string,object>{{"runId","current"},{"phase","running"},{"busy",true}};
  PhaseFrom(state);Work(true);
  var before=stream.Length;
  PhysicalInput("key");
  PumpUntil(()=>pauseSent=="current");
  if(!System.Text.Encoding.UTF8.GetString(stream.ToArray(),(int)before,(int)(stream.Length-before)).Contains("pause"))throw new Exception("keyboard did not pause");
  state["phase"]="paused";state["busy"]=false;
  PhaseFrom(state);Work(false);
  if(UI<Button>("ContinueTask").Visibility!=Visibility.Visible||autoWaiting)throw new Exception("manual pause controls");
  before=stream.Length;
  LiveFinal("继续",0.9f);
  if(!System.Text.Encoding.UTF8.GetString(stream.ToArray(),(int)before,(int)(stream.Length-before)).Contains("continue"))throw new Exception("voice resume");
  state["runId"]="next";state["phase"]="running";state["busy"]=true;
  PhaseFrom(state);Work(true);
  before=stream.Length;
  PhysicalInput("click");
  state["runId"]="replacement";PhaseFrom(state);
  w.Dispatcher.Invoke(System.Windows.Threading.DispatcherPriority.Background,new Action(()=>{}));
  if(stream.Length!=before)throw new Exception("delayed input paused another task");
  state["phase"]="idle";state["busy"]=false;PhaseFrom(state);Work(false);
  Console.WriteLine("Keyboard pause, voice resume and stale input OK");
 }
 public void CheckStops(){
  w=(Window)XamlReader.Parse(File.ReadAllText(root+"panel.xaml"));
  input=UI<TextBox>("Input");reply=UI<TextBox>("Reply");mic=UI<Button>("Voice");
  send=UI<Button>("Send");status=UI<TextBlock>("Status");body=UI<StackPanel>("Body");
  welcome=UI<Border>("Welcome");fresh=new MenuItem();voiceItem=new MenuItem();
  flowFile=Path.Combine(root,"voice-options.txt");info=new MenuItem();SetupTaskPanel();
  var menu=new ContextMenu();SetupLocal(menu);SetupReplies();SetupFlow(menu);SetupConversation(menu);SetupModes(menu);SetupScreen(menu);
  var intentCheck=new MouseIntent();
  if(intentCheck.Observe(0x201,0,0,1,1)||intentCheck.Observe(0x200,1,1,0,10)||
     intentCheck.Observe(0x200,10,2,0,100)||intentCheck.Observe(0x200,300,2,1,120)||
     intentCheck.Observe(0x200,300,2,0,800)||!intentCheck.Observe(0x200,340,2,0,850)||
     !intentCheck.Observe(0x201,340,2,0,852))throw new Exception("mouse intent");
  mouseMode.IsChecked=true;
  if(pythonPath!=Path.Combine(root,@"voice\runtime\python.exe")||!localOption.IsEnabled)
   throw new Exception("SenseVoice-only bundle not selected");
  var stream=new MemoryStream();
  output=new StreamWriter(stream){AutoFlush=true};
  sid="test";canTake=true;live=true;localActive=true;
  try{
   if(Environment.GetEnvironmentVariable("SKYDIVE_TEST_SCREEN")=="1"){live=localActive=false;CheckScreen(stream);return;}
   token="approval";LiveFinal("open",1);token="";
   LiveFinal("open!",1);
   if(action!="send"||key=="")throw new Exception("ignored speech blocked retry");
   if(mouseHook==IntPtr.Zero)throw new Exception("mouse hook unavailable");
   if(escapeHook==IntPtr.Zero)throw new Exception("Esc hook unavailable");
   token="approval";Layout();
   if(mouseHook!=IntPtr.Zero)throw new Exception("mouse active during approval");
   token="";Layout();
   if(mouseHook==IntPtr.Zero)throw new Exception("mouse missing after approval");
   var ticket=key;
   LiveFinal("next",1);
   if(voiceQueue.Count!=1||voiceQueue.Peek()!="next")throw new Exception("pending speech lost");
   LiveFinal("\u505c",1);
   var lines=System.Text.Encoding.UTF8.GetString(stream.ToArray()).Trim().Split('\n');
   if(lines.Length!=2||!lines[1].Contains("takeover")||key!=ticket||!live)
    throw new Exception("stop during pending send");
   key="";busy=true;
   LiveFinal("open",1);
   if(action!="steer"||key=="")throw new Exception("retry after stop");
   StopLive();
   busy=false;key="";Layout();
   if(escapeHook!=IntPtr.Zero||mouseHook!=IntPtr.Zero)throw new Exception("idle hook still active");
   // Simulate a live worker without opening any audio device.
   live=localActive=returned=true;
   var helper=new System.Diagnostics.ProcessStartInfo("powershell.exe","-NoProfile -Command Start-Sleep -Seconds 20"){UseShellExecute=false,CreateNoWindow=true};
   recognizer=System.Diagnostics.Process.Start(helper);
   using(var worker=System.Diagnostics.Process.GetProcessById(recognizer.Id)){
    try{
     StopDictation();
     if(recognizer!=null||localActive||live||!worker.WaitForExit(2500))throw new Exception("worker still capturing");
    }finally{if(!worker.HasExited)worker.Kill();}
   }
   if(Environment.GetEnvironmentVariable("SKYDIVE_TEST_MARKER")=="1")CheckMarker();
   guideWindow=IntPtr.Zero;
   CheckTaskPanel(stream);
   CheckFlow(stream);
   CheckControl(stream);
   CheckCards(stream);
   if(Environment.GetEnvironmentVariable("SKYDIVE_TEST_MARKER")=="1")CheckMarker();
   guideWindow=new IntPtr(-2);
   var before=stream.Length;
   LiveRequest("send","must not execute");
   input.Text="show help";Request("send");
   if(action!="guide"||stream.Length!=before||mouseHook!=IntPtr.Zero)throw new Exception("guide escaped");
   var cancelled=key;
   TakeOver();
   Guided(new System.Collections.Generic.Dictionary<string,object>{{"key",cancelled},{"index",0},{"hint","expired"}});
   if(ring!=null)throw new Exception("stale guide marker");
   if(key!=""||!Guiding)throw new Exception("cancel failed");

  }finally{WatchEscape(false);w.Close();}
 }
}
class StopTest {
 [STAThread] static int Main(){
  try{new PanelApp().CheckStops();Console.WriteLine("Panel stop checks OK");return 0;}
  catch(Exception ex){Console.Error.WriteLine(ex);return 1;}
 }
}
