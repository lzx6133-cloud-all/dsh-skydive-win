using System;
using System.Diagnostics;
using System.Reflection;
using System.Threading;
using System.Windows.Forms;
using System.Drawing;
using System.Collections.Generic;
class VisualBench {
 class Fixture:Form{
  public Fixture(){FormBorderStyle=FormBorderStyle.None;ShowInTaskbar=false;Size=new Size(960,540);Text="Skydive visual benchmark";StartPosition=FormStartPosition.Manual;Location=new Point(10,30);}
  protected override bool ShowWithoutActivation{get{return true;}}
  protected override void OnPaint(PaintEventArgs e){
   e.Graphics.Clear(Color.RoyalBlue);
   for(int i=0;i<25;i++)e.Graphics.DrawString("Sky Test 12345678 / 2026      /     Simple text",SystemFonts.DefaultFont,Brushes.White,5,i*21);
  }
 }
 static string P(List<double> t){t.Sort();return string.Format("{0:F2}/{1:F2}",t[(t.Count-1)/2],t[(int)Math.Ceiling(t.Count*.95)-1]);}
 [STAThread]static void Main(string[] args){
  var t=Assembly.LoadFrom(args[0]).GetType("PanelApp");
  var cap=t.GetMethod("CaptureWindow",BindingFlags.NonPublic|BindingFlags.Static);
  var f=cap.ReturnType;
  var jpeg=f.GetMethod("Jpeg");var changed=f.GetMethod("Changed");
  var raw=f.GetField("raw"); var r=new Random(370);
  var waits=new List<double>();var encs=new List<double>();var repeated=new List<double>();
  using(var win=new Fixture()){
   win.Show();Application.DoEvents();
   var h=win.Handle; var pid=(uint)Process.GetCurrentProcess().Id;
   var watch=Stopwatch.StartNew();object frame=null;int bytes=0;
   for(int i=-5;i<40;i++){
    Application.DoEvents();watch.Restart();
    frame=cap.Invoke(null,new object[]{h,pid});watch.Stop();
    if(frame==null)throw new Exception("capture failed");
    if(i>=0)waits.Add(watch.Elapsed.TotalMilliseconds);
    watch.Restart();var data=(string)jpeg.Invoke(frame,null);watch.Stop();
    if(i>=0)encs.Add(watch.Elapsed.TotalMilliseconds);
    bytes=Convert.FromBase64String(data).Length;
    watch.Restart();var again=(string)jpeg.Invoke(frame,null);watch.Stop();
    if(i>=0)repeated.Add(watch.Elapsed.TotalMilliseconds);
    if(data!=again)throw new Exception("inconsistent");
   }
   int w=(int)f.GetField("width").GetValue(frame),height=(int)f.GetField("height").GetValue(frame);
   var other=cap.Invoke(null,new object[]{h,pid});var a=(byte[])raw.GetValue(frame);var b=(byte[])raw.GetValue(other);
   Console.WriteLine("N=40 p50/p95 ms capture={0} jpeg={1} repeat={2} bytes={3} size={4}x{5}",P(waits),P(encs),P(repeated),bytes,w,height);
   foreach(int size in new[]{0,4,12,24,48}){
    int found=0,rejected=0;
    var matches=f.GetMethod("Matches");
    for(int i=0;i<100;i++){
     Buffer.BlockCopy(a,0,b,0,a.Length);
     int x=r.Next(w-size),y=r.Next(height-size);
     if(size==0){for(int j=0;j<100;j++)b[r.Next(b.Length)]^=3;}
     for(int dy=y;dy<y+size;dy++)for(int dx=x;dx<x+size;dx++)
      for(int c=0;c<3;c++)b[(dy*w+dx)*4+c]^=255;
     if((bool)changed.Invoke(frame,new[]{other}))found++;
     if(!(bool)matches.Invoke(frame,new object[]{other,x+size/2,y+size/2}))rejected++;
    }
    Console.WriteLine("patch={0} positive={1}/100 rejected={2}/100",size,found,rejected);
    if(args.Length>1&&((size>=4&&(found!=100||rejected!=100))||(size==0&&(found!=0||rejected!=0))))throw new Exception("detection regression");
   }
  }
 }
}
