// 语音包下载器：插件首次启用时把本机识别运行时（Python + faster-whisper + small 模型）
// 拉到插件目录的 voice/ 下，避免让用户手动下载 500MB 离线包。
// 纯 Node（宿主的 Node 24），不依赖 curl / 7z；解包用 Windows 自带的 tar。
import { createHash } from 'node:crypto'
import { spawn } from 'node:child_process'
import { createReadStream, createWriteStream } from 'node:fs'
import { access, mkdir, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { home as dshHome } from './home.mjs'

// 打包后由 scripts/pack-voice.mjs 写入；改包时同步改这两行。
export const VOICE_PACK = {
  url: 'https://github.com/lzx6133-cloud-all/dsh-skydive-win/releases/download/v2.4.0/voice-pack-2.4.0.tgz',
  sha256: '7795bec37618616864e24f7781d4197eb038ab22f2784dbb4849e09f080b2ddc',
  bytes: 194686332,
  label: '2.4.0',
}

const MIN_FREE_BYTES = 1.2 * 1024 * 1024 * 1024

function logLine(log, text) {
  try {
    log?.(text)
  } catch {}
}

async function exists(path) {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}

async function sha256File(path) {
  const hash = createHash('sha256')
  const buf = await readFile(path)
  hash.update(buf)
  return hash.digest('hex')
}

function run(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], ...options })
    let err = ''
    child.stdout?.on('data', () => {})
    child.stderr?.on('data', (chunk) => {
      if (err.length < 4000) err += chunk
    })
    child.on('error', reject)
    child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`${command} exit ${code}: ${err.trim().slice(0, 300)}`))))
  })
}

const ATTEMPTS = 3
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// 断点续传要用：把磁盘上已有的半截文件喂进同一个 sha256，再接着算后面的。
function hashExisting(path, hash) {
  return new Promise((resolve, reject) => {
    let size = 0
    const stream = createReadStream(path)
    stream.on('data', (chunk) => { hash.update(chunk); size += chunk.length })
    stream.on('error', reject)
    stream.on('end', () => resolve(size))
  })
}

/**
 * 下载并校验。失败时**保留**半截文件，下次从断点续传；返回 false 而不是抛。
 * 对同一个 URL 最多试 ATTEMPTS 次（退避 1s/2s/4s），再换下一个镜像。
 */
