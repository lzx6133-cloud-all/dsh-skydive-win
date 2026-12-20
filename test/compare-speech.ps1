# Generate test-only speech. Never call a tool or execute a transcribed command.
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Speech
$locale=[Globalization.CultureInfo]::GetCultureInfo('zh-CN')
$voice=New-Object System.Speech.Synthesis.SpeechSynthesizer
$voice.SelectVoiceByHints([System.Speech.Synthesis.VoiceGender]::NotSet,[System.Speech.Synthesis.VoiceAge]::NotSet,0,$locale)
$dir=Join-Path $env:TEMP 'skydive-asr-compare'
[void][IO.Directory]::CreateDirectory($dir)
$lines=@('打开计算器','把浏览器切换到上一个标签页','帮我把桌面上的文件按日期排序','打开微信搜索文件传输助手','不要删除这个文件夹','把这个表格保存到下载目录','请在浏览器里搜索深度学习','先不要发送让我检查一下','打开任务管理器查看内存占用','截图以后复制到剪贴板')
$lines+=@('请把当前网页加入收藏夹','不要关闭这个窗口','帮我新建一个空白文档','把屏幕亮度调低一点','切换到下一个标签页','查找昨天修改过的文件','不要点击确认按钮','把这段文字复制到记事本')
$cases=@()
try {
 for($i=0;$i -lt $lines.Count;$i++){
  $path=Join-Path $dir "$i.wav"
  $voice.SetOutputToWaveFile($path)
  $voice.Rate=($i%3)
  $voice.Speak($lines[$i])
  $voice.SetOutputToNull()
  $e=New-Object System.Speech.Recognition.SpeechRecognitionEngine($locale)
  try{
   $e.LoadGrammar((New-Object System.Speech.Recognition.DictationGrammar))
   $e.SetInputToWaveFile($path)
   $r=$e.Recognize()
   $cases+=@{path=$path;expected=$lines[$i];windows=$r.Text}
  }finally{$e.Dispose()}
 }
 $cases | ConvertTo-Json | Set-Content "$dir\samples.json" -Encoding utf8
}finally{$voice.Dispose()}
