# Run with Windows PowerShell. Synthetic audio stays in memory.
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Speech
$voice=New-Object System.Speech.Synthesis.SpeechSynthesizer
$audio=New-Object System.IO.MemoryStream
$locale=[Globalization.CultureInfo]::GetCultureInfo('zh-CN')
$engine=New-Object System.Speech.Recognition.SpeechRecognitionEngine($locale)
try {
 $voice.SelectVoiceByHints([System.Speech.Synthesis.VoiceGender]::NotSet,[System.Speech.Synthesis.VoiceAge]::NotSet,0,$locale)
 $voice.SetOutputToWaveStream($audio)
 $phrase=-join ([char[]](0x6253,0x5f00,0x8ba1,0x7b97,0x5668))
 $voice.Speak($phrase)
 $voice.SetOutputToNull()
 if($audio.Length -lt 2000){throw 'No speech output'}
 $audio.Position=0
 $engine.LoadGrammar((New-Object System.Speech.Recognition.DictationGrammar))
 $engine.SetInputToWaveStream($audio)
 $result=$engine.Recognize()
 if(!$result -or $result.Text -ne $phrase){throw 'Unexpected speech result'}
 Write-Host 'TTS bytes' $audio.Length 'Recognition' $result.Text 'confidence' $result.Confidence
} finally {
 $engine.Dispose()
 $voice.Dispose()
 $audio.Dispose()
}
