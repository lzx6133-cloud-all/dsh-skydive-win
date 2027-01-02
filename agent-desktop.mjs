// agent-desktop CLI 适配器。
//
// 这里只做三件事：找到可执行文件、给它一个合法的 AGENT_DESKTOP_HOME、把 JSON
// 信封解析成普通对象。不 import 任何 DSH 包，也不假定运行在 Cordis 里，因此
// 既可以被子进程里的工具插件用，也可以被测试直接调用。
//
// 约定：任何函数都不抛异常。失败一律返回
//   {ok:false, error:{code, message, hint?, detail?}, ...}
import {spawn} from 'node:child_process'
import {desktopEnvironment} from './launch-env.mjs'
import {AsyncLocalStorage} from 'node:async_hooks'
import {residentCall, residentStats, shutdownResident} from './mcp-resident.mjs'

// One SDK worker owns its adapter children. Never terminate a user application.
const scope = new AsyncLocalStorage()
const active = new Set()
let retired = false
export function withSignal(signal, fn) {
	return scope.run(signal, fn)
}
export function currentSignal() {
	return scope.getStore()
}
export function cancelled() {
	return retired || !!scope.getStore()?.aborted
}
function retire() {
	retired = true
	for (const cancel of [...active]) cancel()
	shutdownResident()
}
if (process.send && ['0','1'].includes(process.env.SKYDIVE_RECHECK)) {
	process.on('disconnect', retire)
	process.on('message', message => {
		if (message?.op !== 'cancel') return
		retire()
		if (process.connected) process.send({op:'desktop-cancelled', id:message.id}, () => {})
	})
}
import {existsSync, mkdirSync, statSync} from 'node:fs'
import {delimiter, dirname, isAbsolute, join} from 'node:path'
import {homedir} from 'node:os'
import {fileURLToPath} from 'node:url'
import {home as dshHome} from './home.mjs'

const EXE_NAMES = ['agent-desktop-win32-x64.exe', 'agent-desktop.exe', 'agent-desktop.cmd', 'agent-desktop']
const MAX_STDIO = 8 * 1024 * 1024
// npm 在 Windows 上装出来的命令是 .cmd 垫片。Node 的 spawn 直接执行 .cmd 会
// 抛 EINVAL（必须经 cmd.exe），所以在解析阶段就尽量换成它背后的真 exe。
const SCRIPT_RE = /\.(cmd|bat)$/i
// 插件自带一份 agent-desktop（Apache-2.0，win32-x64，4.28 MB）。别人装插件即得，
// 不依赖本机 npm 全局装过什么，也不怕 PATH 上只有 .cmd 垫片。
const BUNDLED = fileURLToPath(new URL('./vendor/agent-desktop-win32-x64.exe', import.meta.url))

let cachedBinary

function exeBeside(launcher) {
	const dir = dirname(launcher)
	for (const root of [dir, join(dir, 'node_modules', 'agent-desktop')]) {
		for (const name of EXE_NAMES) {
			if (SCRIPT_RE.test(name)) continue
			const hit = join(root, 'bin', name)
			if (isFile(hit)) return hit
		}
	}
	return null
}

function isFile(p) {
	try {
		return statSync(p).isFile()
	} catch {
		return false
	}
}

// 一个候选既可能是可执行文件，也可能是安装目录，还可能只是一个裸命令名。
function fromCandidate(candidate) {
	if (typeof candidate !== 'string' || !candidate.trim()) return null
	const raw = candidate.trim().replace(/^"(.*)"$/, '$1')
	if (isAbsolute(raw) || raw.includes('\\') || raw.includes('/')) {
		if (isFile(raw)) return exeBeside(raw) || raw
		for (const name of EXE_NAMES) {
			const direct = join(raw, name)
			if (isFile(direct)) return exeBeside(direct) || direct
			const nested = join(raw, 'bin', name)
			if (isFile(nested)) return exeBeside(nested) || nested
		}
		return null
	}
	for (const dir of String(process.env.PATH || '').split(delimiter)) {
		if (!dir) continue
		for (const name of EXE_NAMES) {
			const full = join(dir, name)
			if (isFile(full)) return exeBeside(full) || full
		}
	}
	return null
}

