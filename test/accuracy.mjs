// 中文口令准确率基线/回归：SAPI 合成固定命令 → asr.py --file → 期望/实际/命中。
// 样本只生成一次（build/acc/samples/manifest.json），之后复用；--label 保存每次结果。
import {spawnSync} from 'node:child_process'
import {existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs'
import {dirname, join, resolve} from 'node:path'

const root = resolve(import.meta.dirname, '..')
const acc = join(root, 'build', 'acc')
const samplesDir = join(acc, 'samples')
const manifestPath = join(samplesDir, 'manifest.json')
const label = process.argv.includes('--label')
  ? process.argv[process.argv.indexOf('--label') + 1] || 'current'
  : 'current'

const COMMANDS = [
  {id: 'wechat', text: '打开微信', keys: ['微信']},
  {id: 'notepad', text: '打开记事本', keys: ['记事本']},
  {id: 'calc', text: '打开计算器', keys: ['计算器']},
  {id: 'shot', text: '截图', keys: ['截图']},
  {id: 'max', text: '最大化窗口', keys: ['最大化']},
  {id: 'min', text: '最小化窗口', keys: ['最小化']},
  {id: 'resume', text: '继续', keys: ['继续']},
  {id: 'stop', text: '停', keys: ['停']},
  {id: 'cancel', text: '取消排队', keys: ['取消', '排队']},
  {id: 'wake', text: '大肥鱼打开浏览器', keys: ['大肥鱼', '浏览器']},
]

function findVoice() {
  const candidates = [
    process.env.SKYDIVE_VOICE,
    join(root, 'voice'),
    join(root, 'build', 'voice'),
    join(root, '..', 'build', 'stage', 'voice'),
    join(root, '..', 'build', 'clean', 'voice'),
  ].filter(Boolean)
  for (const voice of candidates) {
    const python = join(voice, 'runtime', 'python.exe')
    const model = join(voice, 'sensevoice', 'model.int8.onnx')
    if (existsSync(python) && existsSync(model)) return {voice, python}
  }
  return null
}

function readWav(path) {
  const b = readFileSync(path)
  if (b.toString('ascii', 0, 4) !== 'RIFF' || b.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error('not a wav: ' + path)
  }
  let off = 12
  let fmt = null
  let data = null
  while (off + 8 <= b.length) {
    const id = b.toString('ascii', off, off + 4)
    const size = b.readUInt32LE(off + 4)
    const body = off + 8
    if (id === 'fmt ') {
      fmt = {
        format: b.readUInt16LE(body),
        channels: b.readUInt16LE(body + 2),
        rate: b.readUInt32LE(body + 4),
        bits: b.readUInt16LE(body + 14),
      }
    } else if (id === 'data') {
      data = b.subarray(body, body + size)
    }
    off = body + size + (size & 1)
  }
  if (!fmt || !data) throw new Error('wav has no fmt/data: ' + path)
  if (fmt.format !== 1 || fmt.bits !== 16 || fmt.channels !== 1) {
    throw new Error('need 16-bit mono pcm: ' + path)
  }
  const samples = new Int16Array(data.length >> 1)
  for (let i = 0; i < samples.length; i++) samples[i] = data.readInt16LE(i * 2)
  return {rate: fmt.rate, samples}
}

function writeWav(path, samples, rate) {
  const data = Buffer.alloc(samples.length * 2)
  for (let i = 0; i < samples.length; i++) {
    data.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(samples[i]))), i * 2)
  }
  const head = Buffer.alloc(44)
  head.write('RIFF', 0, 'ascii')
  head.writeUInt32LE(36 + data.length, 4)
  head.write('WAVE', 8, 'ascii')
  head.write('fmt ', 12, 'ascii')
  head.writeUInt32LE(16, 16)
  head.writeUInt16LE(1, 20)
  head.writeUInt16LE(1, 22)
  head.writeUInt32LE(rate, 24)
  head.writeUInt32LE(rate * 2, 28)
  head.writeUInt16LE(2, 32)
  head.writeUInt16LE(16, 34)
  head.write('data', 36, 'ascii')
  head.writeUInt32LE(data.length, 40)
  writeFileSync(path, Buffer.concat([head, data]))
}

