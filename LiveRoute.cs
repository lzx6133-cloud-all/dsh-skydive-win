using System;

// Windows event timestamps wrap every ~49 days. Count distinct presses only.
sealed class EscapePair {
 bool down,armed;
 uint first;
 public bool Observe(bool pressed,bool injected,uint time){
  if(injected)return false;
  if(!pressed){down=false;return false;}
  if(down)return false;
  down=true;
  if(armed&&unchecked(time-first)<=1000){armed=false;return true;}
  first=time;armed=true;return false;
 }
}
/// <summary>实时语音的纯判定逻辑：不碰界面、不碰进程，方便 test/live.ps1 直接编译验证。</summary>
static class LiveRoute{
 public const float Auto=0.75f,Min=0.62f;
 static readonly string[] words={"停止","停下","停一下","停停停","停","暂停","等等","等一下","等会儿","别动","不要动","别继续","不要继续","取消","取消任务","接管","算了","回来","打断","别说了"};
 static string Clean(string text){
  if(text==null)return "";
  foreach(var c in "，。！？、,.!?;；:：~～… \t\"“”'‘’")text=text.Replace(c.ToString(),"");
  return text.Trim();
 }
 public static bool IsStop(string text){
  string t=Clean(text);
  if(t.Length==0||t.Length>6)return false;
  foreach(var s in words)if(t==s)return true;
  // 只有很短的句子才按前缀算打断；“停止打开微信”这种六字句仍交给模型判断。
  if(t.Length>4)return false;
  return t.StartsWith("停止")||t.StartsWith("暂停")||t.StartsWith("停下")||t.StartsWith("别动");
 }
 public static bool IsDuplicate(string text,string last,long sinceMs,long windowMs){
  return !String.IsNullOrEmpty(text)&&Clean(text)==Clean(last)&&sinceMs>=0&&sinceMs<windowMs;
 }
 /// <summary>返回 stop / steer / send / confirm / ignore。</summary>
 public static string Decide(bool connected,bool busy,bool asking,bool speaking,string text,float score,bool duplicate){
  string t=Clean(text);
  if(t.Length==0)return "ignore";
  if(IsStop(t))return "stop";
  if(duplicate)return "ignore";
  // 授权卡片和朗读期间只用停止口令，避免回声被当成新指令。
  if(asking||speaking)return "ignore";
  if(t.Length<2||score<Min||!connected)return "confirm";
  if(busy)return "steer";
  return score>=Auto?"send":"confirm";
 }
}