using System;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.WindowsRuntime;
using Windows.Graphics.Capture;
using Windows.Graphics.DirectX;
using Windows.Graphics.DirectX.Direct3D11;
using Windows.Graphics.Imaging;
using System.Diagnostics;

// A pool belongs to exactly one selected window and one sharing epoch.
// Do not capture a monitor, suppress the system border, or resize a stale frame.
partial class PanelApp {
 [ComImport,Guid("3628E81B-3CAC-4C60-B7F4-23CE0E0C3356"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
 interface CaptureInterop { IntPtr CreateForWindow(IntPtr hwnd,ref Guid iid); }
 [DllImport("d3d11.dll")]
 static extern int D3D11CreateDevice(IntPtr adapter,int driver,IntPtr module,uint flags,IntPtr levels,uint count,uint sdk,out IntPtr device,out int chosen,out IntPtr context);
 [DllImport("d3d11.dll")]
 static extern int CreateDirect3D11DeviceFromDXGIDevice(IntPtr dxgi,out IntPtr device);
 sealed class WindowSource:IDisposable {
  Direct3D11CaptureFramePool pool;
  GraphicsCaptureSession session;
  IDirect3DDevice device;
  GraphicsCaptureItem item;
  public int width,height;
  public IntPtr hwnd;
  public static bool Supported(){try{return GraphicsCaptureSession.IsSupported();}catch{return false;}}
  static IDirect3DDevice MakeDevice(){
   IntPtr d=IntPtr.Zero,c=IntPtr.Zero,g=IntPtr.Zero,w=IntPtr.Zero;int l;
   try{
    Marshal.ThrowExceptionForHR(D3D11CreateDevice(IntPtr.Zero,1,IntPtr.Zero,32,IntPtr.Zero,0,7,out d,out l,out c));
    var iid=new Guid("54ec77fa-1377-44e6-8c32-88fd5f44c84c");
    Marshal.ThrowExceptionForHR(Marshal.QueryInterface(d,ref iid,out g));
    Marshal.ThrowExceptionForHR(CreateDirect3D11DeviceFromDXGIDevice(g,out w));
    return (IDirect3DDevice)Marshal.GetObjectForIUnknown(w);
   }finally{foreach(var p in new[]{w,g,c,d})if(p!=IntPtr.Zero)Marshal.Release(p);}
  }
  public void Start(IntPtr h){
   hwnd=h;
   var factory=(CaptureInterop)WindowsRuntimeMarshal.GetActivationFactory(typeof(GraphicsCaptureItem));
   var iid=new Guid("79C3F95B-31F7-4EC2-A464-632EF5D30760");
   var p=factory.CreateForWindow(h,ref iid);
   try{item=(GraphicsCaptureItem)Marshal.GetObjectForIUnknown(p);}finally{Marshal.Release(p);}
   var size=item.Size;width=size.Width;height=size.Height;
   if(width<24||height<24||(long)width*height>17000000)throw new InvalidOperationException();
   device=MakeDevice();
   pool=Direct3D11CaptureFramePool.CreateFreeThreaded(device,DirectXPixelFormat.B8G8R8A8UIntNormalized,2,size);
   session=pool.CreateCaptureSession(item);
   try{session.IsCursorCaptureEnabled=false;}catch{}
   session.StartCapture();
  }
  public byte[] Read(out long age){
   age=0;
   var f=pool.TryGetNextFrame();
   if(f==null)return null;
   try{
    var n=pool.TryGetNextFrame();
    if(n!=null){f.Dispose();f=n;}
    if(f.ContentSize.Width!=width||f.ContentSize.Height!=height)throw new InvalidOperationException();
    age=(long)(Stopwatch.GetTimestamp()*1000.0/Stopwatch.Frequency-f.SystemRelativeTime.TotalMilliseconds);
    if(age< -50||age>750)return null;
    var task=SoftwareBitmap.CreateCopyFromSurfaceAsync(f.Surface,BitmapAlphaMode.Ignore);
    var clock=Stopwatch.StartNew();
    while(task.Status==Windows.Foundation.AsyncStatus.Started){
     if(clock.ElapsedMilliseconds>600){task.Cancel();throw new TimeoutException();}
     System.Threading.Thread.Sleep(1);
    }
    using(var bmp=task.GetResults()){
     if(bmp.PixelWidth!=width||bmp.PixelHeight!=height||bmp.BitmapPixelFormat!=BitmapPixelFormat.Bgra8)return null;
     var bytes=new byte[width*height*4];
     var buffer=new Windows.Storage.Streams.Buffer((uint)bytes.Length);
     bmp.CopyToBuffer(buffer);
     using(var reader=Windows.Storage.Streams.DataReader.FromBuffer(buffer))reader.ReadBytes(bytes);
     return bytes;
    }
   }finally{f.Dispose();}
  }
  public void Dispose(){
   if(session!=null){session.Dispose();session=null;}
   if(pool!=null){pool.Dispose();pool=null;}
   if(device!=null){device.Dispose();device=null;}
   item=null;
  }
 }
}
