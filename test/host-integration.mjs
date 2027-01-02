// Host integration gate: boot a throw-away profile in an isolated DSH_HOME and
// assert that every row this plugin declares actually activates, and that the
// optional host speech wiring either becomes ready or degrades without taking
// the panel row down.
//
// Locally it uses the installed DeepSeek Harness desktop runtime as Node
// (ELECTRON_RUN_AS_NODE=1).  On a machine with a plain DSH CLI install (CI),
// point SKYDIVE_DSH_CLI at .../@deepseek-ai/dsh/lib/bin.js.
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const repo = resolve(process.env.SKYDIVE_TEST_ROOT || fileURLToPath(new URL('..', import.meta.url)))
const sleep = ms => new Promise(done => setTimeout(done, ms))

function findHost() {
  const envCli = process.env.SKYDIVE_DSH_CLI
  if (envCli && existsSync(envCli)) {
    const envExe = process.env.SKYDIVE_DSH_EXE
    return { cli: envCli, exe: envExe && existsSync(envExe) ? envExe : undefined }
  }
  const exe = process.env.SKYDIVE_DSH_EXE
    || (process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'Programs', 'DeepSeek Harness', 'DeepSeek Harness.exe') : '')
  if (exe && existsSync(exe)) {
    const probe = spawnSync(exe, ['-e', "import(require('url').pathToFileURL(process.argv[1]).href).then(m=>{const cli=m.resolveCli([process.argv[2]]);if(cli)console.log(cli)})",
      join(repo,'config.mjs'),join(dirname(exe),'resources')], {windowsHide:true,encoding:'utf8',timeout:15000,env:{...process.env,ELECTRON_RUN_AS_NODE:'1'}})
    const cli=probe.stdout?.trim()
    if (probe.status===0 && cli) return { cli, exe }
  }
  return null
}

async function boot(host, mode) {
  const root = mkdtempSync(join(tmpdir(), 'skydive-host-'))
  const profile = join(root, 'profiles', 'ci')
  const home = join(root, 'home')
  mkdirSync(join(profile, 'node_modules'), { recursive: true })
  // DSH_HOME is the harness data directory itself (not <USERPROFILE>/.dsh).
  mkdirSync(join(root, 'skydive-private'), { recursive: true })
  // Keep the background voice-pack downloader out of this test.
  writeFileSync(join(root, 'skydive-private', 'no-voice-pack'), '1')
  // The desktop app ships dsh-desktop-host; the plain CLI install does not.
  // Include it only when the runtime under test actually provides it.
  const bundles = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app']
  if (existsSync(join(dirname(dirname(host.cli)), 'dsh-desktop-host'))) bundles.push('@deepseek-ai/dsh-desktop-host')
  bundles.push('dsh-skydive-win')
  writeFileSync(join(profile, 'package.json'), JSON.stringify({
    name: 'dsh-profile-ci', private: true,
    dependencies: { 'dsh-skydive-win': 'file:' + repo.replace(/\\/g, '/') },
    dsh: { profile: { bundles } },
  }))
  writeFileSync(join(profile, 'cordis.yml'), '[]\n')
  symlinkSync(repo, join(profile, 'node_modules', 'dsh-skydive-win'), 'junction')

  const env = { ...process.env, DSH_HOME: root, USERPROFILE: home, HOME: home }
  delete env.SKYDIVE_SPEECH
  if (mode === 'off') env.SKYDIVE_SPEECH = 'off'
  let command, args
  if (host.exe) {
    env.ELECTRON_RUN_AS_NODE = '1'
    command = host.exe
    args = [host.cli]
  } else {
    delete env.ELECTRON_RUN_AS_NODE
    command = process.execPath
    args = [host.cli]
  }
  args.push('--profile', 'ci', '--no-open', '--port', '0', '--host', '127.0.0.1')
  const child = spawn(command, args, { env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
  let stdout = '', stderr = ''
  child.stdout.on('data', chunk => { stdout += chunk })
  child.stderr.on('data', chunk => { stderr += chunk })
  const healthFile = join(root, 'skydive-health.txt')
  const health = () => { try { return readFileSync(healthFile, 'utf8') } catch { return '' } }
  const started = Date.now()
  const waitFor = async (test, limit) => {
    while (Date.now() - started < limit) {
      if (test()) return true
      if (child.exitCode !== null) break
      await sleep(200)
    }
    return test()
  }
  try {
    const up = await waitFor(() => /dsh web:/.test(stdout) && /sidebar-ready/.test(health()), 75000)
    const speechLog = mode === 'off' ? /speech-degraded/ : /speech-ready/
    const speech = up ? await waitFor(() => speechLog.test(health()), 75000) : false
    return { mode, up, speech, health: health(), stderr, exitCode: child.exitCode }
  } finally {
    if (child.exitCode === null) {
      if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' })
      else child.kill('SIGKILL')
    }
    await sleep(600)
    try { rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }) } catch {}
  }
}

const host = findHost()
if (!host) {
  if (process.env.SKYDIVE_REQUIRE_HOST_TEST === '1') {
    console.error('FAIL host-integration: DSH runtime not found (set SKYDIVE_DSH_EXE or SKYDIVE_DSH_CLI)')
    process.exit(1)
  }
  console.log('SKIP host-integration: DSH runtime not found on this machine')
  process.exit(0)
}

let bad = 0
for (const mode of ['on', 'off']) {
  const r = await boot(host, mode)
  const problems = []
  if (!r.up) problems.push('profile did not reach dsh web + sidebar-ready')
  if (!r.speech) problems.push(mode === 'off' ? 'speech-degraded was not reported' : 'speech-ready was not reported')
  if (mode === 'off' && /speech-ready/.test(r.health)) problems.push('speech-ready appeared while disabled')
  if (mode === 'on' && /speech-degraded/.test(r.health)) problems.push('speech unexpectedly degraded')
  const failed = r.stderr.split(/\r?\n/).filter(line => /^\s*skydive[\w-]*\s*\(/.test(line) || /dsh-skydive-win.*(failed|did not activate|pending)/i.test(line))
  if (failed.length) problems.push('declared row did not activate: ' + failed.join(' | ').slice(0, 400))
  if (problems.length) {
    bad++
    console.error(`FAIL host-integration [${mode}] ${problems.join('; ')}`)
    const tail = r.health.trim().split(/\r?\n/).slice(-6).join(' | ')
    if (tail) console.error('health: ' + tail.slice(0, 800))
    if (r.stderr.trim()) console.error(r.stderr.replace(/token=[A-Za-z0-9_-]+/g, 'token=<redacted>').slice(-1500))
  } else {
    const evidence = r.health.split(/\r?\n/).filter(line => /(sidebar-ready|speech-ready|speech-degraded)/.test(line)).slice(-3).join(' / ')
    console.log(`PASS host-integration [${mode}] ${evidence}`)
  }
}
if (bad) process.exit(1)
