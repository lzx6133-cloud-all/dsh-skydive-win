#!/usr/bin/env node
// test/run-all.mjs —— 一键回归闸门。
// 按固定顺序跑全部测试，逐项记录 名称 / 命令 / 退出码 / 耗时 / 关键输出，最后打印 PASS/FAIL/SKIP 汇总。
// 只调用外部脚本与测试文件，不修改任何被测文件；有 FAIL 时以非零码退出。
// 用法：node test/run-all.mjs [--verbose]
import {spawnSync} from 'node:child_process'
import {existsSync} from 'node:fs'
import {homedir} from 'node:os'
import {dirname, join, resolve} from 'node:path'
import {fileURLToPath} from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const CSC = 'C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe'
const PS = process.platform === 'win32' ? 'powershell.exe' : 'pwsh'
const VERBOSE = process.argv.includes('--verbose')

function sh(cmd, args, opts = {}) {
  return spawnSync(cmd, args, {
    cwd: opts.cwd ?? ROOT,
    encoding: 'utf8',
    timeout: opts.timeout ?? 120000,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {...process.env, ...(opts.env ?? {})},
    windowsHide: true,
  })
}

function userInteractive() {
  const r = sh(PS, ['-NoProfile', '-Command', '[System.Environment]::UserInteractive'], {timeout: 20000})
  return String(r.stdout ?? '').trim().toLowerCase() === 'true'
}

// 语音包装在哪：优先 SKYDIVE_PLUGIN_ROOT，其次已安装目录（~/.dsh/plugins/dsh-skydive）。
function voiceRoot() {
  const env = process.env.SKYDIVE_PLUGIN_ROOT
  const ok = dir => dir && existsSync(join(dir, 'voice', 'runtime', 'python.exe'))
  if (ok(env)) return {dir: env, from: 'SKYDIVE_PLUGIN_ROOT'}
  if (env) return {dir: null, from: 'SKYDIVE_PLUGIN_ROOT（缺 voice/runtime/python.exe）'}
  const guess = join(homedir(), '.dsh', 'plugins', 'dsh-skydive')
  if (ok(guess)) return {dir: guess, from: '自动探测已安装目录'}
  return {dir: null, from: '未设置 SKYDIVE_PLUGIN_ROOT 且未找到已安装的语音包'}
}

const steps = []
const add = spec => (steps.push(spec), spec)

// 1) 单元测试：protocol / modes / instant
add({
  label: 'node --test test/protocol.mjs test/modes.mjs test/instant.mjs',
  cmd: process.execPath,
  args: ['--test', 'test/protocol.mjs', 'test/modes.mjs', 'test/instant.mjs'],
  files: ['test/protocol.mjs', 'test/modes.mjs', 'test/instant.mjs'],
  timeout: 300000,
})

// 2) 面板延迟回归（panel-audit 负责）
add({
  label: 'node test/latency.mjs',
  cmd: process.execPath,
  args: ['test/latency.mjs'],
  files: ['test/latency.mjs'],
  timeout: 600000,
  missingSkip: 'test/latency.mjs 还没提交（panel-audit 负责新建）',
})

// 3) 识别准确率回归（voice-audit 负责）
add({
  label: 'node test/accuracy.mjs',
  cmd: process.execPath,
  args: ['test/accuracy.mjs'],
  files: ['test/accuracy.mjs'],
  timeout: 600000,
  missingSkip: 'test/accuracy.mjs 还没提交（voice-audit 负责新建）',
})

// 4) 真语音包端到端识别：需要已安装目录里的 python.exe + SenseVoice 模型
const voice = voiceRoot()
add({
  label: 'node test/asr-file.mjs',
  cmd: process.execPath,
  args: ['test/asr-file.mjs'],
  files: ['test/asr-file.mjs'],
  timeout: 600000,
  env: voice.dir ? {SKYDIVE_PLUGIN_ROOT: voice.dir} : {},
  skip: voice.dir ? null : voice.from,
  note: voice.dir ? `SKYDIVE_PLUGIN_ROOT=${voice.dir}（${voice.from}）` : '',
})

// 5) WPF 面板停止/定位回归：要 csc + 交互桌面会话
const wpfSkip = !existsSync(CSC)
  ? `找不到 ${CSC}，无法编译面板`
  : process.env.SKYDIVE_SKIP_WPF === '1'
    ? 'SKYDIVE_SKIP_WPF=1，按要求跳过 WPF 项'
    : !userInteractive()
      ? '当前无交互桌面会话，WPF 无法创建窗口'
      : null
