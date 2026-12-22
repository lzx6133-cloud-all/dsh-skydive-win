using System;
using System.IO;
using System.Collections.Generic;
using System.Text.RegularExpressions;
using System.Windows.Controls;

partial class PanelApp {
 readonly Queue<string> voiceQueue=new Queue<string>();
 MenuItem wakeOnly,earlyMode;
 string replaceKey="",earlySent="",candidate="";
 static readonly Regex wakeWord=new Regex(@"^\s*大\s*肥\s*[鱼魚于雨余][\s，,。！!？?、：:．.]*");
 static readonly Regex opening=new Regex(@"^(?:请|帮我|请帮我)?打开(?:微信|浏览器|计算器|记事本|文件资源管理器|画图|设置|日历|时钟|酷狗音乐|网易云音乐|QQ|Chrome|Edge)(?=$|然后|接着|再|并且)",RegexOptions.IgnoreCase);
 static readonly Regex intentWord=new Regex(@"^(?:请|帮我|给我|麻烦|你能|你可以|我要|我想|打开|启动|切换|回桌面|回到|返回|进入|显示|隐藏|退出|关闭|点击|单击|双击|按下|按住|滚动|滑动|上滑|下滑|翻页|放大|缩小|最小化|最大化|移动|拖动|选中|选择|找到|查找|搜索|搜一下|查询|查看|读取|识别|复制|粘贴|输入|填写|新建|创建|整理|保存|修改|删除|清空|发送|播放|停止|继续|截屏|截图|看一下|看看|把|将|用.+(?:打开|搜索)|在.+(?:打开|搜索|找到|输入)|然后|再|接着|并且|顺便|同时|补充|改成|改为|不对|不是|排队|下一步|下一项|取消排队|open\b|click\b|search\b|start\b|show\b|type\b|next\b)",RegexOptions.IgnoreCase);
 // 自由语音不要求「动词开头」：只要句子里带了明确的动作词就当指令，
 // 所以「在这个浏览器里面新开一个对话窗口」也能进来；纯粹闲聊仍然挡在外面。
 static readonly Regex actionAnywhere=new Regex(@"(新开|开一个|开个|打开|关闭|关掉|关一下|启动|切换|切回|切到|退出|最小化|最大化|放大|缩小|刷新|重新加载|登录|下单|购买|付款|支付|发送|回复|删除|删掉|清空|保存|另存为|复制|粘贴|剪切|输入|填写|搜索|搜一下|查一下|查一查|查询|查看|看一下|看看|播放|暂停|停止|继续|截屏|截图|点击|点一下|点开|双击|右键|拖动|滚动|滑动|上滑|下滑|翻页|选中|选择|找到|查找|整理|排序|新建|创建|修改|改成|改为|重命名|下载|上传|安装|卸载|重启|返回|进入|显示|隐藏|收起|展开|定位到|定位|朗读|念一下|读一下|总结|翻译|解释|压缩|解压|备份|同步|调整|开启|禁用|启用)");
 static bool HasIntent(string text){return intentWord.IsMatch(text)||actionAnywhere.IsMatch(text);}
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
  earlyMode=new MenuItem{Header="稳定后提前打开常用应用",IsCheckable=true,IsChecked=true,ToolTip="仅实时语音，连续两次识别出同一打开指令时提前发送"};
  wakeOnly=new MenuItem{Header="嘈杂环境 · 先说「大肥鱼」",IsCheckable=true,ToolTip="可以连说，也可先说大肥鱼，5 秒内接着说指令或回答。停止口令除外"};
  menu.Items.Add(earlyMode);menu.Items.Add(wakeOnly);
  LoadFlowOptions();
  earlyMode.Click+=(o,e)=>{candidate="";SaveFlowOptions();};
  wakeOnly.Click+=(o,e)=>{ResetWake();ResetUtterance();State(wakeOnly.IsChecked?"唤醒词已开启 · 先说大肥鱼":"自由语音");SaveFlowOptions();};
 }
 DateTime wakeUntil;
 bool wakeStarted;
 bool Awake {get{return wakeStarted||DateTime.UtcNow<wakeUntil;}}
 void ResetWake(){wakeUntil=DateTime.MinValue;wakeStarted=false;}
 void WakeHint(string message){
  if(token=="")State(message);else if(!secure)ReplyHint(message);
 }
 void ClearFlow(){ResetWake();voiceQueue.Clear();earlySent="";candidate="";}
 bool RequireWake {get{return wakeOnly!=null&&wakeOnly.IsChecked;}}
 void PreviewVoice(string text){
  if(!live||!liveWanted||!earlyMode.IsChecked||earlySent!=""||busy||paused||token!=""||key!=""||sid==""||Guiding||speaker!=null||voiceQueue.Count>0||input.Text.Trim()!="")return;
  if(RequireWake&&!Awake&&!wakeWord.IsMatch(text)){candidate="";return;}
  var prefix=opening.Match(Spoken(wakeWord.Replace(text,"")));
  if(!prefix.Success){candidate="";return;}
  if(candidate!=prefix.Value){candidate=prefix.Value;return;}
  if(LiveRoute.IsDuplicate(candidate,liveLast,DateTime.UtcNow.Ticks/TimeSpan.TicksPerMillisecond-liveAt,6000))return;
  earlySent=candidate;LiveRequest("send",candidate);
 }
 void VoiceDraft(string text,string label){
  writingVoice=true;
  try{if(input.Text.Length==0)input.Text=text;else if(input.Text!=text)input.AppendText(" "+text);input.CaretIndex=input.Text.Length;}
  finally{writingVoice=false;}
  State(label);
 }
 void EnqueueVoice(string text){
  if(voiceQueue.Count>=5){VoiceDraft(text,"队列已满 · 请核对草稿");return;}
  if(!voiceQueue.Contains(text))voiceQueue.Enqueue(text);
  Layout();
 }
 void NextVoice(){
  if(voiceQueue.Count==0||!liveWanted||!live||busy||paused||key!=""||token!=""||Guiding||sid==""||phase!="done")return;
  LiveRequest("send",voiceQueue.Dequeue());
 }
 void RouteVoice(string text,float score){
  string started=earlySent;candidate=earlySent="";
  // SenseVoice can join nearby speech with punctuation even when VAD never went silent.
  var parts=Regex.Split(text,@"[，,。！？!?]+\s*",RegexOptions.None);
  if(parts.Length>1&&opening.IsMatch(Spoken(parts[0]))&&opening.Match(Spoken(parts[0])).Length==Spoken(parts[0]).Length){
   string extra=parts[1].Trim();
   if(LiveRoute.IsStop(extra))text=extra;
   else if(extra!=""&&!intentWord.IsMatch(extra)&&!Regex.IsMatch(extra,"^(并|帮|先|去|不要|别|但|等|只|让|看|找|搜|点|发|登录|进入|定位)"))text=parts[0];
  }
  string spoken=Spoken(text);
  bool correction=Regex.IsMatch(spoken,"^(不对|改成|改为|不是)");
  if(started!=""&&!correction&&!LiveRoute.IsStop(text)){
   if(spoken==started)return;
   if(!spoken.StartsWith(started,StringComparison.Ordinal)){VoiceDraft(text,"识别有变化 · 请核对");return;}
   string tail=spoken.Substring(started.Length);
   if(!Regex.IsMatch(tail,"^(然后|再|接着|并且|不对|改成|改为|不是)")){State("已忽略未确认的尾音");return;}
   text=Regex.Replace(text,@"^.*?(?=然后|再|接着|并且|不对|改成|改为|不是)","");
   spoken=tail;correction=Regex.IsMatch(tail,"^(不对|改成|改为|不是)");
  }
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
  if(spoken=="取消排队"){voiceQueue.Clear();Layout();return;}
  // 实时语音只执行带操作意图的话（README 2.7.1）：自由语音不再强求「动词开头」，
  // 句中出现动作词也算；但「今天天气很好」这类闲聊不能当指令发出去。
  // 识别分低的已经在上一步走了 confirm（落草稿），不会误执行。
  if(!HasIntent(text)){
    State(RequireWake?"不像指令 · 已听到「"+text+"」":"未识别为指令 · 继续听");return;
  }
  if(decision=="confirm"||float.IsNaN(score)||score>1){VoiceDraft(text,"已听写 · 核对后发送");return;}
  if(correction&&(busy||key!="")&&score>=LiveRoute.Auto){
   ClearFlow();replaceKey=key;key="";LiveRequest("replace",text);return;
  }
  bool later=Regex.IsMatch(text,"^(排队|下一项)");
  if(later)text=Regex.Replace(text,@"^(排队|下一项)[，,：:\s]*","");
  if(text==""){State("请说出要排队的任务");return;}
  if(key!=""||((busy||voiceQueue.Count>0)&&later)){EnqueueVoice(text);return;}
  LiveRequest(decision=="steer"?"steer":"send",text);
 }
}