function rng(seed) {
  let s = seed >>> 0
  return () => {
    s = (s + 0x6d2b79f5) >>> 0
    let t = s
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function gauss(rand) {
  const u = Math.max(1e-9, rand())
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rand())
}

function synth(items) {
  const json = Buffer.from(JSON.stringify(items), 'utf8').toString('base64')
  const script = `
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Speech
$items = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${json}')) | ConvertFrom-Json
foreach($i in $items){
  $s = New-Object System.Speech.Synthesis.SpeechSynthesizer
  $s.SelectVoice('Microsoft Huihui Desktop')
  if($i.rate -ne $null){ $s.Rate = [int]$i.rate }
  $s.SetOutputToWaveFile([string]$i.path)
  if($i.ssml){ $s.SpeakSsml([string]$i.ssml) } else { $s.Speak([string]$i.text) }
  $s.Dispose()
}
`
  const run = spawnSync('powershell.exe',
    ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
    {encoding: 'utf8', timeout: 120000})
  if (run.status !== 0) {
    throw new Error('SAPI failed: ' + (run.stderr || run.stdout || run.status))
  }
}

function buildSamples() {
  mkdirSync(samplesDir, {recursive: true})
  const manifest = {version: 2, commands: COMMANDS, samples: [], vad: []}
  const items = []
  for (const cmd of COMMANDS) {
    const clean = join(samplesDir, cmd.id + '-clean.wav')
    const filler = join(samplesDir, cmd.id + '-filler.wav')
    items.push({path: clean, text: cmd.text})
    items.push({path: filler, text: '嗯，那个，' + cmd.text})
    manifest.samples.push({id: cmd.id, condition: 'clean', path: clean, expected: cmd.text, keys: cmd.keys})
    manifest.samples.push({id: cmd.id, condition: 'filler', path: filler, expected: cmd.text, keys: cmd.keys})
  }
  for (const ms of [200, 250, 300]) {
    const path = join(samplesDir, `vad-cancel-${ms}.wav`)
    const ssml = `<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="zh-CN">取消<break time="${ms}ms"/>排队</speak>`
    items.push({path, ssml})
    manifest.vad.push({id: `cancel-${ms}`, path, expectedSegments: 1})
  }
  const fast = join(samplesDir, 'vad-stop-fast.wav')
  items.push({path: fast, text: '停', rate: 5})
  manifest.vad.push({id: 'stop-fast', path: fast, expectedSegments: 1})
  synth(items)

  for (const cmd of COMMANDS) {
    const src = readWav(join(samplesDir, cmd.id + '-clean.wav'))
    const rand = rng(cmd.id.split('').reduce((a, c) => a * 31 + c.charCodeAt(0), 7))
    const mixed = new Int16Array(src.samples.length)
    for (let i = 0; i < src.samples.length; i++) {
      const v = src.samples[i] / 32768 + 0.09 * gauss(rand)
      mixed[i] = Math.max(-1, Math.min(1, v)) * 32767
    }
    const noisy = join(samplesDir, cmd.id + '-noisy.wav')
    writeWav(noisy, mixed, src.rate)
    manifest.samples.push({id: cmd.id, condition: 'noisy', path: noisy, expected: cmd.text, keys: cmd.keys})
  }
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2))
  return manifest
}

function hasSapiChineseVoice() {
  // The hosted Windows runner may have the voice pack but no Chinese SAPI
  // desktop voice. Probe the documented voice explicitly so sample generation
  // is reported as an environment skip instead of a misleading test failure.
  const script = `
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Speech
$s = New-Object System.Speech.Synthesis.SpeechSynthesizer
$names = @($s.GetInstalledVoices() | ForEach-Object { $_.VoiceInfo.Name })
$s.Dispose()
if ($names -contains 'Microsoft Huihui Desktop') { exit 0 } else { exit 3 }
`
  const run = spawnSync('powershell.exe',
    ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
    {encoding: 'utf8', timeout: 30000})
  return run.status === 0
}

function loadManifest() {
  if (existsSync(manifestPath)) {
    try {
      const m = JSON.parse(readFileSync(manifestPath, 'utf8'))
      const same = JSON.stringify(m.commands) === JSON.stringify(COMMANDS)
      const all = [...m.samples, ...m.vad].every(s => existsSync(s.path))
      if (same && all) return m
    } catch {}
  }
  if (!hasSapiChineseVoice()) {
    console.log('skip: SAPI voice "Microsoft Huihui Desktop" is not installed on this machine')
    process.exit(0)
  }
  return buildSamples()
}

function norm(text) {
  return String(text || '').replace(/[\s，。！？、：:,.!?;；"'“”‘’（）()]/g, '').toLowerCase()
}

function cer(expected, actual) {
  const a = norm(expected)
  const b = norm(actual)
  if (!a.length) return b.length ? 1 : 0
  const dp = Array.from({length: a.length + 1}, (_, i) => [i])
  for (let j = 1; j <= b.length; j++) dp[0][j] = j
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1,
        dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
    }
  }
  return dp[a.length][b.length] / a.length
}

function py(code, env) {
  const run = spawnSync(python, ['-I', '-B', '-c', code], {
    encoding: 'utf8', timeout: 600000, maxBuffer: 64 * 1024 * 1024,
    env: {...process.env, ...env, SKYDIVE_VOICE: voice},
  })
  if (run.status !== 0) throw new Error((run.stderr || run.stdout || 'python failed').trim())
  return run.stdout.trim()
}

const found = findVoice()
if (!found) {
  console.log('skip: no full voice pack (sensevoice + runtime) found')
  process.exit(0)
}
const {voice, python} = found
const asr = join(root, 'asr.py')
const manifest = loadManifest()

