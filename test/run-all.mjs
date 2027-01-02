#!/usr/bin/env node
// test/run-all.mjs —— 一键回归闸门。
// 按固定顺序跑全部测试，逐项记录 名称 / 命令 / 退出码 / 耗时 / 关键输出，最后打印 PASS/FAIL/SKIP 汇总。
// 只调用外部脚本与测试文件，不修改任何被测文件；有 FAIL 时以非零码退出。
// 用法：node test/run-all.mjs [--verbose]
import {spawnSync} from 'node:child_process'
import {existsSync, readFileSync} from 'node:fs'
import {homedir} from 'node:os'
import {dirname, join, resolve} from 'node:path'
import {fileURLToPath, pathToFileURL} from 'node:url'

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

// 1) 单元测试：protocol / modes / instant / 通用模型桥
add({
  label: 'node --test 协议/模式/应用识别/意图分类/常驻MCP/观察器/模型桥',
  cmd: process.execPath,
  args: ['--test', 'test/protocol.mjs', 'test/modes.mjs', 'test/instant.mjs', 'test/apps.mjs', 'test/app-ai.mjs', 'test/app-general.mjs', 'test/fast-desktop.mjs', 'test/screen-watch.mjs', 'test/provider-bridge.mjs', 'test/intent.mjs', 'test/mcp-resident.mjs', 'test/intent-routing.mjs', 'test/model-picker.mjs', 'test/model-sync.mjs'],
  files: ['test/protocol.mjs', 'test/modes.mjs', 'test/instant.mjs', 'test/apps.mjs', 'test/app-ai.mjs', 'test/app-general.mjs', 'test/fast-desktop.mjs', 'test/screen-watch.mjs', 'test/provider-bridge.mjs', 'test/intent.mjs', 'test/mcp-resident.mjs', 'test/intent-routing.mjs', 'test/model-picker.mjs', 'test/model-sync.mjs'],
  timeout: 300000,
})

// 1b) 操控层单元测试：agent-desktop 适配器 / desktop 工具契约 / 快路径
//     适配器或工具还没落地时，文件里对应的 test 会自己 skip，不影响这一项 PASS
add({
  label: 'node --test desktop / control / guard / session-routing / prewarm',
  cmd: process.execPath,
  args: ['--test', 'test/desktop.mjs','test/control.mjs','test/guard.mjs','test/session-routing.mjs','test/prewarm.mjs','test/vision370.mjs','test/confirmation.mjs','test/plans400.mjs','test/focus-guard.mjs'],
  files: ['test/desktop.mjs','test/control.mjs','test/guard.mjs','test/session-routing.mjs','test/prewarm.mjs','test/vision370.mjs','test/confirmation.mjs','test/plans400.mjs','test/focus-guard.mjs'],
  timeout: 300000,
})

add({
  label: '明确指令分类次数与分类中纠正',
  cmd: process.execPath,
  args: ['test/benchmark-route.mjs', '.', '--check'],
  files: ['test/benchmark-route.mjs', 'routing.mjs'],
  timeout: 30000,
})

add({
  label: 'Electron 环境隔离（原生、CLI、常驻 MCP）',
  cmd: process.execPath,
  args: ['test/launch-environment.mjs'],
  files: ['test/launch-environment.mjs'],
  skip: process.platform !== 'win32' || !existsSync(CSC) || process.env.CI === 'true' ? '需本机 Windows 桌面和 C# 编译器' : null,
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
  env: voiceRoot().dir ? {SKYDIVE_VOICE:join(voiceRoot().dir,'voice')} : {},
  cmd: process.execPath,
  args: ['test/accuracy.mjs'],
  files: ['test/accuracy.mjs'],
  timeout: 600000,
  missingSkip: 'test/accuracy.mjs 还没提交（voice-audit 负责新建）',
})

