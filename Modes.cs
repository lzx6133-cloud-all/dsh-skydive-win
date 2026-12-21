using System;
using System.IO;
using System.Linq;
using System.Diagnostics;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Automation;
using System.Windows.Interop;
using System.Windows.Media;
using System.Windows.Threading;
using System.Collections.Generic;
using System.Runtime.InteropServices;

partial class PanelApp {
 MenuItem fastMode,mouseMode,guideMenu,noteMenu;
 string appName="",note="",appPath="";
 IntPtr guideWindow;
 bool Guiding {get{return guideWindow!=IntPtr.Zero;}}
 bool Fast {get{return fastMode!=null&&fastMode.IsChecked;}}
 string NotesFile {get{return Path.Combine(asrHome,"application-notes.json");}}
 Dictionary<string,string> ReadNotes(){
  if(!File.Exists(NotesFile))return new Dictionary<string,string>();
  return json.Deserialize<Dictionary<string,string>>(File.ReadAllText(NotesFile));
 }
 void SetupModes(ContextMenu menu){
  menu.Items.Add(new Separator());
  mouseMode=new MenuItem{Header="鼠标接管 · 移动或点击时停止任务",IsCheckable=true};
  fastMode=new MenuItem{Header="简单指令优先快速模型",IsCheckable=true,ToolTip="仅选择当前服务商已配置的 Flash、Mini、Lite 或 Turbo 模型"};
  guideMenu=new MenuItem{Header="只读引导 · 选择窗口"};
  noteMenu=new MenuItem{Header="应用偏好 · 选择并编辑"};
  foreach(var item in new[]{mouseMode,fastMode,guideMenu,noteMenu})menu.Items.Add(item);
  mouseMode.Click+=(o,e)=>Layout();
  menu.Opened+=(o,e)=>{
   bool idle=!WantsStream&&!Pending()&&key==""&&token==""&&!Dictating()&&!continuous;
   guideMenu.IsEnabled=noteMenu.IsEnabled=idle;
   if(!idle)return;
   guideMenu.Items.Clear();noteMenu.Items.Clear();
   var off=new MenuItem{Header="退出引导 · 恢复自动操作",IsEnabled=Guiding};
   off.Click+=(a,b)=>SelectApp(IntPtr.Zero,"",false);
   guideMenu.Items.Add(off);
   var clear=new MenuItem{Header="本次不使用偏好",IsEnabled=note!=""};
   clear.Click+=(a,b)=>{note="";noteMenu.Header="应用偏好 · 选择并编辑";State("已停用本次偏好");};
   noteMenu.Items.Add(clear);
   int ownId;using(var own=Process.GetCurrentProcess())ownId=own.Id;
   foreach(var p in Process.GetProcesses()){
    using(p)try{
     var h=p.MainWindowHandle;
     if(h==IntPtr.Zero||p.Id==ownId||!IsWindowVisible(h)||IsIconic(h))continue;
     var path=p.MainModule.FileName;
     var title=p.MainWindowTitle;
     var name=Path.GetFileNameWithoutExtension(path)+"  ·  "+title.Substring(0,Math.Min(32,title.Length));
     var g=new MenuItem{Header=name};var n=new MenuItem{Header=name,IsEnabled=!Guiding||guideWindow==h};
     g.Click+=(a,b)=>SelectApp(h,path,true);n.Click+=(a,b)=>EditNote(h,path);
     guideMenu.Items.Add(g);noteMenu.Items.Add(n);
    }catch(Exception){}
   }
  };
 }
 void SelectApp(IntPtr h,string path,bool guide){
  if(Pending()||key!=""||Dictating()||continuous)return;
  if(guide&&MessageBox.Show(w,"每次发送会把所选窗口的可见按钮、菜单和标签名称及对应偏好发给当前模型。不会截图或执行动作。仅选择可分享的窗口。","启用只读引导",MessageBoxButton.OKCancel,MessageBoxImage.Information)!=MessageBoxResult.OK)return;
  CloseRing();
  guideWindow=guide?h:IntPtr.Zero;appPath=path;appName=Path.GetFileName(path);note="";
  try{string saved;if(path!=""&&ReadNotes().TryGetValue(path,out saved))note=saved;}catch{State("偏好读取失败");}
  guideMenu.Header=guide?"只读引导 · "+appName:"只读引导 · 选择窗口";
  noteMenu.Header=note!=""?"使用偏好 · "+appName:"应用偏好 · 选择并编辑";
  UI<Button>("Live").IsEnabled=!guide;
  Show("");State(guide?"输入目标，按 Enter 获取下一步":"自动操作 · "+(note!=""?"使用 "+appName+" 偏好":"就绪"));
 }
 void EditNote(IntPtr handle,string path){
  if(Pending()||key!=""||Dictating())return;
  try{
   var notes=ReadNotes();string saved;notes.TryGetValue(path,out saved);
   var box=new TextBox{Text=saved??"",MaxLength=400,Height=90,AcceptsReturn=true,TextWrapping=TextWrapping.Wrap,Padding=new Thickness(8)};
   var stack=new StackPanel{Margin=new Thickness(16)};
   var dialog=new Window{Owner=w,Title=Path.GetFileName(path)+" · 应用偏好",WindowStartupLocation=WindowStartupLocation.CenterScreen,Width=370,SizeToContent=SizeToContent.Height,Content=stack,ResizeMode=ResizeMode.NoResize};
   stack.Children.Add(new TextBlock{Text="保存后会随指令发送给模型，仅用于此应用。请勿填写密码。清空并保存可删除。切换偏好会开启新的操作会话。",TextWrapping=TextWrapping.Wrap,Margin=new Thickness(0,0,0,12)});
   stack.Children.Add(box);
   var save=new Button{Content="保存并使用",Padding=new Thickness(12,5,12,5),HorizontalAlignment=HorizontalAlignment.Right,Margin=new Thickness(0,12,0,0)};
   stack.Children.Add(save);save.Click+=(s,e)=>dialog.DialogResult=true;
   if(dialog.ShowDialog()!=true)return;
   var value=box.Text.Trim();if(value=="")notes.Remove(path);else notes[path]=value;
   Directory.CreateDirectory(asrHome);
   var tmp=NotesFile+"."+Guid.NewGuid().ToString("N");
   File.WriteAllText(tmp,json.Serialize(notes));
   if(File.Exists(NotesFile))File.Replace(tmp,NotesFile,null);else File.Move(tmp,NotesFile);
   if(Guiding){note=value;noteMenu.Header=value==""?"应用偏好 · 选择并编辑":"使用偏好 · "+appName;State("偏好已更新");}
   else SelectApp(handle,path,false);
  }catch{State("应用偏好读写失败 · 请检查文件");}
 }

