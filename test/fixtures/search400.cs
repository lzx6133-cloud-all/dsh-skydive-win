using System;
using System.IO;
using System.Windows.Forms;
class SkySearch {
 [STAThread] static void Main(){
  var form=new Form{Text="SkySearch400",Width=360,Height=120,ShowInTaskbar=false};
  var edit=new TextBox{AccessibleName="Search",Width=220,Left=12,Top=12};
  var button=new Button{Text="Search",Left=240,Top=10};
  var label=new Label{Text="Ready",Width=320,Top=48,Left=12};
  button.Click+=(o,e)=>{label.Text="Results "+edit.Text;File.AppendAllText(Application.ExecutablePath+".result",edit.Text+Environment.NewLine);};
  form.Controls.AddRange(new Control[]{edit,button,label});
  var timer=new Timer{Interval=Path.GetFileName(Application.ExecutablePath).StartsWith("StandaloneSearch")?6500:120000};timer.Tick+=(o,e)=>form.Close();timer.Start();
  Application.Run(form);
 }
}
