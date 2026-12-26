// Opt-in real-desktop benchmark. Run on a quiet interactive Windows desktop:
//   node test/benchmark-fast.mjs --rounds=40
// It compiles and opens two disposable WinForms windows, briefly changes focus,
// then closes them. It is intentionally not part of the deterministic CI gate.
import {spawn, spawnSync} from 'node:child_process'
import {mkdtempSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname, join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {listApps as slowListApps, focus as slowFocus} from '../agent-desktop.mjs'
import {fastListApps, fastFocus, warmFastDesktop, stopFastDesktop} from '../fast-desktop.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const roundsArg = process.argv.find(x => x.startsWith('--rounds='))
const rounds = Math.max(8, Math.min(200, Number(roundsArg?.split('=')[1]) || 30))
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const quantile = (values, p) => [...values].sort((a, b) => a - b)[Math.floor((values.length - 1) * p)]
const summary = values => ({
  n: values.length,
  min: +quantile(values, 0).toFixed(3),
  p50: +quantile(values, 0.5).toFixed(3),
  p95: +quantile(values, 0.95).toFixed(3),
  max: +quantile(values, 1).toFixed(3),
})

const tmp = mkdtempSync(join(tmpdir(), 'skydive-bench-'))
const csc = join(process.env.SystemRoot || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe')
const source = join(here, 'fixtures', 'window-fixture.cs')
const suffix = `${process.pid}-${Date.now().toString(36)}`
const targets = ['a', 'b'].map(id => ({
  id,
  exe: join(tmp, `skybench-${id}.exe`),
  app: `skybench-${id}-${suffix}`,
}))
const children = []
for (const target of targets) {
  const build = spawnSync(csc, ['/nologo', '/target:winexe', `/out:${target.exe}`, '/r:System.Windows.Forms.dll', '/r:System.Drawing.dll', source], {encoding: 'utf8'})
  if (build.status !== 0) throw new Error(`fixture build failed: ${build.stderr || build.stdout}`)
  target.app = target.exe.slice(tmp.length + 1, -4)
  const child = spawn(target.exe, [`Skydive benchmark ${target.id.toUpperCase()}`], {stdio: 'ignore', windowsHide: false})
  children.push(child)
}

const names = result => (result?.data?.apps || []).map(item => String(item.name || '').toLowerCase().replace(/\.exe$/, ''))
const containsBoth = result => targets.every(target => names(result).includes(target.app.toLowerCase()))
async function waitFor(test, label) {
  const deadline = Date.now() + 12000
  while (Date.now() < deadline) {
    if (await test()) return
    await sleep(100)
  }
  throw new Error(`benchmark setup timed out: ${label}`)
}
async function timed(fn) {
  const start = performance.now()
  const result = await fn()
  return {result, ms: performance.now() - start}
}

let failed = false
try {
  if (!await warmFastDesktop()) throw new Error('native helper did not warm up')
  await waitFor(async () => containsBoth(await fastListApps()), 'disposable windows')
  await waitFor(async () => containsBoth(await slowListApps()), 'original listApps')

  // Warm both original CLI paths before collecting samples.
  if (!(await slowListApps()).ok) throw new Error('original listApps failed')
  if (!(await slowFocus(targets[1].app)).ok) throw new Error('original focus failed')
  if (!(await fastListApps()).ok) throw new Error('fast listApps failed')

  const slowQuery = [], fastQuery = []
  for (let i = 0; i < Math.min(rounds, 10); i++) {
    const {result, ms} = await timed(() => slowListApps())
    if (!containsBoth(result)) throw new Error('original listApps missed a benchmark window')
    slowQuery.push(ms)
  }
  for (let i = 0; i < rounds; i++) {
    const {result, ms} = await timed(() => fastListApps())
    if (!containsBoth(result)) throw new Error('fast listApps missed a benchmark window')
    fastQuery.push(ms)
  }

  const slowSwitch = [], fastSwitch = []
  let slowFailed = 0, nativeFallbacks = 0
  for (let i = 0; i < Math.min(rounds, 12); i++) {
    const {result, ms} = await timed(() => slowFocus(targets[i % 2].app))
    slowSwitch.push(ms)
    if (!result?.ok) slowFailed++
    await sleep(30)
  }
  for (let i = 0; i < rounds; i++) {
    const {result, ms} = await timed(() => fastFocus(targets[i % 2].app))
    fastSwitch.push(ms)
    // A missing mode means the accelerator declined/failed and slowFocus ran.
    if (!result?.ok || !result?.data?.mode) nativeFallbacks++
    await sleep(30)
  }
  const result = {
    host: process.platform,
    rounds,
    originalListAppsMs: summary(slowQuery),
    fastListAppsMs: summary(fastQuery),
    originalFocusMs: summary(slowSwitch),
    nativeFocusMs: summary(fastSwitch),
    originalFocusFailures: slowFailed,
    nativeFallbacks,
    notes: [
      'Query timings cover running-app names only; they do not include model judgment.',
      'Single-focus timings exclude caller-side scheduling, argument parsing and verification outside the helper.',
      'Thermal state, foreground policy, window count and background load affect real-desktop measurements.',
    ],
  }
  console.log(JSON.stringify(result, null, 2))
  failed = slowFailed > 0 || nativeFallbacks > 0
} finally {
  stopFastDesktop()
  for (const child of children) {
    try { child.kill() } catch {}
  }
  await sleep(100)
  try { rmSync(tmp, {recursive: true, force: true}) } catch {}
}
process.exitCode = failed ? 1 : 0
