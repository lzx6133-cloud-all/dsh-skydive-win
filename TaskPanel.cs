using System;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;

partial class PanelApp {
 bool compactTask,historyOpen,historyTouched;
 double turnCost,totalCost;
 int historyCount,historyErrors;
 string historyCache="";
 // desktop 是宿主唯一的电脑操控工具；历史里若出现裸工具名，换成界面用语。
 static string StepName(string label){
  return label=="desktop"?"操控电脑":label;
 }
 void ReadHistory(object state){
  var items=Arr(state,"history");
  if(items.Length==0||S(state,"sid")!=sid){historyOpen=false;historyTouched=false;}
  string cache=json.Serialize(items);
  if(cache==historyCache)return;
  historyCache=cache;
  var list=UI<StackPanel>("HistoryList");
  list.Children.Clear();historyErrors=0;historyCount=items.Length;
  // Codex 式摘要：默认只显示一行（步骤数 · 错误数 · 花费），需要时点开看最近几步。
  if(items.Length==0)historyOpen=false;
  for(int i=items.Length-1;i>=Math.Max(0,items.Length-6);i--){
   object item=items[i];
   string outcome=S(item,"outcome");
   bool failed=outcome=="error"||outcome=="stale"||outcome=="ineffective";
   if(failed)historyErrors++;
   string result=outcome=="verified"?"已验证":outcome=="delivered"?"已投递":outcome=="ineffective"?"未生效":outcome=="stale"?"已失效":outcome=="cancelled"?"已取消":failed?"出错":outcome=="returned"?"已返回":outcome=="running"?"执行中":"未确认";
   long ms;
   if(Int64.TryParse(S(item,"elapsed"),out ms)&&ms>=0)
    result="耗时 "+(ms<1000?ms+" ms":(ms/1000.0).ToString("0.0")+" s")+"  ·  "+result;
   var row=new DockPanel{Margin=new Thickness(0,3,4,3)};
   var detail=new TextBlock{Text=result,FontSize=11,VerticalAlignment=VerticalAlignment.Center,
    Foreground=failed?System.Windows.Media.Brushes.Firebrick:outcome=="running"?System.Windows.Media.Brushes.RoyalBlue:System.Windows.Media.Brushes.DimGray};
   DockPanel.SetDock(detail,Dock.Right);row.Children.Add(detail);
   string label=S(item,"number")+"   "+StepName(S(item,"label"));
   row.Children.Add(new TextBlock{Text=label,ToolTip=label,Margin=new Thickness(0,0,6,0),FontSize=12,TextTrimming=TextTrimming.CharacterEllipsis});
   list.Children.Add(row);
  }
 }
 void ToggleHistory(bool show){
   if(token!=""||historyCount==0||Guiding)return;
  historyTouched=true;
   if(show)ExpandTask();
  historyOpen=show;
  if(show)UI<ScrollViewer>("HistoryScroll").ScrollToTop();
  Layout();
 }
 void HistoryLayout(bool visible){
  bool hasCost=turnCost>0.00005;
  UI<Border>("TaskHistory").Visibility=visible&&(historyCount>0||hasCost)?Visibility.Visible:Visibility.Collapsed;
  UI<ScrollViewer>("HistoryScroll").Visibility=historyOpen&&historyCount>0?Visibility.Visible:Visibility.Collapsed;
  var toggle=UI<Button>("HistoryToggle");
  string money=hasCost?"  ·  ¥"+turnCost.ToString("0.0000",System.Globalization.CultureInfo.InvariantCulture):"";
  string err=historyErrors>0?"  ·  "+historyErrors+" 次出错":"";
  toggle.Content=historyCount>0?("步骤 "+historyCount+err+money+(historyOpen?"  ▾":"  ▸")):money.Trim();
  toggle.Foreground=historyErrors>0?System.Windows.Media.Brushes.Firebrick:(System.Windows.Media.Brush)w.FindResource("InfoText");
 }
 bool HistoryCommand(string text){
  if(text=="展开操作记录"||text=="查看操作记录"||text=="收起操作记录"){
   if(historyCount==0)State("暂无操作记录");else ToggleHistory(text!="收起操作记录");
   return true;
  }
  return false;
 }
 const string EditorKeys="Enter 发送 · Ctrl+Enter 发送并收起 · Shift+Enter 换行";
 void SetupTaskPanel(){
  UI<Button>("PauseTaskButton").Click+=(o,e)=>PauseTask("manual");
  UI<Button>("HistoryToggle").Click+=(o,e)=>ToggleHistory(!historyOpen);
  UI<Button>("ExpandTask").Click+=(o,e)=>{ExpandTask();input.Focus();};
  UI<Button>("SkipQueued").Click+=(o,e)=>{
   if(voiceQueue.Count==0)return;
   DequeueVoice();
   Layout();
  };
  input.PreviewKeyDown+=(o,e)=>{
   if(e.Key!=Key.Enter)return;
   var mods=Keyboard.Modifiers;
   if(mods!=ModifierKeys.None&&mods!=ModifierKeys.Control)return;
   e.Handled=true;
   if(!e.IsRepeat)SubmitEditor(mods==ModifierKeys.Control);
  };
  w.PreviewKeyDown+=(o,e)=>{
   if(e.Key!=Key.Escape)return;
   e.Handled=true;
   if(!e.IsRepeat)PanelEscape();
  };
 }
 void SubmitEditor(bool compact){
  // Enter while waiting for an ACK must never invoke the stop button.
  if(Pending()||key!=""||token!=""||input.Text.Trim()=="")return;
  Request("send");
  if(compact&&!Sharing&&key!=""&&action=="send"){
   compactTask=true;Layout();
  }
 }
 void ExpandTask(){
  if(!compactTask)return;
  compactTask=false;Layout();
  if(w.IsActive&&token=="")input.Focus();
 }
 void PanelEscape(){
  if(token!=""||paused||Pending()||continuous||speaker!=null){TakeOver();return;}
  if(localActive&&!live){StopLocal();SyncVoice();State("已取消听写");return;}
  if(speech!=null&&!live){Dictate();return;}
  if(input.Text.Length>0){input.Clear();State(live?"草稿已清空 · 正在听":"草稿已清空");return;}
  historyOpen=false;hideDetails=true;
  State(live||WantsStream?"实时语音仍开启 · 点击声波关闭":"就绪");
 }
 void TaskLayout(bool asking,bool welcomeOn){
  bool compact=compactTask&&!asking&&!welcomeOn&&!paused;
  UI<Button>("ExpandTask").Visibility=compact?Visibility.Visible:Visibility.Collapsed;
  bool canPause=busy&&!paused&&!asking&&!welcomeOn&&!Guiding&&runId!=""&&phase!="approval"&&phase!="question";
  var pause=UI<Button>("PauseTaskButton");
  pause.Visibility=canPause?Visibility.Visible:Visibility.Collapsed;
  pause.IsEnabled=pauseSent!=runId;
  pause.Margin=new Thickness(0,2,compact?144:87,0);
  HistoryLayout(!compact&&!welcomeOn&&!asking&&!Guiding);
  var badge=UI<Border>("Notice");
  string label=asking?(secure?"等待手动授权":"等待回答"):paused?"已暂停":compact?(busy?"执行中":"发送中"):"";
  badge.Visibility=label!=""&&!welcomeOn?Visibility.Visible:Visibility.Collapsed;
  UI<TextBlock>("NoticeLabel").Text=label;
  bool warning=paused||asking&&secure;
  badge.Background=(System.Windows.Media.Brush)w.FindResource(warning?"WarningFill":"InfoFill");
  UI<TextBlock>("NoticeLabel").Foreground=(System.Windows.Media.Brush)w.FindResource(warning?"WarningText":"InfoText");
  status.Margin=new Thickness(label==""?28:asking&&secure?118:100,5,paused?152:canPause?(compact?202:145):compact?145:UI<Button>("Take").Visibility==Visibility.Visible?88:30,5);
  var row=UI<Border>("QueuedRow");
  row.Visibility=voiceQueue.Count>0&&!welcomeOn&&!asking?Visibility.Visible:Visibility.Collapsed;
  var preview=UI<TextBlock>("QueuedText");
  preview.Text=voiceQueue.Count==0?"":"待执行 "+voiceQueue.Count+"  ·  "+voiceQueue.Peek().Replace('\n',' ').Replace('\r',' ');
  preview.ToolTip=voiceQueue.Count==0?null:String.Join(Environment.NewLine,voiceQueue.ToArray());
 }
}
