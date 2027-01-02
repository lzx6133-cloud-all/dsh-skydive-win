using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Diagnostics;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using System.Windows.Markup;
using System.Windows.Input;
using System.Windows.Threading;
using System.Web.Script.Serialization;
using System.Speech.Recognition;
using System.Speech.Synthesis;
using System.Collections.Generic;
using D=System.Collections.Generic.Dictionary<string,object>;
partial class PanelApp {
 [System.Runtime.InteropServices.DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
 [System.Runtime.InteropServices.DllImport("user32.dll")] static extern bool RegisterHotKey(IntPtr hwnd,int id,uint mods,uint key);
 [System.Runtime.InteropServices.DllImport("user32.dll")] static extern bool UnregisterHotKey(IntPtr hwnd,int id);
 void Reveal(){ExpandTask();w.Show();w.WindowState=WindowState.Normal;w.Activate();if(token=="")input.Focus();else UI<Button>("Decline").Focus();}
 // Only monitor Esc while a task or a hands-free mode is active.
 delegate IntPtr KeyboardProc(int code,IntPtr message,IntPtr data);
 [DllImport("user32.dll")] static extern IntPtr SetWindowsHookExW(int type,KeyboardProc proc,IntPtr module,uint thread);
 [DllImport("user32.dll")] static extern bool UnhookWindowsHookEx(IntPtr hook);
 [DllImport("user32.dll")] static extern IntPtr CallNextHookEx(IntPtr hook,int code,IntPtr message,IntPtr data);
 [DllImport("kernel32.dll")] static extern IntPtr GetModuleHandleW(string name);
 IntPtr escapeHook;
 KeyboardProc keyboardProc;
 EscapePair escapePair;
 bool watchEscape;
 void WatchEscape(bool enable){
  if(watchEscape==enable)return;
  watchEscape=enable;
  if(!enable){
   if(escapeHook!=IntPtr.Zero)UnhookWindowsHookEx(escapeHook);
   escapeHook=IntPtr.Zero;
   return;
  }
  escapePair=new EscapePair();
  if(keyboardProc==null)keyboardProc=OnKeyboard;
  escapeHook=SetWindowsHookExW(13,keyboardProc,GetModuleHandleW(null),0);
  if(escapeHook==IntPtr.Zero)UI<Button>("Take").ToolTip="双击 Esc 不可用 · 请点击接管";
 }
 IntPtr OnKeyboard(int code,IntPtr message,IntPtr data){
  if(code==0&&mouseMode!=null&&(mouseMode.IsChecked||Sharing)&&Marshal.ReadInt32(data)!=0x1b&&
     (Marshal.ReadInt32(data,8)&0x90)==0&&(!w.IsActive||autoWaiting))PhysicalInput("key");
  // KBDLLHOOKSTRUCT: vkCode, scanCode, flags, time. Never consume input.
  if(code==0&&watchEscape&&Marshal.ReadInt32(data)==0x1b){
   int flags=Marshal.ReadInt32(data,8);
   var pair=escapePair;
   if(pair.Observe((flags&0x80)==0,(flags&0x10)!=0,unchecked((uint)Marshal.ReadInt32(data,12)))){
    w.Dispatcher.BeginInvoke(DispatcherPriority.Send,new Action(()=>{
     if(!closing&&!w.IsActive&&watchEscape&&pair==escapePair)TakeOver();
    }));
   }
  }
  return CallNextHookEx(IntPtr.Zero,code,message,data);
 }
 void Hotkeys(){
 var hwnd=new System.Windows.Interop.WindowInteropHelper(w).Handle;
 var source=System.Windows.Interop.HwndSource.FromHwnd(hwnd);
 source.AddHook(delegate(IntPtr h,int msg,IntPtr id,IntPtr lp,ref bool done){
 if(msg==786&&id.ToInt32()==48){TakeOver();done=true;}
 if(msg==786&&id.ToInt32()==47){Reveal();done=true;}
 return IntPtr.Zero;});
 if(RegisterHotKey(hwnd,48,0x4003,0x77)){
   UI<Button>("Take").ToolTip="停止自动操作并接管电脑 · Ctrl + Alt + F8";
   w.Closed+=(o,a)=>UnregisterHotKey(hwnd,48);
 }else UI<Button>("Take").ToolTip="热键被占用 · 点击接管";
 if(RegisterHotKey(hwnd,47,0x4003,0x20)){State("就绪  ·  Ctrl + Alt + 空格 唤起");w.Closed+=(o,a)=>UnregisterHotKey(hwnd,47);}
 }
 static readonly string root=AppDomain.CurrentDomain.BaseDirectory;
 Window w; TextBox input,reply; Button send,mic; MenuItem fresh; TextBlock status; StackPanel body;
 JavaScriptSerializer json=new JavaScriptSerializer{MaxJsonLength=32000000};
string sid="",draftSid="",key="",submitted="",previous="",target="",action=""; bool busy; SpeechRecognitionEngine speech,cmd; bool cmdOn,voiceEnabled; DateTime questionSince; DateTime lastCmd; MenuItem info,voiceItem; Border welcome; StreamWriter output; System.Threading.EventWaitHandle revealEvent;
const string starUrl="https://github.com/lzx6133-cloud-all/dsh-skydive-win";
static readonly string welcomeMark=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile),@".dsh\skydive-welcome");
 T UI<T>(string s) where T:class{return (T)w.FindName(s);}
 static object Get(object d,string k){object v;return d is D && ((D)d).TryGetValue(k,out v)?v:null;}
 static string S(object d,string k){return Convert.ToString(Get(d,k));}
 static object[] Arr(object d,string k){return Get(d,k) as object[]??new object[0];}
 void Log(string s){}
 void Show(string s){hideDetails=false;body.Visibility=Visibility.Visible;reply.Text=s;reply.Visibility=s.Length==0?Visibility.Collapsed:Visibility.Visible;reply.ScrollToEnd();Layout();}
 bool listening,hideDetails,secure;
 string token="";
 readonly List<System.Windows.Controls.Primitives.ToggleButton> options=new List<System.Windows.Controls.Primitives.ToggleButton>();
 void Ask(object m){
  CancelRead();CancelAuto();
  if(oneQuestion)StopLive();
  if(!live)StopDictation();
  if(welcome!=null&&welcome.Visibility==Visibility.Visible)CloseWelcome();
  ShowIcon(S(m,"appName"),S(m,"icon"));
  questionSince=DateTime.UtcNow;token=S(m,"token");secure=true.Equals(Get(m,"secure"));
   UI<TextBlock>("Question").Text=S(m,"title");
   UI<TextBlock>("Detail").Text=S(m,"detail");
   var stack=UI<StackPanel>("Options");stack.Children.Clear();options.Clear();
   var text=UI<TextBox>("Free");text.Clear();
   UI<Border>("FreeBox").Visibility=secure?Visibility.Collapsed:Visibility.Visible;
   foreach(object value in Arr(m,"options")){
     System.Windows.Controls.Primitives.ToggleButton option;
     if(true.Equals(Get(m,"multi")))option=new CheckBox();else option=new RadioButton{GroupName="Answer"};
     option.Tag=Convert.ToString(value);option.Content=new TextBlock{Text=Convert.ToString(value),TextWrapping=TextWrapping.Wrap,MaxWidth=280};
     option.Margin=new Thickness(1,4,2,4);options.Add(option);stack.Children.Add(option);
   }
   UI<Button>("Accept").Content=secure?S(m,"yes"):"回复";
   UI<Button>("Decline").Content=secure?S(m,"no"):"取消";
  ResetUtterance();
  Layout();w.Show();w.WindowState=WindowState.Normal;w.Activate();
  if(secure)UI<Button>("Decline").Focus();else text.Focus();
  SyncVoice();
 }
 void UpdateHint(){
  var hint=UI<TextBlock>("VoiceHint");
  var button=UI<Button>("ReplyMic");
  button.Visibility=token!=""&&(WantsStream||(!secure&&localOption.IsChecked))?Visibility.Visible:Visibility.Collapsed;
  button.Content=WantsStream?"关闭语音":"语音回答";
  if(token!=""&&WantsStream){
   if(!live||!capturing||boundary!=""){ReplyHint(reconnect.IsEnabled?"语音正在重连…":"语音准备中…");return;}
   if(secure){ReplyHint("实时语音保持开启 · 请手动处理授权");return;}
   if(RequireWake){ReplyHint(Awake?"大肥鱼在听 · 请说回答":"先说「大肥鱼」，再说选项或回答");return;}
   ReplyHint(options.Count==0?"正在听 · 说「回答」加内容，或说「取消」":options[0] is CheckBox?"正在听 · 逐项选择，再说「回复」":"正在听 · 说「选第一个」或直接说选项即可提交");
   return;
  }
  if(token!=""&&secure&&cmdOn&&!stopOnly){hint.Text="当前窗口可说「确认授权」或「拒绝」";hint.Visibility=Visibility.Visible;}else hint.Visibility=Visibility.Collapsed;
 }
 void Answer(bool yes){
   if(!yes)ClearFlow();
   if(token=="")return;
   var selected=new List<string>();
   foreach(var o in options)if(o.IsChecked==true)selected.Add((string)o.Tag);
   string custom=UI<TextBox>("Free").Text.Trim();
   if(yes&&!secure&&selected.Count==0&&custom==""){State("请选择或输入回答");return;}
   try{output.WriteLine(json.Serialize(new{kind="answer",token,allow=yes,cancel=!secure&&!yes,selected,custom}));}
   catch(IOException){State("连接已断开");}
   Dismiss();
 }
 void Dismiss(){
  bool had=token!="";
  token="";secure=false;
  if(had){if(oneQuestion)StopLive();else ResetUtterance();}
  UI<TextBlock>("VoiceHint").Visibility=Visibility.Collapsed;Layout();if(had&&w.IsActive)input.Focus();}
 void Layout(){
  WatchMouse(!closing&&!Guiding&&mouseMode!=null&&(mouseMode.IsChecked||Sharing)&&(Pending()||autoWaiting)&&token=="");
  WatchEscape(!closing&&(paused||Pending()||token!=""||live||continuous||speaker!=null));
  ScreenLayout();
  bool welcomeOn=welcome!=null&&welcome.Visibility==Visibility.Visible;
  bool asking=token!=""&&!welcomeOn;
  UI<StackPanel>("Ask").Visibility=asking?Visibility.Visible:Visibility.Collapsed;
  UI<Grid>("Strip").Visibility=(asking||welcomeOn||compactTask)?Visibility.Collapsed:Visibility.Visible;
   double width=Sharing?420:welcomeOn?360:asking?360:(historyOpen||compactTask||voiceQueue.Count>0||paused||localActive||busy||continuous||speaker!=null||input.Text.Length>11||(!hideDetails&&reply.Text.Length>0))?328:248;if(w.Width!=width){var work=SystemParameters.WorkArea;w.Left=Math.Max(work.Left,Math.Min(work.Right-width,w.Left+(w.Width-width)/2));w.Width=width;}bool detail=compactTask||asking||paused||continuous||Pending()||speaker!=null||busy||listening||!(status.Text.StartsWith("就绪")||status.Text.StartsWith("新会话")||status.Text.StartsWith("本轮结束")||status.Text=="");
  UI<Grid>("Bar").Visibility=(detail&&!welcomeOn)?Visibility.Visible:Visibility.Collapsed;
  var take=UI<Button>("Take");
  UI<Button>("ContinueTask").Visibility=paused?Visibility.Visible:Visibility.Collapsed;
  take.Visibility=paused||Pending()||speaker!=null||continuous?Visibility.Visible:Visibility.Collapsed;
  take.Content=paused?"结束":Pending()?"接管":speaker!=null?"停读":"结束";
  TaskLayout(asking,welcomeOn);
  UI<Button>("ClosePanel").Visibility=UI<Grid>("Strip").Visibility==Visibility.Collapsed?Visibility.Visible:Visibility.Collapsed;
  body.Visibility=(compactTask||asking||hideDetails||welcomeOn)?Visibility.Collapsed:Visibility.Visible;
 send.Visibility=Pending()||(!listening&&input.Text.Trim().Length>0)?Visibility.Visible:Visibility.Collapsed;
 mic.Visibility=Pending()?Visibility.Collapsed:Visibility.Visible;
 UI<System.Windows.Shapes.Path>("Arrow").Visibility=Pending()?Visibility.Collapsed:Visibility.Visible;
 UI<FrameworkElement>("Stop").Visibility=Pending()?Visibility.Visible:Visibility.Collapsed;
  UI<System.Windows.Shapes.Path>("MicIcon").Stroke=listening?Brushes.Crimson:(cmdOn?new SolidColorBrush(Color.FromRgb(0x2E,0x7D,0x32)):Brushes.DimGray);
  mic.ToolTip=listening?"停止听写":(cmdOn?"语音命令已开启 · 点击听写":"语音输入");
 send.ToolTip=Pending()?(escapeHook!=IntPtr.Zero?"停止执行 · 后台连按两次 Esc":"停止执行 (Esc)"):"发送 (Enter)";
 System.Windows.Automation.AutomationProperties.SetName(send,Pending()?"停止执行":"发送");
 }
 void State(string s){
  if(live&&capturing&&token==""&&!busy&&(s=="就绪"||s.StartsWith("已回复")||s.StartsWith("已接管")))s+=" · 正在听";
  status.Text=Guiding?"只读引导 · "+s:note!=""?appName+" · "+s:s;status.ToolTip=status.Text;Log(s);Layout();}
 void Work(bool b){busy=b;fresh.IsEnabled=!b&&key=="";mic.IsEnabled=!b;Layout();}
 void Drag(){
   if(Mouse.LeftButton!=MouseButtonState.Pressed)return;
   try{w.DragMove();}catch(InvalidOperationException){}
 }
 void Boot(){
   State("等待主程序连接…");
   output=new StreamWriter(Console.OpenStandardOutput(),new UTF8Encoding(false)){AutoFlush=true};
   var thread=new System.Threading.Thread(()=>{
     try{using(var reader=new StreamReader(Console.OpenStandardInput(),Encoding.UTF8)){
       string line;while((line=reader.ReadLine())!=null){
         var item=json.DeserializeObject(line);
         w.Dispatcher.Invoke(new Action(()=>Receive(item)));
       }
     }}catch(IOException){}finally{w.Dispatcher.BeginInvoke(new Action(()=>w.Close()));}
   });thread.IsBackground=true;thread.Start();
   revealEvent=new System.Threading.EventWaitHandle(false,System.Threading.EventResetMode.AutoReset,@"Local\DSHSkydiveReveal");
   System.Threading.ThreadPool.RegisterWaitForSingleObject(revealEvent,(x,t)=>w.Dispatcher.BeginInvoke(new Action(Reveal)),null,-1,false);
 }
  void HidePanel(){if(Sharing)StopScreen();ExpandTask();CloseRing();if(Guiding&&Pending())TakeOver();w.Hide();}
 void QuitPanel(){
   if((input.Text.Length>0||Dictating())&&MessageBox.Show(w,"退出会丢弃未发送的输入。确定退出电脑助手吗？","电脑助手",MessageBoxButton.YesNo,MessageBoxImage.Question,MessageBoxResult.No)!=MessageBoxResult.Yes)return;
   w.Close();
 }
   void Receive(object m){
    if(S(m,"kind")=="screen-identity"){ConfirmScreen(m);return;}
    if(S(m,"kind")=="screen-offline"){
     if(sid==S(m,"sid")){streamEnabled=streamAudio=false;HintScreen("视频连接不可用 · 改用按需截图");}
     return;
    }
    if(S(m,"kind")=="screen-rebind"){
     var nextSid=S(m,"sid");
     if(Sharing&&grant!=""&&grant==S(m,"grant")&&sid==S(m,"previousSid")&&nextSid!=""){
      DropFrame();sid=nextSid;icons.Clear();previous="";Show("");
      if(live)ResetUtterance();
     }
     return;
    }
    if(S(m,"kind")=="screen-revoked"){
     if(sid==S(m,"sid")&&Sharing){SetGrant("");DropFrame();Layout();HintScreen("已撤销模型授权 · 请重新确认接收方");}
     return;
    }
    if(S(m,"kind")=="screen-request"){ScreenRequest(m);return;}
    if(S(m,"kind")=="screen-cancel"){DropFrame();return;}
    if(S(m,"kind")=="transcribed"){Transcribed(m);return;}
    if(S(m,"kind")=="chat"){ChatReply(m);return;}
    if(S(m,"kind")=="guided"){Guided(m);return;}
   if(S(m,"kind")=="question"){Ask(m);return;}
   if(S(m,"kind")=="dismiss"){Dismiss();return;}
   if(S(m,"kind")=="control"){
     switch(S(m,"op")){case "show":Reveal();break;case "hide":HidePanel();break;case "exit":QuitPanel();break;}
     return;
   }
    // 宿主告知：云端识别可用与否。可用就不再要求本地模型包，只需 python + asr.py。
    if(S(m,"kind")=="asr"){
      bool cloud=true.Equals(Get(m,"cloud"));
      // 想只用本地模型：设 SKYDIVE_ASR_MODE=local，音频就不出本机。
      if(String.Equals(Environment.GetEnvironmentVariable("SKYDIVE_ASR_MODE"),"local",StringComparison.OrdinalIgnoreCase))cloud=false;
      if(cloud!=cloudAsr){cloudAsr=cloud;if(!localActive)CloseWorker();}
      if(localOption!=null&&cloud&&!localOption.IsChecked&&String.IsNullOrWhiteSpace(pythonPath)==false){
        localOption.IsEnabled=true;localOption.IsChecked=true;
        localOption.Header="中文听写（云端 · 跟随 DSH 配置）";
      }
      // 宿主语音只是可选增强：挂载失败时主程序会回报 degraded，面板继续用本地识别并说明原因。
      if(true.Equals(Get(m,"degraded"))){
        string why=S(m,"reason");
        if(Dictating())State("云端语音不可用 · 继续使用本地识别");
        if(localOption!=null)localOption.ToolTip="云端语音暂不可用"+(String.IsNullOrWhiteSpace(why)?"":"："+why);
      }
      return;
    }
    if(S(m,"kind")=="ack"){
      if(S(m,"key")!=key)return;
      key="";send.IsEnabled=!Dictating();fresh.IsEnabled=!busy;
      string error=S(m,"error");
      if(error!=""){ExpandTask();if(live){FailedSteps();liveLast="";State(error);}else{EndConversation();State(error);}return;}
      if(action=="send"&&input.Text==submitted)input.Clear();
      State(compactTask?"正在启动…":busy?"正在处理…":"就绪");if(action=="steer")NextVoice();return;
   }
   if(S(m,"kind")!="state")return;
   string next=S(m,"sid");
   long rev;
   if(Int64.TryParse(S(m,"revision"),out rev)){
    if(next==sid&&rev<=revision)return;
    revision=rev;
   }
   ReadHistory(m);
   {double c,t;var ci=System.Globalization.CultureInfo.InvariantCulture;if(double.TryParse(S(m,"cost"),System.Globalization.NumberStyles.Float,ci,out c))turnCost=c;if(double.TryParse(S(m,"totalCost"),System.Globalization.NumberStyles.Float,ci,out t))totalCost=t;}
   if(Sharing&&next!=sid)EndScreen();
   if(runId!=S(m,"runId")){issued=null;pressed=null;}
   PhaseFrom(m);
   if(next!=sid){if(live)ResetUtterance();icons.Clear();previous="";Show("");sid=next;}
   target=S(m,"title")+"  ·  "+S(m,"model");
   info.Header=sid==""?"暂无活动会话":target;
   input.ToolTip=target+"\n"+EditorKeys;
   bool wasBusy=busy;
   Work(true.Equals(Get(m,"busy")));
   var answer=S(m,"reply");
   if(previous!=answer){previous=answer;Show(answer);}
   if(paused||phase=="error"||phase=="done"||wasBusy&&!busy)ExpandTask();
   RenderState(m,wasBusy,answer);
   if(phase=="error"||paused){FailedSteps();Layout();}
   else if(phase=="done")NextVoice();
 }
  void Request(string op){
    if(key!=""||(Dictating()&&!live))return;
   if(op!="new"&&sid==""){State("请等待电脑助手连接");return;}
   if(op=="new")ClearFlow();
   if(op=="send"&&paused){
    if(input.Text.Trim()=="继续"){input.Clear();ContinueTask(false);}
    else State("请先继续或结束暂停的任务");
    return;
   }
   if(op=="send"&&input.Text.Trim()=="")return;
   
   if(Guiding&&op=="send"){Guide(input.Text);return;}
   CancelRead();CancelAuto();
   action=op;key=Guid.NewGuid().ToString();submitted=input.Text;
   send.IsEnabled=op=="send";fresh.IsEnabled=false;
   State(op=="stop"?"正在停止…":"正在同步…");
   try{output.WriteLine(json.Serialize(new{kind=op,sid,key,app=appName,note,fast=Fast,adaptive=Adaptive,text=op=="send"?submitted:""}));}
   catch(IOException){key="";send.IsEnabled=true;State("主程序已断开");}
 }
 void Go(){if(Pending())TakeOver();else Request("send");}
 void Dictate(){
  if(WantsStream||live){StopLive();return;}
  if(continuous){EndConversation();return;}CancelRead();
  if(localActive){FinishLocal();return;}
  if(speech!=null){speech.RecognizeAsyncStop();return;}
  if(localOption.IsChecked){StartLocal(false);return;}
  StopCmd();
  try{
 var r=new SpeechRecognitionEngine(new System.Globalization.CultureInfo("zh-CN"));speech=r;
 r.LoadGrammar(new DictationGrammar());
 r.SetInputToDefaultAudioDevice();
 r.SpeechRecognized+=(o,a)=>w.Dispatcher.BeginInvoke(new Action(()=>{if(r==speech){input.AppendText(a.Result.Text);input.CaretIndex=input.Text.Length;}}));
  r.RecognizeCompleted+=(o,a)=>w.Dispatcher.BeginInvoke(new Action(()=>{if(r!=speech)return;speech=null;r.Dispose();listening=false;send.IsEnabled=true;SyncVoice();State(a.Error!=null?a.Error.Message:"听写结束 · 核对后发送");if(w.IsActive)input.Focus();Layout();}));
  r.RecognizeAsync(RecognizeMode.Multiple);listening=true;send.IsEnabled=false;State("正在听写 · 再点一次结束");
  }catch(Exception ex){if(speech!=null)speech.Dispose();speech=null;SyncVoice();State("语音不可用 · "+ex.Message);}
  }
 void StopDictation(){if(live){StopLive();return;}if(localActive){StopLocal();SyncVoice();return;}var r=speech;if(r==null)return;speech=null;listening=false;try{r.RecognizeAsyncCancel();}catch(InvalidOperationException){}finally{r.Dispose();}send.IsEnabled=true;SyncVoice();}
  void SyncVoice(){
    bool limited=continuous||speaker!=null||live||WantsStream;
   if(cmd!=null&&limited!=stopOnly)StopCmd();
   stopOnly=limited;
   bool should=VoicePolicy.ShouldListen(limited?((continuous||voiceEnabled)&&(Pending()||speaker!=null)):voiceEnabled,w.IsVisible,Dictating(),welcome.Visibility==Visibility.Visible);
   if(!should||closing||WantsStream)StopCmd();
   else if(!StartCmd()){
     voiceEnabled=false;
     State("中文语音识别不可用，请检查麦克风和语言包");
   }
   voiceItem.IsChecked=voiceEnabled;
   voiceItem.Header=voiceEnabled?"语音命令：开":"语音命令：关";
   UpdateHint();Layout();
 }
 bool StartCmd(){
   if(cmd!=null)return true;
   SpeechRecognitionEngine r=null;
   try{
     var locale=new System.Globalization.CultureInfo("zh-CN");
     r=new SpeechRecognitionEngine(locale);
     var words=new List<string>(VoicePolicy.Denials);
     words.AddRange(new[]{VoicePolicy.Grant,"停止","停下","发送","提交","新会话","隐藏","退出"});
     if(stopOnly)words=new List<string>{"停止","停下","接管"};
     var gb=new GrammarBuilder{Culture=locale};gb.Append(new Choices(words.ToArray()));
     r.LoadGrammar(new Grammar(gb){Name="cmd"});r.SetInputToDefaultAudioDevice();
     r.SpeechRecognized+=(o,a)=>{
       var result=a.Result;
       if(result==null||result.Grammar==null||result.Grammar.Name!="cmd"||result.Confidence<0.55f)return;
       var t=result.Text;var score=result.Confidence;
       var start=result.Audio==null?DateTime.MinValue:result.Audio.StartTime.ToUniversalTime();
       w.Dispatcher.BeginInvoke(new Action(()=>{
         if(cmd==r&&(voiceEnabled||stopOnly)&&w.IsVisible&&!Dictating())OnCmd(t,score,start);
       }));
     };
     r.RecognizeAsync(RecognizeMode.Multiple);cmd=r;cmdOn=true;return true;
   }catch(Exception){if(r!=null)r.Dispose();cmd=null;cmdOn=false;return false;}
 }
 void StopCmd(){
   var r=cmd;cmd=null;cmdOn=false;
   if(r!=null){try{r.RecognizeAsyncCancel();}catch(InvalidOperationException){}finally{r.Dispose();}}
 }
 void OnCmd(string t,float score,DateTime start){
   if(t=="停止"||t=="停下"||t=="接管"){if(Sharing||Pending()||speaker!=null)TakeOver();return;}
   if(stopOnly)return;
   if(token!=""){
     var decision=VoicePolicy.Decide(t,score,secure,w.IsActive,start>=questionSince);
     if(decision.HasValue){Answer(decision.Value);return;}
     return;
   }
   if((DateTime.UtcNow-lastCmd).TotalMilliseconds<400)return;
   lastCmd=DateTime.UtcNow;
   if(!w.IsActive||score<0.85f)return;
   if(t=="发送"||t=="提交"){if(!busy&&input.Text.Trim().Length>0)Request("send");return;}
   if(t=="新会话"&&!busy){Request("new");return;}
   if(t=="隐藏"){HidePanel();return;}
   if(t=="退出")QuitPanel();
 }
 static string Ver(){
  try{
   var m=System.Text.RegularExpressions.Regex.Match(File.ReadAllText(Path.Combine(root,"package.json")),"\"version\"\\s*:\\s*\"([^\"]+)\"");
   return m.Success?m.Groups[1].Value.Trim():"";
  }catch(Exception){return "";}
  }
 bool WelcomeSeen(){
  try{return File.Exists(welcomeMark)&&File.ReadAllText(welcomeMark).Trim()==Ver();}catch(Exception){return false;}
  }
 void ShowWelcome(bool once){
  if(once&&WelcomeSeen())return;
  EndConversation();welcome.Visibility=Visibility.Visible;SyncVoice();
  try{string version=Ver();UI<TextBlock>("WelcomeTitle").Text=version.Length>0?"Skydive "+version:"Skydive";}catch(Exception){}
  }
 void CloseWelcome(){
  try{Directory.CreateDirectory(Path.GetDirectoryName(welcomeMark));File.WriteAllText(welcomeMark,Ver().Length>0?Ver():"1");}catch(Exception){}
  welcome.Visibility=Visibility.Collapsed;SyncVoice();input.Focus();
  }
  void Run(){
 w=(Window)XamlReader.Parse(File.ReadAllText(root+"panel.xaml"));
 w.Icon=System.Windows.Media.Imaging.BitmapFrame.Create(new Uri(Path.Combine(root,"whale-pointer.ico")),System.Windows.Media.Imaging.BitmapCreateOptions.None,System.Windows.Media.Imaging.BitmapCacheOption.OnLoad);
 input=UI<TextBox>("Input");reply=UI<TextBox>("Reply");mic=UI<Button>("Voice");send=UI<Button>("Send");status=UI<TextBlock>("Status");body=UI<StackPanel>("Body");
 var menu=new ContextMenu();info=new MenuItem{Header="电脑操作",IsEnabled=false};menu.Items.Add(info);
 fresh=new MenuItem{Header="新会话"};
 var fold=new MenuItem{Header="收起 / 展开回复"};
 var exit=new MenuItem{Header="隐藏浮窗  Ctrl+Alt+空格唤起"};
 menu.Items.Add(fresh);menu.Items.Add(fold);menu.Items.Add(new Separator());menu.Items.Add(exit);
 UI<Grid>("Surface").ContextMenu=menu;input.ContextMenu=menu;
 menu.Items.Insert(0,new MenuItem{Header="粘贴",Command=ApplicationCommands.Paste,CommandTarget=input});
 menu.Items.Insert(0,new MenuItem{Header="复制",Command=ApplicationCommands.Copy,CommandTarget=input});
 menu.Items.Insert(2,new Separator());
   exit.Click+=(o,a)=>HidePanel();
  var voiceMenuItem=new MenuItem{Header="语音命令：关",IsCheckable=true,IsChecked=false};voiceItem=voiceMenuItem;
  voiceMenuItem.Click+=(o,a)=>{voiceEnabled=voiceMenuItem.IsChecked;SyncVoice();};
  menu.Items.Add(voiceMenuItem);
  SetupLocal(menu);SetupReplies();SetupFlow(menu);
  SetupConversation(menu);SetupModes(menu);SetupScreen(menu);
  var about=new MenuItem{Header="关于 Skydive · 给个 star"};
  about.Click+=(o,a)=>{ShowWelcome(false);};
  menu.Items.Add(about);
  var quit=new MenuItem{Header="退出电脑助手"};
  menu.Items.Add(quit);quit.Click+=(o,a)=>QuitPanel();
 w.IsVisibleChanged+=(o,a)=>{if(output!=null)try{output.WriteLine(json.Serialize(new{kind="visibility",visible=w.IsVisible}));}catch(IOException){}};
 fold.Click+=(o,a)=>{hideDetails=!hideDetails;if(hideDetails)historyOpen=false;Layout();};
 UI<Grid>("Bar").MouseLeftButtonDown+=(o,a)=>Drag();
 UI<Border>("Grip").MouseLeftButtonDown+=(o,a)=>Drag();
 Point origin=new Point();
 input.PreviewMouseLeftButtonDown+=(o,a)=>origin=a.GetPosition(w);
 input.PreviewMouseMove+=(o,a)=>{if(input.Text.Length==0&&a.LeftButton==MouseButtonState.Pressed&&(a.GetPosition(w)-origin).Length>5){input.ReleaseMouseCapture();Drag();}};
 fresh.Click+=(o,a)=>Request("new");
 UI<Button>("Accept").Click+=(o,a)=>Answer(true);UI<Button>("Decline").Click+=(o,a)=>Answer(false);
  mic.Click+=(o,a)=>Dictate();UI<Button>("Live").Click+=(o,a)=>ToggleLive();send.Click+=(o,a)=>Go();
  UI<Button>("CloseStrip").Click+=(o,a)=>HidePanel();UI<Button>("ClosePanel").Click+=(o,a)=>HidePanel();
 input.TextChanged+=(o,a)=>{if(autoListening&&!writingVoice)EndConversation();if(input.Text.Length==0)draftSid="";else if(draftSid=="")draftSid=sid;UI<TextBlock>("Hint").Visibility=input.Text.Length==0?Visibility.Visible:Visibility.Hidden;Layout();};
 SetupTaskPanel();
  w.Closed+=(o,a)=>{closing=true;reconnect.Stop();CloseRing();WatchMouse(false);WatchEscape(false);CloseWorker();CancelRead();CancelAuto();StopCmd();if(revealEvent!=null)revealEvent.Dispose();if(speech!=null)speech.Dispose();};
  welcome=UI<Border>("Welcome");
  UI<Button>("Star").Click+=(o,a)=>{try{Process.Start(new ProcessStartInfo(starUrl){UseShellExecute=true});}catch(Exception ex){State("打不开浏览器 · "+ex.Message);}CloseWelcome();};
  UI<Button>("Start").Click+=(o,a)=>CloseWelcome();
  w.IsVisibleChanged+=(o,a)=>{if(!w.IsVisible){
    ClearFlow();CancelQuiet();reconnect.Stop();EndConversation();
    if(live)StopLocal();else StopDictation();
    CloseWorker();
   }else if(WantsStream)StartLive();else WarmLocal();SyncVoice();};
  ShowWelcome(true);
 var area=SystemParameters.WorkArea;w.Left=area.Left+(area.Width-w.Width)/2;w.Top=area.Top+(Array.IndexOf(Environment.GetCommandLineArgs(),"--below")>=0?50:6);w.SizeChanged+=(o,a)=>{if(w.Top+w.ActualHeight>area.Bottom)w.Top=Math.Max(area.Top,area.Bottom-w.ActualHeight);};
 w.ShowActivated=false;
 w.SourceInitialized+=(o,a)=>{Hotkeys();Boot();};
 new Application().Run(w);
 }
 [STAThread] static void Main(string[] args){
   if(args.Length==0||args[0]!="--plugin"){
     System.Threading.EventWaitHandle ev;
     if(System.Threading.EventWaitHandle.TryOpenExisting(@"Local\DSHSkydiveReveal",out ev)){using(ev)ev.Set();return;}
     var exe=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),@"Programs\DeepSeek Harness\DeepSeek Harness.exe");
          {
       File.WriteAllText(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile),".dsh","skydive-open.request"),"open");
     }
     if(File.Exists(exe)&&Process.GetProcessesByName("DeepSeek Harness").Length==0)Process.Start(exe);
     return;
   }
   try{new PanelApp().Run();}catch(Exception e){File.WriteAllText(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile),".dsh","skydive-error.txt"),e.GetType().Name+" "+e.StackTrace);}
 }
}
