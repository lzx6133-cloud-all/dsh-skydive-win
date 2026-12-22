// 已安装应用索引：从开始菜单 / 桌面 / 任务栏固定项的 .lnk 以及注册表 App Paths
// 解析出「应用名 → 可执行文件绝对路径」，写入 ~/.dsh/skydive-private/app-index.json。
//
// 为什么要有它：agent-desktop 的 launch 只认绝对路径或系统目录 / App Paths 里的
// 裸名（notepad 可以，腾讯文档、QQ、WorkBuddy 不行）。即时通道与 desktop 工具
// 都通过这里把用户说的应用名换成真实路径，绝不把模型给的任意字符串当路径执行。
//
// 约定：不抛异常；任何失败返回 {ok:false, error:{code,message}} 或 {ok:false, reason}。
import {execFile} from 'node:child_process'
import {existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync} from 'node:fs'
import {dirname, isAbsolute, join} from 'node:path'
import {homedir} from 'node:os'

const INDEX_VERSION = 1
const TTL_MS = 12 * 60 * 60 * 1000

export function indexFile() {
	return process.env.SKYDI_APP_INDEX || join(homedir(), '.dsh', 'skydive-private', 'app-index.json')
}

export function normalizeName(value) {
	return String(value ?? '').trim().toLowerCase().replace(/\.exe$/i, '').replace(/[\s\-_.·()（）]+/g, '')
}

function scanRoots() {
	const override = process.env.SKYDI_APP_ROOTS
	if (override !== undefined) return override.split(';').map(s => s.trim()).filter(Boolean)
	const roaming = process.env.APPDATA || join(homedir(), 'AppData', 'Roaming')
	const programData = process.env.ProgramData || 'C:\\ProgramData'
	const userProfile = process.env.USERPROFILE || homedir()
	const publicDir = process.env.PUBLIC || 'C:\\Users\\Public'
	return [
		join(roaming, 'Microsoft', 'Windows', 'Start Menu', 'Programs'),
		join(programData, 'Microsoft', 'Windows', 'Start Menu', 'Programs'),
		join(userProfile, 'Desktop'),
		join(publicDir, 'Desktop'),
		join(roaming, 'Microsoft', 'Internet Explorer', 'Quick Launch', 'User Pinned', 'Taskbar')
	]
}

// 只读枚举：WScript.Shell 解析 .lnk 目标，外加三个 App Paths 注册表视图。
// 输出是 UTF-8 JSON（Console.OutputEncoding 让 PowerShell 5.1 的管道输出也用 UTF-8）。
const SCAN_SCRIPT = [
	"$ErrorActionPreference='SilentlyContinue'",
	'[Console]::OutputEncoding=[System.Text.Encoding]::UTF8',
	'$roots=@()',
	'if($env:SKYDI_SCAN_ROOTS){ $roots=@($env:SKYDI_SCAN_ROOTS | ConvertFrom-Json) }',
	'$sh=New-Object -ComObject WScript.Shell',
	'$out=New-Object System.Collections.ArrayList',
	'foreach($root in $roots){',
	' if(-not $root){ continue }',
	' if(-not (Test-Path -LiteralPath $root)){ continue }',
	' Get-ChildItem -LiteralPath $root -Recurse -Filter *.lnk -ErrorAction SilentlyContinue | ForEach-Object {',
	'  $t=\'\'',
	'  try{ $t=$sh.CreateShortcut($_.FullName).TargetPath }catch{}',
	'  if($t -and $t -match \'\\.exe$\'){ [void]$out.Add([pscustomobject]@{name=[IO.Path]::GetFileNameWithoutExtension($_.Name);target=$t;source=\'shortcut\'}) }',
	' }',
	'}',
	'foreach($hive in @(\'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\',\'HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\App Paths\',\'HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\')){',
	' if(-not (Test-Path -LiteralPath $hive)){ continue }',
	' Get-ChildItem -LiteralPath $hive -ErrorAction SilentlyContinue | ForEach-Object {',
	'  $p=Get-ItemProperty -LiteralPath $_.PSPath -ErrorAction SilentlyContinue',
	'  $t=$p.\'(default)\'',
	'  if($t){ $t=[Environment]::ExpandEnvironmentVariables(([string]$t).Trim(\'"\')) }',
	'  if($t -and $t -match \'\\.exe$\'){ [void]$out.Add([pscustomobject]@{name=[IO.Path]::GetFileNameWithoutExtension($_.PSChildName);target=$t;source=\'app-paths\'}) }',
	' }',
	'}',
	'$out | ConvertTo-Json -Compress -Depth 3'
].join('\n')

function runScanner(roots) {
	return new Promise(resolve => {
		const ps = process.env.SystemRoot
			? join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
			: 'powershell.exe'
		const timeout = Number(process.env.SKYDI_APP_SCAN_TIMEOUT) || 25000
		let settled = false
		const done = value => {
			if (settled) return
			settled = true
			resolve(value)
		}
		try {
			const child = execFile(ps, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', SCAN_SCRIPT], {
				env: {...process.env, SKYDI_SCAN_ROOTS: JSON.stringify(roots)},
				encoding: 'utf8',
				timeout,
				maxBuffer: 8 * 1024 * 1024,
				windowsHide: true
			}, (error, stdout, stderr) => {
				if (error) return done({ok: false, error: String(error.message || error).slice(0, 300)})
				const parsed = parseRows(stdout)
				if (!parsed) return done({ok: false, error: '扫描输出无法解析'})
				done({ok: true, rows: parsed})
			})
			child.on('error', error => done({ok: false, error: String(error?.message || error).slice(0, 300)}))
		} catch (error) {
			done({ok: false, error: String(error?.message || error).slice(0, 300)})
		}
	})
}