add({
  label: 'powershell -File test/stop-panel.ps1',
  cmd: PS,
  args: ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', 'test/stop-panel.ps1'],
  files: ['test/stop-panel.ps1'],
  timeout: 300000,
  skip: wpfSkip,
})

const ANSI = /\u001b\[[0-9;]*m/g
const clean = s => String(s ?? '').replace(ANSI, '').replace(/\r/g, '')

function summarize(out) {
  const lines = clean(out).split('\n').map(l => l.trimEnd()).filter(l => l.trim())
  const pick =
    lines.find(l => /^not ok\b/.test(l)) ??
    lines.find(l => /(^|:) *(FAIL|FAILED|Error|error:|Exception|throw) /.test(l)) ??
    lines.find(l => /\b(Error|Exception|throw) /.test(l)) ??
    lines[lines.length - 1] ??
    ''
  return pick.replace(/\s+/g, ' ').trim().slice(0, 150)
}

function failingTests(out) {
  return clean(out)
    .split('\n')
    .filter(l => /^not ok\b/.test(l.trim()))
    .map(l => l.replace(/^not ok \d+ - /, '').trim())
    .slice(0, 6)
}

const rows = []
for (const spec of steps) {
  const missing = (spec.files ?? []).filter(f => !existsSync(join(ROOT, f)))
  if (spec.skip || missing.length) {
    rows.push({
      state: 'SKIP',
      label: spec.label,
      exit: '-',
      ms: 0,
      note: spec.skip ?? spec.missingSkip ?? `缺少文件：${missing.join(', ')}`,
    })
    continue
  }
  const t0 = Date.now()
  const r = sh(spec.cmd, spec.args, {timeout: spec.timeout, env: spec.env})
  const ms = Date.now() - t0
  const out = clean(r.stdout) + '\n' + clean(r.stderr)
  const asrSkip = spec.label.includes('asr-file') && r.status === 0 && /^skip:/m.test(out)
  const state = r.error ? 'FAIL' : asrSkip ? 'SKIP' : r.status === 0 ? 'PASS' : 'FAIL'
  const detail = r.error
    ? `无法启动：${r.error.message}`
    : asrSkip
      ? out.split('\n').find(l => /^skip:/.test(l.trim()))?.trim() ?? '跳过'
      : r.signal === 'SIGTERM'
        ? `超时（>${Math.round(spec.timeout / 1000)}s）被杀`
        : state === 'PASS'
          ? summarize(out)
          : [summarize(out), ...failingTests(out)].filter(Boolean).slice(0, 4).join(' | ')
  rows.push({state, label: spec.label, exit: r.status ?? '-', ms, note: detail, extra: spec.note, verbose: out})
}

const pad = (s, n) => String(s).padEnd(n)
const wLabel = Math.min(52, Math.max(...rows.map(r => r.label.length)))
console.log('== skydive 回归闸门 ==')
console.log(`root   ${ROOT}`)
console.log(`node   ${process.version}   platform ${process.platform}`)
console.log(`voice  ${voice.dir ?? '（无）'}`)
console.log('')
console.log(`#  ${pad('RESULT', 7)}${pad('EXIT', 6)}${pad('TIME', 10)}STEP`)
rows.forEach((r, i) => {
  const time = r.ms ? `${(r.ms / 1000).toFixed(2)}s` : '-'
  console.log(`${String(i + 1).padEnd(3)}${pad(r.state, 7)}${pad(r.exit, 6)}${pad(time, 10)}${r.label}`)
  if (r.note && r.state !== 'PASS') console.log(`      ↳ ${r.note}`)
  if (r.extra) console.log(`      ↳ ${r.extra}`)
})

if (VERBOSE) {
  for (const [i, r] of rows.entries()) {
    if (!r.verbose) continue
    console.log(`\n---- #${i + 1} ${r.label} ----`)
    console.log(r.verbose.trimEnd().slice(-4000))
  }
}

const count = s => rows.filter(r => r.state === s).length
const pass = count('PASS')
const fail = count('FAIL')
const skip = count('SKIP')
console.log('')
console.log(`汇总  PASS ${pass}  FAIL ${fail}  SKIP ${skip}`)
if (fail) {
  for (const [i, r] of rows.entries()) if (r.state === 'FAIL') console.log(`  FAIL #${i + 1} ${r.label} → ${r.note}`)
}
process.exit(fail ? 1 : 0)
