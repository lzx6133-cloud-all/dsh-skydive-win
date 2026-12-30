$ErrorActionPreference="Stop"
Push-Location (Join-Path $PSScriptRoot "..")
$dir=Join-Path ([IO.Path]::GetTempPath()) ("skydive-test-"+[guid]::NewGuid())
try {
 New-Item -ItemType Directory -Path "$dir\voice\sensevoice","$dir\voice\runtime" | Out-Null
 New-Item -ItemType File -Path "$dir\voice\sensevoice\model.int8.onnx","$dir\voice\sensevoice\tokens.txt","$dir\voice\runtime\python.exe","$dir\asr.py" | Out-Null
 Copy-Item panel.xaml $dir
 $f="C:\Windows\Microsoft.NET\Framework64\v4.0.30319"
 & "$f\csc.exe" /nologo /main:StopTest /platform:x64 "/out:$dir\check.exe" /r:System.Web.Extensions.dll /r:"$f\WPF\WindowsBase.dll" /r:"$f\WPF\PresentationCore.dll" /r:"$f\WPF\PresentationFramework.dll" /r:System.Xaml.dll /r:"$f\WPF\System.Speech.dll" /r:"$f\WPF\UIAutomationClient.dll" /r:"$f\WPF\UIAutomationTypes.dll" /r:System.Drawing.dll /r:"$f\System.Runtime.dll" /r:"$f\System.Runtime.InteropServices.WindowsRuntime.dll" /r:"$f\System.Runtime.WindowsRuntime.dll" /r:"$env:windir\System32\WinMetadata\Windows.Foundation.winmd" /r:"$env:windir\System32\WinMetadata\Windows.Graphics.winmd" /r:"$env:windir\System32\WinMetadata\Windows.Storage.winmd" /r:"$env:windir\System32\WinMetadata\Windows.System.winmd" /r:"$env:windir\System32\WinMetadata\Windows.UI.winmd" WindowCapture.cs ScreenSession.cs ScreenPanel.cs TaskPanel.cs VoiceFlow.cs Replies.cs Modes.cs panel.cs VoicePolicy.cs LiveRoute.cs Conversation.cs LocalSpeech.cs test\stop-panel.cs
 if($LASTEXITCODE){throw "compile failed"}
 & "$dir\check.exe"
 if($LASTEXITCODE){throw "test failed"}
} finally {
 Pop-Location
 if((Split-Path $dir -Parent) -eq ([IO.Path]::GetTempPath()).TrimEnd('\') -and (Split-Path $dir -Leaf) -like "skydive-test-*"){Remove-Item -LiteralPath $dir -Recurse -Force}
}
