Push-Location -LiteralPath $PSScriptRoot
try {
$f="C:\Windows\Microsoft.NET\Framework64\v4.0.30319"
New-Item -ItemType Directory -Force -Path (Join-Path $PSScriptRoot "vendor") | Out-Null
& "$f\csc.exe" /nologo /target:exe /platform:x64 /optimize+ /out:vendor\skydive-fast.exe /r:System.Web.Extensions.dll fast-desktop.cs
if ($LASTEXITCODE -ne 0) { throw "fast desktop helper build failed: $LASTEXITCODE" }
& "$f\csc.exe" /nologo /target:winexe /win32icon:whale-pointer.ico /platform:x64 /out:HarnessPanel.exe /r:System.Web.Extensions.dll /r:"$f\WPF\WindowsBase.dll" /r:"$f\WPF\PresentationCore.dll" /r:"$f\WPF\PresentationFramework.dll" /r:System.Xaml.dll /r:"$f\WPF\System.Speech.dll" /r:"$f\WPF\UIAutomationClient.dll" /r:"$f\WPF\UIAutomationTypes.dll" /r:System.Drawing.dll /r:"$f\System.Runtime.dll" /r:"$f\System.Runtime.InteropServices.WindowsRuntime.dll" /r:"$f\System.Runtime.WindowsRuntime.dll" /r:"$env:windir\System32\WinMetadata\Windows.Foundation.winmd" /r:"$env:windir\System32\WinMetadata\Windows.Graphics.winmd" /r:"$env:windir\System32\WinMetadata\Windows.Storage.winmd" /r:"$env:windir\System32\WinMetadata\Windows.System.winmd" /r:"$env:windir\System32\WinMetadata\Windows.UI.winmd" WindowCapture.cs ScreenSession.cs ScreenPanel.cs TaskPanel.cs VoiceFlow.cs Replies.cs Modes.cs panel.cs VoicePolicy.cs LiveRoute.cs Conversation.cs LocalSpeech.cs
if ($LASTEXITCODE -ne 0) { throw "csc failed: $LASTEXITCODE" }
# Integrity manifest: the plugin hashes the exe and every *.xaml at load time and refuses to start on a mismatch.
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
$manifest = [ordered]@{ "HarnessPanel.exe" = $hash }
# panel.xaml is parsed by XamlReader.Parse, so editing it is editing code: hash it too.
foreach ($xaml in Get-ChildItem -LiteralPath $dir -Filter *.xaml -File) {
  $sha2 = [System.Security.Cryptography.SHA256]::Create()
  $stream2 = [System.IO.File]::Open($xaml.FullName, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, [System.IO.FileShare]::ReadWrite)
  try {
    $manifest[$xaml.Name] = (($sha2.ComputeHash($stream2) | ForEach-Object { $_.ToString("x2") }) -join "")
  } finally {
    $stream2.Dispose()
    $sha2.Dispose()
  }
}
$json = $manifest | ConvertTo-Json
[System.IO.File]::WriteAllText((Join-Path $dir "integrity.json"), $json, (New-Object System.Text.UTF8Encoding($false)))
"built HarnessPanel.exe sha256=$hash xaml=$($manifest.Count - 1)"

} finally { Pop-Location }
