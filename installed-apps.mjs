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
import {home as dshHome} from './home.mjs'

// v2 records the real known-folder source so Desktop shortcuts can be preferred.
const INDEX_VERSION = 2
const TTL_MS = 12 * 60 * 60 * 1000
// 磁盘索引只在文件变化时解析；解析结果在进程内复用，避免每次“打开/切到”
// 都同步 readFileSync + JSON.parse。mtime/size 变化仍会立即失效。
const diskCache = new Map()
const scanning = new Map()
const lastFailure = new Map()

// All Store apps use the same Windows broker. Its path is never an app identity.
export function appKey(entry) {
	return entry?.appId ? 'store:' + String(entry.appId).toLowerCase() : String(entry?.target || '').toLowerCase()
}

function validStore(row) {
	return row.source === 'store' && row.launch === 'store' && typeof row.appId === 'string'
		&& /^[A-Za-z0-9_.-]+![A-Za-z0-9_.-]+$/.test(row.appId) && row.appId.length <= 180
}

export function indexFile() {
	return process.env.SKYDI_APP_INDEX || join(dshHome, 'skydive-private', 'app-index.json')
}

export function normalizeName(value) {
	return String(value ?? '').trim().toLowerCase().replace(/\.exe$/i, '').replace(/[\s\-_.·()（）]+/g, '')
}

function scanRoots() {
	const override = process.env.SKYDI_APP_ROOTS
	if (override !== undefined) return override.split(';').map(s => s.trim()).filter(Boolean)
	const roaming = process.env.APPDATA || join(homedir(), 'AppData', 'Roaming')
	// Do not derive Desktop from %USERPROFILE%: it is commonly redirected to
	// OneDrive (or another folder). The scanner resolves these known folders via
	// .NET, so desktop priority also works for redirected profiles.
	return [
		{known: 'Desktop', source: 'desktop'},
		{known: 'CommonDesktopDirectory', source: 'desktop'},
		{known: 'StartMenu', source: 'start-menu'},
		{known: 'CommonStartMenu', source: 'start-menu'},
		{path: join(roaming, 'Microsoft', 'Internet Explorer', 'Quick Launch', 'User Pinned', 'Taskbar'), source: 'taskbar'}
	]
}

