#requires -Version 5.1
# test/self-check.ps1 —— 真机自检：把发布包里“只有装上才会炸”的东西挨个验一遍。
# 只读检查，不修改任何文件、不下载语音包、不启动面板。
#   1) package.json 版本格式 + integrity.json 的 exe 哈希与磁盘一致
#   2) voice/runtime/python.exe 能跑
#   3) SenseVoice 模型存在且大小合理
#   4) voice-pack.mjs 里的下载 URL / sha256 / 字节数可解析且资产可达
#   5) 插件安装目录与 dev 目录关键文件哈希（不一致只 WARN）
# 用法：powershell -NoProfile -File test/self-check.ps1 [-InstalledDir <dir>] [-SkipNetwork]
# 退出码：有 FAIL 时 1，否则 0（WARN 不影响退出码）。
[CmdletBinding()]
param(
  [string]$InstalledDir = (Join-Path $env:USERPROFILE '.dsh\plugins\dsh-skydive'),
  [switch]$SkipNetwork
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$root = Split-Path -Parent $PSScriptRoot
$script:rows = @()

function Report([string]$kind, [string]$name, [string]$detail) {
  $script:rows += [pscustomobject]@{ Kind = $kind; Name = $name; Detail = $detail }
  Write-Host ('[{0}] {1} — {2}' -f $kind.ToUpper().PadRight(4), $name, $detail)
}
function Pass([string]$n, [string]$d) { Report 'PASS' $n $d }
function Warn([string]$n, [string]$d) { Report 'WARN' $n $d }
function Fail([string]$n, [string]$d) { Report 'FAIL' $n $d }
# 5.1 下 Get-Content 默认按 ANSI 读，package.json 是 UTF-8 无 BOM，中文描述会把 JSON 读坏
function Read-Json([string]$path) {
  [IO.File]::ReadAllText($path, [Text.Encoding]::UTF8) | ConvertFrom-Json
}

Write-Host '== skydive 真机自检 =='
Write-Host "dev        $root"
Write-Host "installed  $InstalledDir"
Write-Host ''

# ---------- 1. 版本与 integrity ----------
$pkg = $null
try {
  $pkg = Read-Json (Join-Path $root 'package.json')
  if ($pkg.version -match '^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$') {
    Pass 'version-format' "package.json version=$($pkg.version)"
  } else {
    Fail 'version-format' "package.json version 不是合法 semver：$($pkg.version)"
  }
} catch {
  Fail 'version-format' "读不到 package.json：$($_.Exception.Message)"
}

try {
  $integrityPath = Join-Path $root 'integrity.json'
  $exePath = Join-Path $root 'HarnessPanel.exe'
  $manifest = Read-Json $integrityPath
  $entry = $manifest.'HarnessPanel.exe'
  if (-not $entry) {
    Fail 'integrity-exe' 'integrity.json 里没有 HarnessPanel.exe 条目'
  } elseif (-not (Test-Path -LiteralPath $exePath)) {
    Fail 'integrity-exe' 'integrity.json 列了 HarnessPanel.exe，但磁盘上没有（插件会拒绝启动）'
  } else {
    $actual = (Get-FileHash -LiteralPath $exePath -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($actual -ne $entry.ToString().ToLowerInvariant()) {
      Fail 'integrity-exe' "哈希不一致：manifest=$($entry.Substring(0,12))… actual=$($actual.Substring(0,12))…（要重跑 build.ps1）"
    } else {
      Pass 'integrity-exe' "HarnessPanel.exe sha256=$($entry.Substring(0,12))… 与磁盘一致"
      $exeAt = (Get-Item -LiteralPath $exePath).LastWriteTimeUtc
      $jsonAt = (Get-Item -LiteralPath $integrityPath).LastWriteTimeUtc
      if ($exeAt -gt $jsonAt) {
        Warn 'integrity-freshness' "exe 比 integrity.json 新 $([int]($exeAt - $jsonAt).TotalSeconds)s，可能没重新生成清单"
      }
    }
  }
} catch {
  Fail 'integrity-exe' "校验失败：$($_.Exception.Message)"
}

# integrity 清单必须都在 npm files 白名单里，否则发出去的包缺文件照样拒绝启动
try {
  if ($pkg -and $pkg.files) {
    $listed = @($pkg.files)
    $keys = @($manifest.PSObject.Properties.Name)
    $missing = @($keys | Where-Object { $listed -notcontains $_ })
    if ($missing.Count) { Fail 'integrity-in-files' "integrity 清单不在 files 白名单：$($missing -join ', ')" }
    else { Pass 'integrity-in-files' "integrity 的 $($keys.Count) 个文件都在 files 白名单内" }
    if ($listed -notcontains 'panel.xaml') { Warn 'panel-in-files' 'panel.xaml 不在 files 白名单' }
    else { Warn 'panel-integrity' 'panel.xaml 会被运行时解析（XamlReader），但不在 integrity.json 里' }
  }
} catch {
  Fail 'integrity-in-files' "校验失败：$($_.Exception.Message)"
}

# ---------- 2. python.exe 能跑 ----------
$python = @(
  (Join-Path $root 'voice\runtime\python.exe'),
  (Join-Path $InstalledDir 'voice\runtime\python.exe')
) | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1

$voiceDir = $null
if (-not $python) {
  Warn 'python-runtime' '没找到 voice/runtime/python.exe（轻量包首次运行才会拉语音包）'
} else {
  $voiceDir = Split-Path (Split-Path -Path $python -Parent) -Parent
  try {
    $ver = (& $python -I -B -c "import sys;print(sys.version.split()[0])" 2>&1 | Out-String).Trim()
    if ($LASTEXITCODE -eq 0 -and $ver -match '^3\.\d+\.\d+') {
      Pass 'python-runtime' "$python → Python $ver"
    } else {
      Fail 'python-runtime' "$python 跑不起来（exit=$LASTEXITCODE）：$ver"
    }
  } catch {
    Fail 'python-runtime' "$python 启动异常：$($_.Exception.Message)"
  }
}

# ---------- 3. SenseVoice 模型 ----------
if (-not $voiceDir) {
  Warn 'sensevoice-model' '没有语音包目录，跳过模型检查'
} else {
  $model = Join-Path $voiceDir 'sensevoice\model.int8.onnx'
  $tokens = Join-Path $voiceDir 'sensevoice\tokens.txt'
  if (-not (Test-Path -LiteralPath $model)) {
    Fail 'sensevoice-model' "$model 不存在（识别会退回 Whisper 或直接不可用）"
  } else {
    $mb = [math]::Round((Get-Item -LiteralPath $model).Length / 1MB, 1)
    if ($mb -ge 50 -and $mb -le 1536) { Pass 'sensevoice-model' "model.int8.onnx $mb MB" }
    else { Warn 'sensevoice-model' "model.int8.onnx 只有 $mb MB，不在 50–1536 MB 的合理区间" }
  }
  if (Test-Path -LiteralPath $tokens) { Pass 'sensevoice-tokens' "$tokens 存在" }
  else { Warn 'sensevoice-tokens' "$tokens 不存在" }
}

# ---------- 4. 语音包下载 URL 可解析且可达 ----------
try {
  $vp = Get-Content (Join-Path $root 'voice-pack.mjs') -Raw
  $url = $null; $sha = $null; $bytes = $null
  if ($vp -match '(https://github\.com/[^\s''"]+/voice-pack-[\d.]+\.tgz)') { $url = $Matches[1] }
  if ($vp -match 'sha256:\s*[^\w]{1,2}([0-9a-f]{64})') { $sha = $Matches[1] }
  if ($vp -match 'bytes:\s*(\d{6,})') { $bytes = [int64]$Matches[1] }
  if (-not $url) {
    Fail 'voice-pack-url' 'voice-pack.mjs 里解析不到 https://github.com/.../voice-pack-X.tgz'
  } elseif (-not $sha) {
    Fail 'voice-pack-url' "解析到 $url，但没有 sha256 常量（包无法校验）"
  } elseif ($SkipNetwork) {
    Pass 'voice-pack-url' "$url（-SkipNetwork，未联网验证可达性）"
  } else {
    $resp = Invoke-WebRequest -Uri $url -Method Head -MaximumRedirection 10 -UseBasicParsing -TimeoutSec 40
    $len = $resp.Headers['Content-Length']
    if ($len -is [array]) { $len = $len[0] }
    if (-not $len) {
      Warn 'voice-pack-url' "$url 可达（HTTP $($resp.StatusCode)），但响应没给 Content-Length"
    } elseif ($bytes -and [int64]$len -ne $bytes) {
      Fail 'voice-pack-url' "资产实际 $len 字节，voice-pack.mjs 写的是 $bytes 字节"
    } else {
      Pass 'voice-pack-url' "$url 可达 HTTP $($resp.StatusCode)，$len 字节与常量一致"
    }
  }
} catch {
  $msg = $_.Exception.Message
  if ($msg -match '404|Not Found') { Fail 'voice-pack-url' "资产 404：URL 指向的 Release 资产不存在（$msg）" }
  else { Warn 'voice-pack-url' "联网校验失败：$msg" }
}

# ---------- 5. 安装目录 vs dev 目录 ----------
if (-not (Test-Path -LiteralPath $InstalledDir)) {
  Warn 'installed-diff' "没有安装目录 $InstalledDir，跳过对比"
} else {
  $keys = 'index.js', 'desktop.mjs', 'observer.mjs', 'instant.mjs', 'config.mjs', 'guide.mjs',
          'voice-pack.mjs', 'asr.py', 'panel.xaml', 'HarnessPanel.exe', 'integrity.json'
  $diff = @()
  foreach ($f in $keys) {
    $a = Join-Path $root $f
    $b = Join-Path $InstalledDir $f
    if (-not (Test-Path -LiteralPath $a) -or -not (Test-Path -LiteralPath $b)) { $diff += "$f(缺)"; continue }
    $ha = (Get-FileHash -LiteralPath $a -Algorithm SHA256).Hash
    $hb = (Get-FileHash -LiteralPath $b -Algorithm SHA256).Hash
    if ($ha -ne $hb) { $diff += $f }
  }
  if ($diff.Count) {
    Warn 'installed-diff' "dev 与已安装版本有 $($diff.Count) 个关键文件不同：$((($diff | Select-Object -First 6) -join ', '))"
  } else {
    Pass 'installed-diff' "$($keys.Count) 个关键文件哈希一致"
  }
  try {
    $ipkg = Read-Json (Join-Path $InstalledDir 'package.json')
    if ($ipkg.version -ne $pkg.version) {
      Warn 'installed-version' "已安装 $($ipkg.version) ≠ dev $($pkg.version)（重启 DSH 前不会生效）"
    } else {
      Pass 'installed-version' "已安装版本也是 $($ipkg.version)"
    }
  } catch {
    Warn 'installed-version' "读不到已安装的 package.json：$($_.Exception.Message)"
  }
}

# ---------- 汇总 ----------
$pass = @($script:rows | Where-Object { $_.Kind -eq 'PASS' }).Count
$warn = @($script:rows | Where-Object { $_.Kind -eq 'WARN' }).Count
$fail = @($script:rows | Where-Object { $_.Kind -eq 'FAIL' }).Count
Write-Host ''
Write-Host ("汇总  PASS {0}  WARN {1}  FAIL {2}" -f $pass, $warn, $fail)
if ($fail) {
  $script:rows | Where-Object { $_.Kind -eq 'FAIL' } | ForEach-Object { Write-Host ("  FAIL {0} → {1}" -f $_.Name, $_.Detail) }
}
if ($fail -gt 0) { exit 1 } else { exit 0 }
