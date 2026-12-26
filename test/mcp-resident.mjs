import test from 'node:test'
import assert from 'node:assert/strict'
import {existsSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {residentCall, residentStats, shutdownResident} from '../mcp-resident.mjs'

const vendor = fileURLToPath(new URL('../vendor/agent-desktop-win32-x64.exe', import.meta.url))
// Headless CI runners can start the engine, but no interactive desktop is guaranteed.
// The real resident MCP test is mandatory on a Windows developer/desktop machine.
const available = process.platform === 'win32' && existsSync(vendor) && process.env.CI !== 'true'
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

test('常驻 MCP：真实官方服务可初始化、复用、取消并重启', {skip: !available, timeout: 30000}, async () => {
	try {
		const first = await residentCall('desktop_status', {}, {timeoutMs: 10000})
		assert.equal(first?.ok, true, JSON.stringify(first?.error))
		assert.equal(first.command, 'status')
		assert.equal(typeof first.data.session_id, 'string')
		const pid = residentStats().servers[0].pid
		const second = await residentCall('desktop_list_displays', {}, {timeoutMs: 10000})
		assert.equal(second?.ok, true, JSON.stringify(second?.error))
		const stats = residentStats()
		assert.equal(stats.servers[0].pid, pid, '第二个请求必须复用同一个服务进程')
		assert.ok(stats.warm >= 1)
		assert.equal(stats.transportErrors, 0)

		// 错误仍由官方引擎产生，适配器不改写错误码。
		const missing = await residentCall('desktop_snapshot', {app: '__skydive_no_such_app__', timeout_ms: 1000}, {timeoutMs: 10000})
		assert.equal(missing.ok, false)
		assert.equal(missing.error.code, 'APP_NOT_FOUND')
		assert.equal(residentStats().servers[0].pid, pid)

		// 已发出的长查询可以被取消；旧服务被收掉，不会与下一次请求并行执行。
		const controller = new AbortController()
		const pending = residentCall('desktop_find', {text: '__skydive_missing_control__', timeout_ms: 5000}, {timeoutMs: 10000, signal: controller.signal})
		await sleep(40)
		controller.abort()
		const cancelled = await pending
		assert.equal(cancelled.ok, false)
		assert.equal(cancelled.error.code, 'CANCELLED')
		const restarted = await residentCall('desktop_status', {}, {timeoutMs: 10000})
		assert.equal(restarted?.ok, true, JSON.stringify(restarted?.error))
		assert.notEqual(residentStats().servers[0].pid, pid, '取消后首次调用应重新启动服务')

		// 请求超时同样终止当前服务，让下一次调用拿到干净状态。
		const short = await residentCall('desktop_find', {text: '__skydive_missing_control__', timeout_ms: 5000}, {timeoutMs: 25})
		assert.equal(short.ok, false)
		assert.equal(short.error.code, 'TIMEOUT')
		assert.equal(residentStats().servers.length, 0)
	} finally {
		shutdownResident()
	}
	assert.equal(residentStats().servers.length, 0)
})