// 只读枚举：WScript.Shell 解析 .lnk 目标，外加三个 App Paths 注册表视图。
// 输出是 UTF-8 JSON（Console.OutputEncoding 让 PowerShell 5.1 的管道输出也用 UTF-8）。
const SCAN_SCRIPT = [
	"$ErrorActionPreference='SilentlyContinue'",
	'[Console]::OutputEncoding=[System.Text.Encoding]::UTF8',
	'$__timing=$env:SKYDI_SCAN_TIMING',
	'$__sw=[Diagnostics.Stopwatch]::StartNew()',
	'function __lap($n){ if($__timing){ Add-Content -LiteralPath $__timing -Value ($n+" "+$__sw.ElapsedMilliseconds+"ms") } }',
	'__lap "init"',
	'$roots=@()',
	'if($env:SKYDI_SCAN_ROOTS){',
	// Windows PowerShell 5.1 emits a JSON array as ONE pipeline object. Wrapping
	// the pipeline in @() therefore produces a nested Object[]: $item.known
	// becomes an array, GetFolderPath is skipped, and every Desktop/Start entry
	// silently disappears. Assign first, then let foreach enumerate its members.
	' $items=ConvertFrom-Json -InputObject $env:SKYDI_SCAN_ROOTS',
	' foreach($item in $items){',
	'  if(-not $item){ continue }',
	'  if($item -is [string]){ $roots+= [pscustomobject]@{path=$item;source=\'shortcut\'}; continue }',
	'  $folder=[string]$item.path',
	'  if($item.known){ try{ $folder=[Environment]::GetFolderPath([string]$item.known) }catch{ $folder=\'\' } }',
	'  if($folder){ $roots+= [pscustomobject]@{path=$folder;source=[string]$item.source} }',
	' }',
	'}',
	'$sh=New-Object -ComObject WScript.Shell',
	'$out=New-Object System.Collections.ArrayList',
	'foreach($root in $roots){',
	' $folder=[string]$root.path; $source=[string]$root.source',
	' if(-not $folder){ continue }',
	' if(-not (Test-Path -LiteralPath $folder)){ continue }',
	// Desktop is often full of project folders (tens of thousands here). Its
	// shortcuts live at the top level, so never recurse into it: a full walk
	// took 100+ seconds on this machine, while Start-menu recursion is fast.
	' $deep=$source -ne \'desktop\'',
	// 逐目录枚举并单独捕获异常：AllDirectories 遇到一个无权限子目录会中断整个根，
	// 在 PowerShell 7 上实测因此丢掉大部分开始菜单条目。
	' $stack=New-Object System.Collections.Stack',
	' $stack.Push($folder)',
	' while($stack.Count -gt 0){',
	'  $dir=[string]$stack.Pop()',
	'  try{',
	'   foreach($f in [IO.Directory]::EnumerateFiles($dir,\'*.lnk\',[IO.SearchOption]::TopDirectoryOnly)){',
	'   $t=\'\'',
	'   try{ $t=$sh.CreateShortcut($f).TargetPath }catch{}',
	'   if($t -and $t -match \'\\.exe$\'){ [void]$out.Add([pscustomobject]@{name=[IO.Path]::GetFileNameWithoutExtension($f);target=$t;source=$source}) }',
	'   }',
	'  }catch{}',
	'  if($deep){',
	'   try{ foreach($d in [IO.Directory]::EnumerateDirectories($dir,\'*\',[IO.SearchOption]::TopDirectoryOnly)){ $stack.Push($d) } }catch{}',
	'  }',
	' }',
	'}',
	'__lap "lnk-roots"',
	'foreach($hive in @(\'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\',\'HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\App Paths\',\'HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\')){',
	' if(-not (Test-Path -LiteralPath $hive)){ continue }',
	' Get-ChildItem -LiteralPath $hive -ErrorAction SilentlyContinue | ForEach-Object {',
	'  $p=Get-ItemProperty -LiteralPath $_.PSPath -ErrorAction SilentlyContinue',
	'  $t=$p.\'(default)\'',
	'  if($t){ $t=[Environment]::ExpandEnvironmentVariables(([string]$t).Trim(\'"\')) }',
	'  if($t -and $t -match \'\\.exe$\'){ [void]$out.Add([pscustomobject]@{name=[IO.Path]::GetFileNameWithoutExtension($_.PSChildName);target=$t;source=\'app-paths\'}) }',
	' }',
	'}',
	'__lap "app-paths"',
	'foreach($hive in @(\'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\',\'HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\',\'HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\')){',
	' if(-not (Test-Path -LiteralPath $hive)){ continue }',
	' Get-ChildItem -LiteralPath $hive -ErrorAction SilentlyContinue | ForEach-Object {',
	'  $p=Get-ItemProperty -LiteralPath $_.PSPath -ErrorAction SilentlyContinue',
	'  $n=[string]$p.DisplayName',
	'  $icon=[string]$p.DisplayIcon',
	'  if(-not $n -or -not $icon){ continue }',
	'  $icon=[Environment]::ExpandEnvironmentVariables(($icon.Trim().Trim(\'"\')) -replace \',.*$\',\'\')',
	'  if($icon -match \'\\.exe$\'){ [void]$out.Add([pscustomobject]@{name=$n;target=$icon;source=\'uninstall\'}) }',
	' }',
	'}',
	'__lap "uninstall"',
	'if($env:SystemRoot){',
	' Get-StartApps | Where-Object { $_.AppID -match \'!\' } | ForEach-Object { [void]$out.Add([pscustomobject]@{name=$_.Name;target=(Join-Path $env:SystemRoot \'explorer.exe\');source=\'store\';appId=$_.AppID;launch=\'store\'}) }',
	'}',
	'__lap "startapps"',
	// ConvertTo-Json 在 Windows PowerShell 5.1 上序列化 400+ 条要 9 秒以上；
	// 直接输出 TSV 行（名称/目标/来源/应用 ID/启动方式），由 Node 侧解析。
	'Write-Output "SKYDI_TSV_V1"',
	'foreach($r in $out){',
	' $cols=@([string]$r.name,[string]$r.target,[string]$r.source,[string]$r.appId,[string]$r.launch)',
	' $line=(($cols | ForEach-Object { $_.Replace("`t"," ").Replace("`r"," ").Replace("`n"," ") }) -join "`t")',
	' Write-Output $line',
	'}',
	'__lap "emit"'
].join('\n')

