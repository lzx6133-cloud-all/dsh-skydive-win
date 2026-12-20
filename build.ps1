$f="C:\Windows\Microsoft.NET\Framework64\v4.0.30319"
& "$f\csc.exe" /nologo /target:winexe /win32icon:whale-pointer.ico /platform:x64 /out:HarnessPanel.exe /r:System.Web.Extensions.dll /r:"$f\WPF\WindowsBase.dll" /r:"$f\WPF\PresentationCore.dll" /r:"$f\WPF\PresentationFramework.dll" /r:System.Xaml.dll /r:"$f\WPF\System.Speech.dll" panel.cs


