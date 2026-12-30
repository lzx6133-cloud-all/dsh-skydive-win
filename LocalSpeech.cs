using System;
using System.Diagnostics;
using System.IO;
using System.Windows.Controls;
using System.Windows.Threading;

partial class PanelApp {
 static readonly string asrHome=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile),@".dsh\skydive-private");
 Process recognizer;
 MenuItem localOption;
 bool localActive,capturing,returned;
 string pythonPath,device="";
 bool forceCpu;
 TextBlock partialText;
 bool live;
 bool cloudAsr,cloudWorker;
 string audioKey="";
 StackPanel waveBars;
 string liveLast="";
 long liveAt;
 int waveSeed;
 readonly DispatcherTimer wave=new DispatcherTimer{Interval=TimeSpan.FromMilliseconds(120)};
 static readonly System.Windows.Media.Brush WaveOn=(System.Windows.Media.Brush)new System.Windows.Media.BrushConverter().ConvertFromString("#C6462F");
 static readonly System.Windows.Media.Brush WaveOff=(System.Windows.Media.Brush)new System.Windows.Media.BrushConverter().ConvertFromString("#6E7378");
 void Partial(string text){
  partialText.Text=text;
  partialText.Visibility=text.Length==0?System.Windows.Visibility.Collapsed:System.Windows.Visibility.Visible;
  Layout();
 }
 readonly DispatcherTimer voiceTimeout=new DispatcherTimer{Interval=TimeSpan.FromSeconds(55)};
 bool Dictating(){return speech!=null||localActive;}

 void SetupLocal(ContextMenu menu){
  try{pythonPath=File.ReadAllText(Path.Combine(asrHome,"python.txt")).Trim();}catch(IOException){}catch(UnauthorizedAccessException){}
  partialText=UI<TextBlock>("PartialText");
  waveBars=UI<StackPanel>("Wave");
  var bundled=Path.Combine(root,@"voice\runtime\python.exe");
  bool sense=File.Exists(Path.Combine(root,@"voice\sensevoice\model.int8.onnx"))
          &&File.Exists(Path.Combine(root,@"voice\sensevoice\tokens.txt"));
  if(File.Exists(bundled)&&(sense||File.Exists(Path.Combine(root,@"voice\small\model.bin"))))pythonPath=bundled;
  bool enabled=!String.IsNullOrWhiteSpace(pythonPath)&&Path.IsPathRooted(pythonPath)&&File.Exists(pythonPath)&&File.Exists(Path.Combine(root,"asr.py"));
  localOption=new MenuItem{Header="本地中文听写（SenseVoice）",IsCheckable=true,IsChecked=enabled,IsEnabled=enabled,
    ToolTip=enabled?"取消勾选可切回 Windows 听写":"需要安装本地识别组件"};
  menu.Items.Add(localOption);
  menu.Opened+=(o,e)=>RefreshLocalTip();
  localOption.Click+=(o,e)=>{if(WantsStream){localOption.IsChecked=true;State("请先关闭实时语音");return;}EndConversation();StopDictation();CloseWorker();WarmLocal();};
  voiceTimeout.Tick+=(o,e)=>LocalError("识别超时，请重试");
 }
 // 语音包还没装好时，右键语音按钮的提示里给出后台下载进度（由主程序写 voice-pack-progress.json）。
 void RefreshLocalTip(){
  if(localOption==null||localOption.IsEnabled)return;
  string tip="需要安装本地识别组件";
  try{
   var prog=Path.Combine(asrHome,"voice-pack-progress.json");
   if(File.Exists(prog)){
    var txt=File.ReadAllText(prog);
    var i=txt.IndexOf("\"percent\":",StringComparison.Ordinal);
    var j=i+10;var k=j;while(i>=0&&k<txt.Length&&char.IsDigit(txt[k]))k++;
    var pct=i>=0&&k>j?txt.Substring(j,k-j):"0";
    if(txt.Contains("\"extracting\""))tip="语音包已下完，正在解压…";
    else if(txt.Contains("\"failed\""))tip="语音包下载中断，稍后自动续传（已下 "+pct+"%）";
    else tip="语音包后台下载中 "+pct+"%（装好后本地识别自动可用）";
   }
  }catch(IOException){}
  localOption.ToolTip=tip;
 }
 void CloseWorker(){
  CancelAudio();var p=recognizer;recognizer=null;device="";
  if(p==null)return;
  try{if(!p.HasExited)p.Kill();}catch(InvalidOperationException){}
  finally{p.Dispose();}
 }
 void StopLocal(){
  voiceTimeout.Stop();RetireSpeech();
  if(live||!returned)CloseWorker();
  live=false;boundary="";wave.Stop();
  localActive=false;listening=false;capturing=false;send.IsEnabled=true;Partial("");
 }
 // 实时模式：麦克风一直开着，AI 执行时也不停；关闭浮窗、再次点击或手动接管时结束。
 void StartLive(){
  if(Guiding){State("退出只读引导后可开启实时操控");return;}
  if(live||closing)return;
  reconnect.Stop();boundary="";BeginSpeech();
  liveLast="";live=true;localActive=true;listening=true;autoListening=false;returned=true;capturing=false;
  send.IsEnabled=false;State("实时语音 · 正在听");
  try{EnsureWorker();recognizer.StandardInput.WriteLine("stream");}
  catch(Exception){LocalError("本地识别未启动 · 可右键切回系统听写");return;}
  streamWatch.Restart();wave.Start();WaveTick();SyncVoice();Layout();
 }
 void StopLive(){
  ClearFlow();liveWanted=false;oneQuestion=false;retrySeconds=1;reconnect.Stop();
  if(!live){WaveTick();SyncVoice();State("实时语音已关闭");return;}
  // Retire this stream before another one can start. Queued callbacks
  // from a retired process are discarded by the recognizer identity check.
  StopLocal();
  State("实时语音已关闭");WaveTick();SyncVoice();Layout();
 }
 void ToggleLive(){
  if(live||WantsStream){StopLive();return;}
  if(!localOption.IsChecked){State("实时语音需要本地识别");return;}
  if(token!=""||welcome.Visibility==System.Windows.Visibility.Visible||sid==""){State("请先处理当前提示");return;}
  EndConversation();CancelRead();StopDictation();liveWanted=true;StartLive();
 }
 void WaveTick(){
  if(wakeUntil!=DateTime.MinValue&&!Awake){
   ResetWake();WakeHint("正在听 · 请先说大肥鱼");
  }
  UI<Button>("Live").ToolTip=WantsStream?"关闭实时语音 · 接管任务不会关麦":"开启实时语音";
  var bars=waveBars.Children;
  int[] shape={6,13,9};
  for(int i=0;i<bars.Count;i++){
   var b=bars[i] as Border;if(b==null)continue;
   b.Height=live?shape[(i+waveSeed)%shape.Length]:6;
   b.Background=live&&listening?WaveOn:WaveOff;
  }
  waveSeed++;
 }
 // 一句听清了：停止/打断走本地，执行中走 steer，空闲按普通指令发送。
 void LiveFinal(string text,float score){
  text=(text??"").Trim();Partial("");
  if(boundary!="")return;
  bool called=wakeWord.IsMatch(text),awake=Awake;
  ResetWake();
  if(RequireWake&&!called&&!awake&&!LiveRoute.IsStop(text)&&Spoken(text)!="关闭实时语音"){
   earlySent=candidate="";WakeHint("正在听 · 请先说大肥鱼");return;
  }
  text=wakeWord.Replace(text,"").Trim();
  if(text==""){
   earlySent=candidate="";
   if(called&&RequireWake&&live&&speaker==null&&(token==""||!secure)&&score>=LiveRoute.Min&&score<=1){
    wakeUntil=DateTime.UtcNow.AddSeconds(5);
    WakeHint("大肥鱼在听 · 5 秒内请说"+(token==""?"指令":"回答"));
   }
   return;
  }
  if(token!=""&&live){
   if(Spoken(text)=="关闭实时语音"||Spoken(text)=="关闭语音"){StopLive();return;}
   if(Spoken(text)=="取消"&&!secure){SpokenAnswer(text,score);return;}
   if(LiveRoute.IsStop(text)){TakeOver();return;}
   if(!secure)SpokenAnswer(text,score);
   return;
  }
  if(live&&Spoken(text)=="关闭实时语音"){StopLive();return;}
  if(live&&speaker==null&&score>=LiveRoute.Min&&score<=1&&HistoryCommand(Spoken(text)))return;
  if(paused){
   if(score<LiveRoute.Min||Single.IsNaN(score)||speaker!=null)return;
   var command=Spoken(text);
   if(command=="继续"||command=="继续执行"||command=="继续刚才的任务")ContinueTask(false);
   else if(command=="结束任务"||command=="取消任务"||command=="停"||command=="停止"||command=="接管")TakeOver();
   else {CancelQuiet();State("已暂停 · 说「继续」或「结束任务」");}
   return;
  }
  if(busy&&token==""&&Spoken(text)=="暂停"){PauseTask("voice");return;}
  RouteVoice(text,score);
 }
 void LiveStop(){
  if(Sharing){TakeOver();return;}
  if(live&&recognizer!=null)ResetUtterance();
  CancelRead();CancelAuto();
  // A send may still be waiting for model selection. Takeover cancels
  // that lookup without replacing the original acknowledgement key.
  if(key!=""||token!=""){StopTask();return;}
  if(!busy){State("已停止 · 继续听");return;}
  LiveRequest("interrupt","");
  State("已暂停 · 继续听");
 }
 void LiveRequest(string kind,string text,bool incremental=false,VoiceStamp stamp=null){
  if(Guiding||key!=""||sid=="")return;
  CancelRead();
  if(kind=="send"||kind=="steer"||kind=="replace"){liveLast=text;liveAt=DateTime.UtcNow.Ticks/TimeSpan.TicksPerMillisecond;}
  action=kind;key=Guid.NewGuid().ToString();submitted=text;
  send.IsEnabled=false;fresh.IsEnabled=false;
  State(kind=="steer"?"正在插入补充指令…":"正在发送…");
  stamp=stamp??CurrentStamp();
  bool sameScreen=grant!=""&&stamp.grant==grant&&stamp.frameAt>0&&latest!=null;
  try{output.WriteLine(json.Serialize(new{kind,sid,key,runId,incremental,voiceId=stamp.id,voiceRevision=stamp.version,
   voiceAgeMs=stamp.observedAt>0?Millis()-stamp.observedAt:-1,voiceFrameAgeMs=sameScreen?stamp.observedAt-stamp.frameAt:-1,
   voiceChanged=sameScreen&&stamp.visualRevision!=visualRevision,
   replaces=kind=="replace"?replaceKey:"",text,app=appName,note,fast=Fast,adaptive=Adaptive}));}
  catch(IOException){key="";send.IsEnabled=true;State("主程序已断开");}
 }
 // The capture worker serializes segments and retains PCM for local retry.
 void CancelAudio(){
  string ticket=audioKey;audioKey="";
  if(ticket==""||output==null)return;
  try{output.WriteLine(json.Serialize(new{kind="cancel-transcribe",sid,key=ticket}));}
  catch(IOException){}catch(ObjectDisposedException){}
 }
 void SendAudio(string ticket,string wav){
  if(!live||boundary!=""||!w.IsVisible||String.IsNullOrEmpty(ticket)||audioKey!="")return;
  audioKey=ticket;
  if(secure&&token!=""){ReturnAudio("",true);return;}
  if(!cloudAsr||sid==""||String.IsNullOrEmpty(wav)){ReturnAudio("");return;}
  try{
   if(streamEnabled&&streamAudio&&Stage==ScreenStage.Acting)output.WriteLine(json.Serialize(new{kind="screen-media",sid,grant,runId,wav}));
   output.WriteLine(json.Serialize(new{kind="transcribe",sid,key=ticket,wav}));
  }
  catch(IOException){ReturnAudio("");}
 }
 void ReturnAudio(string text,bool privateOnly=false){
  string ticket=audioKey;audioKey="";
  string encoded=Convert.ToBase64String(System.Text.Encoding.UTF8.GetBytes(text??""));
  try{recognizer.StandardInput.WriteLine("reply:"+ticket+":"+(privateOnly?"-":encoded));}
  catch(Exception){LocalError("语音连接中断");}
 }
 void Transcribed(object m){
  if(!live||boundary!=""||!w.IsVisible||audioKey==""||S(m,"sid")!=sid||S(m,"key")!=audioKey)return;
  ReturnAudio(S(m,"error")==""?S(m,"text"):"");
 }
 void LocalError(string reason){
  CloseWorker();
  if(!localActive)return;
  ClearFlow();StopLocal();EndConversation();State(reason);RetryStream();
 }
 void WarmLocal(){
  if(closing||!w.IsVisible||!localOption.IsChecked||recognizer!=null)return;
  try{EnsureWorker();}catch(Exception){CloseWorker();}
 }
 void StartLocal(bool auto){
  StopCmd();localActive=true;autoListening=auto;listening=true;
  returned=false;capturing=false;send.IsEnabled=false;voiceTimeout.Start();
    State("本地识别正在准备 · 请稍候");
  try{
   EnsureWorker();
   recognizer.StandardInput.WriteLine(auto?"auto":"manual");
  }catch(Exception){LocalError("本地识别未启动 · 可右键切回系统听写");}
 }
 void EnsureWorker(){
   bool useCloud=cloudAsr&&(live||!localActive);
   if(recognizer!=null&&cloudWorker!=useCloud)CloseWorker();
   if(recognizer==null){
     // 双通道共用一次采集，本机出字幕并优先响应接管，宿主校正整句。
     cloudWorker=useCloud;
     var args=useCloud?"-I -B -u -X utf8 asr.py --emit-audio":"-I -B -u -X utf8 asr.py";
     var start=new ProcessStartInfo(pythonPath,args){
     WorkingDirectory=root,UseShellExecute=false,CreateNoWindow=true,
     RedirectStandardInput=true,RedirectStandardOutput=true,RedirectStandardError=true
    };
    if(forceCpu)start.EnvironmentVariables["SKYDIVE_ASR_DEVICE"]="cpu";
    var p=new Process{StartInfo=start};recognizer=p;
    p.OutputDataReceived+=(o,e)=>{
     string line=e.Data;
     w.Dispatcher.BeginInvoke(new Action(()=>{
      if(closing||recognizer!=p)return;
      if(line==null){
       bool retry=!forceCpu&&device!="CPU";
       if(retry)forceCpu=true;
        LocalError(retry?"显卡识别未就绪 · 请重试 CPU 模式":"本地识别未连接 · 可右键切回系统听写");
       if(retry&&!WantsStream)WarmLocal();
       return;
      }
      try{LocalMessage(json.DeserializeObject(line));}
      catch(Exception){LocalError("识别结果无效 · 请重试");}
     }));
    };
    p.Start();p.BeginOutputReadLine();p.BeginErrorReadLine();
   }
 }
 void FinishLocal(){
  if(!capturing){StopLocal();SyncVoice();State("已取消听写");return;}
  try{capturing=false;recognizer.StandardInput.WriteLine("finish");State("本地正在识别…");}
  catch(Exception){LocalError("听写连接已断开");}
 }
  void LocalMessage(object m){
   string kind=S(m,"kind");
   long id;
   if(Int64.TryParse(S(m,"segment"),out id)){
    if(!localActive||!w.IsVisible||!live||boundary!="")return;
    SpeechUpdate(m,kind,id);
    if(kind!="audio"||!speechTurns.ContainsKey(id))return;
   }
   if(kind=="audio"){SendAudio(S(m,"key"),S(m,"wav"));return;}
   if(kind=="fallback"){CancelAudio();cloudAsr=false;if(device=="本地 + 云端"){device="CPU";localOption.Header="本地中文听写（SenseVoice）· CPU";}State("云端未识别 · 本地继续听");return;}
   if(kind=="skipped"){if(live)State("语音积压 · 已跳过一句，请重说");return;}
   if(kind=="local_failed"){if(live)State("本地重试失败 · 请检查语音包");return;}
   if(kind=="ready"){
   device=true.Equals(Get(m,"dual"))?"本地 + 云端":S(m,"device")=="cuda"?"GPU":S(m,"device")=="cloud"?"云端":"CPU";
    localOption.Header="本地中文听写（SenseVoice）· "+device;
   return;
  }
  if(kind=="alive"){if(live)streamWatch.Restart();return;}
  if(kind=="state"){LiveState(m);return;}
  if(!localActive||!w.IsVisible)return;
  if(!live&&token!="")return;
  if(kind=="flushed"){if(boundary==S(m,"ticket")){boundary="";UpdateHint();}return;}
  if(boundary!=""&&(kind=="partial"||kind=="final"))return;
  if(kind=="gap"||kind=="empty_segment"){
   if(kind=="gap"){CancelAudio();RetireSpeech();}
   ResetWake();earlySent=candidate="";Partial("");if(kind=="gap")State("音频中断 · 请重说");return;
  }
  if(kind=="partial"){
   if(live&&RequireWake&&Awake)wakeStarted=true;
   if(live&&RequireWake&&!Awake&&!wakeWord.IsMatch(S(m,"text"))){candidate="";Partial("");return;}
   PreviewVoice(S(m,"text"));
   if(token=="")Partial(S(m,"text"));else if(!secure)ReplyHint("正在听 · "+S(m,"text"));
   return;
  }
  if(kind=="listening"){
   capturing=true;State(device+(autoListening?" · 正在听 · 停顿后发送":" · 正在听 · 再点结束"));return;
  }
  if(kind=="decoding"){capturing=false;State("正在识别…");return;}
  if(kind=="error"){LocalError("听写失败 · 请检查默认麦克风或切换系统听写");return;}
  if(kind=="final"&&live){float s=0;try{s=Convert.ToSingle(Get(m,"score"));}catch(Exception){}
   LiveFinal(S(m,"text"),s);return;}
  string text=S(m,"text").Trim();
  returned=true;voiceTimeout.Stop();capturing=false;Partial("");
  if(kind!="result"||text==""){StopLocal();EndConversation();State("没听清 · 请再试一次");return;}
  if(!autoListening){
   StopLocal();input.AppendText(text);input.CaretIndex=input.Text.Length;
   SyncVoice();State("听写结束 · 核对后发送");return;
  }
  if(!continuous||!w.IsActive||input.Text!=""||text=="停止"||text=="停下"||text=="结束对话"){
   EndConversation();return;
  }
  transcript=text;confidence=Convert.ToSingle(Get(m,"score"));
  writingVoice=true;try{input.Text=text;input.CaretIndex=text.Length;}finally{writingVoice=false;}
  State("核对文字 · Esc 取消发送");silence.Start();
 }
 void LiveState(object m){
  bool on=true.Equals(Get(m,"listening"));
  if(!live)return;
  listening=on;
  if(!on){LocalError("语音流已中断");return;}
  streamWatch.Restart();retrySeconds=1;capturing=true;State(device+(RequireWake?" · 请先说大肥鱼":" · 正在听"));UpdateHint();
 }
}
