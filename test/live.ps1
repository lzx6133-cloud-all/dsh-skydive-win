$ErrorActionPreference='Stop'
# ASCII-only on purpose: Windows PowerShell 5.1 reads BOM-less scripts as ANSI.
$source=Get-Content "$PSScriptRoot\..\LiveRoute.cs" -Raw -Encoding UTF8
Add-Type ($source + @"
public static class LiveTests {
 static string U(int[] c){var s="";foreach(var x in c)s+=char.ConvertFromUtf32(x);return s;}
 public static void Run() {
    string stop1=U(new[]{0x505C,0x6B62});            // stop
    string stop2=U(new[]{0x505C,0x4E0B});            // stop-down
    string wait1=U(new[]{0x7B49,0x4E00,0x4E0B});      // hold on
    string never=U(new[]{0x7B97,0x4E86});            // forget it
    string dont=U(new[]{0x522B,0x52A8});             // do not move
    string open=U(new[]{0x6253,0x5F00,0x5FAE,0x4FE1}); // open wechat
    foreach(string s in new[]{stop1,stop2,wait1,never,dont})
      if(!LiveRoute.IsStop(s))throw new Exception("stop-word missed: "+s);
    if(LiveRoute.IsStop(open))throw new Exception("normal sentence treated as stop");
    if(LiveRoute.IsStop(stop1+open))throw new Exception("long sentence treated as stop");
    if(LiveRoute.IsStop(""))throw new Exception("empty treated as stop");
    var pair=new EscapePair();
    if(pair.Observe(true,false,1)||pair.Observe(true,false,30))throw new Exception("held Esc");
    pair.Observe(false,false,50);
    if(pair.Observe(true,true,80))throw new Exception("injected Esc");
    if(!pair.Observe(true,false,1001))throw new Exception("double Esc boundary");
    pair.Observe(false,false,1010);
    if(pair.Observe(true,false,1200))throw new Exception("triple Esc");
    pair.Observe(false,false,1250);
    if(pair.Observe(true,false,2201))throw new Exception("late Esc");
    pair=new EscapePair();
    pair.Observe(true,false,uint.MaxValue-100);
    pair.Observe(false,false,uint.MaxValue-50);
    if(!pair.Observe(true,false,200))throw new Exception("tick wrap");
    if(!LiveRoute.IsDuplicate(open+"!",open+".",10,6000))throw new Exception("punctuation");
    // 6 秒内同一句只执行一次
    if(!LiveRoute.IsDuplicate("x","x",100,6000))throw new Exception("dup missed");
    if(LiveRoute.IsDuplicate("x","x",6000,6000))throw new Exception("dup window too wide");
    if(LiveRoute.IsDuplicate("y","x",100,6000))throw new Exception("different text marked dup");
    // 打断必须压过授权卡片和朗读，优先级高于一切
    if(LiveRoute.Decide(true,true,true,true,stop1,1,false)!="stop")throw new Exception("stop preempted");
    if(LiveRoute.Decide(true,false,false,false,open,0.9f,false)!="send")throw new Exception("idle should send");
    if(LiveRoute.Decide(true,true,false,false,open,0.9f,false)!="steer")throw new Exception("busy should steer");
    if(LiveRoute.Decide(true,true,false,false,open,0.9f,true)!="ignore")throw new Exception("dup should be ignored");
    if(LiveRoute.Decide(true,false,true,false,open,0.9f,false)!="ignore")throw new Exception("approval card should mute speech");
    if(LiveRoute.Decide(true,false,false,true,open,0.9f,false)!="ignore")throw new Exception("speaking should mute speech");
    if(LiveRoute.Decide(true,false,false,false,open,0.4f,false)!="confirm")throw new Exception("low score should confirm");
    if(LiveRoute.Decide(false,false,false,false,open,0.9f,false)!="confirm")throw new Exception("offline should confirm");
    if(LiveRoute.Decide(true,false,false,false,"a",1,false)!="confirm")throw new Exception("one char should confirm");
    // 空闲低分但同一句重复：不重复执行
    if(LiveRoute.Decide(true,false,false,false,open,0.9f,true)!="ignore")throw new Exception("dup before score");
    // 半句不许早发：只有确认过的完整句子才允许 steer/send
    for(int i=0;i<64;i++){
      bool busy=(i&1)!=0,asking=(i&2)!=0,speaking=(i&4)!=0;
      string want=asking||speaking?"ignore":busy?"steer":"send";
      if(LiveRoute.Decide(true,busy,asking,speaking,open,0.9f,false)!=want)throw new Exception("matrix "+i);
    }
 }
}
"@)
[LiveTests]::Run()
'Live routing and double Esc OK'