using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using System.IO;
using Drawing=System.Drawing;
using Imaging=System.Drawing.Imaging;

// Window pixels and input coordinates always use the same physical DPI space.
// PrintWindow runs only on a worker: an unresponsive app must not block Takeover.
partial class PanelApp {
 [DllImport("user32.dll")] static extern bool PrintWindow(IntPtr window,IntPtr dc,uint flags);
 [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr dpi);
 [DllImport("user32.dll")] static extern bool GetPhysicalCursorPos(out NativePoint point);
 [DllImport("user32.dll")] static extern int GetSystemMetrics(int index);
 [DllImport("user32.dll")] static extern uint SendInput(uint count,MousePacket[] packets,int size);
 [DllImport("user32.dll")] static extern bool IsWindowEnabled(IntPtr h);
 [DllImport("user32.dll")] static extern bool IsHungAppWindow(IntPtr h);
 [StructLayout(LayoutKind.Sequential)] struct NativePoint{public int x,y;}
 // INPUT with its MOUSEINPUT union member. Sequential layout includes x64 padding.
 [StructLayout(LayoutKind.Sequential)] struct MousePacket{public uint type;public MouseData mouse;}
 [StructLayout(LayoutKind.Sequential)] struct MouseData{public int dx,dy;public uint data,flags,time;public UIntPtr extra;}
 sealed class PhysicalScope:IDisposable {
  IntPtr previous;
  public PhysicalScope(){try{previous=SetThreadDpiAwarenessContext(new IntPtr(-4));}catch(EntryPointNotFoundException){}}
  public void Dispose(){if(previous!=IntPtr.Zero)SetThreadDpiAwarenessContext(previous);}
 }
 static long Millis(){return DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();}
 static bool SameRect(Bounds a,Bounds b){
  return a.left==b.left&&a.top==b.top&&a.right==b.right&&a.bottom==b.bottom;
 }
 static bool Owns(IntPtr h,uint owner){
  uint pid;
  return h!=IntPtr.Zero&&GetWindowThreadProcessId(h,out pid)!=0&&pid==owner&&IsWindowVisible(h)&&!IsIconic(h)&&IsWindowEnabled(h);
 }
 sealed class LiveFrame{
  public IntPtr window;
  public uint owner;
  public Bounds rect;
  public long at;
  public int width,height;
  public BitmapSource pixels;
  public byte[] raw;
  public string id=Guid.NewGuid().ToString("N");
  public bool Current(){
   Bounds b;
   return Owns(window,owner)&&GetWindowRect(window,out b)&&SameRect(rect,b);
  }
  public string Jpeg(){
   var enc=new JpegBitmapEncoder{QualityLevel=82};
   enc.Frames.Add(BitmapFrame.Create(pixels));
   using(var stream=new MemoryStream()){enc.Save(stream);return Convert.ToBase64String(stream.ToArray());}
  }
  public bool Inside(int x,int y){return x>=0&&y>=0&&x<width&&y<height;}
  public int X(int x){return rect.left+(int)((x+.5)*(rect.right-rect.left)/width);}
  public int Y(int y){return rect.top+(int)((y+.5)*(rect.bottom-rect.top)/height);}
  // Compare a local patch, not a full-frame hash (clocks and videos can change).
  public bool Matches(LiveFrame newer,int x,int y){
   if(newer==null||window!=newer.window||owner!=newer.owner||!SameRect(rect,newer.rect)||width!=newer.width||height!=newer.height||!Inside(x,y))return false;
   int diff=0,count=0;
   for(int v=Math.Max(0,y-12);v<=Math.Min(height-1,y+12);v+=2)
    for(int u=Math.Max(0,x-12);u<=Math.Min(width-1,x+12);u+=2){
     int k=(v*width+u)*4;
     for(int c=0;c<3;c++){diff+=Math.Abs(raw[k+c]-newer.raw[k+c]);count++;}
    }
   return diff<=count*12;
  }
 }
 static LiveFrame CaptureWindow(IntPtr h,uint pid){
  using(new PhysicalScope()){
   Bounds r;
   if(!Owns(h,pid)||IsHungAppWindow(h)||!GetWindowRect(h,out r))return null;
   int width=r.right-r.left,height=r.bottom-r.top;
   if(width<24||height<24||width>8192||height>8192||(long)width*height>17000000)return null;
   double scale=Math.Min(1,Math.Min(1152.0/width,864.0/height));
   int left=(int)Math.Round(width*scale),top=(int)Math.Round(height*scale);
   var frame=new LiveFrame{window=h,owner=pid,rect=r,at=Millis(),width=left,height=top};
   using(var full=new Drawing.Bitmap(width,height,Imaging.PixelFormat.Format32bppRgb)){
    using(var g=Drawing.Graphics.FromImage(full)){
     IntPtr dc=g.GetHdc();
     try{if(!PrintWindow(h,dc,2))return null;}finally{g.ReleaseHdc(dc);}
    }
    if(!frame.Current()||Millis()-frame.at>1200)return null;
    using(var small=new Drawing.Bitmap(left,top,Imaging.PixelFormat.Format32bppRgb)){
     using(var g=Drawing.Graphics.FromImage(small)){
      g.InterpolationMode=System.Drawing.Drawing2D.InterpolationMode.Bilinear;
      g.DrawImage(full,0,0,left,top);
     }
     var bits=small.LockBits(new Drawing.Rectangle(0,0,left,top),Imaging.ImageLockMode.ReadOnly,Imaging.PixelFormat.Format32bppRgb);
     try{
      frame.raw=new byte[left*top*4];
      Marshal.Copy(bits.Scan0,frame.raw,0,frame.raw.Length);
     }finally{small.UnlockBits(bits);}
     int bright=0;
     for(int i=0;i<frame.raw.Length;i+=68)if((frame.raw[i]|frame.raw[i+1]|frame.raw[i+2])>8&&++bright>=4)break;
     if(bright<4)return null;
     frame.pixels=BitmapSource.Create(left,top,96,96,PixelFormats.Bgr32,null,frame.raw,left*4);
     frame.pixels.Freeze();
    }
   }
   return frame;
  }
 }
 static bool Hits(IntPtr window,int x,int y){
  return GetAncestor(WindowFromPoint(((long)y<<32)|(uint)x),2)==window;
 }
 static MousePacket Packet(uint flags,int x=0,int y=0,int data=0){
  return new MousePacket{mouse=new MouseData{flags=flags,dx=x,dy=y,data=unchecked((uint)data)}};
 }
 static int AbsolutePixel(int x,int origin,int span){
  return (int)Math.Min(65535,((long)(x-origin)*65536+32768)/span);
 }
 // All down/up pairs form a single bounded batch. No free-standing hold can
 // survive a lost IPC response. Validate the complete drag path before sending.
 static string Inject(LiveFrame from,LiveFrame current,string kind,int x,int y,int x2,int y2,int ticks){
  if(from==null||current==null||Millis()-from.at>15000||Millis()-current.at>900||!from.Matches(current,x,y))return "STALE_FRAME";
  if(kind=="drag"&&!from.Matches(current,x2,y2))return "STALE_FRAME";
  if(kind=="scroll"&&(ticks==0||ticks>8||ticks< -8))return "BAD_POINT";
  using(new PhysicalScope()){
   if(!from.Current()||GetForegroundWindow()!=from.window)return "WINDOW_CHANGED";
   foreach(int code in new[]{1,2,4,5,6,16,17,18,91,92})if(GetAsyncKeyState(code)<0)return "USER_INPUT";
   int l=GetSystemMetrics(76),t=GetSystemMetrics(77),w=GetSystemMetrics(78),h=GetSystemMetrics(79);
   var inputs=new List<MousePacket>();
   int ax=from.X(x),ay=from.Y(y),bx=kind=="drag"?from.X(x2):ax,by=kind=="drag"?from.Y(y2):ay;
   int steps=Math.Max(Math.Abs(bx-ax),Math.Abs(by-ay));
   for(int i=0;i<=steps;i++){
    int px=ax+(bx-ax)*i/Math.Max(1,steps),py=ay+(by-ay)*i/Math.Max(1,steps);
    if(px<l||py<t||px>=l+w||py>=t+h||!Hits(from.window,px,py))return "OCCLUDED";
    if(i==0||i==steps||i%Math.Max(1,steps/24)==0)
     inputs.Add(Packet(0xC001,AbsolutePixel(px,l,w),AbsolutePixel(py,t,h)));
    if(i==0&&kind=="drag")inputs.Add(Packet(2));
   }
   switch(kind){
    case "move":break;
    case "drag":inputs.Add(Packet(4));break;
    case "right_click":inputs.Add(Packet(8));inputs.Add(Packet(16));break;
    case "double_click":inputs.Add(Packet(2));inputs.Add(Packet(4));goto case "click";
    case "click":inputs.Add(Packet(2));inputs.Add(Packet(4));break;
    case "scroll":inputs.Add(Packet(0x800,0,0,120*ticks));break;
    default:return "BAD_GESTURE";
   }
   if(GetForegroundWindow()!=from.window||!from.Current())return "WINDOW_CHANGED";
   int size=Marshal.SizeOf(typeof(MousePacket));
   uint sent=SendInput((uint)inputs.Count,inputs.ToArray(),size);
   if(sent!=inputs.Count){
    if(sent>0&&(kind=="drag"||kind.Contains("click")))SendInput(1,new[]{Packet(kind=="right_click"?16u:4u)},size);
    return "DELIVERY_UNCERTAIN";
   }
   return "";
  }
 }
}