function runScanner(roots) {
	return new Promise(resolve => {
		// pwsh 7 空进程启动约 2 秒，Windows PowerShell 5.1 在这台机器上要 8–9 秒；
		// 优先用 pwsh，没有安装时回退系统自带 5.1。
		const binaries = []
		if (process.env.SKYDI_POWERSHELL) binaries.push(process.env.SKYDI_POWERSHELL)
		binaries.push('pwsh')
		binaries.push(process.env.SystemRoot
			? join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
			: 'powershell.exe')
		// 冷扫描受负载影响在 12–25 秒间波动，给足余量；过期时走 stale-while-revalidate，不会常驻阻塞。
		const timeout = Number(process.env.SKYDI_APP_SCAN_TIMEOUT) || 60000
		let settled = false
		const done = value => {
			if (settled) return
			settled = true
			resolve(value)
		}
		const args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', SCAN_SCRIPT]
		const options = {
			env: {...process.env, SKYDI_SCAN_ROOTS: JSON.stringify(roots)},
			encoding: 'utf8',
			timeout,
			maxBuffer: 8 * 1024 * 1024,
			windowsHide: true
		}
		const attempt = index => {
			if (index >= binaries.length) return done({ok: false, error: '找不到可用的 PowerShell'})
			let handled = false
			const fail = error => {
				if (handled) return
				handled = true
				if (error?.code === 'ENOENT' && index + 1 < binaries.length) return attempt(index + 1)
				done({ok: false, error: String(error?.message || error).slice(0, 300)})
			}
			try {
				const child = execFile(binaries[index], args, options, (error, stdout) => {
					if (error) return fail(error)
					const parsed = parseRows(stdout)
					if (!parsed) return done({ok: false, error: '扫描输出无法解析'})
					done({ok: true, rows: parsed})
				})
				child.on('error', fail)
			} catch (error) {
				fail(error)
			}
		}
		attempt(0)
	})
}

function parseRows(text) {
	let raw = String(text ?? '').replace(/^\uFEFF/, '').trim()
	if (!raw) return []
	if (raw.startsWith('SKYDI_TSV_V1')) {
		const rows = []
		for (const line of raw.split(/\r?\n/).slice(1)) {
			if (!line) continue
			const [name, target, source, appId, launch] = line.split('\t')
			const row = {name, target, source}
			if (appId) row.appId = appId
			if (launch) row.launch = launch
			rows.push(row)
		}
		return rows
	}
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
		const store = validStore(row)
		if (!store && (row.source === 'store' || row.launch === 'store')) continue
		const key = normalizeName(name) + '\u0000' + (store ? 'store:' + row.appId.toLowerCase() : target.toLowerCase())
		if (seen.has(key)) continue
		seen.add(key)
		const sources = new Set(['desktop', 'start-menu', 'taskbar', 'app-paths', 'uninstall'])
		const entry = {name, target, source: store ? 'store' : sources.has(row?.source) ? row.source : 'shortcut'}
		if (store) Object.assign(entry, {launch: 'store', appId: String(row.appId)})
		// 版本资源是应用自己公布的只读元数据；截断，避免异常二进制撑大索引或发给模型的上下文。
		for (const field of ['productName', 'description', 'publisher']) {
			if (typeof row?.[field] === 'string' && row[field].trim()) entry[field] = row[field].trim().slice(0, 160)
		}
		out.push(entry)
	}
	return out
}

export function cachedEntries(){
	return readIndex(indexFile())?.entries ?? []
}
function readIndex(file, allowStale = false) {
	try {
		const info = statSync(file)
		let cached = diskCache.get(file)
		if (!cached || cached.mtimeMs !== info.mtimeMs || cached.size !== info.size) {
			const doc = JSON.parse(readFileSync(file, 'utf8'))
			if (!Array.isArray(doc?.entries) || !doc.entries.every(e =>
				typeof e?.name === 'string' && e.name.trim() && typeof e.target === 'string' && isAbsolute(e.target)
				&& /\.exe$/i.test(e.target) && (!(e.source === 'store' || e.launch === 'store' || e.appId) || validStore(e))
			)) return null
			cached = {doc, mtimeMs: info.mtimeMs, size: info.size}
			diskCache.set(file, cached)
		}
		const doc = cached.doc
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
		const info = statSync(file)
		diskCache.set(file, {doc, mtimeMs: info.mtimeMs, size: info.size})
	} catch {}
}

