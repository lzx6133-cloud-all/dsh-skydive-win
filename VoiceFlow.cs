using System;
using System.IO;
using System.Collections.Generic;
using System.Text.RegularExpressions;
using System.Windows.Controls;

partial class PanelApp {
 readonly Queue<string> voiceQueue=new Queue<string>();
 sealed class VoiceStamp {
  internal long observedAt,frameAt,visualRevision;
  internal string grant;
  internal string id;
  internal int version;
  internal bool continuation;
 }
 readonly Dictionary<string,VoiceStamp> queuedStamps=new Dictionary<string,VoiceStamp>();
 VoiceStamp CurrentStamp(){
  return new VoiceStamp{id=segmentId>0?voiceStream+"-"+segmentId:"",version=turn.version,observedAt=turn.observedAt,frameAt=turn.frameAt,visualRevision=turn.visualRevision,grant=turn.grant};
 }
 void ClearQueued(){voiceQueue.Clear();queuedStamps.Clear();}
 string DequeueVoice(){
  string text=voiceQueue.Dequeue();queuedStamps.Remove(text);return text;
 }
 MenuItem wakeOnly,earlyMode;
 string replaceKey="";
 sealed class SpeechTurn {
  internal long observedAt,frameAt,visualRevision;
  internal string grant;
  internal string sent="",candidate="",caption="",stop="";
  internal int version;
  internal bool blocked;
 }
 readonly SortedDictionary<long,SpeechTurn> speechTurns=new SortedDictionary<long,SpeechTurn>();
 SpeechTurn turn=new SpeechTurn();
 long latestSegment,segmentId;
 string voiceStream="";
 string earlySent {get{return turn.sent;}set{turn.sent=value;}}
 string candidate {get{return turn.candidate;}set{turn.candidate=value;}}
 void RetireSpeech(){
  speechTurns.Clear();turn=new SpeechTurn();segmentId=0;
 }
 void BeginSpeech(){
  RetireSpeech();latestSegment=0;voiceStream=Guid.NewGuid().ToString("N");
 }
 static bool ValidScore(float score){return score>=LiveRoute.Auto&&score<=1;}
 static readonly Regex urgent=new Regex(@"^(停|停下|停止|停停停|停一下|暂停|别动|接管|打断|取消任务|不要继续|别继续|关闭实时语音)$");
 // Only the oldest unfinalized segment may start normal actions. Interrupts
 // are independent of the provider queue and retire every older revision.
 void SpeechUpdate(object message,string kind,long id){
  int version;
  if(!live||boundary!=""||id<=0||!Int32.TryParse(S(message,"revision"),out version)||version<1)return;
  SpeechTurn item;
  if(!speechTurns.TryGetValue(id,out item)){
   if(id<=latestSegment)return;
   latestSegment=id;
   speechTurns.Add(id,item=new SpeechTurn{observedAt=Millis(),frameAt=latest==null?0:latest.at,visualRevision=visualRevision,grant=grant});
  }
  if(version<=item.version)return;
  item.version=version;
  bool first=false;
  foreach(long n in speechTurns.Keys){first=n==id;break;}
  bool end=kind=="final"||kind=="empty_segment"||kind=="skipped"||kind=="local_failed";
  if(end)speechTurns.Remove(id);
  string text=S(message,"text").Trim();
  float score=0;
  try{score=Convert.ToSingle(Get(message,"score"));}catch(Exception){}
  if(kind=="audio")return;
  if(kind=="local"||kind=="partial"){
   string command=Spoken(wakeWord.Replace(text,""));
   bool stop=urgent.IsMatch(command);
   if(stop&&(kind=="local"||item.stop==command)&&
      (command!="关闭实时语音"||!RequireWake||Awake||wakeWord.IsMatch(text))){
    if(command=="关闭实时语音"){StopLive();return;}
    ClearFlow();
    if(command=="暂停"&&busy&&token==""&&runId!="")PauseTask("voice");
    else if(paused||token!="")TakeOver();
    else LiveStop();
    return;
   }
   item.stop=stop?command:"";
   if(RequireWake&&!Awake&&!wakeWord.IsMatch(text)){item.candidate="";return;}
   if(first&&RequireWake&&Awake)wakeStarted=true;
   item.caption=text;
   if(first&&!item.blocked&&ValidScore(score)){
    turn=item;segmentId=id;
    PreviewVoice(text,kind=="local");
   }else item.candidate="";
   if(token=="")Partial(text);else if(!secure)ReplyHint("正在听 · "+text);
   return;
  }
  if(!end)return;
  if(kind=="skipped")State("语音积压 · 已跳过一句，请重说");
  if(kind=="local_failed")State("本地重试失败 · 请检查语音包");
  if(!first)return;
  turn=item;segmentId=id;
  if(kind=="final"&&!item.blocked)LiveFinal(text,score);
  else {ResetWake();Partial("");}
  turn=new SpeechTurn();segmentId=0;
  SpeechTurn next;
  if(live&&token==""&&speechTurns.TryGetValue(latestSegment,out next))Partial(next.caption);
 }

