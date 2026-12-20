$ErrorActionPreference='Stop'
# ASCII-only on purpose: Windows PowerShell 5.1 reads BOM-less scripts as ANSI.
$source=Get-Content "$PSScriptRoot\..\VoicePolicy.cs" -Raw -Encoding UTF8
Add-Type ($source + @"
public static class VoiceTests {
 static string U(int[] c){var s="";foreach(var x in c)s+=char.ConvertFromUtf32(x);return s;}
 public static void Run() {
    var deny=new[]{U(new[]{0x4E0D,0x5141,0x8BB8}),U(new[]{0x4E0D,0x540C,0x610F}),U(new[]{0x62D2,0x7EDD}),U(new[]{0x4E0D,0x6388,0x6743})};
    foreach(string s in deny)
      if(VoicePolicy.Decide(s,1,true,true,true)!=false)throw new Exception(s);
    var other=new[]{U(new[]{0x5141,0x8BB8}),U(new[]{0x540C,0x610F}),U(new[]{0x597D}),U(new[]{0x786E,0x8BA4}),U(new[]{0x4E0D,0x8981,0x786E,0x8BA4,0x6388,0x6743}),U(new[]{0x786E,0x8BA4,0x6388,0x6743,0x5417})};
    foreach(string s in other)
      if(VoicePolicy.Decide(s,1,true,true,true)!=null)throw new Exception(s);
    if(!VoicePolicy.CanSend("go","go",0.9f,true,true)
       || VoicePolicy.CanSend("edit","go",1,true,true)
       || VoicePolicy.CanSend("go","go",0.7f,true,true)
       || VoicePolicy.CanSend("go","go",1,false,true)
       || VoicePolicy.CanSend("go","go",1,true,false)
       || VoicePolicy.CanSend("","",1,true,true)
       || VoicePolicy.CanSend(VoicePolicy.Grant,VoicePolicy.Grant,1,true,true)
       || VoicePolicy.CanSend(deny[0],deny[0],1,true,true))throw new Exception("continuous");
    var grant=U(new[]{0x786E,0x8BA4,0x6388,0x6743});
    for(int i=0;i<16;i++){
      bool a=(i&1)!=0,b=(i&2)!=0,c=(i&4)!=0,d=(i&8)!=0;
      if((VoicePolicy.Decide(grant,d?0.91f:0.89f,a,b,c)==true)!=(i==15))throw new Exception("grant "+i);
      if(VoicePolicy.ShouldListen(a,b,c,d)!=(i==3))throw new Exception("listen "+i);
    }
 }
}
"@)
[VoiceTests]::Run()
'Voice policy 50 checks OK'