 [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
 [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
 [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h,out uint pid);
 [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(long point);
 [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr h,uint flags);
 bool Uncovered(Rect r){
  if(r.IsEmpty||r.Width<=0||r.Height<=0)return false;
  int x=(int)(r.X+r.Width/2),y=(int)(r.Y+r.Height/2);
  var top=GetAncestor(WindowFromPoint(((long)y<<32)|(uint)x),2);
  return top==guideWindow||(ring!=null&&top==new WindowInteropHelper(ring).Handle);
 }
 [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr h,IntPtr after,int x,int y,int width,int height,uint flags);
 [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr h,int index);
 [DllImport("user32.dll")] static extern int SetWindowLong(IntPtr h,int index,int value);
 class Target {public AutomationElement element;public string label;}
 List<Target> targets;
 Window ring;
 DispatcherTimer ringTimer;
 void CloseRing(){
  if(ringTimer!=null)ringTimer.Stop();
  if(ring!=null)ring.Close();ring=null;
 }
 void Highlight(Rect r){
  CloseRing();
  ring=new Window{WindowStyle=WindowStyle.None,AllowsTransparency=true,Background=Brushes.Transparent,Topmost=true,ShowActivated=false,ShowInTaskbar=false,Focusable=false,Width=54,Height=54,IsHitTestVisible=false,
    Content=new Border{CornerRadius=new CornerRadius(27),BorderThickness=new Thickness(4),BorderBrush=new SolidColorBrush(Color.FromRgb(55,102,255)),Background=new SolidColorBrush(Color.FromArgb(30,55,102,255)),Margin=new Thickness(2)}};
  var h=new WindowInteropHelper(ring).EnsureHandle();
  SetWindowLong(h,-20,GetWindowLong(h,-20)|0x08000020|0x80);
  ring.Show();
  SetWindowPos(h,new IntPtr(-1),(int)(r.X+r.Width/2)-27,(int)(r.Y+r.Height/2)-27,54,54,0x10);
  Bounds initial;GetWindowRect(guideWindow,out initial);
  var clock=Stopwatch.StartNew();
  ringTimer=new DispatcherTimer{Interval=TimeSpan.FromMilliseconds(120)};
  ringTimer.Tick+=(o,e)=>{
   Bounds current;
   if(clock.ElapsedMilliseconds>=6000||!GetWindowRect(guideWindow,out current)||!initial.Equals(current)||!Uncovered(r))CloseRing();
  };ringTimer.Start();
 }
 bool MatchesWindow(){
  uint pid;GetWindowThreadProcessId(guideWindow,out pid);
  using(var p=Process.GetProcessById((int)pid))return p.MainModule.FileName==appPath&&IsWindowVisible(guideWindow)&&!IsIconic(guideWindow);
 }
 void EndGuideRequest(string label){
  key="";targets=null;send.IsEnabled=true;fresh.IsEnabled=true;State(label);
 }
 void Guide(string goal){
  if(key!=""||busy||token!=""||goal.Trim()=="")return;
  CloseRing();CancelRead();submitted=goal;action="guide";key=Guid.NewGuid().ToString();
  string ticket=key;var hwnd=guideWindow;fresh.IsEnabled=false;
  State("正在读取可见控件…");
  var timer=new DispatcherTimer{Interval=TimeSpan.FromSeconds(8)};
  timer.Tick+=(a,b)=>{timer.Stop();if(ticket==key)EndGuideRequest("读取超时 · 请重新选择窗口");};timer.Start();
  System.Threading.Tasks.Task.Run(()=>{
   var items=new List<Target>();
   try{
    if(!MatchesWindow())throw new Exception();
    var rootElement=AutomationElement.FromHandle(hwnd);
    var types=new[]{ControlType.Button,ControlType.MenuItem,ControlType.TabItem,ControlType.Hyperlink,ControlType.CheckBox,ControlType.RadioButton};
    var filter=new OrCondition(types.Select(t=>(System.Windows.Automation.Condition)new PropertyCondition(AutomationElement.ControlTypeProperty,t)).ToArray());
    foreach(AutomationElement el in rootElement.FindAll(TreeScope.Descendants,filter)){
     try{
      var c=el.Current;
      if(c.IsOffscreen||!c.IsEnabled||c.IsPassword||String.IsNullOrWhiteSpace(c.Name)||c.BoundingRectangle.IsEmpty)continue;
      items.Add(new Target{element=el,label=c.Name.Substring(0,Math.Min(86,c.Name.Length))});
      if(items.Count==120)break;
     }catch(ElementNotAvailableException){}
    }
   }catch{items.Clear();}
   w.Dispatcher.BeginInvoke(new Action(()=>{
    timer.Stop();if(closing||key!=ticket)return;
    if(items.Count==0){EndGuideRequest("未找到可见控件 · 请检查窗口");return;}
    targets=items;State("正在选择下一步…");
    var deadline=new DispatcherTimer{Interval=TimeSpan.FromSeconds(42)};
    deadline.Tick+=(a,b)=>{deadline.Stop();if(ticket==key)TakeOver();};deadline.Start();
    try{output.WriteLine(json.Serialize(new{kind="guide",sid,key,text=goal,app=appName,note,fast=Fast,labels=items.Select(t=>t.label).ToArray()}));}
    catch(IOException){EndGuideRequest("主程序已断开");}
   }));
  });
 }
 void Guided(object m){
  if(!Guiding||action!="guide"||key==""||key!=S(m,"key"))return;
  if(S(m,"error")!=""){EndGuideRequest(S(m,"error"));return;}
  int i;
  if(!Int32.TryParse(S(m,"index"),out i)||i<0||targets==null||i>=targets.Count){
   Show(S(m,"hint"));EndGuideRequest("未定位 · 请补充描述");return;
  }
  string ticket=key;
  var t=targets[i];
  System.Threading.Tasks.Task.Run(()=>{
   Rect rect=Rect.Empty;
   try{
    var c=t.element.Current;
    if(MatchesWindow()&&!c.IsOffscreen&&c.IsEnabled&&!c.IsPassword&&c.Name.StartsWith(t.label,StringComparison.Ordinal))rect=c.BoundingRectangle;
   }catch{}
   w.Dispatcher.BeginInvoke(new Action(()=>{
    if(closing||ticket!=key)return;
    if(rect.IsEmpty){EndGuideRequest("窗口已变化 · 请重新引导");return;}
    Show(t.label+" · "+S(m,"hint"));
    if(!Uncovered(rect)){EndGuideRequest("目标被遮挡 · 请将窗口置前");return;}
    try{Highlight(rect);}catch{CloseRing();EndGuideRequest("无法绘制标记 · 请参考提示");return;}
    if(input.Text==submitted)input.Clear();
    EndGuideRequest("请自行点击 · 再发送可继续");
   }));
  });
 }
}

sealed class MouseIntent {
 int x,y;uint start;bool sampled;
 public bool Observe(int type,int px,int py,uint flags,uint time){
  if((flags&3)!=0)return false;
  if(type!=0x200)return type==0x201||type==0x204||type==0x207||type==0x20a||type==0x20b||type==0x20e;
  if(!sampled||unchecked(time-start)>450){sampled=true;x=px;y=py;start=time;return false;}
  long dx=px-x,dy=py-y;
  return dx*dx+dy*dy>=36*36;
 }
}
partial class PanelApp {
 IntPtr mouseHook;
 KeyboardProc mouseProc;
 MouseIntent intent;
 bool mousePending;
 [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr hwnd,out Bounds rect);
 [StructLayout(LayoutKind.Sequential)] struct Bounds{public int left,top,right,bottom;}
 void WatchMouse(bool enable){
  if(!enable){
   if(mouseHook!=IntPtr.Zero)UnhookWindowsHookEx(mouseHook);
   mouseHook=IntPtr.Zero;intent=null;mousePending=false;return;
  }
  if(mouseHook!=IntPtr.Zero)return;
  intent=new MouseIntent();
  if(mouseProc==null)mouseProc=OnMouse;
  mouseHook=SetWindowsHookExW(14,mouseProc,GetModuleHandleW(null),0);
  if(mouseHook==IntPtr.Zero){mouseMode.IsChecked=false;mouseMode.Header="鼠标接管不可用 · 点击重试";}
 }
 IntPtr OnMouse(int code,IntPtr msg,IntPtr data){
  if(code==0&&!mousePending&&intent!=null){
   int x=Marshal.ReadInt32(data),y=Marshal.ReadInt32(data,4);
   Bounds r;
   bool panel=w.IsVisible&&GetWindowRect(new WindowInteropHelper(w).Handle,out r)&&x>=r.left&&x<r.right&&y>=r.top&&y<r.bottom;
   if(!panel&&intent.Observe(msg.ToInt32(),x,y,unchecked((uint)Marshal.ReadInt32(data,12)),unchecked((uint)Marshal.ReadInt32(data,16)))){
    mousePending=true;var sample=intent;
    w.Dispatcher.BeginInvoke(DispatcherPriority.Send,new Action(()=>{
     if(sample==intent&&!closing&&Pending()&&token=="")TakeOver();
    }));
   }
  }
  return CallNextHookEx(IntPtr.Zero,code,msg,data);
 }
}