// 解析顺序：显式环境变量 → 与当前 node 同级的全局安装 → %APPDATA%\npm → PATH。
export function binary() {
	if (cachedBinary && isFile(cachedBinary)) return cachedBinary
	const nodeRoot = dirname(process.execPath)
	const appData = process.env.APPDATA || join(homedir(), 'AppData', 'Roaming')
	const candidates = [
		process.env.SKYDI_AGENT_DESKTOP,
		BUNDLED,
		join(nodeRoot, 'node_modules', 'agent-desktop'),
		join(appData, 'npm', 'node_modules', 'agent-desktop'),
		'agent-desktop'
	]
	for (const candidate of candidates) {
		const hit = fromCandidate(candidate)
		if (hit) {
			cachedBinary = hit
			return hit
		}
	}
	return null
}

export function resetBinaryCache() {
	cachedBinary = undefined
}

// agent-desktop 会把状态写进状态根；没有显式指定时默认落在浮窗私有目录，
// 避免默认路径的 DACL 检查直接报 PERM_DENIED。
export function home() {
	const dir = process.env.AGENT_DESKTOP_HOME || join(dshHome, 'skydive-private', 'agent-desktop')
	// 绝不预建目录：CLI 自己创建的状态根才带严格 DACL；由外部进程建出来的目录
	// 会继承父目录 ACL，status 直接报 state_root_privacy.ok=false / PERM_DENIED。
	return dir
}

function elapsed(started) {
	return Number(process.hrtime.bigint() - started) / 1e6
}

// 新的 MCP 常驻通道用于交互式电脑操作；旧的 run(argv) 仍是 raw 和启动失败时的
// 完整 CLI 回退。请求已经发出后若服务中断，residentCall 返回明确的失败，绝不重放
// 写入动作。只有服务尚未启动时返回 null，才允许安全地落回 CLI。
async function viaResident(tool, args, options = {}) {
	if (!options.mcp) return null
	if (cancelled() || options.signal?.aborted) return typedFailure('CANCELLED', '操作已取消', tool.replace(/^desktop_/, ''))
	const signal = options.signal ?? scope.getStore()
	return residentCall(tool, args, {
		timeoutMs: options.timeoutMs,
		headed: options.headed === true,
		signal,
	})
}
export {residentStats, shutdownResident}

function parseJson(text) {
	const trimmed = String(text || '').trim()
	if (!trimmed) return null
	try {
		return JSON.parse(trimmed)
	} catch {}
	// 少数子命令会在 JSON 前后打印提示行，取最后一个完整的对象行。
	const lines = trimmed.split(/\r?\n/).map(l => l.trim()).filter(Boolean)
	for (let i = lines.length - 1; i >= 0; i--) {
		if (!lines[i].startsWith('{') || !lines[i].endsWith('}')) continue
		try {
			return JSON.parse(lines[i])
		} catch {}
	}
	return null
}

function failure(code, message, started, extra = {}) {
	return {
		ok: false,
		command: null,
		json: null,
		data: null,
		error: {code, message},
		stdout: '',
		stderr: '',
		exitCode: null,
		elapsedMs: elapsed(started),
		truncated: false,
		...extra
	}
}

/**
 * 运行一次 CLI。
 * @param {string[]} argv 子命令与参数，例如 ['snapshot','--app','notepad','-i']
 * @returns {Promise<{ok:boolean, command:string|null, json:any, data:any, error:any, stdout:string, stderr:string, exitCode:number|null, elapsedMs:number, truncated:boolean}>}
 */