export async function download(pack, target, log, onProgress) {
  const urls = [pack.url, ...(pack.mirrors || [])].filter(Boolean)
  for (const url of urls) {
    for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
      let have = 0
      try { have = (await stat(target)).size } catch {}
      if (pack.bytes && have > pack.bytes) { await rm(target, { force: true }).catch(() => {}); have = 0 }
      const headers = have > 0 ? { Range: `bytes=${have}-` } : {}
      logLine(log, `下载 ${url}${have > 0 ? ` · 续传自 ${(have / 1048576).toFixed(1)} MB` : ''} · 第 ${attempt}/${ATTEMPTS} 次`)
      let response
      try {
        response = await fetch(url, { redirect: 'follow', headers })
      } catch (error) {
        logLine(log, `连接失败：${error?.message || error}`)
        await sleep(1000 * 2 ** (attempt - 1))
        continue
      }
      let start = 0
      let append = false
      if (response.status === 206 && have > 0) {
        append = true
        start = have
        const range = /bytes (\d+)-/.exec(response.headers.get('content-range') || '')
        if (range) start = Number(range[1])
        if (start !== have) { append = false; start = 0 }
      } else if (response.status === 416 && have > 0) {
        // 服务器认为已经没有更多字节了：交给后面的 sha256 判定是否完整。
        return true
      } else if (!response.ok || !response.body) {
        logLine(log, `下载失败 HTTP ${response.status}`)
        await sleep(1000 * 2 ** (attempt - 1))
        continue
      }
      const total = (start + Number(response.headers.get('content-length') || 0)) || pack.bytes || 0
      // 续传：先把盘上的半截文件喂进哈希；前缀对不上就作废重下（hash 重开、文件截断）。
      let hasher = createHash('sha256')
      if (append) {
        const prefix = await hashExisting(target, hasher).catch(() => -1)
        if (prefix !== start) { append = false; start = 0; hasher = createHash('sha256') }
      }
      // Disk-full and permission errors surface as an async 'error' event; without a
      // listener Node would kill the host process, so capture it and fail the pack.
      let sinkError = null
      const sink = createWriteStream(target, { flags: append ? 'a' : 'w' })
      sink.on('error', (error) => { sinkError = error })
      let written = start
      let lastReport = 0
      let interrupted = null
      try {
        for await (const chunk of response.body) {
          hasher.update(chunk)
          written += chunk.length
          if (!sink.write(chunk)) await new Promise((r) => sink.once('drain', r))
          const now = Date.now()
          if (now - lastReport > 1000 || (total && written === total)) {
            lastReport = now
            onProgress?.(written, total)
          }
        }
        await new Promise((resolve, reject) => sink.end((err) => (err ? reject(err) : resolve())))
      } catch (error) {
        interrupted = error
        sink.destroy()
        logLine(log, `下载中断：${error?.message || error} · 已收 ${(written / 1048576).toFixed(1)} MB`)
      }
      if (sinkError) { logLine(log, `写入失败：${sinkError.message}`); return false }
      if (interrupted) {
        onProgress?.(written, total)
        await sleep(1000 * 2 ** (attempt - 1))
        continue // 下一轮带着这半截文件续传
      }
      const digest = hasher.digest('hex')
      if (pack.sha256 && pack.sha256 !== 'PENDING' && digest !== pack.sha256) {
        logLine(log, `校验失败：${digest} != ${pack.sha256}`)
        await rm(target, { force: true }).catch(() => {})
        return false
      }
      if (pack.bytes && written !== pack.bytes) {
        logLine(log, `长度不符：${written}/${pack.bytes}`)
        await sleep(1000 * 2 ** (attempt - 1))
        continue
      }
      onProgress?.(written, written)
      logLine(log, `下载完成 ${(written / 1048576).toFixed(1)} MB`)
      return true
    }
  }
  return false
}

async function writeProgress(privateDir, state, done, total, label) {
  const percent = total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 0
  const body = JSON.stringify({ state, done, total, percent, label, at: new Date().toISOString() })
  await writeFile(join(privateDir, 'voice-pack-progress.json'), body, 'utf8').catch(() => {})
}

/**
 * 保证 voice/ 就位。
 * @param {string} root 插件目录
 * @param {{url?: string, sha256?: string, bytes?: number, log?: (line: string) => void, onProgress?: (done: number, total: number) => void, force?: boolean}} [options]
 * @returns {Promise<{status: 'present'|'downloaded'|'failed', detail?: string}>}
 */
