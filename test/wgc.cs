using System;
using System.Windows.Forms;
using System.Drawing;
using System.Diagnostics;
using System.Threading;
partial class PanelApp{
 [STAThread] public static void Main(){
  if(!WindowSource.Supported()){Console.WriteLine("WGC unavailable");return;}
  using(var win=new Form{FormBorderStyle=FormBorderStyle.None,BackColor=Color.RoyalBlue,Width=960,Height=540,Text="Skydive WGC test",ShowInTaskbar=false}){
   win.Show();Application.DoEvents();
   var hwnd=win.Handle;
   Exception failure=null;bool finished=false;
   var thread=new Thread(()=>{
    try{
     using(var cap=new WindowSource()){
      cap.Start(hwnd);long age;
      var timer=Stopwatch.StartNew();int count=0;
      var lat=new System.Collections.Generic.List<double>();
      while(timer.ElapsedMilliseconds<6000&&count<20){
       var watch=Stopwatch.StartNew();var bytes=cap.Read(out age);
       if(bytes!=null){
        int k=bytes.Length/2+480*4;
        if(bytes[k]<155||bytes[k+2]>135)throw new Exception("unexpected color");
        lat.Add(watch.Elapsed.TotalMilliseconds);count++;
       }
       Thread.Sleep(10);
      }
      if(count==0)throw new Exception("no WGC frames");
      lat.Sort();Console.WriteLine("WGC "+cap.width+"x"+cap.height+" frames="+count+" p50 read ms="+lat[count/2].ToString("F2"));
     }
    }catch(Exception e){failure=e;}finally{System.Threading.Volatile.Write(ref finished,true);}
   });
   thread.IsBackground=true;thread.Start();
   var wait=Stopwatch.StartNew();int toggle=0;
   while(!System.Threading.Volatile.Read(ref finished)&&wait.ElapsedMilliseconds<10000){
    win.BackColor=(toggle++%2==1)?Color.RoyalBlue:Color.DodgerBlue;Application.DoEvents();Thread.Sleep(35);
   }
   if(failure!=null){Console.Error.WriteLine(failure);Environment.ExitCode=1;}
   if(!finished)Environment.ExitCode=2;
  }
 }
}
