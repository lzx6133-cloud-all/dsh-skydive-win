// 语音包下载器回归：本地 HTTP 服务 → 下载 → 校验 → tar 解包 → 写 python.txt
// 不起外网：只验证代码路径，真实资产的 sha256 由 release 上传后单独核对。
import { createServer } from 'node:http'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ensureVoicePack } from '../voice-pack.mjs'

const scratch = mkdtempSync(join(tmpdir(), 'skydive-vp-test-'))
const stage = join(scratch, 'stage')
mkdirSync(join(stage, 'voice', 'runtime'), { recursive: true })
mkdirSync(join(stage, 'voice', 'small'), { recursive: true })
writeFileSync(join(stage, 'voice', 'runtime', 'python.exe'), 'fake-python')
writeFileSync(join(stage, 'voice', 'small', 'model.bin'), Buffer.alloc(1024, 7))
const tgz = join(scratch, 'pack.tgz')
execFileSync('tar.exe', ['-czf', tgz, '-C', stage, 'voice'])
const bytes = readFileSync(tgz)
const sha256 = createHash('sha256').update(bytes).digest('hex')

const pythonTxt = join(process.env.USERPROFILE || tmpdir(), '.dsh', 'skydive-private', 'python.txt')
const saved = existsSync(pythonTxt) ? readFileSync(pythonTxt, 'utf8') : null

let hits = 0
const server = createServer((request, response) => {
  hits += 1
  if (request.url !== '/pack.tgz') {
    response.writeHead(404).end()
    return
  }
  response.writeHead(200, { 'content-length': bytes.length, 'content-type': 'application/octet-stream' })
  response.end(bytes)
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const url = `http://127.0.0.1:${server.address().port}/pack.tgz`

const results = []
function check(name, condition, detail = '') {
  results.push({ name, ok: !!condition, detail })
}

try {
  const root = mkdtempSync(join(scratch, 'plugin-'))
  const first = await ensureVoicePack(root, { url, sha256, bytes: bytes.length, label: 'test' })
  check('下载并解包', first.status === 'downloaded', JSON.stringify(first))
  check('python.exe 就位', existsSync(join(root, 'voice', 'runtime', 'python.exe')))
  check('模型文件就位', existsSync(join(root, 'voice', 'small', 'model.bin')))
  check('python.txt 指向运行时', readFileSync(pythonTxt, 'utf8').endsWith(join('voice', 'runtime', 'python.exe')))

  const again = await ensureVoicePack(root, { url, sha256, bytes: bytes.length, label: 'test' })
  check('已存在时跳过下载', again.status === 'present' && hits === 1, `hits=${hits}`)

  const bad = mkdtempSync(join(scratch, 'plugin-bad-'))
  const wrong = await ensureVoicePack(bad, { url, sha256: 'f'.repeat(64), bytes: bytes.length, label: 'test' })
  check('摘要不符时失败', wrong.status === 'failed' && wrong.detail === 'download', JSON.stringify(wrong))
  check('摘要不符不留半成品', !existsSync(join(bad, 'voice', 'runtime', 'python.exe')))

  const missing = await ensureVoicePack(mkdtempSync(join(scratch, 'plugin-404-')), { url: url.replace('pack.tgz', 'nope.tgz'), sha256, label: 'test' })
  check('404 时失败且不抛异常', missing.status === 'failed')
} finally {
  server.close()
  if (saved === null) rmSync(pythonTxt, { force: true })
  else writeFileSync(pythonTxt, saved, 'utf8')
  rmSync(scratch, { recursive: true, force: true })
}

const failed = results.filter((item) => !item.ok)
for (const item of results) console.log(`${item.ok ? 'ok  ' : 'FAIL'} ${item.name}${item.detail ? ` (${item.detail})` : ''}`)
console.log(failed.length ? `${failed.length} failed · ${results.length - failed.length} passed` : `all ${results.length} passed`)
process.exit(failed.length ? 1 : 0)