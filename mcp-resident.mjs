// 常驻的 agent-desktop MCP 执行服务。只负责协议与进程生命周期；动作仍由官方
// 引擎执行，snapshot 引用、实时校验、语义投递和失败回退都不在这里绕过。
import {spawn} from 'node:child_process'
import {desktopEnvironment} from './launch-env.mjs'
import {statSync} from 'node:fs'
import {homedir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {home as dshHome} from './home.mjs'

const MAX_OUT = 8 * 1024 * 1024
const servers = new Map()
let nextSession = 0
let closed = false
export const stats = {calls: 0, completed: 0, warm: 0, spawned: 0, restarts: 0, transportErrors: 0}

function isFile(path) {
	try { return statSync(path).isFile() } catch { return false }
}
function elapsed(started) { return Number(process.hrtime.bigint() - started) / 1e6 }
function failure(code, message, started, extra = {}) {
	return {ok: false, command: null, json: null, data: null, error: {code, message}, stdout: '', stderr: '', exitCode: null, elapsedMs: elapsed(started), truncated: false, ...extra}
}
function normalizeError(error) {
	if (!error || typeof error !== 'object') return {code: 'CLI_ERROR', message: String(error || 'agent-desktop 操作失败')}
	return {
		code: String(error.code || 'CLI_ERROR'),
		message: String(error.message || ''),
		...(error.suggestion ? {hint: String(error.suggestion)} : {}),
		...(error.details ? {detail: error.details} : {}),
		...(error.recovery ? {recovery: error.recovery} : {}),
		...(error.disposition ? {disposition: error.disposition} : {}),
	}
}

function startServer(headed) {
	const bin = process.env.SKYDI_AGENT_DESKTOP || fileURLToPath(new URL('./vendor/agent-desktop-win32-x64.exe', import.meta.url))
	if (!isFile(bin) || /\.(cmd|bat)$/i.test(bin)) throw Error('常驻服务需要 agent-desktop 可执行文件')
	const session = `skydive-${process.pid}-${++nextSession}`
	const args = ['mcp', '--session', session, ...(headed ? ['--headed'] : [])]
	// CLI 自己创建状态根才能拿到严格 DACL；这里不预建目录。默认落点与旧 CLI 相同。
	const home = process.env.AGENT_DESKTOP_HOME || join(dshHome, 'skydive-private', 'agent-desktop')
	const child = spawn(bin, args, {
		env: {...desktopEnvironment(), AGENT_DESKTOP_HOME: home},
		windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
	})
	const server = {child, headed, pending: new Map(), nextId: 1, out: '', err: '', stderr: '', exited: false, ready: null}
	child.stderr.setEncoding('utf8')
	child.stderr.on('data', chunk => { server.stderr = (server.stderr + chunk).slice(-4000); server.err = server.stderr })
	child.stdout.setEncoding('utf8')
	child.stdout.on('data', chunk => {
		server.out += chunk
		if (server.out.length > MAX_OUT) {
			server.out = ''
			stop(server, 'RESIDENT_OUTPUT_LIMIT', '常驻服务输出超过上限')
			return
		}
		let at
		while ((at = server.out.indexOf('\n')) >= 0) {
			const line = server.out.slice(0, at).trim()
			server.out = server.out.slice(at + 1)
			if (!line) continue
			let message
			try { message = JSON.parse(line) } catch { continue }
			// notifications/initialized 无响应；其它带 id 的响应交给对应调用。
			if (message?.id === undefined || message?.id === null) continue
			const entry = server.pending.get(message.id)
			if (!entry) continue
			server.pending.delete(message.id)
			clearTimeout(entry.timer)
			entry.signal?.removeEventListener?.('abort', entry.cancel)
			entry.resolve(message)
		}
	})
	child.on('error', error => stop(server, 'RESIDENT_UNAVAILABLE', String(error?.message || error)))
	child.on('close', code => stop(server, 'RESIDENT_LOST', `常驻操控服务已退出（${code ?? 'unknown'}）`, true))
	server.gone = new Promise(resolve => { server.resolveGone = resolve })
	server.stop = reason => stop(server, 'CANCELLED', reason || '操作已取消')
	server.send = (method, params, options = {}) => exchange(server, method, params, options)
	return server
}

function stop(server, code, message, fromExit = false) {
	if (server.exited) return
	server.exited = true
	server.resolveGone?.()
	const key = server.headed ? 'headed' : 'semantic'
	if (servers.get(key) === server) servers.delete(key)
	for (const [id, entry] of server.pending) {
		server.pending.delete(id)
		clearTimeout(entry.timer)
		entry.signal?.removeEventListener?.('abort', entry.cancel)
		entry.resolve({_failure: {code, message}})
	}
	if (!fromExit) { try { server.child.kill() } catch {} }
}

function exchange(server, method, params, options = {}) {
	if (server.exited) return Promise.resolve({_failure: {code: 'RESIDENT_LOST', message: '常驻服务已退出'}})
	if (options.signal?.aborted || closed) return Promise.resolve({_failure: {code: 'CANCELLED', message: '操作已取消'}})
	const id = server.nextId++
	const timeout = Number.isFinite(options.timeoutMs) ? Math.max(1, Math.round(options.timeoutMs)) : 20000
	return new Promise(resolve => {
		const entry = {}
		entry.signal = options.signal
		entry.resolve = resolve
		entry.cancel = () => {
			if (!server.pending.delete(id)) return
			clearTimeout(entry.timer)
			resolve({_failure: {code: 'CANCELLED', message: '操作已取消'}})
			// 对应动作可能已在引擎里开始；终止本次服务，不能让它与 fallback 并行。
			stop(server, 'CANCELLED', '操作已取消')
		}
		entry.timer = setTimeout(() => {
			if (!server.pending.delete(id)) return
			options.signal?.removeEventListener?.('abort', entry.cancel)
			resolve({_failure: {code: 'TIMEOUT', message: `agent-desktop ${method} 超过 ${timeout}ms 未返回`}})
			stop(server, 'TIMEOUT', '操作超时')
		}, timeout)
		server.pending.set(id, entry)
		options.signal?.addEventListener?.('abort', entry.cancel, {once: true})
		try { server.child.stdin.write(JSON.stringify({jsonrpc: '2.0', id, ...(method ? {method, params} : {result: params})}) + '\n') }
		catch (error) {
			if (!server.pending.delete(id)) return
			clearTimeout(entry.timer)
			resolve({_failure: {code: 'RESIDENT_LOST', message: String(error?.message || error)}})
		}
	})
}

async function getServer(headed, signal) {
	const key = headed ? 'headed' : 'semantic'
	let server = servers.get(key)
	if (server?.exited) { servers.delete(key); server = undefined }
	if (server) {
		let onAbort
		const aborted = signal ? new Promise((_, reject) => {
			onAbort = () => reject(Error('操作已取消'))
			if (signal.aborted) onAbort()
			else signal.addEventListener('abort', onAbort, {once: true})
		}) : new Promise(() => {})
		try {
			await Promise.race([server.ready, aborted])
		} catch {
			return null
		} finally {
			if (onAbort) signal?.removeEventListener('abort', onAbort)
		}
		if (!server.exited && !signal?.aborted) { stats.warm++; return server }
		return null
	}
	try {
		server = startServer(headed)
		servers.set(key, server)
		stats.spawned++
		server.ready = (async () => {
			const init = await exchange(server, 'initialize', {protocolVersion: '2024-11-05', capabilities: {}, clientInfo: {name: 'dsh-skydive', version: '1.0'}}, {timeoutMs: 8000, signal})
			if (init._failure || init.error || !init.result) throw Error(init._failure?.message || init.error?.message || 'MCP initialize 失败')
			try { server.child.stdin.write(JSON.stringify({jsonrpc: '2.0', method: 'notifications/initialized'}) + '\n') } catch {}
		})()
		await server.ready
		return server
	} catch {
		if (server) stop(server, 'RESIDENT_UNAVAILABLE', '常驻服务启动失败')
		return null
	}
}

/** 调用一个官方 MCP 工具。服务不可启动时返回 null，让调用方使用原来的 CLI。 */
export async function residentCall(tool, args = {}, options = {}) {
	if (closed || options.resident === false) return null
	const started = process.hrtime.bigint()
	const signal = options.signal
	if (signal?.aborted) return failure('CANCELLED', '操作已取消', started, {command: tool})
	const server = await getServer(options.headed === true, signal)
	if (signal?.aborted) return failure('CANCELLED', '操作已取消', started, {command: tool})
	if (!server) return null
	stats.calls++
	const response = await server.send('tools/call', {name: tool, arguments: args}, {timeoutMs: options.timeoutMs, signal})
	if (response._failure) {
		stats.transportErrors++
		if (response._failure.code === 'CANCELLED') stop(server, 'CANCELLED', response._failure.message)
		return failure(response._failure.code, response._failure.message, started, {command: tool})
	}
	stats.completed++
	const result = response.result
	if (response.error) {
		const message = String(response.error.message || 'MCP 请求失败')
		return {...failure('MCP_ERROR', message, started, {command: tool}), error: {code: 'MCP_ERROR', message}}
	}
	let envelope = result?.structuredContent
	if (!envelope || typeof envelope !== 'object') {
		const text = Array.isArray(result?.content) ? result.content.filter(x => x?.type === 'text').map(x => x.text).join('\n') : ''
		try { envelope = JSON.parse(text) } catch {}
		if (!envelope) {
			const message = text || `MCP 未返回可解析的信封（${tool}）`
			return failure(result?.isError ? 'MCP_TOOL_ERROR' : 'BAD_OUTPUT', message.slice(-2000), started, {command: tool, stdout: text.slice(-8000)})
		}
	}
	if (typeof envelope !== 'object' || typeof envelope.ok !== 'boolean') return failure('BAD_OUTPUT', `MCP 返回了不认识的信封（${tool}）`, started, {command: tool})
	const ok = envelope.ok === true
	return {
		ok,
		command: envelope.command || args.command || null,
		json: envelope,
		data: envelope.data ?? null,
		error: ok ? null : normalizeError(envelope.error),
		stdout: JSON.stringify(envelope),
		stderr: '',
		exitCode: ok ? 0 : 1,
		elapsedMs: elapsed(started),
		truncated: false,
		resident: options.headed === true ? 'headed' : 'semantic',
	}
}

export function shutdownResident() {
	closed = true
	for (const server of [...servers.values()]) stop(server, 'CANCELLED', '操控服务已关闭')
	servers.clear()
}

export function residentStats() {
	return {...stats, servers: [...servers.values()].filter(s => !s.exited).map(s => ({headed: s.headed, pending: s.pending.size, pid: s.child.pid}))}
}
