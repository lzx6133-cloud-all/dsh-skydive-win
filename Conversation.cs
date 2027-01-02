using System;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media.Animation;
using System.Windows.Threading;
using System.Speech.Recognition;
using System.Speech.Synthesis;
using System.Globalization;
using System.IO;

partial class PanelApp {
 readonly DispatcherTimer silence=new DispatcherTimer{Interval=TimeSpan.FromMilliseconds(1350)};
 readonly DispatcherTimer toast=new DispatcherTimer{Interval=TimeSpan.FromSeconds(3)};
 MenuItem conversation,readAloud;
 SpeechSynthesizer speaker;
 bool continuous,autoListening,writingVoice,stopOnly,closing,canTake;
 string transcript="";
 float confidence=1;

 bool Pending(){return busy||(key!=""&&(action=="send"||action=="replace"||action=="steer"||action=="guide"));}
 void SetupConversation(ContextMenu menu){
  conversation=new MenuItem{Header="连续对话 · 停顿后自动发送",IsCheckable=true,ToolTip="仅在浮窗前台听写，离开暂停。编辑文字或按 Esc 结束。"};
  readAloud=new MenuItem{Header="朗读回复 · 最多 240 字",IsCheckable=true};
  menu.Items.Add(conversation);menu.Items.Add(readAloud);
  conversation.Click+=(o,e)=>{
   if(!conversation.IsChecked){EndConversation();return;}
   if(WantsStream||Pending()||token!=""||Dictating()||input.Text!=""||sid==""||welcome.Visibility==Visibility.Visible){
    conversation.IsChecked=false;State("请先结束当前操作并清空输入框");return;
   }
   CancelRead();continuous=true;w.Activate();input.Focus();
   w.Dispatcher.BeginInvoke(new Action(ListenNext),DispatcherPriority.Background);
  };
  readAloud.Click+=(o,e)=>{if(!readAloud.IsChecked&&speaker!=null){CancelRead();State("就绪");SyncVoice();ListenNext();}};
  UI<Button>("Take").Click+=(o,e)=>TakeOver();
  silence.Tick+=(o,e)=>SendVoice();
  toast.Tick+=(o,e)=>{toast.Stop();if(!Pending()&&!listening&&speaker==null&&status.Text.StartsWith("已回复"))State("就绪");};
  w.Activated+=(o,e)=>{if(continuous)w.Dispatcher.BeginInvoke(new Action(ListenNext));};
  w.Deactivated+=(o,e)=>{
   if(!autoListening)return;
   if(input.Text!=""){EndConversation();State("已暂停 · 请核对文字后发送");}
   else{CancelAuto();State("连续对话已暂停 · 点击浮窗继续");}
  };
 }
 void TakeOver(){
  if(Sharing)EndScreen();
  ExpandTask();
  ClearFlow();
  if(Guiding&&action=="guide"&&key!=""){
   try{output.WriteLine(json.Serialize(new{kind="cancel-guide",sid,key}));}catch(IOException){}
   EndGuideRequest("已取消");return;
  }
  if(live)ResetUtterance();
  StopTask();
 }
 void StopTask(){
  CancelQuiet();bool running=paused||Pending()||token!="";
  EndConversation();
  if(!running)return;
  if(!canTake){if(key=="")Request("stop");return;}
  try{
   output.WriteLine(json.Serialize(new{kind="takeover",sid,key,runId}));
   State("正在接管…");
  }catch(IOException){State("连接中断 · 请检查操作状态");}
 }
 void CancelAuto(){
  silence.Stop();
  if(!autoListening)return;
  autoListening=false;StopDictation();
 }
 void EndConversation(){
  continuous=false;conversation.IsChecked=false;CancelAuto();CancelRead();
  if(!closing){SyncVoice();if(!Pending()&&!Dictating())State("就绪");}
 }
 void ListenNext(){
  if(!continuous||closing||!w.IsVisible||Pending()||token!=""||speaker!=null||Dictating())return;
  if(input.Text!=""){EndConversation();State("草稿已保留 · 请核对后发送");return;}
  if(!w.IsActive){State("连续对话已暂停 · 点击浮窗继续");return;}
  StopCmd();transcript="";confidence=1;
  if(localOption.IsChecked){StartLocal(true);return;}
  try{
   var r=new SpeechRecognitionEngine(new CultureInfo("zh-CN"));
   speech=r;autoListening=true;
   r.LoadGrammar(new DictationGrammar());r.SetInputToDefaultAudioDevice();
   r.SpeechDetected+=(o,a)=>w.Dispatcher.BeginInvoke(new Action(()=>{if(r==speech)silence.Stop();}));
   r.SpeechRecognitionRejected+=(o,a)=>w.Dispatcher.BeginInvoke(new Action(()=>{
    if(r==speech&&transcript!=""){EndConversation();State("未听清后半句 · 请核对后发送");}
   }));
   r.SpeechRecognized+=(o,a)=>{
    string text=a.Result.Text.Trim();float score=a.Result.Confidence;
    w.Dispatcher.BeginInvoke(new Action(()=>{
     if(r!=speech||!continuous||!w.IsActive||text=="")return;
     silence.Stop();
     if(text=="停止"||text=="停下"||text=="结束对话"){EndConversation();return;}
     transcript+=text;confidence=Math.Min(confidence,score);
     writingVoice=true;try{input.Text=transcript;input.CaretIndex=input.Text.Length;}finally{writingVoice=false;}
     State("停顿后发送 · Esc 取消");silence.Start();
    }));
   };
   r.RecognizeCompleted+=(o,a)=>w.Dispatcher.BeginInvoke(new Action(()=>{
    if(r==speech){EndConversation();State("连续听写已停止 · 请检查麦克风");}
   }));
   r.RecognizeAsync(RecognizeMode.Multiple);listening=true;send.IsEnabled=false;
   State("连续对话 · 正在听 · 停顿后发送");
  }catch(Exception){EndConversation();State("听写不可用 · 请检查中文语音包和麦克风");}
 }
 void SendVoice(){
  silence.Stop();
  if(!autoListening||!continuous)return;
  if(!VoicePolicy.CanSend(input.Text,transcript,confidence,w.IsActive&&w.IsVisible,!Pending()&&token==""&&key==""&&sid==draftSid)){
   EndConversation();State("请核对识别文字后手动发送");return;
  }
  CancelAuto();Request("send");SyncVoice();
 }
 void CancelRead(){
  var old=speaker;speaker=null;
  if(old!=null){try{old.SpeakAsyncCancelAll();}catch(InvalidOperationException){}old.Dispose();}
 }
 bool Speak(string text){
  if(!readAloud.IsChecked||!w.IsVisible||Dictating()||text.Length==0)return false;
  try{
   var reader=new SpeechSynthesizer();speaker=reader;
   reader.SelectVoiceByHints(VoiceGender.NotSet,VoiceAge.NotSet,0,new CultureInfo("zh-CN"));
   reader.SpeakCompleted+=(o,a)=>w.Dispatcher.BeginInvoke(new Action(()=>{
    if(reader!=speaker||closing)return;
    speaker=null;reader.Dispose();SyncVoice();State(a.Error==null?"就绪":"朗读不可用");ListenNext();
   }));
   SyncVoice();State(cmdOn?"正在朗读 · 说停止或按 Esc 打断":"正在朗读 · 按 Esc 打断");
   reader.SpeakAsync(text.Length>240?text.Substring(0,240)+"。其余内容请查看浮窗。":text);return true;
  }catch(Exception){CancelRead();SyncVoice();readAloud.IsChecked=false;State("朗读不可用 · 请检查中文语音包");return false;}
 }
 readonly System.Collections.Generic.Dictionary<string,System.Windows.Media.Imaging.BitmapImage> icons=new System.Collections.Generic.Dictionary<string,System.Windows.Media.Imaging.BitmapImage>();
 void ShowIcon(string name,string data){
  if(name!=""&&data.StartsWith("data:image/png;base64,")&&data.Length<150000){
   try{
    var bitmap=new System.Windows.Media.Imaging.BitmapImage();
    using(var stream=new MemoryStream(Convert.FromBase64String(data.Substring(22)))){
     bitmap.BeginInit();bitmap.CacheOption=System.Windows.Media.Imaging.BitmapCacheOption.OnLoad;
     bitmap.DecodePixelWidth=32;bitmap.StreamSource=stream;bitmap.EndInit();bitmap.Freeze();
    }
    if(icons.Count>=32)icons.Clear();
    icons[name]=bitmap;
   }catch(Exception){}
  }
  var image=UI<Image>("AppIcon");
  bool found=icons.ContainsKey(name);
  image.Source=found?icons[name]:null;
  image.Visibility=found?Visibility.Visible:Visibility.Collapsed;
  UI<TextBlock>("Mark").Visibility=found?Visibility.Collapsed:Visibility.Visible;
 }
  void ChatReply(object m){
   // 闲聊由另一个只读意图调用完成，任务仍在执行也可以展示答复；不能因为
   // busy 把已经付费得到的回复丢掉。只拒绝已切走的会话和尚未确认的新输入。
   if(sid!=S(m,"sid")||key!=""||token!="")return;
   string answer=S(m,"reply").Replace("\r\n","\n").Replace("\r","\n").Trim();
   if(answer.Length==0)return;
   CancelRead();CancelAuto();
   previous=answer;Show(answer);
   State("已回复");
   if(Speak(answer))return;
   toast.Start();SyncVoice();ListenNext();
  }
  void RenderState(object m,bool wasBusy,string answer){
  toast.Stop();canTake=Get(m,"steps")!=null;
  var entry=Get(m,"activity");string icon=S(entry,"icon");
  ShowIcon(S(entry,"app"),"");
  var mark=UI<TextBlock>("Mark");
  mark.Text=icon=="click"?"\uE7C9":icon=="screen"?"\uE770":icon=="tool"?"\uE90F":busy?"\uE895":"\uE73E";
  if(entry!=null)UI<FrameworkElement>("Pulse").BeginAnimation(UIElement.OpacityProperty,new DoubleAnimation(0.85,0,TimeSpan.FromMilliseconds(650)));
  string label=S(m,"status");
  if(entry!=null&&token==""&&busy&&!label.StartsWith("需要"))label=S(entry,"label");
  string money=turnCost>0.00005?" · ≈¥"+turnCost.ToString("0.0000",System.Globalization.CultureInfo.InvariantCulture):"";
  if(autoWaiting)State("已暂停 · 静止后继续");
  else if(paused||busy||phase=="error")State(label+money);
  else if(!listening&&key=="")State(input.Text!=""&&draftSid!=sid?"操作已重置 · 发送前请核对":label);
  if(wasBusy&&!busy){
   if(true.Equals(Get(m,"finished"))){
    if(Speak(answer))return;
    State("已回复"+(S(m,"steps")=="0"?"":" · "+S(m,"steps")+" 步")+money);toast.Start();
   }else if(continuous){EndConversation();State(label);}
  }
  SyncVoice();ListenNext();
 }
}