function parseRows(text) {
	let raw = String(text ?? '').replace(/^\uFEFF/, '').trim()
	if (!raw) return []
	try {
		const parsed = JSON.parse(raw)
		if (Array.isArray(parsed)) return parsed
		if (parsed && typeof parsed === 'object') return [parsed]
	} catch {
		// 个别系统会在 JSON 前打印警告行：取最后一行能解析成数组/对象的。
		const lines = raw.split(/\r?\n/).map(l => l.trim()).filter(Boolean)
		for (let i = lines.length - 1; i >= 0; i--) {
			try {
				const parsed = JSON.parse(lines[i])
				return Array.isArray(parsed) ? parsed : (parsed && typeof parsed === 'object' ? [parsed] : [])
			} catch {}
		}
	}
	return null
}

function isExeFile(path) {
	try {
		return statSync(path).isFile()
	} catch {
		return false
	}
}

export function normalizeEntries(rows) {
	const out = []
	const seen = new Set()
	for (const row of Array.isArray(rows) ? rows : []) {
		const name = typeof row?.name === 'string' ? row.name.trim() : ''
		const target = typeof row?.target === 'string' ? row.target.trim().replace(/^"(.*)"$/, '$1') : ''
		if (!name || !target || !/\.exe$/i.test(target) || !isAbsolute(target)) continue
		if (!isExeFile(target)) continue
		const key = normalizeName(name) + '\u0000' + target.toLowerCase()
		if (seen.has(key)) continue
		seen.add(key)
		out.push({name, target, source: row?.source === 'app-paths' ? 'app-paths' : 'shortcut'})
	}
	return out
}

function readIndex(file, allowStale = false) {
	try {
		const doc = JSON.parse(readFileSync(file, 'utf8'))
		if (!doc || doc.version !== INDEX_VERSION || !Array.isArray(doc.entries)) return null
		if (!allowStale && !(Date.now() - Number(doc.at || 0) < TTL_MS)) return null
		return {ok: true, entries: doc.entries, at: Number(doc.at || 0), scanned: false, stale: allowStale && !(Date.now() - Number(doc.at || 0) < TTL_MS)}
	} catch {
		return null
	}
}

function writeIndex(file, doc) {
	try {
		mkdirSync(dirname(file), {recursive: true})
		const tmp = `${file}.${process.pid}.tmp`
		writeFileSync(tmp, JSON.stringify(doc), 'utf8')
		renameSync(tmp, file)
	} catch {}
}

// 返回 {ok:true, entries:[{name,target,source}], at, scanned, stale?} 或 {ok:false, error}
// scanner 可注入（测试用），默认走 PowerShell 枚举。
export async function loadIndex({force = false, scanner = null} = {}) {
	const file = indexFile()
	if (!force) {
		const cached = readIndex(file)
		if (cached) return cached
	}
	let result
	if (typeof scanner === 'function') {
		try {
			result = await scanner(scanRoots())
		} catch (error) {
			result = {ok: false, error: String(error?.message || error)}
		}
		if (result?.ok && Array.isArray(result.rows)) result = {ok: true, entries: normalizeEntries(result.rows)}
	} else {
		const scanned = await runScanner(scanRoots())
		result = scanned.ok ? {ok: true, entries: normalizeEntries(scanned.rows)} : scanned
	}
	if (!result?.ok) {
		const stale = readIndex(file, true)
		if (stale) return {...stale, stale: true}
		return {ok: false, error: {code: 'APP_INDEX_FAILED', message: '没能读取已安装应用列表：' + String(result?.error || '未知错误')}}
	}
	const doc = {version: INDEX_VERSION, at: Date.now(), entries: result.entries}
	writeIndex(file, doc)
	return {ok: true, entries: doc.entries, at: doc.at, scanned: true}
}

export async function listInstalled(options = {}) {
	const index = await loadIndex({force: !!options.force, scanner: options.scanner})
	if (!index.ok) return index
	return {ok: true, apps: index.entries.map(e => ({name: e.name, target: e.target, source: e.source})), at: index.at, stale: !!index.stale}
}

function exeBase(target) {
	const parts = String(target || '').split(/[\\/]/)
	return parts[parts.length - 1] || ''
}

// 名称解析：归一化后与应用快捷方式名或可执行文件名完全相等才算命中；
// 不做模糊/前缀匹配（避免「QQ」误命中「QQ音乐」「QQ浏览器」）。同名多目标算歧义。
export async function resolveInstalled(app, options = {}) {
	const q = normalizeName(app)
	if (!q) return {ok: false, reason: 'not_found'}
	const index = await loadIndex({force: !!options.force, scanner: options.scanner})
	if (!index.ok) return {ok: false, reason: 'index_failed', error: index.error}
	const hits = new Map()
	for (const entry of index.entries) {
		if (normalizeName(entry.name) === q || normalizeName(exeBase(entry.target)) === q) {
			const key = entry.target.toLowerCase()
			if (!hits.has(key)) hits.set(key, entry)
		}
	}
	if (hits.size === 1) return {ok: true, entry: [...hits.values()][0]}
	if (hits.size > 1) return {ok: false, reason: 'ambiguous', candidates: [...hits.values()].map(e => ({name: e.name, target: e.target}))}
	return {ok: false, reason: 'not_found'}
}

export function clearIndexCache() {
	// 索引本身在磁盘上按 TTL 缓存；这里只清掉 require 缓存不需要，占位给测试调用。
	try {
		if (existsSync(indexFile())) return true
	} catch {}
	return false
}
