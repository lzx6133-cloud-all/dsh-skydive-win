// Second-cursor overlay for skydive-desktop: drives the official DSH CUA
// animator executable (the same one @deepseek-ai/dsh-cua-animations spawns)
// so automatic actions get the same cobalt virtual pointer and window border
// as built-in computer use. Best-effort: every failure falls back to no
// overlay, and no failure changes the result of the real action.
import {spawn} from 'node:child_process'
import {statSync} from 'node:fs'
import {dirname, join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {cli} from './config.mjs'
import {residentCall} from './mcp-resident.mjs'
import * as ad from './agent-desktop.mjs'

const OWNER = 'skydive-panel-' + process.pid
const here = dirname(fileURLToPath(import.meta.url))
const EXE_PARTS = ['app.asar.unpacked', 'dsh', 'node_modules', '@deepseek-ai', 'dsh-cua-animations', 'native', 'bin', 'win32-x64', 'dsh-cua-animator.exe']
const POINT_TIMEOUT_MS = 10000
const POINT_WAIT_MS = 1500
const MAX_BOUNDS = 4000
const MAX_SNAPSHOTS = 64
const T0 = Date.now()
function dbg(...args) { if (process.env.SKYDI_CUA_DEBUG) try { console.error('[skydive-anim +' + (Date.now() - T0) + 'ms]', ...args) } catch {} }

let binaryCache = null
let child = null
let nextId = 0
const pending = new Map()
const snapshotWindow = new Map()
const cachedBounds = new Map()
let helper = null
let helperSeq = 0
const helperPending = new Map()
const rectCache = new Map()
let lastHwnd = 0

function isFile(path) {
	try { return statSync(path).isFile() } catch { return false }
}

function candidateRoots() {
	const roots = new Set()
	if (process.resourcesPath) roots.add(String(process.resourcesPath))
	const cliPath = String(cli || '').replace(/\\/g, '/')
	const match = /^(.*?)\/(?:app|app\.asar)\/dsh\//.exec(cliPath)
	if (match) roots.add(match[1])
	if (process.env.LOCALAPPDATA) roots.add(join(process.env.LOCALAPPDATA, 'Programs', 'DeepSeek Harness', 'resources'))
	return [...roots]
}

function animatorBinary() {
	const forced = process.env.SKYDI_CUA_ANIMATOR
	if (forced && forced !== 'off' && isFile(forced)) return forced
	if (binaryCache && isFile(binaryCache)) return binaryCache
	for (const root of candidateRoots()) {
		const hit = join(root, ...EXE_PARTS)
		if (isFile(hit)) { binaryCache = hit; return hit }
	}
	return null
}

export function animatorEnabled() {
	if (String(process.env.SKYDI_CUA_ANIMATOR || '').toLowerCase() === 'off') return false
	return Boolean(animatorBinary())
}

/** Start and configure the animator early so the first pointer is immediate. */
export function prime() {
	try {
		if (!animatorEnabled()) return
		start()
		startHelper()
	} catch {}
}

function resolvePending(value) {
	for (const [id, entry] of [...pending]) {
		pending.delete(id)
		clearTimeout(entry.timer)
		entry.resolve(value)
	}
}

function start() {
	if (child && child.stdin && child.stdin.writable) return child
	const exe = animatorBinary()
	if (!exe) return null
	let proc
	try {
		proc = spawn(exe, [], {windowsHide: true, stdio: ['pipe', 'pipe', 'ignore']})
	} catch { return null }
	child = proc
	dbg('animator spawned', proc.pid, exe)
	proc.stdout.setEncoding('utf8')
	let buffer = ''
	proc.stdout.on('data', chunk => {
		buffer += chunk
		let at
		while ((at = buffer.indexOf('\n')) >= 0) {
			const line = buffer.slice(0, at).trim()
			buffer = buffer.slice(at + 1)
			if (!line) continue
			let message
			try { message = JSON.parse(line) } catch { continue }
			const entry = pending.get(message?.id)
			if (entry) { pending.delete(message.id); clearTimeout(entry.timer); dbg('animator reply', entry.method, JSON.stringify(message)); entry.resolve(message) }
			else dbg('animator late reply', JSON.stringify(message))
		}
		if (buffer.length > 65536) buffer = ''
	})
	proc.stdin.on('error', error => { dbg('animator stdin error', error?.message); if (child === proc) child = null; resolvePending(null) })
	proc.on('error', error => { dbg('animator error', error?.message); if (child === proc) child = null; resolvePending(null) })
	proc.on('exit', code => { dbg('animator exit', code); if (child === proc) child = null; resolvePending(null) })
	void write({method: 'configure', reducedMotion: false, defaultHint: 'DeepSeek Harness 正在操作', defaultShortHint: '操作中'}, 600)
	return proc
}

function write(message, timeoutMs) {
	const proc = child || start()
	if (!proc || !proc.stdin || !proc.stdin.writable) return Promise.resolve(null)
	const id = ++nextId
	return new Promise(resolve => {
		const entry = {
			method: message.method,
			timer: setTimeout(() => { pending.delete(id); dbg('animator timeout', message.method); resolve(null) }, timeoutMs),
			resolve: value => { clearTimeout(entry.timer); resolve(value) },
		}
		pending.set(id, entry)
		try { proc.stdin.write(JSON.stringify({id, ...message}) + '\n') }
		catch { pending.delete(id); clearTimeout(entry.timer); resolve(null) }
	})
}

function resolveHelperPending(value) {
	for (const [id, entry] of [...helperPending]) {
		helperPending.delete(id)
		clearTimeout(entry.timer)
		entry.resolve(value)
	}
}

// One resident bounds helper per SDK worker; .NET Framework startup is slow,
// so it is primed together with the animator and replaced only on failure.
function startHelper() {
	if (helper && helper.stdin && helper.stdin.writable) return helper
	const exe = join(here, 'vendor', 'skydive-anim-bounds.exe')
	if (!isFile(exe)) return null
	let proc
	try { proc = spawn(exe, [], {windowsHide: true, stdio: ['pipe', 'pipe', 'ignore']}) } catch { return null }
	helper = proc
	dbg('bounds helper spawned', proc.pid)
	proc.stdout.setEncoding('utf8')
	let buffer = ''
	proc.stdout.on('data', chunk => {
		buffer += chunk
		let at
		while ((at = buffer.indexOf('\n')) >= 0) {
			const line = buffer.slice(0, at).trim()
			buffer = buffer.slice(at + 1)
			if (!line) continue
			let message
			try { message = JSON.parse(line) } catch { continue }
			const entry = helperPending.get(message?.id)
			if (!entry) continue
			helperPending.delete(message.id)
			clearTimeout(entry.timer)
			const value = message?.ok && message.data && Number.isFinite(message.data.x) && Number.isFinite(message.data.y) && message.data.width > 0 && message.data.height > 0 ? message.data : null
			if (value && entry.hwnd) rectCache.set(entry.hwnd, value)
			entry.resolve(value)
		}
		if (buffer.length > 65536) buffer = ''
	})
	proc.stdin.on('error', error => { dbg('bounds stdin error', error?.message); if (helper === proc) helper = null; resolveHelperPending(null) })
	proc.on('error', error => { dbg('bounds error', error?.message); if (helper === proc) helper = null; resolveHelperPending(null) })
	proc.on('exit', code => { dbg('bounds exit', code); if (helper === proc) helper = null; resolveHelperPending(null) })
	return proc
}

function snapshotOf(ref) {
	const match = /^@([^:]+):/.exec(String(ref || ''))
	return match ? match[1] : null
}

function hwndOf(windowId) {
	const match = /^w-(\d+)$/.exec(String(windowId || ''))
	if (!match) return 0
	const value = Number(match[1])
	return Number.isSafeInteger(value) && value > 0 ? value : 0
}

async function boundsFor(ref) {
	const hit = cachedBounds.get(ref)
	if (hit) return hit
	const result = await residentCall('desktop_get', {ref_id: String(ref), property: 'bounds'}, {timeoutMs: 1200})
	const value = result?.ok ? result.data?.value : null
	if (!value || !Number.isFinite(value.x) || !Number.isFinite(value.y) || !(value.width > 0) || !(value.height > 0)) return null
	const bounds = {x: value.x, y: value.y, width: value.width, height: value.height}
	cachedBounds.set(ref, bounds)
	try { if (cachedBounds.size > MAX_BOUNDS) cachedBounds.delete(cachedBounds.keys().next().value) } catch {}
	return bounds
}

async function windowFor(ref, hint, cx, cy) {
	const known = (snapshotOf(ref) && snapshotWindow.get(snapshotOf(ref))) || hint || null
	if (known) return known
	try {
		const listed = await ad.listWindows(null, {mcp: true, timeoutMs: 2500})
		const rows = listed?.ok ? (Array.isArray(listed.data) ? listed.data : listed.data?.windows) : null
		if (!Array.isArray(rows)) return null
		const inside = rows.filter(w => w?.id && w.bounds && w.visible !== false &&
			cx >= w.bounds.x && cy >= w.bounds.y && cx <= w.bounds.x + w.bounds.width && cy <= w.bounds.y + w.bounds.height)
		inside.sort((a, b) => (b.is_focused ? 1 : 0) - (a.is_focused ? 1 : 0) || (a.bounds.width * a.bounds.height) - (b.bounds.width * b.bounds.height))
		return inside[0]?.id || null
	} catch { return null }
}

// Fire-and-forget DWM rect lookup: the reply fills rectCache for later
// actions. Nothing waits for it, so a slow .NET helper never delays input.
function requestDwm(hwnd) {
	const key = Number(hwnd)
	if (rectCache.has(key)) return
	const proc = helper || startHelper()
	if (!proc || !proc.stdin || !proc.stdin.writable) return
	const id = ++helperSeq
	helperPending.set(id, {timer: null, resolve: () => {}, hwnd: key})
	try { proc.stdin.write(JSON.stringify({id, hwnd: key}) + '\n') }
	catch { helperPending.delete(id) }
}

async function windowRect(hwnd, windowId) {
	const cached = rectCache.get(Number(hwnd))
	if (cached) return cached
	requestDwm(hwnd)
	try {
		const listed = await ad.listWindows(null, {mcp: true, timeoutMs: 2500})
		const rows = listed?.ok ? (Array.isArray(listed.data) ? listed.data : listed.data?.windows) : null
		const row = Array.isArray(rows) ? rows.find(w => w.id === windowId) : null
		return row?.bounds || null
	} catch { return null }
}

/**
 * Show the pointer at an element's centre before its action runs. The point
 * instruction is streamed to the animator and NOT awaited: the real action and
 * the next model round proceed immediately while the pointer animation plays.
 */
export async function preview(ref, gesture = 'click', hint = null) {
	lastHwnd = 0
	try {
		if (!animatorEnabled()) return false
		const started = Date.now()
		const bounds = await boundsFor(ref)
		if (!bounds) return false
		const cx = bounds.x + bounds.width / 2
		const cy = bounds.y + bounds.height / 2
		const windowId = await windowFor(ref, hint, cx, cy)
		const hwnd = hwndOf(windowId)
		if (!hwnd) return false
		const rect = await windowRect(hwnd, windowId)
		if (!rect) return false
		const x = Math.round(cx - rect.x)
		const y = Math.round(cy - rect.y)
		if (x < 0 || y < 0 || x > rect.width || y > rect.height) return false
		const pointerGesture = gesture === 'click' ? {kind: 'click', count: 1, holdMs: 0} : {kind: 'move'}
		lastHwnd = hwnd
		dbg('preview prep', Date.now() - started + 'ms', JSON.stringify(rect), x, y)
		void write({method: 'point', owner: OWNER, window: String(hwnd), pointer: {x, y, gesture: pointerGesture}, timeoutMs: POINT_TIMEOUT_MS}, POINT_WAIT_MS)
		dbg('preview sent', Date.now() - started + 'ms')
		return true
	} catch { return false }
}

/** Light the border after the action returns (or failed) and release the pointer. */
export function finish() {
	if (!lastHwnd) return
	const hwnd = lastHwnd
	lastHwnd = 0
	void write({method: 'settle', owner: OWNER, window: String(hwnd)}, 500)
}

/** Border-only feedback for actions that bring a window to the front. */
export function settleWindow(windowId) {
	const hwnd = hwndOf(windowId)
	if (!hwnd) return
	void write({method: 'settle', owner: OWNER, window: String(hwnd)}, 500)
}

/** Release this process's overlays (turn end). */
export function clear() {
	lastHwnd = 0
	if (child) void write({method: 'clear', owner: OWNER}, 400)
}

/** Close stdin so the animator removes its overlays and exits. */
export function shutdown() {
	lastHwnd = 0
	const proc = child
	child = null
	resolvePending(null)
	const bounds = helper
	helper = null
	resolveHelperPending(null)
	try { proc?.stdin?.end() } catch {}
	try { bounds?.stdin?.end() } catch {}
}

/** Cache element bounds and snapshot->window identity from snapshot/find results. */
export function remember(result, hintWindowId = null) {
	try {
		const data = result?.data
		if (data?.tree && typeof data.tree === 'object') {
			const sid = data.snapshot_id
			const wid = data.window?.id || result?.autoWindow || hintWindowId || null
			if (sid && wid) {
				snapshotWindow.set(sid, wid)
				while (snapshotWindow.size > MAX_SNAPSHOTS) snapshotWindow.delete(snapshotWindow.keys().next().value)
			}
			const walk = node => {
				if (!node || typeof node !== 'object') return
				if (node.ref_id && node.bounds && Number.isFinite(node.bounds.x) && Number.isFinite(node.bounds.y)) {
					cachedBounds.set(String(node.ref_id), {
						x: node.bounds.x, y: node.bounds.y,
						width: Number(node.bounds.width), height: Number(node.bounds.height),
					})
				}
				if (Array.isArray(node.children)) for (const next of node.children) walk(next)
			}
			walk(data.tree)
			while (cachedBounds.size > MAX_BOUNDS) cachedBounds.delete(cachedBounds.keys().next().value)
		}
		if (typeof result?.ref === 'string') {
			const sid = snapshotOf(result.ref)
			const wid = result.windowId || result.autoWindow || hintWindowId || null
			if (sid && wid) snapshotWindow.set(sid, wid)
			const b = result.data?.match?.bounds
			if (b && Number.isFinite(b.x) && Number.isFinite(b.y)) {
				cachedBounds.set(result.ref, {x: b.x, y: b.y, width: Number(b.width), height: Number(b.height)})
			}
		}
	} catch {}
}
