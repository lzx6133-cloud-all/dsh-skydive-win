Push-Location -LiteralPath $PSScriptRoot
try {
$f="C:\Windows\Microsoft.NET\Framework64\v4.0.30319"
& "$f\csc.exe" /nologo /target:winexe /win32icon:whale-pointer.ico /platform:x64 /out:HarnessPanel.exe /r:System.Web.Extensions.dll /r:"$f\WPF\WindowsBase.dll" /r:"$f\WPF\PresentationCore.dll" /r:"$f\WPF\PresentationFramework.dll" /r:System.Xaml.dll /r:"$f\WPF\System.Speech.dll" /r:"$f\WPF\UIAutomationClient.dll" /r:"$f\WPF\UIAutomationTypes.dll" Replies.cs Modes.cs panel.cs VoicePolicy.cs LiveRoute.cs Conversation.cs LocalSpeech.cs
if ($LASTEXITCODE -ne 0) { throw "csc failed: $LASTEXITCODE" }
# 发布清单：插件加载时会比对 HarnessPanel.exe 的 SHA256，不一致就拒绝启动。
$dir = $PSScriptRoot
if (-not $dir) { $dir = (Get-Location).Path }
$exe = Join-Path $dir "HarnessPanel.exe"
$hash = $null
$lastErr = ""
for ($i = 0; $i -lt 10 -and -not $hash; $i++) {
  Start-Sleep -Milliseconds 200
  try {
    $sha = [System.Security.Cryptography.SHA256]::Create()
    $stream = [System.IO.File]::Open($exe, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, [System.IO.FileShare]::ReadWrite)
    $hash = (($sha.ComputeHash($stream) | ForEach-Object { $_.ToString("x2") }) -join "")
    $stream.Dispose(); $sha.Dispose()
  } catch { $hash = $null; $lastErr = $_.Exception.Message }
}
if (-not $hash) { throw "hash failed: $lastErr" }
$json = @{ "HarnessPanel.exe" = $hash } | ConvertTo-Json
[System.IO.File]::WriteAllText((Join-Path $dir "integrity.json"), $json, (New-Object System.Text.UTF8Encoding($false)))
"built HarnessPanel.exe sha256=$hash"

} finally { Pop-Location }
