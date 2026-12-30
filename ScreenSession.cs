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
  public BitmapSource detail;
  public string backend="PrintWindow";
  public long captureMs;
  string cached;
  public int quality=82;
  public int offsetX,offsetY,regionWidth,regionHeight;
  public BitmapSource image;
  public byte[] raw;
  public string id=Guid.NewGuid().ToString("N");
  public bool Current(){
   Bounds b;
   return Owns(window,owner)&&GetWindowRect(window,out b)&&SameRect(rect,b);
  }
  public string Jpeg(){
   if(cached!=null)return cached;
   var enc=new JpegBitmapEncoder{QualityLevel=quality};
   enc.Frames.Add(BitmapFrame.Create(image??pixels));
   using(var stream=new MemoryStream()){enc.Save(stream);cached=Convert.ToBase64String(stream.ToArray());return cached;}
  }
  public LiveFrame Ticket(int x,int y,int rw,int rh,bool compact){
   var proof=(LiveFrame)MemberwiseClone();
   proof.id=Guid.NewGuid().ToString("N");
   proof.image=pixels;proof.regionWidth=width;proof.regionHeight=height;
   if(rw>0){
    if(x<0||y<0||rh<1||rw>width||rh>height||x>width-rw||y>height-rh)return null;
    var source=detail??pixels;
    int l=x*source.PixelWidth/width,t=y*source.PixelHeight/height;
    int r=(x+rw)*source.PixelWidth/width,b=(y+rh)*source.PixelHeight/height;
    var crop=new CroppedBitmap(source,new System.Windows.Int32Rect(l,t,r-l,b-t));crop.Freeze();
    proof.image=crop;proof.quality=93;proof.cached=null;
    proof.offsetX=x;proof.offsetY=y;proof.regionWidth=rw;proof.regionHeight=rh;
   }else if(compact){proof.quality=68;proof.cached=null;}
   double scale=Math.Min(1.0,Math.Min((compact?800.0:1152.0)/proof.image.PixelWidth,(compact?600.0:864.0)/proof.image.PixelHeight));
   if(scale<1){
    var small=new TransformedBitmap(proof.image,new ScaleTransform(scale,scale));small.Freeze();proof.image=small;proof.cached=null;
   }
   return proof;
  }
  public bool Map(ref int x,ref int y){
   if(image==null)return Inside(x,y);
   if(x<0||y<0||x>=image.PixelWidth||y>=image.PixelHeight)return false;
   x=offsetX+(int)((x+.5)*regionWidth/image.PixelWidth);
   y=offsetY+(int)((y+.5)*regionHeight/image.PixelHeight);
   return Inside(x,y);
  }
  public bool Inside(int x,int y){return x>=0&&y>=0&&x<width&&y<height;}
  // A coarse change signal for scheduling, never proof of business success.
  public bool Changed(LiveFrame other){
   return ChangedRegion(other,0,0,width-1,height-1);
  }
  public bool ChangedRegion(LiveFrame other,int l,int t,int r,int b){
   if(other==null||other.window!=window||owner!=other.owner||!SameRect(rect,other.rect)||width!=other.width||height!=other.height)return true;
   // Small buttons shouldn't disappear in a percentage of a large desktop.
   for(int y=t;y<=b;y+=4)for(int x=l;x<=r;x+=4){
    int k=(y*width+x)*4;
    if(PixelDelta(other,k)>72){
     for(int dy=-1;dy<=1;dy++)for(int dx=-1;dx<=1;dx++){
      if((dx==0&&dy==0)||x+dx<l||y+dy<t||x+dx>r||y+dy>b)continue;
      if(PixelDelta(other,k+(dy*width+dx)*4)>72)return true;
     }
    }
   }
   return false;
  }
  int PixelDelta(LiveFrame other,int k){
   return Math.Abs(raw[k]-other.raw[k])+Math.Abs(raw[k+1]-other.raw[k+1])+Math.Abs(raw[k+2]-other.raw[k+2]);
  }
  public int X(int x){return rect.left+(int)((x+.5)*(rect.right-rect.left)/width);}
  public int Y(int y){return rect.top+(int)((y+.5)*(rect.bottom-rect.top)/height);}
  // Compare a local patch, not a full-frame hash (clocks and videos can change).
  public bool Matches(LiveFrame newer,int x,int y){
   if(newer==null||window!=newer.window||owner!=newer.owner||!SameRect(rect,newer.rect)||width!=newer.width||height!=newer.height||!Inside(x,y))return false;
   // A small changed target can disappear in the average over the larger patch.
   int strong=0;
   for(int j=Math.Max(0,y-2);j<=Math.Min(height-1,y+2);j++)
    for(int i=Math.Max(0,x-2);i<=Math.Min(width-1,x+2);i++)
     if(PixelDelta(newer,(j*width+i)*4)>120&&++strong>=4)return false;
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
  return CapturePixels(h,pid,null,false);
 }
 static LiveFrame CapturePixels(IntPtr h,uint pid,WindowSource source,bool detail){
  using(new PhysicalScope()){
   Bounds r;
   if(!Owns(h,pid)||IsHungAppWindow(h)||!GetWindowRect(h,out r))return null;
   int width=r.right-r.left,height=r.bottom-r.top;
   if(width<24||height<24||width>8192||height>8192||(long)width*height>17000000)return null;
   double scale=Math.Min(1,Math.Min(1152.0/width,864.0/height));
   int left=(int)Math.Round(width*scale),top=(int)Math.Round(height*scale);
   var frame=new LiveFrame{window=h,owner=pid,rect=r,at=Millis(),width=left,height=top};
   byte[] direct=null;
   if(source!=null&&source.width==width&&source.height==height&&source.hwnd==h){
    long age;direct=source.Read(out age);
    if(direct!=null){frame.backend="WGC";frame.at-=Math.Max(0,age);}
   }
   using(var full=new Drawing.Bitmap(width,height,Imaging.PixelFormat.Format32bppRgb)){
    if(direct!=null){
     var lockBits=full.LockBits(new Drawing.Rectangle(0,0,width,height),Imaging.ImageLockMode.WriteOnly,Imaging.PixelFormat.Format32bppRgb);
     try{Marshal.Copy(direct,0,lockBits.Scan0,direct.Length);}finally{full.UnlockBits(lockBits);}
    }else using(var g=Drawing.Graphics.FromImage(full)){
     IntPtr dc=g.GetHdc();
     try{if(!PrintWindow(h,dc,2))return null;}finally{g.ReleaseHdc(dc);}
    }
    if(!frame.Current()||Millis()-frame.at>1200)return null;
    if(detail&&scale<1&&(long)width*height<=8500000){
     var src=full.LockBits(new Drawing.Rectangle(0,0,width,height),Imaging.ImageLockMode.ReadOnly,Imaging.PixelFormat.Format32bppRgb);
     try{frame.detail=BitmapSource.Create(width,height,96,96,PixelFormats.Bgr32,null,src.Scan0,src.Stride*height,src.Stride);frame.detail.Freeze();}
     finally{full.UnlockBits(src);}
    }
    using(var resized=scale<1?new Drawing.Bitmap(left,top,Imaging.PixelFormat.Format32bppRgb):null){
     var small=resized??full;
     if(resized!=null)using(var g=Drawing.Graphics.FromImage(small)){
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
   frame.captureMs=Millis()-frame.at;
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
