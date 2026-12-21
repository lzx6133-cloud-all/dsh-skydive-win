// 真实跑一遍打包进去的识别栈：System.Speech 合成中文 → asr.py --file → 文本检查。
// 没有语音包或没有本地模型时跳过（退出码 0），CI 里只做语法与协议检查。
import {spawnSync} from 'node:child_process'
import {existsSync, mkdtempSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join, resolve} from 'node:path'

// SKYDIVE_PLUGIN_ROOT 指向已装好的插件目录时，可以直接验证真实语音包。
const root = process.env.SKYDIVE_PLUGIN_ROOT
  ? resolve(process.env.SKYDIVE_PLUGIN_ROOT)
  : resolve(import.meta.dirname, '..')
const voice = [
  process.env.SKYDIVE_VOICE,
  join(root, 'voice'),
  join(root, 'build', 'voice'),
  join(root, '..', 'build', 'stage', 'voice'),
  join(root, '..', 'build', 'clean', 'voice'),
].filter(Boolean).map(path => resolve(path)).find(path =>
  existsSync(join(path, 'runtime', 'python.exe')) &&
  existsSync(join(path, 'sensevoice', 'model.int8.onnx')))
if (!voice) {
  console.log('skip: voice pack / sensevoice model not installed')
  process.exit(0)
}
const python = join(voice, 'runtime', 'python.exe')
const asr = join(root, 'asr.py')
const model = join(voice, 'sensevoice', 'model.int8.onnx')

if (!existsSync(python) || !existsSync(model)) {
  console.log('skip: voice pack / sensevoice model not installed')
  process.exit(0)
}

const work = mkdtempSync(join(tmpdir(), 'skydive-asr-'))
const wav = join(work, 'tts.wav')
const phrase = '打开设置，然后帮我看一下今天的天气'

const script = `
Add-Type -AssemblyName System.Speech
$s = New-Object System.Speech.Synthesis.SpeechSynthesizer
$s.SetOutputToWaveFile('${wav.replaceAll("'", "''")}')
$s.Speak('${phrase.replaceAll("'", "''")}')
$s.Dispose()
`
const synth = spawnSync('powershell.exe', ['-NoProfile', '-Command', script], {encoding: 'utf8'})
if (synth.status !== 0 || !existsSync(wav)) {
  console.log('skip: no Chinese TTS voice on this machine')
  rmSync(work, {recursive: true, force: true})
  process.exit(0)
}

const run = spawnSync(python, ['-I', '-B', asr, '--file', wav], {
  encoding: 'utf8',
  timeout: 180000,
  env: {...process.env, SKYDIVE_VOICE: voice},
})
rmSync(work, {recursive: true, force: true})
if (run.status !== 0) {
  console.error(run.stderr || run.stdout)
  console.error('FAIL asr.py --file exited ' + run.status)
  process.exit(1)
}
let data
try {
  data = JSON.parse(run.stdout.trim().split('\n').pop())
} catch (error) {
  console.error(run.stdout)
  console.error('FAIL not json: ' + error.message)
  process.exit(1)
}
const text = String(data.text || '').replace(/\s+/g, '')
const hits = ['设置', '天气'].filter(word => text.includes(word))
console.log(`${data.backend} -> ${text}`)
if (data.backend !== 'sensevoice') {
  console.error('FAIL expected sensevoice backend, got ' + data.backend)
  process.exit(1)
}
if (hits.length < 1 || text.length < phrase.length / 2) {
  console.error('FAIL recognition too far from source: ' + text)
  process.exit(1)
}
console.log('ok   sensevoice file transcription')
