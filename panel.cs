using System;
using System.IO;
using System.Text;
using System.Diagnostics;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using System.Windows.Markup;
using System.Windows.Input;
using System.Windows.Threading;
using System.Web.Script.Serialization;
using System.Speech.Recognition;
using System.Speech.Synthesis;
using System.Collections.Generic;
using D=System.Collections.Generic.Dictionary<string,object>;
class PanelApp {
 [System.Runtime.InteropServices.DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
 [System.Runtime.InteropServices.DllImport("user32.dll")] static extern bool RegisterHotKey(IntPtr hwnd,int id,uint mods,uint key);
 [System.Runtime.InteropServices.DllImport("user32.dll")] static extern bool UnregisterHotKey(IntPtr hwnd,int id);
 void Reveal(){w.Show();w.WindowState=WindowState.Normal;w.Activate();input.Focus();}
 void Hotkeys(){
 var hwnd=new System.Windows.Interop.WindowInteropHelper(w).Handle;
 var source=System.Windows.Interop.HwndSource.FromHwnd(hwnd);
 source.AddHook(delegate(IntPtr h,int msg,IntPtr id,IntPtr lp,ref bool done){
 if(msg==786&&id.ToInt32()==47){Reveal();done=true;}
 return IntPtr.Zero;});
 if(RegisterHotKey(hwnd,47,0x4003,0x20)){State("就绪  ·  Ctrl + Alt + 空格 唤起");w.Closed+=(o,a)=>UnregisterHotKey(hwnd,47);}
 }
 static readonly string root=AppDomain.CurrentDomain.BaseDirectory;
 Window w; TextBox input,reply; Button send,mic; MenuItem fresh; TextBlock status; StackPanel body;
 JavaScriptSerializer json=new JavaScriptSerializer{MaxJsonLength=32000000};
 string sid="",draftSid="",key="",submitted="",previous="",target="",action=""; bool busy; SpeechRecognitionEngine speech; MenuItem info; StreamWriter output; System.Threading.EventWaitHandle revealEvent;
 T UI<T>(string s) where T:class{return (T)w.FindName(s);}
 static object Get(object d,string k){object v;return d is D && ((D)d).TryGetValue(k,out v)?v:null;}
 static string S(object d,string k){return Convert.ToString(Get(d,k));}
 static object[] Arr(object d,string k){return Get(d,k) as object[]??new object[0];}
 void Log(string s){}
 void Show(string s){hideDetails=false;body.Visibility=Visibility.Visible;reply.Text=s;reply.Visibility=s.Length==0?Visibility.Collapsed:Visibility.Visible;reply.ScrollToEnd();Layout();}
 bool listening,hideDetails,secure;
 string token="";
 readonly List<System.Windows.Controls.Primitives.ToggleButton> options=new List<System.Windows.Controls.Primitives.ToggleButton>();
 void Ask(object m){
   token=S(m,"token");secure=true.Equals(Get(m,"secure"));
   UI<TextBlock>("Question").Text=S(m,"title");
   UI<TextBlock>("Detail").Text=S(m,"detail");
   var stack=UI<StackPanel>("Options");stack.Children.Clear();options.Clear();
   var text=UI<TextBox>("Free");text.Clear();
   UI<Border>("FreeBox").Visibility=secure?Visibility.Collapsed:Visibility.Visible;
   foreach(object value in Arr(m,"options")){
     System.Windows.Controls.Primitives.ToggleButton option;
     if(true.Equals(Get(m,"multi")))option=new CheckBox();else option=new RadioButton{GroupName="Answer"};
     option.Tag=Convert.ToString(value);option.Content=new TextBlock{Text=Convert.ToString(value),TextWrapping=TextWrapping.Wrap,MaxWidth=280};
     option.Margin=new Thickness(1,4,2,4);options.Add(option);stack.Children.Add(option);
   }
   UI<Button>("Accept").Content=secure?S(m,"yes"):"回复";
   UI<Button>("Decline").Content=secure?S(m,"no"):"取消";
   Layout();w.Show();w.WindowState=WindowState.Normal;w.Activate();
   if(secure)UI<Button>("Decline").Focus();else text.Focus();
 }
 void Answer(bool yes){
   if(token=="")return;
   var selected=new List<string>();
   foreach(var o in options)if(o.IsChecked==true)selected.Add((string)o.Tag);
   string custom=UI<TextBox>("Free").Text.Trim();
   if(yes&&!secure&&selected.Count==0&&custom==""){State("请选择或输入回答");return;}
   try{output.WriteLine(json.Serialize(new{kind="answer",token,allow=yes,cancel=!secure&&!yes,selected,custom}));}
   catch(IOException){State("连接已断开");}
   Dismiss();
 }
 void Dismiss(){token="";Layout();input.Focus();}
 void Layout(){
 bool asking=token!="";UI<StackPanel>("Ask").Visibility=asking?Visibility.Visible:Visibility.Collapsed;UI<Grid>("Strip").Visibility=asking?Visibility.Collapsed:Visibility.Visible;
 double width=(asking||input.Text.Length>11||(!hideDetails&&reply.Text.Length>0))?386:272;if(w.Width!=width){var work=SystemParameters.WorkArea;w.Left=Math.Max(work.Left,Math.Min(work.Right-width,w.Left+(w.Width-width)/2));w.Width=width;}bool detail=busy||listening||!(status.Text.StartsWith("就绪")||status.Text.StartsWith("新会话")||status.Text.StartsWith("本轮结束")||status.Text=="");
 UI<Grid>("Bar").Visibility=detail?Visibility.Visible:Visibility.Collapsed;
 body.Visibility=asking||hideDetails?Visibility.Collapsed:Visibility.Visible;
 send.Visibility=busy||(!listening&&input.Text.Trim().Length>0)?Visibility.Visible:Visibility.Collapsed;
 mic.Visibility=busy?Visibility.Collapsed:Visibility.Visible;
 UI<System.Windows.Shapes.Path>("Arrow").Visibility=busy?Visibility.Collapsed:Visibility.Visible;
 UI<FrameworkElement>("Stop").Visibility=busy?Visibility.Visible:Visibility.Collapsed;
 UI<System.Windows.Shapes.Path>("MicIcon").Stroke=listening?Brushes.Crimson:Brushes.DimGray;
 mic.ToolTip=listening?"停止听写":"语音输入";
 send.ToolTip=busy?"停止执行 (Esc)":"发送 (Enter)";
 System.Windows.Automation.AutomationProperties.SetName(send,busy?"停止执行":"发送");
 }
 void State(string s){status.Text=s;status.ToolTip=s;Log(s);Layout();}
 void Work(bool b){busy=b;fresh.IsEnabled=!b&&key=="";mic.IsEnabled=!b;Layout();}
 void Drag(){
   if(Mouse.LeftButton!=MouseButtonState.Pressed)return;
   try{w.DragMove();}catch(InvalidOperationException){}
 }
 void Boot(){
   State("等待主程序连接…");
   output=new StreamWriter(Console.OpenStandardOutput(),new UTF8Encoding(false)){AutoFlush=true};
   var thread=new System.Threading.Thread(()=>{
     try{using(var reader=new StreamReader(Console.OpenStandardInput(),Encoding.UTF8)){
       string line;while((line=reader.ReadLine())!=null){
         var item=json.DeserializeObject(line);
         w.Dispatcher.Invoke(new Action(()=>Receive(item)));
       }
     }}catch(IOException){}finally{w.Dispatcher.BeginInvoke(new Action(()=>w.Close()));}
   });thread.IsBackground=true;thread.Start();
   revealEvent=new System.Threading.EventWaitHandle(false,System.Threading.EventResetMode.AutoReset,@"Local\DSHSkydiveReveal");
   System.Threading.ThreadPool.RegisterWaitForSingleObject(revealEvent,(x,t)=>w.Dispatcher.BeginInvoke(new Action(Reveal)),null,-1,false);
 }
 void HidePanel(){if(speech!=null)Dictate();w.Hide();}
 void QuitPanel(){
   if((input.Text.Length>0||speech!=null)&&MessageBox.Show(w,"退出会丢弃未发送的输入。确定退出电脑助手吗？","电脑助手",MessageBoxButton.YesNo,MessageBoxImage.Question,MessageBoxResult.No)!=MessageBoxResult.Yes)return;
   w.Close();
 }
 void Receive(object m){
   if(S(m,"kind")=="question"){Ask(m);return;}
   if(S(m,"kind")=="dismiss"){Dismiss();return;}
   if(S(m,"kind")=="control"){
     switch(S(m,"op")){case "show":Reveal();break;case "hide":HidePanel();break;case "exit":QuitPanel();break;}
     return;
   }
   if(S(m,"kind")=="ack"){
     if(S(m,"key")!=key)return;
     key="";send.IsEnabled=speech==null;fresh.IsEnabled=!busy;
     string error=S(m,"error");
     if(error!=""){State(error);return;}
     if(action=="send"&&input.Text==submitted)input.Clear();
     State(busy?"正在处理…":"就绪");return;
   }
   if(S(m,"kind")!="state")return;
   string next=S(m,"sid");
   if(next!=sid){previous="";Show("");sid=next;}
   target=S(m,"title")+"  ·  "+S(m,"model");
   info.Header=sid==""?"暂无活动会话":target;
   input.ToolTip=target+"\nEnter 发送 · Shift + Enter 换行";
   Work(true.Equals(Get(m,"busy")));
   var answer=S(m,"reply");
   if(previous!=answer){previous=answer;Show(answer);}
   if(!listening&&key=="")State(input.Text!=""&&draftSid!=sid?"操作已重置 · 发送前请核对":S(m,"status"));
 }
 void Request(string op){
   if(key!=""||speech!=null)return;
   if(op!="new"&&sid==""){State("请等待电脑助手连接");return;}
   if(op=="send"&&input.Text.Trim()=="")return;
   
   action=op;key=Guid.NewGuid().ToString();submitted=input.Text;
   send.IsEnabled=false;fresh.IsEnabled=false;
   State(op=="stop"?"正在停止…":"正在同步…");
   try{output.WriteLine(json.Serialize(new{kind=op,sid,key,text=op=="send"?submitted:""}));}
   catch(IOException){key="";send.IsEnabled=true;State("主程序已断开");}
 }
 void Go(){Request(busy?"stop":"send");}
 void Dictate(){
 if(speech!=null){speech.RecognizeAsyncStop();return;}
 try{
 var r=new SpeechRecognitionEngine(new System.Globalization.CultureInfo("zh-CN"));speech=r;
 r.LoadGrammar(new DictationGrammar());
 r.SetInputToDefaultAudioDevice();
 r.SpeechRecognized+=(o,a)=>w.Dispatcher.BeginInvoke(new Action(()=>{if(r==speech){input.AppendText(a.Result.Text);input.CaretIndex=input.Text.Length;}}));
 r.RecognizeCompleted+=(o,a)=>w.Dispatcher.BeginInvoke(new Action(()=>{if(r!=speech)return;speech=null;r.Dispose();listening=false;send.IsEnabled=true;State(a.Error!=null?a.Error.Message:"听写结束 · 核对后发送");input.Focus();}));
 r.RecognizeAsync(RecognizeMode.Multiple);listening=true;send.IsEnabled=false;State("正在听写 · 再点一次结束");
 }catch(Exception ex){if(speech!=null)speech.Dispose();speech=null;State("语音不可用 · "+ex.Message);}
 }
  void Run(){
 w=(Window)XamlReader.Parse(File.ReadAllText(root+"panel.xaml"));
 w.Icon=System.Windows.Media.Imaging.BitmapFrame.Create(new Uri(Path.Combine(root,"whale-pointer.ico")),System.Windows.Media.Imaging.BitmapCreateOptions.None,System.Windows.Media.Imaging.BitmapCacheOption.OnLoad);
 input=UI<TextBox>("Input");reply=UI<TextBox>("Reply");mic=UI<Button>("Voice");send=UI<Button>("Send");status=UI<TextBlock>("Status");body=UI<StackPanel>("Body");
 var menu=new ContextMenu();info=new MenuItem{Header="电脑操作",IsEnabled=false};menu.Items.Add(info);
 fresh=new MenuItem{Header="新会话"};
 var fold=new MenuItem{Header="收起 / 展开回复"};
 var exit=new MenuItem{Header="隐藏浮窗  Ctrl+Alt+空格唤起"};
 menu.Items.Add(fresh);menu.Items.Add(fold);menu.Items.Add(new Separator());menu.Items.Add(exit);
 UI<Grid>("Surface").ContextMenu=menu;input.ContextMenu=menu;
 menu.Items.Insert(0,new MenuItem{Header="粘贴",Command=ApplicationCommands.Paste,CommandTarget=input});
 menu.Items.Insert(0,new MenuItem{Header="复制",Command=ApplicationCommands.Copy,CommandTarget=input});
 menu.Items.Insert(2,new Separator());
  exit.Click+=(o,a)=>HidePanel();
 var quit=new MenuItem{Header="退出电脑助手"};
 menu.Items.Add(quit);quit.Click+=(o,a)=>QuitPanel();
 w.IsVisibleChanged+=(o,a)=>{if(output!=null)try{output.WriteLine(json.Serialize(new{kind="visibility",visible=w.IsVisible}));}catch(IOException){}};
 fold.Click+=(o,a)=>{hideDetails=!hideDetails;Layout();};
 UI<Grid>("Bar").MouseLeftButtonDown+=(o,a)=>Drag();
 UI<Border>("Grip").MouseLeftButtonDown+=(o,a)=>Drag();
 Point origin=new Point();
 input.PreviewMouseLeftButtonDown+=(o,a)=>origin=a.GetPosition(w);
 input.PreviewMouseMove+=(o,a)=>{if(input.Text.Length==0&&a.LeftButton==MouseButtonState.Pressed&&(a.GetPosition(w)-origin).Length>5){input.ReleaseMouseCapture();Drag();}};
 fresh.Click+=(o,a)=>Request("new");
 UI<Button>("Accept").Click+=(o,a)=>Answer(true);UI<Button>("Decline").Click+=(o,a)=>Answer(false);
 mic.Click+=(o,a)=>Dictate();send.Click+=(o,a)=>Go();
 input.TextChanged+=(o,a)=>{if(input.Text.Length==0)draftSid="";else if(draftSid=="")draftSid=sid;UI<TextBlock>("Hint").Visibility=input.Text.Length==0?Visibility.Visible:Visibility.Hidden;Layout();};
 input.PreviewKeyDown+=(o,a)=>{if(a.Key==Key.Enter&&Keyboard.Modifiers==ModifierKeys.None){a.Handled=true;if(!busy)Go();}};
 w.PreviewKeyDown+=(o,a)=>{if(a.Key==Key.Escape){if(token!=""){a.Handled=true;Request("stop");return;}if(speech!=null)Dictate();else if(busy)Go();else {hideDetails=true;State("就绪");}}};
 w.Closed+=(o,a)=>{if(revealEvent!=null)revealEvent.Dispose();if(speech!=null)speech.Dispose();};
 var area=SystemParameters.WorkArea;w.Left=area.Left+(area.Width-w.Width)/2;w.Top=area.Top+(Array.IndexOf(Environment.GetCommandLineArgs(),"--below")>=0?50:6);w.SizeChanged+=(o,a)=>{if(w.Top+w.ActualHeight>area.Bottom)w.Top=Math.Max(area.Top,area.Bottom-w.ActualHeight);};
 w.ShowActivated=false;
 w.SourceInitialized+=(o,a)=>{Hotkeys();Boot();};
 new Application().Run(w);
 }
 [STAThread] static void Main(string[] args){
   if(args.Length==0||args[0]!="--plugin"){
     System.Threading.EventWaitHandle ev;
     if(System.Threading.EventWaitHandle.TryOpenExisting(@"Local\DSHSkydiveReveal",out ev)){using(ev)ev.Set();return;}
     var exe=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),@"Programs\DeepSeek Harness\DeepSeek Harness.exe");
          {
       File.WriteAllText(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile),".dsh","skydive-open.request"),"open");
     }
     if(File.Exists(exe)&&Process.GetProcessesByName("DeepSeek Harness").Length==0)Process.Start(exe);
     return;
   }
   try{new PanelApp().Run();}catch(Exception e){File.WriteAllText(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile),".dsh","skydive-error.txt"),e.GetType().Name+" "+e.StackTrace);}
 }
}



