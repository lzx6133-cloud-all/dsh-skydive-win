// 断点续传回归：本地 HTTP 服务模拟「下到一半连接被掐断」，验证下一次请求带 Range、最终 sha256 正确；
// 再验证服务器忽略 Range（回 200）时能从头恢复，以及校验失败时删掉坏包。
// 运行：node test/voice-pack-resume.mjs
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { download } from '../voice-pack.mjs'

const payload = randomBytes(3 * 1024 * 1024 + 123)
const sha256 = createHash('sha256').update(payload).digest('hex')
const CUT = 1024 * 1024

let mode = 'cut' // cut | ignore-range | ok
const seen = []
const server = createServer((req, res) => {
  const range = req.headers.range || ''
  seen.push(range)
  const m = /bytes=(\d+)-/.exec(range)
  if (mode === 'cut' && !m) {
    res.writeHead(200, { 'content-length': payload.length })
    res.write(payload.subarray(0, CUT), () => setTimeout(() => res.destroy(), 40))
    return
  }
  if (mode === 'ignore-range' || !m) {
    res.writeHead(200, { 'content-length': payload.length })
    res.end(payload)
    return
  }
  const start = Number(m[1])
  res.writeHead(206, {
    'content-range': `bytes ${start}-${payload.length - 1}/${payload.length}`,
    'content-length': payload.length - start,
  })
  res.end(payload.subarray(start))
})
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const url = `http://127.0.0.1:${server.address().port}/voice-pack-test.tgz`
const dir = await mkdtemp(join(tmpdir(), 'skydive-vp-test-'))
const lines = []
const log = (l) => lines.push(l)
const pack = { url, sha256, bytes: payload.length, label: 'test' }
const digestOf = async (p) => createHash('sha256').update(await readFile(p)).digest('hex')

try {
  // 1) 第一次被掐断 → 保留半截文件 → 自动续传
  const target = join(dir, 'resume.tgz')
  const progress = []
  const ok = await download(pack, target, log, (done, total) => progress.push({ done, total }))
  assert.equal(ok, true, '被掐断后应自动续传成功')
  assert.equal(seen.length, 2, '一次断线 + 一次续传，共 2 个请求')
  assert.equal(seen[0], '')
  // 服务端先写满 CUT 字节再掐断连接：断线时 onProgress 会带一次「已收」，应正好是 CUT。
  const got = CUT
  assert.ok(progress.some((p) => p.done === CUT), '断线时应上报一次已收字节数')
  assert.equal(seen[1], `bytes=${got}-`, '第二次请求的 Range 必须从已落盘字节数开始')
  assert.equal(progress.at(-1).done, payload.length)
  assert.equal(await digestOf(target), sha256, '续传后 sha256 必须与原文一致')
  console.log(`PASS 1 断线续传：已收 ${got} 字节，第二次带 Range=${seen[1]}，sha256 一致`)

  // 2) 服务器忽略 Range、回 200 整包：要从头覆盖，不能把整包追加到半截文件后面
  mode = 'ignore-range'
  seen.length = 0
  const target2 = join(dir, 'ignored.tgz')
  await writeFile(target2, payload.subarray(0, 500000))
  const ok2 = await download(pack, target2, log)
  assert.equal(ok2, true)
  assert.equal(seen.length, 1)
  assert.equal(seen[0], 'bytes=500000-')
  assert.equal((await stat(target2)).size, payload.length, '长度应为整包，而不是 500000 + 整包')
  assert.equal(await digestOf(target2), sha256)
  console.log('PASS 2 服务器回 200 时从头覆盖，长度与 sha256 正确')

  // 3) 内容被篡改（sha256 对不上）：返回 false 并删除坏包
  mode = 'ok'
  seen.length = 0
  const target3 = join(dir, 'bad.tgz')
  const ok3 = await download({ ...pack, sha256: '0'.repeat(64) }, target3, log)
  assert.equal(ok3, false)
  await assert.rejects(stat(target3), '校验失败后坏包应被删掉')
  console.log('PASS 3 sha256 不符时返回 false 并清理坏包')
  console.log('\nRESULT voice-pack resume: 3/3')
} finally {
  server.closeAllConnections?.()
  await new Promise((r) => server.close(r))
  await rm(dir, { recursive: true, force: true }).catch(() => {})
}
