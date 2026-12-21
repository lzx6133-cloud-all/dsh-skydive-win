using System;
using System.IO;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Markup;

// Exercise the real panel with an invisible window and an in-memory host.
partial class PanelApp {
 void PumpUntil(Func<bool> done){
  var clock=System.Diagnostics.Stopwatch.StartNew();
  while(!done()&&clock.ElapsedMilliseconds<9000){
   var frame=new System.Windows.Threading.DispatcherFrame();
   w.Dispatcher.BeginInvoke(System.Windows.Threading.DispatcherPriority.Background,new Action(()=>frame.Continue=false));
   System.Windows.Threading.Dispatcher.PushFrame(frame);
   System.Threading.Thread.Sleep(1);
  }
  if(!done())throw new Exception("marker timeout "+status.Text);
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
 void CheckCards(MemoryStream stream){
  var helper=new System.Diagnostics.ProcessStartInfo("powershell.exe","-NoProfile -Command Start-Sleep -Seconds 30"){RedirectStandardInput=true,UseShellExecute=false,CreateNoWindow=true};
  recognizer=System.Diagnostics.Process.Start(helper);
  liveWanted=live=localActive=returned=capturing=listening=true;
  w.ShowActivated=false;w.Show();busy=true;
  try{
   var data=new System.Collections.Generic.Dictionary<string,object>{{"token","card"},{"title","测试"},{"options",new object[]{"回到桌面","浏览器回到主页","DeepSeek Harness 主页","关闭刚打开的终端"}}};
   Action flush=()=>LocalMessage(new System.Collections.Generic.Dictionary<string,object>{{"kind","flushed"},{"ticket",boundary}});
   Action<string> say=text=>LocalMessage(new System.Collections.Generic.Dictionary<string,object>{{"kind","final"},{"text",text},{"score",0.82}});
   var prior=stream.Length;
   Ask(data);say("选第二个");
   if(boundary==""||stream.Length!=prior)throw new Exception("stale audio");
   flush();say("选第九个");
   if(stream.Length!=prior)throw new Exception("out of bounds");
   say("选第二个。");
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
 public void CheckStops(){
  w=(Window)XamlReader.Parse(File.ReadAllText(root+"panel.xaml"));
  input=UI<TextBox>("Input");reply=UI<TextBox>("Reply");mic=UI<Button>("Voice");
  send=UI<Button>("Send");status=UI<TextBlock>("Status");body=UI<StackPanel>("Body");
  welcome=UI<Border>("Welcome");fresh=new MenuItem();voiceItem=new MenuItem();
  var menu=new ContextMenu();SetupLocal(menu);SetupReplies();SetupConversation(menu);SetupModes(menu);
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
   if(input.Text!="next")throw new Exception("pending speech lost");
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