export async function ensureVoicePack(root, options = {}) {
  // tar.exe refuses to extract through a symlinked root (link: installs), so
  // resolve the plugin directory to its real path once before using it.
  try { root = await realpath(root) } catch {}
  const pack = { ...VOICE_PACK, ...options }
  const log = (line) => logLine(pack.log, `[${new Date().toISOString()}] ${line}`)
  const python = join(root, 'voice', 'runtime', 'python.exe')
  if (!options.force && (await exists(python))) return { status: 'present' }

  const privateDir = join(dshHome, 'skydive-private')
  await mkdir(privateDir, { recursive: true })
  const lock = join(privateDir, 'voice-pack.lock')
  let locked = true
  try {
    await mkdir(lock)
  } catch {
    // 锁目录来自被强杀的旧进程时会永远 busy：超过 2 小时的锁当作陈旧，清掉重试一次。
    let stale = false
    try { stale = Date.now() - (await stat(lock)).mtimeMs > 2 * 3600 * 1000 } catch {}
    if (stale) {
      await rm(lock, { recursive: true, force: true }).catch(() => {})
      try { await mkdir(lock) } catch { locked = false }
    } else locked = false
    if (!locked) {
      log('另一个下载正在进行，跳过')
      return { status: 'failed', detail: 'busy' }
    }
  }

  const archive = join(tmpdir(), `skydive-voice-${pack.label}.tgz`)
  try {
    // 镜像：SKYDIVE_VOICE_MIRROR 里逗号分隔；以 / 结尾当作目录前缀，否则当作完整地址。
    const mirror = String(process.env.SKYDIVE_VOICE_MIRROR || '').split(',').map((s) => s.trim()).filter(Boolean)
    if (mirror.length && !pack.mirrors) pack.mirrors = mirror.map((m) => (m.endsWith('/') ? m + `voice-pack-${pack.label}.tgz` : m))
    // 进度写进私有目录，浮窗/命令可读；默认 1 秒最多一次。
    const report = pack.onProgress || ((done, total) => { void writeProgress(privateDir, 'downloading', done, total, pack.label) })
    const drive = await stat(root)
    if (!drive) throw new Error('root missing')
    const freeProbe = await stat(tmpdir())
    if (!freeProbe) throw new Error('tmp missing')
    log(`目标 ${root}；剩余空间检查跳过（由系统决定）`)

    let size = -1
    try { size = (await stat(archive)).size } catch {}
    // 长度对上才当完整缓存用；半截文件留给 download() 续传，不再删掉重来。
    const complete = size >= 0 && (!pack.bytes || size === pack.bytes)
    if (!complete) {
      if (!(await download(pack, archive, log, report))) {
        await writeProgress(privateDir, 'failed', size > 0 ? size : 0, pack.bytes || 0, pack.label)
        return { status: 'failed', detail: 'download' }
      }
    } else {
      log('使用已下载的安装包')
    }

    const digest = await sha256File(archive)
    if (pack.sha256 && pack.sha256 !== 'PENDING' && digest !== pack.sha256) {
      log(`缓存校验失败，重新下载`)
      await rm(archive, { force: true })
      await writeProgress(privateDir, 'failed', 0, pack.bytes || 0, pack.label)
      return { status: 'failed', detail: 'checksum' }
    }

    await writeProgress(privateDir, 'extracting', pack.bytes || size, pack.bytes || size, pack.label)
    await run('tar.exe', ['-xzf', archive, '-C', root])
    if (!(await exists(python))) {
      log('解包后仍找不到 python.exe')
      return { status: 'failed', detail: 'extract' }
    }
    // 2.4.0 起用 SenseVoice 取代 Whisper：包内自带模型后，旧安装里的 voice/small 可以删掉（约 460 MB）。
    const sense = join(root, 'voice', 'sensevoice', 'model.int8.onnx')
    const legacy = join(root, 'voice', 'small')
    if ((await exists(sense)) && (await exists(legacy))) {
      await rm(legacy, { recursive: true, force: true }).catch(() => {})
      log('已清理旧的 Whisper 模型')
    }
    await writeFile(join(privateDir, 'python.txt'), python, 'utf8')
    await rm(archive, { force: true })
    await writeProgress(privateDir, 'ready', 1, 1, pack.label)
    log('语音包就位')
    return { status: 'downloaded' }
  } catch (error) {
    log(`异常：${error?.message || error}`)
    await writeProgress(privateDir, 'failed', 0, pack.bytes || 0, pack.label)
    return { status: 'failed', detail: String(error?.message || error) }
  } finally {
    await rm(lock, { recursive: true, force: true }).catch(() => {})
  }
}

/** 只读状态，供浮窗/命令显示。 */
export async function voicePackStatus(root) {
  const python = join(root, 'voice', 'runtime', 'python.exe')
  if (!(await exists(python))) return 'missing'
  const sense = join(root, 'voice', 'sensevoice', 'model.int8.onnx')
  return (await exists(sense)) ? 'present' : 'outdated'
}