 static readonly Regex wakeWord=new Regex(@"^\s*大\s*肥\s*[鱼魚于雨余][\s，,。！!？?、：:．.]*");
  // 只用于防止语音纠错把动词塞进待查联系人名；最终指令不再经过任何本地关键词白名单。
  static readonly Regex correctionVerb=new Regex(@"^(?:打开|启动|关闭|退出|执行|运行|点击|输入|发送|搜索|查找|删除|付款|支付|转账|下单|购买|安装|卸载)");
 string flowFile=Path.Combine(asrHome,"voice-options.txt");
 void LoadFlowOptions(){
  try{
   if(!File.Exists(flowFile))return;
   var lines=File.ReadAllLines(flowFile);
   wakeOnly.IsChecked=Array.IndexOf(lines,"wake=on")>=0;
   earlyMode.IsChecked=Array.IndexOf(lines,"early=off")<0;
  }catch(IOException){wakeOnly.IsChecked=true;}
   catch(UnauthorizedAccessException){wakeOnly.IsChecked=true;}
 }
 void SaveFlowOptions(){
  try{
   Directory.CreateDirectory(Path.GetDirectoryName(flowFile));
   string tmp=flowFile+"."+Guid.NewGuid().ToString("N")+".tmp";
   File.WriteAllLines(tmp,new[]{"wake="+(RequireWake?"on":"off"),"early="+(earlyMode.IsChecked?"on":"off")});
   if(File.Exists(flowFile))File.Replace(tmp,flowFile,null);else File.Move(tmp,flowFile);
  }catch(IOException){State("设置仅本次有效 · 保存失败");}
   catch(UnauthorizedAccessException){State("设置仅本次有效 · 无法写入");}
 }
 void SetupFlow(ContextMenu menu){
  earlyMode=new MenuItem{Header="边说边执行 · 稳定后提前操作",IsCheckable=true,IsChecked=true,ToolTip="只提前打开常用应用、定位搜索框或查找联系人。其他操作等待整句确认"};
  wakeOnly=new MenuItem{Header="嘈杂环境 · 先说「大肥鱼」",IsCheckable=true,ToolTip="可以连说，也可先说大肥鱼，5 秒内接着说指令或回答。停止口令除外"};
  menu.Items.Add(earlyMode);menu.Items.Add(wakeOnly);
  LoadFlowOptions();
  earlyMode.Click+=(o,e)=>{foreach(var item in speechTurns.Values)item.candidate="";candidate="";SaveFlowOptions();};
  wakeOnly.Click+=(o,e)=>{ResetWake();ResetUtterance();State(wakeOnly.IsChecked?"唤醒词已开启 · 先说大肥鱼":"自由语音");SaveFlowOptions();};
 }
 DateTime wakeUntil;
 bool wakeStarted;
 bool Awake {get{return wakeStarted||DateTime.UtcNow<wakeUntil;}}
 void ResetWake(){wakeUntil=DateTime.MinValue;wakeStarted=false;}
 void WakeHint(string message){
  if(token=="")State(message);else if(!secure)ReplyHint(message);
 }
 void ClearFlow(){ResetWake();ClearQueued();earlySent="";candidate="";}
 void FailedSteps(){
  foreach(var item in speechTurns.Values)if(item.sent!="")item.blocked=true;
  ClearFlow();
 }
 bool RequireWake {get{return wakeOnly!=null&&wakeOnly.IsChecked;}}
 // Only exact, bounded navigation steps can leave the panel before finalization.
 static readonly Regex appStep=new Regex(@"^(?:请帮我|请|帮我)?(?:打开|切换到)(?:微信|浏览器|计算器|记事本|文件资源管理器|画图|设置|日历|时钟|酷狗音乐|网易云音乐|qq|chrome|edge)(?=$|然后|接着|再|并且|找到|查找|定位|看看|查看|搜索|点击|输入|发送|删除|付款)");
 static readonly Regex searchStep=new Regex(@"^(?:找到|定位|查找)(?:搜索框|搜索栏|地址栏|输入框)(?=$|然后|接着|再|并且|看看|查看|输入|点击)");
 static readonly Regex contactStep=new Regex(@"^(?:找到|查找)(?:联系人)?[\u4e00-\u9fff]{2,4}?(?=然后|接着|再|并且|看看|查看|读取)");
 static readonly Regex unsafeEarly=new Regex(@"不对|不要|别|取消|改成|改为|不是|算了|停止|撤销|发给|发送|回复|付款|支付|转账|购买|下单|删除|清空|卸载|安装|上传|提交|覆盖|保存|关闭|退出|执行|点击|输入|粘贴|密码|授权|确认|登录");
 static string SkipLink(string text){return Regex.Replace(text,@"^(然后|接着|再|并且)[\s，,。]*","");}
 static string DropPrefix(string text,string prefix){
  int n=0,i=0;
  while(i<text.Length&&n<prefix.Length){n+=Spoken(text.Substring(i,1)).Length;i++;}
  return text.Substring(i).TrimStart(' ','，',',','。','、','；',';','！','!','？','?','：',':');
 }
 void PreviewVoice(string text,bool endpoint=false){
  if(!live||!liveWanted||!earlyMode.IsChecked||busy||paused||token!=""||key!=""||sid==""||Guiding||speaker!=null||voiceQueue.Count>0||input.Text.Trim()!="")return;
  if(RequireWake&&!Awake&&!wakeWord.IsMatch(text)){candidate="";return;}
  string heard=Spoken(wakeWord.Replace(text,""));
  if(!heard.StartsWith(earlySent,StringComparison.Ordinal)||unsafeEarly.IsMatch(heard)){candidate="";return;}
  string tail=heard.Substring(earlySent.Length);
  string rest=earlySent==""?tail:SkipLink(tail);
  Match part=appStep.Match(rest);
  bool app=part.Success;
  if(!app)part=searchStep.Match(rest);
  if(!part.Success&&earlySent!="")part=contactStep.Match(rest);
  if(!part.Success){candidate="";return;}
  string prefix=heard.Substring(0,heard.Length-rest.Length+part.Length);
  if(candidate!=prefix&&!(endpoint&&app&&prefix==heard)){candidate=prefix;return;}
  if(LiveRoute.IsDuplicate(part.Value,liveLast,DateTime.UtcNow.Ticks/TimeSpan.TicksPerMillisecond-liveAt,6000))return;
  candidate="";
  LiveRequest("send",part.Value,true);
  if(key!="")earlySent=prefix;
 }
 void VoiceDraft(string text,string label){
  writingVoice=true;
  try{if(input.Text.Length==0)input.Text=text;else if(input.Text!=text)input.AppendText(" "+text);input.CaretIndex=input.Text.Length;}
  finally{writingVoice=false;}
  State(label);
 }
 void EnqueueVoice(string text,bool continuation=false,VoiceStamp stamp=null){
  if(voiceQueue.Count>=5){VoiceDraft(text,"队列已满 · 请核对草稿");return;}
  if(!voiceQueue.Contains(text)){
   voiceQueue.Enqueue(text);stamp=stamp??CurrentStamp();stamp.continuation=continuation;queuedStamps[text]=stamp;
  }
  Layout();
 }
 void NextVoice(){
  if(voiceQueue.Count==0||!liveWanted||!live||busy||paused||key!=""||token!=""||Guiding||sid==""||phase!="done")return;
  VoiceStamp queued;queuedStamps.TryGetValue(voiceQueue.Peek(),out queued);
  LiveRequest("send",DequeueVoice(),false,queued);
 }
 // A pending lookup can be corrected without aborting the app launch in front of it.
 static readonly Regex revisedName=new Regex(@"^(?:不对|改成|改为)(?:是|换成|改为|改成)?([\u4e00-\u9fff]{2,4})$");
 static readonly Regex lookupTail=new Regex(@"^((?:找到|查找)(?:联系人)?)[\u4e00-\u9fff]{2,4}?(?=$|，|,|。|然后|再|接着|看看|查看|读取)");
 bool ReviseQueued(string spoken){
  var name=revisedName.Match(spoken);
   if(!name.Success||unsafeEarly.IsMatch(name.Groups[1].Value)||correctionVerb.IsMatch(name.Groups[1].Value))return false;
  var list=voiceQueue.ToArray();
  for(int n=list.Length-1;n>=0;n--){
   VoiceStamp stamp;
   var match=lookupTail.Match(list[n]);
   if(!match.Success||!queuedStamps.TryGetValue(list[n],out stamp)||!stamp.continuation)continue;
   string updated=match.Groups[1].Value+name.Groups[1].Value+list[n].Substring(match.Length);
   queuedStamps.Remove(list[n]);
   var correction=CurrentStamp();correction.continuation=true;
   queuedStamps[updated]=correction;
   list[n]=updated;voiceQueue.Clear();
   foreach(string t in list)if(!voiceQueue.Contains(t))voiceQueue.Enqueue(t);
   Layout();State("已更正待执行的查找");return true;
  }
  return false;
 }
 void RouteVoice(string text,float score){
  string started=earlySent;candidate=earlySent="";
  string spoken=Spoken(text);
  bool correction=Regex.IsMatch(spoken,"^(不对|改成|改为|不是)");
  if(started!=""&&!correction&&!LiveRoute.IsStop(text)){
   if(spoken==started)return;
   if(!spoken.StartsWith(started,StringComparison.Ordinal)){VoiceDraft(text,"识别有变化 · 请核对");return;}
   text=SkipLink(DropPrefix(text,started)).Trim();
   spoken=Spoken(text);
   if(Regex.IsMatch(spoken,"^(支付|转账|下单|购买|付款|发给|回复|密码|授权)")){VoiceDraft(started+text,"识别有变化 · 请核对");return;}
    if(spoken==""){
     State("已忽略未确认的尾音");
     return;
    }
    correction=Regex.IsMatch(spoken,"^(不对|改成|改为|不是)");
  }
  // 不再在本地裁掉“打开某应用”后的附加话语：整句交给模型前台判断它是
  // 纯聊天、追加动作还是闲聊/动作混合，避免把语音识别结果悄悄吞掉。
  long now=DateTime.UtcNow.Ticks/TimeSpan.TicksPerMillisecond;
  bool duplicate=LiveRoute.IsDuplicate(text,liveLast,now-liveAt,6000);
  string decision=LiveRoute.Decide(sid!="",busy,token!="",speaker!=null,text,score,duplicate);
  if(decision=="ignore"){
   // 朗读/提问期间不是「没听见」而是故意不执行：说清楚，别让人以为麦克风坏了。
   if(speaker!=null)ReplyHint("正在朗读 · 说「停止」可打断");
   else if(token!="")ReplyHint("等你回答 · 说「取消」可跳过");
   return;
  }
  if(decision=="stop"){ClearFlow();liveLast="";LiveStop();return;}
  if(spoken=="取消排队"){ClearQueued();Layout();return;}
  // 本地只判断麦克风状态、置信度和停止口令。任何清晰的话都原样进入模型前台：
  // 纯聊天直接答复，动作交给原桌面 MCP 执行。低置信度保留草稿人工核对。
  if(decision=="confirm"||float.IsNaN(score)||score>1){VoiceDraft(text,"已听写 · 核对后发送");return;}
  if(correction&&ValidScore(score)&&ReviseQueued(spoken))return;
  if(correction&&(busy||key!="")&&score>=LiveRoute.Auto){
   ClearFlow();replaceKey=key;key="";LiveRequest("replace",text);return;
  }
  bool later=Regex.IsMatch(text,"^(排队|下一项)");
  if(later)text=Regex.Replace(text,@"^(排队|下一项)[，,：:\s]*","");
  if(text==""){State("请说出要排队的任务");return;}
  if(key!=""||(started!=""&&busy)||((busy||voiceQueue.Count>0)&&later)){EnqueueVoice(text,started!="");return;}
  LiveRequest(decision=="steer"?"steer":"send",text);
 }
}