export function run(argv, options = {}) {
	const signal = options.signal ?? scope.getStore()
	if (cancelled() || signal?.aborted) return Promise.resolve(typedFailure('CANCELLED', '操作已取消', null))
	const started = process.hrtime.bigint()
	const args = (Array.isArray(argv) ? argv : [argv]).filter(a => a !== undefined && a !== null).map(String)
	const timeoutMs = Number.isFinite(options.timeoutMs) ? Math.max(1, Math.round(options.timeoutMs)) : 20000
	const bin = options.binary || binary()
	if (!bin) {
		return Promise.resolve(failure('NO_BINARY', '找不到 agent-desktop 可执行文件：设置 SKYDI_AGENT_DESKTOP 指向它，或确认它装在 node 同级 node_modules 里。', started))
	}
	return new Promise(resolve => {
		let child
		try {
			// .cmd/.bat 不能直接 spawn（Windows 上会 EINVAL），必须交给 cmd.exe。
			const script = SCRIPT_RE.test(bin)
			const comspec = process.env.ComSpec || 'cmd.exe'
			const file = script ? comspec : bin
			const argv = script
				? ['/d', '/s', '/c', `""${bin}" ${args.map(a => `"${String(a).replace(/"/g, '""')}"`).join(' ')}"`]
				: args
			child = spawn(file, argv, {
				env: desktopEnvironment({...process.env, AGENT_DESKTOP_HOME: home(), ...(options.env || {})}),
				cwd: options.cwd || undefined,
				windowsHide: true,
				windowsVerbatimArguments: script,
				stdio: ['pipe', 'pipe', 'pipe']
			})
		} catch (error) {
			resolve(failure('SPAWN_FAILED', String(error?.message || error), started, {command: args[0] || null}))
			return
		}
		let out = ''
		let err = ''
		let truncated = false
		let settled = false
		let timer = null
		const finish = payload => {
			if (settled) return
			settled = true
			active.delete(cancel)
			signal?.removeEventListener?.('abort', cancel)
			if (timer) clearTimeout(timer)
			resolve(payload)
		}
		const cancel = () => {
			if (settled) return
			try { child.kill() } catch {}
			finish(failure('CANCELLED', '操作已取消', started, {command: args[0]}))
		}
		active.add(cancel)
		signal?.addEventListener?.('abort', cancel, {once:true})
		const collect = (stream, name) => {
			stream.setEncoding('utf8')
			stream.on('data', chunk => {
				if ((name === 'out' ? out : err).length + chunk.length > MAX_STDIO) {
					truncated = true
					return
				}
				if (name === 'out') out += chunk
				else err += chunk
			})
			stream.on('error', () => {})
		}
		collect(child.stdout, 'out')
		collect(child.stderr, 'err')
		child.stdin.on('error', () => {})
		timer = setTimeout(() => {
			try {
				child.kill()
			} catch {}
			finish({
				...failure('TIMEOUT', `agent-desktop ${args[0]} 超过 ${timeoutMs}ms 未返回`, started),
				command: args[0] || null,
				stdout: out,
				stderr: err,
				truncated
			})
		}, timeoutMs)
		child.on('error', error => {
			finish(failure(String(error?.code || 'SPAWN_FAILED'), String(error?.message || error), started, {command: args[0] || null}))
		})
		child.on('close', exitCode => {
			const json = parseJson(out)
			const cliError = json && json.ok === false && json.error ? {
				code: String(json.error.code || 'CLI_ERROR'),
				message: String(json.error.message || ''),
				...(json.error.suggestion ? {hint: String(json.error.suggestion)} : {}),
				...(json.error.details ? {detail: json.error.details} : {}),
				...(json.error.recovery ? {recovery: json.error.recovery} : {})
			} : null
			const ok = json ? json.ok === true : exitCode === 0
			finish({
				ok,
				command: (json && json.command) || args[0] || null,
				json,
				data: json && 'data' in json ? json.data : null,
				error: ok ? null : cliError || {
					code: exitCode === 0 ? 'BAD_OUTPUT' : `EXIT_${exitCode}`,
					message: (err || out || '子命令失败且没有输出').slice(-2000)
				},
				stdout: out,
				stderr: err,
				exitCode: typeof exitCode === 'number' ? exitCode : null,
				elapsedMs: elapsed(started),
				truncated
			})
		})
		try {
			if (typeof options.stdin === 'string') child.stdin.end(options.stdin, 'utf8')
			else child.stdin.end()
		} catch {}
	})
}

// ---- 便捷封装：每个都是 1:1 的 CLI 子命令 ----

export async function status(options = {}) {
	return (await viaResident('desktop_status', {}, {timeoutMs: 15000, ...options})) ?? run(['status'], {timeoutMs: 15000, ...options})
}

export async function listApps(app, options = {}) {
	const opts = {timeoutMs: 15000, ...options}
	const resident = await viaResident('desktop_list_apps', app ? {app: String(app)} : {}, opts)
	if (resident) return resident
	const argv = ['list-apps']
	if (app) argv.push('--app', String(app))
	return run(argv, opts)
}

export async function listWindows(app, options = {}) {
	const opts = {timeoutMs: 15000, ...options}
	const resident = await viaResident('desktop_list_windows', app ? {app: String(app)} : {}, opts)
	if (resident) return resident
	const argv = ['list-windows']
	if (app) argv.push('--app', String(app))
	return run(argv, opts)
}

export async function listDisplays(options = {}) {
	const opts = {timeoutMs: 15000, ...options}
	return (await viaResident('desktop_list_displays', {}, opts)) ?? run(['list-displays'], opts)
}

// 同名应用开多个窗口时 CLI 会报 AMBIGUOUS_TARGET；这里挑一个可用窗口，
// 优先已聚焦的，其次第一个可见可访问的。
export async function resolveWindow(app, options = {}) {
	const result = await listWindows(app, options)
	if (!result.ok) return {ok: false, windowId: null, candidates: [], error: result.error, elapsedMs: result.elapsedMs}
	const list = Array.isArray(result.data) ? result.data : (result.data && Array.isArray(result.data.windows) ? result.data.windows : [])
	const usable = list.filter(w => w && w.id && w.accessible !== false && w.visible !== false)
	const pick = usable.find(w => w.is_focused) || usable[0]
	return {
		ok: Boolean(pick),
		windowId: pick ? pick.id : null,
		candidates: list.map(w => ({id: w.id, title: w.title, is_focused: Boolean(w.is_focused)})),
		error: pick ? null : {code: 'NO_WINDOW', message: '没有可用的窗口'},
		elapsedMs: result.elapsedMs
	}
}

// 默认只要可交互节点并折叠单链，这是给模型看的最小可用树。
export async function snapshot(app, options = {}) {
	const args = {}
	if (app) args.app = String(app)
	if (options.windowId) args.window_id = String(options.windowId)
	if (options.surface) args.surface = String(options.surface)
	if (options.root) args.root = String(options.root)
	if (options.interactiveOnly !== false) args.interactive_only = true
	if (options.compact !== false) args.compact = true
	if (options.skeleton) args.skeleton = true
	if (options.includeBounds) args.include_bounds = true
	if (Number.isFinite(options.maxDepth)) args.max_depth = Math.max(1, Math.round(options.maxDepth))
	args.timeout_ms = Number.isFinite(options.deadline) ? options.deadline : 5000
	const resident = await viaResident('desktop_snapshot', args, {timeoutMs: 20000, ...options})
	if (resident) return resident
	const argv = ['snapshot']
	if (app) argv.push('--app', String(app))
	if (options.windowId) argv.push('--window-id', String(options.windowId))
	if (options.surface) argv.push('--surface', String(options.surface))
	if (options.root) argv.push('--root', String(options.root))
	if (options.interactiveOnly !== false) argv.push('-i')
	if (options.compact !== false) argv.push('--compact')
	if (options.skeleton) argv.push('--skeleton')
	if (options.includeBounds) argv.push('--include-bounds')
	if (options.headed) argv.push('--headed')
	if (Number.isFinite(options.maxDepth)) argv.push('--max-depth', String(Math.max(1, Math.round(options.maxDepth))))
	argv.push('--timeout-ms', String(Number.isFinite(options.deadline) ? options.deadline : 5000))
	return run(argv, {timeoutMs: 20000, ...options})
}

export async function find(app, text, options = {}) {
	const args = {}
	if (app) args.app = String(app)
	if (options.windowId) args.window_id = String(options.windowId)
	if (options.role) args.role = String(options.role)
	if (options.name) args.name = String(options.name)
	if (options.value) args.value = String(options.value)
	if (options.description) args.description = String(options.description)
	if (options.nativeId) args.native_id = String(options.nativeId)
	if (options.state) args.states = [].concat(options.state).map(String)
	if (options.surface) args.surface = String(options.surface)
	if (options.root) args.root = String(options.root)
	if (text) args.text = String(text)
	if (options.exact) args.exact = true
	if (options.first) args.first = true
	if (options.count) args.count = true
	args.timeout_ms = Number.isFinite(options.deadline) ? options.deadline : 5000
	const resident = await viaResident('desktop_find', args, {timeoutMs: 20000, ...options})
	if (resident) return resident
	const argv = ['find']
	if (app) argv.push('--app', String(app))
	if (options.windowId) argv.push('--window-id', String(options.windowId))
	if (options.role) argv.push('--role', String(options.role))
	if (options.name) argv.push('--name', String(options.name))
	if (options.value) argv.push('--value', String(options.value))
	if (options.description) argv.push('--description', String(options.description))
	if (options.nativeId) argv.push('--native-id', String(options.nativeId))
	if (options.state) for (const token of [].concat(options.state)) argv.push('--state', String(token))
	if (options.surface) argv.push('--surface', String(options.surface))
	if (options.root) argv.push('--root', String(options.root))
	if (text) argv.push('--text', String(text))
	if (options.exact) argv.push('--exact')
	if (options.first) argv.push('--first')
	if (options.count) argv.push('--count')
	argv.push('--timeout-ms', String(Number.isFinite(options.deadline) ? options.deadline : 5000))
	return run(argv, {timeoutMs: 20000, ...options})
}

export async function click(ref, options = {}) {
	const wait = Number.isFinite(options.timeout) ? {timeout_ms: Math.round(options.timeout)} : {}
	const resident = await viaResident('desktop_click', {ref_id: String(ref), ...wait}, {timeoutMs: 15000, ...options})
	if (resident) return resident
	const argv = ['click', String(ref)]
	if (Number.isFinite(options.timeout)) argv.push('--timeout-ms', String(Math.round(options.timeout)))
	if (options.headed) argv.push('--headed')
	return run(argv, {timeoutMs: 15000, ...options})
}

// 走 --stdin，避免命令行长度上限和引号转义问题。
export async function typeText(text, options = {}) {
	const ref = options.ref
	if (!ref) return Promise.resolve(typedFailure('REF_REQUIRED', 'type 需要一个元素引用：先 snapshot 拿 @<snapshot_id>:eN', 'type'))
	const payload = typeof text === 'string' ? text : String(text ?? '')
	if (Buffer.byteLength(payload, 'utf8') > 10000) {
		return Promise.resolve(typedFailure('TEXT_TOO_LONG', 'type 的文本上限是 10000 字节，请拆成多次', 'type'))
	}
	const args = {ref_id: String(ref), text: payload}
	if (Number.isFinite(options.intervalMs)) args.interval_ms = Math.round(options.intervalMs)
	if (Number.isFinite(options.timeout)) args.timeout_ms = Math.round(options.timeout)
	const resident = await viaResident('desktop_type', args, options)
	if (resident) return resident
	const argv = ['type', String(ref), '--stdin']
	if (Number.isFinite(options.intervalMs)) argv.push('--interval-ms', String(Math.round(options.intervalMs)))
	if (Number.isFinite(options.timeout)) argv.push('--timeout-ms', String(Math.round(options.timeout)))
	if (options.headed) argv.push('--headed')
	return run(argv, {...options, stdin: payload})
}

export async function setValue(ref, value, options = {}) {
	const resident = await viaResident('desktop_set_value', {ref_id: String(ref), value: String(value ?? '')}, options)
	if (resident) return resident
	const argv = ['set-value', String(ref), '--stdin']
	return run(argv, {...options, stdin: String(value ?? '')})
}

// CLI 一次只吃一个 COMBO，多个按键组合时逐个发送并汇总。
export async function press(keys, options = {}) {
	const list = (Array.isArray(keys) ? keys : [keys]).filter(k => typeof k === 'string' && k.trim()).map(k => k.trim())
	if (!list.length) return typedFailure('KEYS_REQUIRED', 'key 需要至少一个组合键，例如 "ctrl+s" 或 ["ctrl","shift","p"]', 'press')
	const started = process.hrtime.bigint()
	const results = []
	for (const combo of list) {
		const resident = await viaResident('desktop_press', {combo, ...(options.app ? {app: String(options.app)} : {}), ...(options.force ? {force: true} : {}), ...(options.windowId ? {window_id: String(options.windowId)} : {})}, {timeoutMs: 15000, ...options})
		if (resident) {
			results.push({combo, ...resident})
			if (!resident.ok) break
			continue
		}
		const argv = ['press', combo]
		if (options.windowId) argv.push('--window-id', String(options.windowId))
		if (options.app) argv.push('--app', String(options.app))
		if (options.force) argv.push('--force')
		if (options.headed) argv.push('--headed')
		const item = await run(argv, {timeoutMs: 15000, ...options})
		results.push({combo, ...item})
		if (!item.ok) break
	}
	const failed = results.find(r => !r.ok)
	return {
		ok: !failed,
		command: 'press',
		json: failed?.json || results[results.length - 1]?.json || null,
		data: {completed:results.filter(r => r.ok).length, combos: list, results: results.map(r => ({combo: r.combo, ok: r.ok, error: r.error || null}))},
		error: failed ? failed.error : null,
		stdout: results.map(r => r.stdout).join(''),
		stderr: results.map(r => r.stderr).join(''),
		exitCode: failed?.exitCode ?? 0,
		elapsedMs: elapsed(started),
		truncated: results.some(r => r.truncated)
	}
}

// CLI 的 scroll 是「ref + 方向 + 格数」；这里同时接受 deltaX/deltaY 的写法，
// 只取符号和大致格数，仍然落到同一条命令上。
export async function scroll(options = {}) {
	let direction = options.direction
	let amount = options.amount
	if (!direction) {
		const dx = Number(options.deltaX || 0)
		const dy = Number(options.deltaY || 0)
		if (dy) {
			direction = dy < 0 ? 'up' : 'down'
			if (!amount) amount = Math.min(10, Math.max(1, Math.round(Math.abs(dy))))
		} else if (dx) {
			direction = dx < 0 ? 'left' : 'right'
			if (!amount) amount = Math.min(10, Math.max(1, Math.round(Math.abs(dx))))
		}
	}
	if (!options.ref) return Promise.resolve(typedFailure('REF_REQUIRED', 'scroll 需要一个可滚动元素的引用：先 snapshot 拿 @<snapshot_id>:eN', 'scroll'))
	const resident = await viaResident('desktop_scroll', {ref_id: String(options.ref), direction: String(direction || 'down'), ...(Number.isFinite(amount) ? {amount: Math.max(1, Math.round(amount))} : {})}, {timeoutMs: 15000, ...options})
	if (resident) return resident
	const argv = ['scroll', String(options.ref), '--direction', String(direction || 'down')]
	if (Number.isFinite(amount)) argv.push('--amount', String(Math.max(1, Math.round(amount))))
	if (options.headed) argv.push('--headed')
	return run(argv, {timeoutMs: 15000, ...options})
}

export async function launch(app, options = {}) {
	if (!app) return Promise.resolve(typedFailure('APP_REQUIRED', 'launch 需要应用名，例如 notepad 或 Weixin.exe', 'launch'))
	const mcpArgs = {app: String(app)}
	if (options.activate) mcpArgs.activate = true
	if (options.noAttach) mcpArgs.no_attach = true
	if (options.cwd) mcpArgs.cwd = String(options.cwd)
	if (Array.isArray(options.args) && options.args.length) mcpArgs.args = options.args.map(String)
	const env = Object.entries(desktopEnvironment(options.env || {}))
	if (env.length) mcpArgs.env = env.map(([key, value]) => `${key}=${value}`)
	if (Number.isFinite(options.launchTimeout)) mcpArgs.timeout = Math.round(options.launchTimeout)
	const resident = await viaResident('desktop_launch', mcpArgs, {timeoutMs: 40000, ...options})
	if (resident) return resident
	const argv = ['launch', String(app)]
	if (options.activate) argv.push('--activate')
	if (options.noAttach) argv.push('--no-attach')
	if (options.cwd) argv.push('--cwd', String(options.cwd))
	for (const arg of [].concat(options.args || [])) argv.push('--arg', String(arg))
	for (const [key, value] of env) argv.push('--env', `${key}=${value}`)
	if (Number.isFinite(options.launchTimeout)) argv.push('--timeout', String(Math.round(options.launchTimeout)))
	if (options.headed) argv.push('--headed')
	return run(argv, {timeoutMs: 40000, ...options})
}

// CLI 里 `focus` 是聚焦某个元素；聚焦应用窗口是 focus-window（抢焦点，需要 --headed）。
export async function focus(app, options = {}) {
	const mcpArgs = {}
	if (app) mcpArgs.app = String(app)
	if (options.windowId) mcpArgs.window_id = String(options.windowId)
	if (options.title) mcpArgs.title = String(options.title)
	const resident = await viaResident('desktop_focus_window', mcpArgs, {headed: options.headed !== false, timeoutMs: 20000, ...options})
	if (resident) return resident
	const argv = ['focus-window']
	if (app) argv.push('--app', String(app))
	if (options.windowId) argv.push('--window-id', String(options.windowId))
	if (options.title) argv.push('--title', String(options.title))
	if (options.headed !== false) argv.push('--headed')
	return run(argv, {timeoutMs: 20000, ...options})
}

export async function elementFocus(ref, options = {}) {
	return (await viaResident('desktop_focus', {ref_id: String(ref)}, {timeoutMs: 15000, ...options})) ?? run(['focus', String(ref)], {timeoutMs: 15000, ...options})
}

export async function screenshot(path, options = {}) {
	const mcpArgs = {}
	if (path) mcpArgs.output_path = String(path)
	if (options.app) mcpArgs.app = String(options.app)
	if (options.windowId) mcpArgs.window_id = String(options.windowId)
	if (Number.isFinite(options.screen)) mcpArgs.screen = Math.round(options.screen)
	const resident = await viaResident('desktop_screenshot', mcpArgs, {timeoutMs: 20000, ...options})
	if (resident) return resident
	const argv = ['screenshot']
	if (path) argv.push(String(path))
	if (options.app) argv.push('--app', String(options.app))
	if (options.windowId) argv.push('--window-id', String(options.windowId))
	if (Number.isFinite(options.screen)) argv.push('--screen', String(Math.round(options.screen)))
	return run(argv, {timeoutMs: 20000, ...options})
}

export function raw(argv, options = {}) {
	const list = Array.isArray(argv) ? argv : String(argv || '').split(/\s+/).filter(Boolean)
	if (!list.length) return Promise.resolve(typedFailure('ARGV_REQUIRED', 'raw 需要 argv，例如 ["list-displays"]', 'raw'))
	return run(list, options)
}

function typedFailure(code, message, command) {
	return {
		ok: false,
		command: command || null,
		json: null,
		data: null,
		error: {code, message},
		stdout: '',
		stderr: '',
		exitCode: null,
		elapsedMs: 0,
		truncated: false
	}
}

/**
 * 把 snapshot 的树压平成 [{ref,name,role,value}]，供快路径和工具输出使用。
 * 传 run() 的返回值或 snapshot 的 JSON 都可以。
 */
export function compact(value, options = {}) {
	const max = Number.isFinite(options.max) ? options.max : 600
	const valueLength = Number.isFinite(options.valueLength) ? options.valueLength : 200
	const json = value && value.json !== undefined ? value.json : value
	const data = json && json.data !== undefined ? json.data : json
	const tree = data && data.tree !== undefined ? data.tree : data
	const rows = []
	const walk = node => {
		if (!node || typeof node !== 'object' || rows.length >= max) return
		const ref = node.ref_id || node.ref || null
		if (ref) {
			let text = null
			if (typeof node.value === 'string') text = node.value.length > valueLength ? node.value.slice(0, valueLength) + '…' : node.value
			else if (typeof node.value === 'number') text = node.value
			const row = {
				ref: String(ref),
				name: node.name == null ? '' : String(node.name).slice(0, 200),
				role: node.role || node.role_description || '',
				value: text
			}
			if (Array.isArray(node.states) && node.states.length) {
				row.states = node.states
				// 屏外节点点不动（ACTION_FAILED: visible），标出来省得模型白试一次。
				if (node.states.includes('offscreen')) row.offscreen = true
			}
			rows.push(row)
		}
		for (const child of [].concat(node.children || [])) walk(child)
	}
	walk(tree)
	return rows
}

export function snapshotMeta(value) {
	const json = value && value.json !== undefined ? value.json : value
	const data = json && json.data !== undefined ? json.data : json
	if (!data || typeof data !== 'object') return null
	return {
		app: data.app || null,
		snapshotId: data.snapshot_id || null,
		refCount: data.ref_count ?? null,
		complete: data.complete !== false
	}
}

/** 引用失效类错误归一：调用方据此提示「重新 snapshot」。 */
export const STALE_CODES = new Set(['SNAPSHOT_NOT_FOUND', 'ELEMENT_NOT_FOUND', 'REF_NOT_FOUND', 'ELEMENT_STALE', 'STALE_REF', 'NODE_NOT_FOUND'])

export function isStale(error) {
	return Boolean(error && STALE_CODES.has(String(error.code || '')))
}

export default {
	binary,
	home,
	run,
	status,
	listApps,
	listWindows,
	listDisplays,
	resolveWindow,
	snapshot,
	find,
	click,
	typeText,
	setValue,
	press,
	scroll,
	launch,
	focus,
	elementFocus,
	screenshot,
	raw,
	residentStats,
	shutdownResident,
	compact,
	snapshotMeta,
	isStale,
	STALE_CODES
}