// 返回 {ok:true, entries:[{name,target,source}], at, scanned, stale?} 或 {ok:false, error}
// scanner 可注入（测试用），默认走 PowerShell 枚举。
export async function loadIndex({force = false, scanner = null} = {}) {
	const file = indexFile()
	if (!force) {
		const cached = readIndex(file)
		if (cached) return cached
		// 索引过期时先用旧条目，后台刷新；不让用户为重建索引等一次扫描。
		const stale = readIndex(file, true)
		if (stale) {
			if (!scanning.has(file)) {
				const refresh = scanIndex(file, scanner).catch(() => null)
				scanning.set(file, {scanner, promise: refresh})
				refresh.finally(() => { if (scanning.get(file)?.promise === refresh) scanning.delete(file) })
			}
			return {...stale, stale: true}
		}
		// 刚失败过就在短时间内返回同一个错误，避免一次请求链路里反复等满超时。
		const failed = lastFailure.get(file)
		if (!scanner && failed && Date.now() - failed.at < 15000) return {ok: false, error: failed.error}
	}
	// Share concurrent cold reads/refreshes, including failures. A later request can retry.
	const active = scanning.get(file)
	if (active && active.scanner === scanner) return active.promise
	const promise = scanIndex(file, scanner)
	scanning.set(file, {scanner, promise})
	try {
		const result = await promise
		if (result?.ok) lastFailure.delete(file)
		else if (!scanner) lastFailure.set(file, {at: Date.now(), error: result?.error})
		return result
	}
	finally { if (scanning.get(file)?.promise === promise) scanning.delete(file) }
}

async function scanIndex(file, scanner) {
	let result
	if (typeof scanner === 'function') {
		try {
			result = await scanner(scanRoots())
		} catch (error) {
			result = {ok: false, error: String(error?.message || error)}
		}
		if (result?.ok && Array.isArray(result.rows)) result = {ok: true, entries: normalizeEntries(result.rows)}
	} else {
		const started = Date.now()
		const scanned = await runScanner(scanRoots())
		if (process.env.SKYDI_DEBUG_INDEX) console.error('index.scan ms=' + (Date.now() - started) + ' rows=' + (scanned.rows?.length ?? 0))
		if (scanned.ok) {
			const entries = normalizeEntries(scanned.rows)
			if (process.env.SKYDI_DEBUG_INDEX) console.error('index.normalize ms=' + (Date.now() - started) + ' entries=' + entries.length)
			result = {ok: true, entries}
		} else result = scanned
	}
	if (!result?.ok || !Array.isArray(result.entries)) {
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

// A real Desktop shortcut is the user's directly launchable entry. Hide older
// Start-menu, taskbar or registry duplicates of the same target or display name
// from both name resolution and model candidate ranking. Unrelated apps that
// happen to share an executable basename are not removed.
export function preferDesktopEntries(entries) {
	const list = Array.isArray(entries) ? entries.filter(Boolean) : []
	const desktop = list.filter(entry => entry.source === 'desktop')
	if (!desktop.length) return list
	const desktopTargets = new Set(desktop.map(appKey).filter(Boolean))
	const desktopNames = new Set(desktop.map(entry => normalizeName(entry.name)).filter(Boolean))
	return list.filter(entry => entry.source === 'desktop'
		|| (!desktopTargets.has(appKey(entry)) && !desktopNames.has(normalizeName(entry.name))))
}

// 名称解析：归一化后与应用快捷方式名或可执行文件名完全相等才算命中；
// 不做模糊/前缀匹配（避免「QQ」误命中「QQ音乐」「QQ浏览器」）。同名多目标算歧义。
export async function resolveInstalled(app, options = {}) {
	const q = normalizeName(app)
	if (!q) return {ok: false, reason: 'not_found'}
	const index = await loadIndex({force: !!options.force, scanner: options.scanner})
	if (!index.ok) return {ok: false, reason: 'index_failed', error: index.error}
	const hits = lookupIndex(index.entries).get(q) || new Map()
	const candidates = preferDesktopEntries([...hits.values()])
	if (candidates.length === 1) return {ok: true, entry: candidates[0]}
	if (candidates.length > 1) return {ok: false, reason: 'ambiguous', candidates: candidates.map(e => ({name: e.name, target: e.target}))}
	return {ok: false, reason: 'not_found'}
}

export function clearIndexCache() {
	diskCache.delete(indexFile())
	try {
		if (existsSync(indexFile())) return true
	} catch {}
	return false
}

// 名称解析用的倒排表与索引数组同生命周期；不会把条目当字符串反复归一化。
const lookupCache = new WeakMap()
function lookupIndex(entries) {
	let lookup = lookupCache.get(entries)
	if (lookup) return lookup
	lookup = new Map()
	const add = (name, entry) => {
		if (!name) return
		let hits = lookup.get(name)
		if (!hits) lookup.set(name, hits = new Map())
		const key = appKey(entry)
		if (!hits.has(key) || entry.source === 'desktop') hits.set(key, entry)
	}
	for (const entry of entries) {
		add(normalizeName(entry.name), entry)
		if (entry.launch !== 'store') add(normalizeName(exeBase(entry.target)), entry)
	}
	lookupCache.set(entries, lookup)
	return lookup
}