// 4) 真语音包端到端识别：需要已安装目录里的 python.exe + SenseVoice 模型
const voice = voiceRoot()
add({
  label: 'CLI 安装布局与中文路径语音兼容性',
  cmd: process.execPath,
  args: ['test/windows-paths.mjs'],
  files: ['test/windows-paths.mjs'],
  timeout: 240000,
  env: voice.dir ? {SKYDIVE_VOICE:join(voice.dir,'voice')} : {},
  note: voice.dir ? '含真实中文路径语音包' : '仅 CLI 布局',
})
add({
  label: '云端语音分句、降级和超时',
  cmd: voice.dir ? join(voice.dir,'voice','runtime','python.exe') : 'python',
  args: ['-B','-X','utf8','test/cloud-stream.py'],
  files: ['test/cloud-stream.py']
})
add({
  label: 'SenseVoice 双通道音频回放',
  cmd: voice.dir ? join(voice.dir,'voice','runtime','python.exe') : 'python',
  args: ['-I','-B','-X','utf8','test/dual-replay.py'],
  files: ['test/dual-replay.py'],
  env: voice.dir ? {SKYDIVE_VOICE:join(voice.dir,'voice')} : {},
  skip: voice.dir ? null : voice.from,
  timeout: 60000
})
add({
  label: 'node test/asr-file.mjs',
  cmd: process.execPath,
  args: ['test/asr-file.mjs'],
  files: ['test/asr-file.mjs'],
  timeout: 600000,
  env: voice.dir ? {SKYDIVE_PLUGIN_ROOT: ROOT, SKYDIVE_VOICE:join(voice.dir,'voice')} : {},
  skip: voice.dir ? null : voice.from,
  note: voice.dir ? `语音包来源=${voice.dir}（${voice.from}）` : '',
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

// 6) 无 cua 残留：面板子进程补丁里不许再有 cua 插件，主进程工具表里必须有 desktop。
//    拿不到 DSH 的运行时工具列表（dsh --profile desktop 被 Electron 独占）时退化为：
//    读 prepare() 生成的补丁 + 扫仓库里的工具注册定义。
add({
  label: '无 cua 残留（补丁 + desktop 工具注册）',
  run: () => probeNoCua(),
})

// 7) 宿主集成：隔离 DSH_HOME 里起真实宿主，要求本插件声明的行全部激活，
//    宿主语音服务正常时 speech-ready、显式关闭时 speech-degraded。
const hostExe = process.env.SKYDIVE_DSH_EXE || (process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'Programs', 'DeepSeek Harness', 'DeepSeek Harness.exe') : '')
const hostRuntime = existsSync(process.env.SKYDIVE_DSH_CLI || '') || existsSync(hostExe)
add({
  label: 'node test/host-integration.mjs（宿主语音软依赖：正常/降级）',
  cmd: process.execPath,
  args: ['test/host-integration.mjs'],
  files: ['test/host-integration.mjs'],
  timeout: 300000,
  skip: hostRuntime ? null : '本机没有 DSH CLI/桌面运行时（CI 由 dsh-compat 工作流装公开 CLI 后强制执行）',
})

// 真注册一遍 desktop 工具：给一个只认 tools.register 的假 ctx，看它登记了什么名字。
async function registerDesktopTool() {
  const path = join(ROOT, 'desktop-tool.mjs')
  if (!existsSync(path)) return {name: null, why: 'desktop-tool.mjs 不存在'}
  let mod
  try {
    mod = await import(pathToFileURL(path).href)
  } catch (error) {
    return {name: null, why: `导入失败：${error.message}`}
  }
  const seen = []
  const ctx = {tools: {register: spec => (seen.push(spec), () => {}), add: spec => (seen.push(spec), () => {}), define: spec => (seen.push(spec), () => {})}, on: () => () => {}}
  const install = mod.apply ?? mod.install ?? mod.register ?? mod.default?.apply
  if (typeof install !== 'function') return {name: null, why: 'desktop-tool.mjs 没有 apply/install 导出'}
  try {
    await install(ctx)
  } catch (error) {
    return {name: null, why: `apply() 抛了：${error.message}`}
  }
  const def = seen.find(spec => spec?.name === 'desktop')
  return def ? {name: 'desktop', why: '', actions: def.parameters?.properties?.action?.enum ?? def.parameters?.action?.enum ?? []} : {name: null, why: `注册的工具名是 ${seen.map(s => s?.name).join(',') || '（空）'}`}
}

async function probeNoCua() {
  const notes = []
  const problems = []
  // 需要本机 DSH 安装的检查（prepare() 要读 profile 里的 JS 配置、生成 panel.yml）。
  // 没有安装时这一项记为 SKIP，不算闸门失败：CI runner 上没有 DSH，本地开发机有。
  let unavailable = null
  // (a) 面板补丁：prepare() 生成的 panel.yml 里应当只有 skydive-desktop，没有任何 cua 插件
  try {
    const cfg = await import(pathToFileURL(join(ROOT, 'config.mjs')).href)
    if (typeof cfg.cli === 'string' && !existsSync(cfg.cli)) {
      unavailable = `本机未安装 DeepSeek Harness（缺 ${cfg.cli}），跳过 prepare() 补丁检查`
    } else {
      const plan = typeof cfg.prepare === 'function' ? await cfg.prepare() : null
      if (!plan?.patch) problems.push('prepare() 没给出补丁路径')
      else if (!existsSync(plan.patch)) problems.push(`prepare() 说补丁在 ${plan.patch}，但文件不存在`)
      else {
        const text = readFileSync(plan.patch, 'utf8')
        const cua = [...new Set(text.match(/@deepseek-ai\/dsh-[a-z0-9-]*(?:cua|computer-use)[a-z0-9-]*/gi) ?? [])]
        if (cua.length) problems.push(`补丁还插着 cua 插件：${cua.join('、')}`)
        if (!/skydive-desktop/.test(text)) problems.push('补丁里没有 skydive-desktop')
        notes.push(`面板补丁 ${plan.patch}：${cua.length ? `含 ${cua.join('、')}` : '无 cua 插件'}，${/skydive-desktop/.test(text) ? '已插 skydive-desktop' : '缺 skydive-desktop'}`)
      }
    }
  } catch (error) {
    if (/找不到 DSH 命令行/.test(error.message)) unavailable = '本机未安装 DeepSeek Harness，跳过 prepare() 补丁检查'
    else problems.push(`prepare() 调用失败：${error.message}`)
  }
  // (b) 主进程工具表：desktop 必须真的注册得上（纯静态，不依赖本机 DSH）
  const tool = await registerDesktopTool()
  if(tool.name==='desktop'&&!tool.actions?.length)problems.push('desktop 缺少动作枚举')
  if (tool.name === 'desktop') notes.push(`desktop 工具注册成功，action ${tool.actions.length} 个`)
  else problems.push(tool.why)
  const state = problems.length ? 'FAIL' : unavailable ? 'SKIP' : 'PASS'
  const pending = state === 'FAIL' && !existsSync(join(ROOT, 'agent-desktop.mjs'))
    ? '待 A：适配器与工具层还没落地'
    : null
  const detail = [unavailable, ...problems, ...notes].filter(Boolean).join('；')
  return {state, exit: '-', ms: 0, note: detail, pending, verbose: [unavailable, ...notes].filter(Boolean).join('\n')}
}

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
  if (typeof spec.run === 'function') {
    const t0 = Date.now()
    const res = await spec.run()
    rows.push({label: spec.label, ms: Date.now() - t0, ...res})
    continue
  }
  const t0 = Date.now()
  const r = sh(spec.cmd, spec.args, {timeout: spec.timeout, env: spec.env})
  const ms = Date.now() - t0
  const out = clean(r.stdout) + '\n' + clean(r.stderr)
    const asrSkip = r.status === 0 && /^skip:/m.test(out) && (spec.label.includes('asr-file') || spec.label === 'node test/accuracy.mjs')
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
  const state = r.pending ? 'FAIL*' : r.state
  console.log(`${String(i + 1).padEnd(3)}${pad(state, 7)}${pad(r.exit, 6)}${pad(time, 10)}${r.label}`)
  if (r.note && r.state !== 'PASS') console.log(`      ↳ ${r.note}`)
  if (r.pending) console.log(`      ↳ ${r.pending}（* 只提示，不算闸门失败）`)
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
const pending = rows.filter(r => r.state === 'FAIL' && r.pending).length
const fail = count('FAIL') - pending
const skip = count('SKIP')
console.log('')
console.log(`汇总  PASS ${pass}  FAIL ${fail}  SKIP ${skip}${pending ? `  待定 ${pending}（FAIL*，等 A/B）` : ''}`)
if (fail) {
  for (const [i, r] of rows.entries()) if (r.state === 'FAIL' && !r.pending) console.log(`  FAIL #${i + 1} ${r.label} → ${r.note}`)
}
for (const [i, r] of rows.entries()) if (r.pending) console.log(`  待定 #${i + 1} ${r.label} → ${r.pending}`)
process.exit(fail ? 1 : 0)
