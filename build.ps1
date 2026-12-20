$f="C:\Windows\Microsoft.NET\Framework64\v4.0.30319"
& "$f\csc.exe" /nologo /target:winexe /win32icon:whale-pointer.ico /platform:x64 /out:HarnessPanel.exe /r:System.Web.Extensions.dll /r:"$f\WPF\WindowsBase.dll" /r:"$f\WPF\PresentationCore.dll" /r:"$f\WPF\PresentationFramework.dll" /r:System.Xaml.dll /r:"$f\WPF\System.Speech.dll" panel.cs
if ($LASTEXITCODE -ne 0) { throw "csc failed: $LASTEXITCODE" }
# 发布清单：插件加载时会比对 HarnessPanel.exe 的 SHA256，不一致就拒绝启动。
$hash = (Get-FileHash -Algorithm SHA256 HarnessPanel.exe).Hash.ToLowerInvariant()
@{ "HarnessPanel.exe" = $hash } | ConvertTo-Json | Set-Content -Encoding utf8 integrity.json
"built HarnessPanel.exe sha256=$hash"