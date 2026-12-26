using System;
using System.Collections.Generic;
using System.Text.RegularExpressions;
using System.Windows;
using System.Windows.Controls;

partial class PanelApp {
 bool liveWanted,oneQuestion;
 string boundary="";
 int retrySeconds=1;
 readonly System.Windows.Threading.DispatcherTimer reconnect=new System.Windows.Threading.DispatcherTimer();
 bool WantsStream {get{return liveWanted||oneQuestion;}}
 readonly System.Diagnostics.Stopwatch streamWatch=new System.Diagnostics.Stopwatch();
 void SetupReplies(){
  wave.Tick+=(s,e)=>{
   if(!live)return;
   if(streamWatch.ElapsedMilliseconds>(capturing?12000:25000)){LocalError("语音流无响应");return;}
   WaveTick();
  };
  reconnect.Tick+=(s,e)=>{reconnect.Stop();if(!closing&&WantsStream&&w.IsVisible&&!live)StartLive();};
  UI<Button>("ReplyMic").Click+=(s,e)=>{
   if(WantsStream||live){StopLive();return;}
   if(token==""||secure||!localOption.IsChecked)return;
   EndConversation();StopDictation();oneQuestion=true;StartLive();
  };
 }
 void RetryStream(){
  if(!WantsStream||closing||!w.IsVisible)return;
  reconnect.Interval=TimeSpan.FromSeconds(retrySeconds);
  retrySeconds=Math.Min(12,retrySeconds*2);
  reconnect.Start();
  WaveTick();State("实时语音 · 正在重连");UpdateHint();
 }
 // Acknowledge a fresh audio boundary before routing between a card and desktop commands.
 void ResetUtterance(){
  CancelAudio();RetireSpeech();
  ResetWake();
  if(!live)return;
  earlySent=candidate="";liveLast="";Partial("");
  boundary=Guid.NewGuid().ToString("N");
  try{recognizer.StandardInput.WriteLine("flush:"+boundary);}
  catch(Exception){LocalError("语音连接中断");}
 }
 void ReplyHint(string hint){
  var tip=UI<TextBlock>("VoiceHint");
  tip.Text=hint;tip.Visibility=Visibility.Visible;
 }
 static string Spoken(string raw){
  return Regex.Replace(raw??"",@"[\s，。！？、,.!?；;：:「」“”]+","").ToLowerInvariant();
 }
 static int Ordinal(string raw){
  int number;
  if(Int32.TryParse(raw,out number))return number;
  if(raw=="两")return 2;
  const string digits="零一二三四五六七八九十";
  if(raw.Length==1)return digits.IndexOf(raw[0]);
  var parts=raw.Split('十');
  if(parts.Length!=2||parts[0].Length>1||parts[1].Length>1)return -1;
  int a=parts[0]==""?1:digits.IndexOf(parts[0][0]);
  int b=parts[1]==""?0:digits.IndexOf(parts[1][0]);
  return a>0&&b>=0?a*10+b:-1;
 }
 void SpokenAnswer(string raw,float score){
  if(secure||token==""||!live||boundary!=""||speaker!=null)return;
  string t=Spoken(raw);
  if(t.Length==0)return;
  if(score<LiveRoute.Min||score>1||Single.IsNaN(score)){ReplyHint("没听清 · 请再说一次");return;}
  var box=UI<TextBox>("Free");
  if(t=="取消"||t=="取消回答"){Answer(false);return;}
  if(t=="回复"||t=="提交"||t=="确认回复"||t=="发送"){Answer(true);return;}
  if(t=="清空"||t=="重选"||t=="重新选择"){
   foreach(var o in options)o.IsChecked=false;
   box.Clear();UpdateHint();return;
  }
  if(t=="确认授权"||t=="允许一次"||t=="同意授权"){ReplyHint("请回答当前问题");return;}
  bool multi=options.Count>0&&options[0] is CheckBox;
  bool submit=t.EndsWith("并回复")||t.EndsWith("并提交");
  string choice=submit?t.Substring(0,t.Length-3):t;
  string value=Regex.Replace(choice,@"^(?:我选(?:择)?|选择|选|改选|改成|就选)","");
  var ids=new List<int>();
  for(int i=0;i<options.Count;i++){
   string label=Spoken((string)options[i].Tag);
   if(label!=""&&(label==choice||label==value))ids.Add(i);
  }
  if(ids.Count>1){ReplyHint("多个选项同名 · 请说编号");return;}
  if(ids.Count==0&&options.Count>0){
   var parts=Regex.Split(value,@"和|跟|以及|还有|加上|与|(?<=[个项])(?=第)");
   foreach(string part in parts){
    var match=Regex.Match(part,@"^第?([0-9零一二三四五六七八九十两]+)(?:个选项|个|项|条|号)?$");
    if(!match.Success){ids.Clear();break;}
    int n=Ordinal(match.Groups[1].Value);
    if(n<1||n>options.Count){ReplyHint("编号超出范围 · 请重新选择");return;}
    if(!ids.Contains(n-1))ids.Add(n-1);
   }
  }
  if(ids.Count>0){
   if(!multi&&ids.Count!=1){ReplyHint("只能选一项 · 请重说");return;}
   foreach(int i in ids)options[i].IsChecked=true;
   if((!multi||submit)&&box.Text.Trim()=="")Answer(true);
   else ReplyHint("已选择 · 说「回复」提交，或说「重选」");
   return;
  }
  var free=Regex.Match(raw,@"^(?:我的回答是|回答|回复)[：:，,\s]*(.+)$");
  if(!free.Success&&options.Count>0&&Regex.IsMatch(choice,@"^(?:我选|选择|选|改选|改成|第|就选)")){
   ReplyHint("未匹配选项 · 请说「选第二个」或「回答」加内容");return;
  }
  string answer=free.Success?free.Groups[1].Value.Trim():raw.Trim();
  if(box.Text.Trim()!=""&&box.Text!=answer){ReplyHint("已有草稿 · 说「清空」后重新回答");return;}
  box.Text=answer;
  if(free.Success&&Spoken(answer)!=""&&score>=LiveRoute.Auto)Answer(true);
  else ReplyHint("已填入回答 · 说「回复」提交，或说「清空」");
 }
}