const decode = spawnSync(python, ['-I', '-B', asr, '--file', ...manifest.samples.map(s => s.path)], {
  encoding: 'utf8', timeout: 900000, maxBuffer: 128 * 1024 * 1024,
  env: {...process.env, SKYDIVE_VOICE: voice},
})
if (decode.status !== 0) {
  console.error(decode.stderr || decode.stdout)
  console.error('FAIL asr.py --file exited ' + decode.status)
  process.exit(1)
}
const results = new Map()
for (const line of decode.stdout.split('\n')) {
  const text = line.trim()
  if (!text.startsWith('{')) continue
  try {
    const item = JSON.parse(text)
    if (item.path) results.set(resolve(item.path), item)
  } catch {}
}

const rows = []
for (const sample of manifest.samples) {
  const got = results.get(resolve(sample.path))
  const actual = got ? String(got.text || '') : ''
  const exact = norm(actual) === norm(sample.expected)
  const intent = sample.keys.every(k => norm(actual).includes(norm(k)))
  rows.push({...sample, actual, exact, intent, cer: cer(sample.expected, actual), backend: got?.backend || 'none'})
}

const vadCode = `
import sys, json, wave, numpy as np
sys.path.insert(0, ${JSON.stringify(root)})
import asr
items = json.loads(${JSON.stringify(JSON.stringify(manifest.vad.map(v => v.path)))})
out = []
for path in items:
    w = wave.open(path, 'rb')
    a = np.frombuffer(w.readframes(w.getnframes()), dtype='<i2').astype('float32') / 32768
    if w.getframerate() != 16000:
        a = asr.resample_audio(a, w.getframerate())
    v = asr.SileroVad()
    segs = []
    for i in range(0, len(a), 480):
        s = v.feed(a[i:i + 480])
        if s is not None:
            segs.append(round(s.size / 16000, 2))
    z = np.zeros(16000, dtype='float32')
    for i in range(0, len(z), 480):
        s = v.feed(z[i:i + 480])
        if s is not None:
            segs.append(round(s.size / 16000, 2))
    out.append({'path': path, 'segments': segs})
print(json.dumps(out))
`
let vad = []
try {
  vad = JSON.parse(py(vadCode, {}))
} catch (error) {
  console.error('vad probe failed: ' + error.message)
}

const aliasCode = `
import sys, numpy as np
sys.path.insert(0, ${JSON.stringify(root)})
import asr
def rms(freq, rate=48000):
    t = np.arange(rate, dtype='float32') / rate
    x = (0.5 * np.sin(2 * np.pi * freq * t)).astype('float32')
    y = asr.resample_audio(x, rate)
    return float(np.sqrt(np.mean(y * y)))
print(float(rms(12000)))
print(float(rms(1000)))
`
let alias = [0, 0]
try {
  alias = py(aliasCode, {}).split('\n').map(Number)
} catch (error) {
  console.error('resample probe failed: ' + error.message)
}

console.log('期望 | 实际 | 命中 | 意图 | CER | 条件')
for (const r of rows) {
  console.log(`${r.expected} | ${r.actual || '(空)'} | ${r.exact ? 'Y' : 'N'} | ${r.intent ? 'Y' : 'N'} | ${r.cer.toFixed(2)} | ${r.condition}`)
}
const by = condition => rows.filter(r => r.condition === condition)
const pct = (n, d) => d ? (100 * n / d).toFixed(1) + '%' : '0%'
const summary = {}
for (const condition of ['clean', 'noisy', 'filler', 'all']) {
  const set = condition === 'all' ? rows : by(condition)
  const exact = set.filter(r => r.exact).length
  const intent = set.filter(r => r.intent).length
  const avg = set.reduce((a, r) => a + r.cer, 0) / Math.max(1, set.length)
  summary[condition] = {exact, intent, total: set.length, cer: Number(avg.toFixed(3))}
  console.log(`${condition}: exact ${exact}/${set.length} (${pct(exact, set.length)}), intent ${intent}/${set.length}, CER ${avg.toFixed(3)}`)
}
const splits = vad.filter(v => (v.segments || []).length > 1).length
const misses = vad.filter(v => (v.segments || []).length === 0).length
console.log(`vad: split ${splits}/${vad.length}, missed ${misses}/${vad.length}`)
for (const v of vad) console.log(`  ${v.path.split(/[\\/]/).pop()}: ${JSON.stringify(v.segments)}`)
console.log(`resample: alias12k RMS ${alias[0].toFixed(4)}, pass1k RMS ${alias[1].toFixed(4)}`)

writeFileSync(join(acc, `result-${label}.json`), JSON.stringify({
  label, backend: rows[0]?.backend, summary, rows,
  vad: {splits, misses, detail: vad},
  resample: {alias12k: alias[0], pass1k: alias[1]},
}, null, 2))
console.log('saved ' + join(acc, `result-${label}.json`))
