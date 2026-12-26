// 已安装应用索引 + desktop 工具路由的回归：索引解析、同名歧义、TTL 重扫、
// 扫描失败回退旧索引、list_installed_apps / launch 的接入。不启动任何真实应用。
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync, writeFileSync, readFileSync, rmSync, existsSync} from 'node:fs'
import {execFileSync} from 'node:child_process'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {normalizeEntries, resolveInstalled, listInstalled, loadIndex, normalizeName} from '../installed-apps.mjs'
import {apply} from '../desktop-tool.mjs'
import {rankApplications} from '../app-ai.mjs'

const dir = mkdtempSync(join(tmpdir(), 'skydive-apps-'))
const index = join(dir, 'app-index.json')
process.env.SKYDI_APP_INDEX = index
const now = Date.now()
const write = (entries, at = now) => writeFileSync(index, JSON.stringify({version: 2, at, entries}), 'utf8')
const remove = () => { try { rmSync(index, {force: true}) } catch {} }
process.on('exit', () => { try { rmSync(dir, {recursive: true, force: true}) } catch {} })

test('resolveInstalled matches shortcut names and exe basenames exactly', async () => {
	write([
		{name: 'QQ', target: 'C:\\Apps\\QQ.exe', source: 'shortcut'},
		{name: 'QQ音乐', target: 'C:\\Apps\\QQMusic.exe', source: 'shortcut'},
		{name: '腾讯文档', target: 'D:\\TencentDocs\\TencentDocs.exe', source: 'shortcut'},
		{name: 'Google Chrome', target: 'C:\\Chrome\\chrome.exe', source: 'shortcut'}
	])
	assert.equal(normalizeName(' Google  Chrome.exe '), 'googlechrome')
	assert.equal((await resolveInstalled('QQ')).entry.target, 'C:\\Apps\\QQ.exe')
	assert.equal((await resolveInstalled('qq')).entry.target, 'C:\\Apps\\QQ.exe')
	assert.equal((await resolveInstalled('QQ音乐')).entry.target, 'C:\\Apps\\QQMusic.exe')
	assert.equal((await resolveInstalled('腾讯文档')).entry.target, 'D:\\TencentDocs\\TencentDocs.exe')
	assert.equal((await resolveInstalled('腾讯 文档')).entry.target, 'D:\\TencentDocs\\TencentDocs.exe')
	assert.equal((await resolveInstalled('TencentDocs')).entry.target, 'D:\\TencentDocs\\TencentDocs.exe')
	assert.equal((await resolveInstalled('chrome')).entry.target, 'C:\\Chrome\\chrome.exe')
	assert.equal((await resolveInstalled('QQ浏览器')).reason, 'not_found')
	assert.equal((await resolveInstalled('Q')).reason, 'not_found')
	assert.equal((await resolveInstalled('')).reason, 'not_found')
})

test('two different targets with the same name are reported as ambiguous', async () => {
	write([
		{name: 'DupApp', target: 'C:\\a\\One.exe', source: 'shortcut'},
		{name: 'DupApp', target: 'C:\\b\\Two.exe', source: 'shortcut'},
		{name: 'DupApp', target: 'C:\\a\\One.exe', source: 'app-paths'}
	])
	const found = await resolveInstalled('DupApp')
	assert.equal(found.ok, false)
	assert.equal(found.reason, 'ambiguous')
	assert.equal(found.candidates.length, 2)
	// 同一目标的重复条目不算歧义
	write([{name: 'Same', target: 'C:\\a\\One.exe', source: 'shortcut'}, {name: 'One', target: 'C:\\a\\One.exe', source: 'app-paths'}])
	assert.equal((await resolveInstalled('Same')).ok, true)
})

test('normalizeEntries keeps only existing absolute .exe targets and dedupes', () => {
	const exe = process.execPath
	const entries = normalizeEntries([
		{name: 'Harness', target: exe, source: 'shortcut'},
		{name: 'Harness', target: exe, source: 'app-paths'},
		{name: 'Missing', target: 'C:\\definitely\\missing.exe', source: 'shortcut'},
		{name: 'Url', target: 'https://example.com/a.exe', source: 'shortcut'},
		{name: 'Script', target: 'C:\\a\\b.cmd', source: 'shortcut'},
		{name: '', target: exe, source: 'shortcut'},
		{name: 'Quoted', target: `"${exe}"`, source: 'app-paths'}
	])
	assert.equal(entries.length, 2)
	assert.deepEqual(entries.map(e => e.name).sort(), ['Harness', 'Quoted'])
	assert.equal(entries.every(e => e.target === exe), true)
})

test('desktop shortcuts are labelled and preferred over Start, taskbar and registry duplicates', async () => {
	const exe = process.execPath
	const normalized = normalizeEntries([
		{name: 'Harness Desktop', target: exe, source: 'desktop'},
		{name: 'Harness Start', target: exe, source: 'start-menu'},
		{name: 'Harness Taskbar', target: exe, source: 'taskbar'},
		{name: 'Harness Unknown', target: exe, source: 'something-else'}
	])
	assert.deepEqual(normalized.map(e => e.source), ['desktop', 'start-menu', 'taskbar', 'shortcut'])
	write([
		{name: 'Demo', target: 'C:\\Old\\Demo.exe', source: 'start-menu'},
		{name: 'Demo', target: 'C:\\New\\Demo.exe', source: 'desktop'},
		{name: 'Demo', target: 'C:\\Registry\\Demo.exe', source: 'app-paths'}
	])
	const found = await resolveInstalled('Demo')
	assert.equal(found.ok, true)
	assert.equal(found.entry.target, 'C:\\New\\Demo.exe')
	assert.equal(found.entry.source, 'desktop')
	// Two real Desktop entries remain ambiguous; registry entries cannot dilute them.
	write([
		{name: 'DupDesktop', target: 'C:\\One\\Dup.exe', source: 'desktop'},
		{name: 'DupDesktop', target: 'C:\\Two\\Dup.exe', source: 'desktop'},
		{name: 'DupDesktop', target: 'C:\\Reg\\Dup.exe', source: 'app-paths'}
	])
	const ambiguous = await resolveInstalled('DupDesktop')
	assert.equal(ambiguous.reason, 'ambiguous')
	assert.deepEqual(ambiguous.candidates.map(e => e.target).sort(), ['C:\\One\\Dup.exe', 'C:\\Two\\Dup.exe'])
	const entries = [
		{name: 'Demo', target: 'C:\\Old\\Demo.exe', source: 'start-menu'},
		{name: 'Demo', target: 'C:\\New\\Demo.exe', source: 'desktop'}
	]
	const ranked = rankApplications(entries, 'Demo')
	assert.equal(ranked.length, 1)
	assert.equal(ranked[0].entry.target, 'C:\\New\\Demo.exe')
})

test('expired index is rescanned, failures fall back to the stale index', async () => {
	remove()
	write([{name: 'Old', target: 'C:\\Old\\Old.exe', source: 'shortcut'}], now - 13 * 60 * 60 * 1000)
	const rescanned = await loadIndex({
		scanner: async () => ({ok: true, rows: [
			{name: 'Harness', target: process.execPath, source: 'shortcut'},
			{name: 'Missing', target: 'C:\\nope\\missing.exe', source: 'shortcut'},
			{name: 'Relative', target: 'foo\\bar.exe', source: 'shortcut'}
		]})
	})
	assert.equal(rescanned.ok, true)
	assert.equal(rescanned.scanned, true)
	assert.deepEqual(rescanned.entries.map(e => e.name), ['Harness'])
	assert.equal(rescanned.entries[0].target, process.execPath)
	const fresh = await loadIndex({scanner: async () => { throw new Error('must not scan while cache is fresh') }})
	assert.equal(fresh.ok, true)
	assert.equal(fresh.scanned, false)
	assert.deepEqual(fresh.entries.map(e => e.name), ['Harness'])

	// 刷新失败：仍能读到过期索引（标记 stale）
	remove()
	write([{name: 'Old', target: 'C:\\Old\\Old.exe', source: 'shortcut'}], now - 13 * 60 * 60 * 1000)
	const stale = await loadIndex({scanner: async () => ({ok: false, error: 'boom'})})
	assert.equal(stale.ok, true)
	assert.equal(stale.stale, true)
	assert.deepEqual(stale.entries.map(e => e.name), ['Old'])

	// 没有缓存又失败：结构化错误，不抛异常
	remove()
	const failed = await loadIndex({scanner: async () => ({ok: false, error: 'boom'})})
	assert.equal(failed.ok, false)
	assert.equal(failed.error.code, 'APP_INDEX_FAILED')
	const listed = await listInstalled({scanner: async () => ({ok: false, error: 'boom'})})
	assert.equal(listed.ok, false)
})

test('desktop tool exposes list_installed_apps and refuses ambiguous or unknown launches without spawning', async () => {
	write([
		{name: 'Dup', target: 'C:\\a\\One.exe', source: 'shortcut'},
		{name: 'Dup', target: 'C:\\b\\Two.exe', source: 'shortcut'},
		{name: '腾讯文档', target: 'D:\\TencentDocs\\TencentDocs.exe', source: 'shortcut'}
	])
	let spec
	const ctx = {tools: {register(def) { spec = def; return () => {} }}, on() {}}
	apply(ctx)
	assert.equal(spec.name, 'desktop')
	assert.equal(spec.parameters.action.enum.includes('list_installed_apps'), true)
	assert.match(spec.parameters.action.description, /list_installed_apps/)
	assert.match(spec.description, /禁止改用浏览器/)
	assert.equal(typeof spec.parameters.refresh, 'object')
	// description 是工具 schema 的保留说明字段；同名参数会被转成对象说明，provider 会拒绝整轮请求。
	assert.equal(Object.hasOwn(spec.parameters, 'description'), false)
	assert.equal(spec.parameters.reason.type, 'string')

	const listed = await spec.execute({action: 'list_installed_apps'})
	assert.equal(listed.ok, true)
	assert.equal(listed.output.count, 3)
	assert.equal(listed.output.apps.some(a => a.name === '腾讯文档' && a.target.includes('TencentDocs.exe')), true)
	assert.match(spec.output.render({action: 'list_installed_apps'}, listed)[0].text, /已安装 3 个/)

	const dup = await spec.execute({action: 'launch', app: 'Dup'})
	assert.equal(dup.ok, false)
	assert.equal(dup.error.code, 'APP_NAME_AMBIGUOUS')

	const unknown = await spec.execute({action: 'launch', app: '不存在的软件'})
	assert.equal(unknown.ok, false)
	assert.equal(unknown.error.code, 'APP_NOT_FOUND')
	assert.match(unknown.error.hint, /list_installed_apps/)

	const missing = await spec.execute({action: 'launch'})
	assert.equal(missing.ok, false)
	assert.equal(missing.error.code, 'APP_REQUIRED')
})

test('concurrent cold misses share one scan and retry after failure',async()=>{
 remove()
 let calls=0
 const scanner=async()=>{calls++;throw Error('scanner unavailable')}
 const results=await Promise.all(Array.from({length:12},()=>loadIndex({scanner})))
 assert.ok(results.every(r=>r.error.code==='APP_INDEX_FAILED'))
 assert.equal(calls,1)
 await loadIndex({scanner})
 assert.equal(calls,2)
})

test('malformed on-disk entries trigger repair, invalid Store IDs never become bare Explorer',async()=>{
 write([null])
 const repaired=await loadIndex({scanner:async()=>({ok:true,rows:[{name:'Node',target:process.execPath}]})})
 assert.equal(repaired.entries[0].name,'Node')
 assert.deepEqual(normalizeEntries([{name:'Invalid',target:process.execPath,source:'store',launch:'store',appId:'bad name'}]),[])
})

test('Store identity uses appId, not Explorer path or entry order',async()=>{
 const a={name:'Example',source:'store',launch:'store',target:'C:\\Windows\\explorer.exe',appId:'Example.One!App'}
 const b={...a,appId:'Example.Two!App'}
 write([a,b])
 assert.equal((await resolveInstalled('Example')).reason,'ambiguous')
 assert.equal((await resolveInstalled('explorer')).reason,'not_found')
 assert.equal(rankApplications([a,b],'Example').length,2)
 assert.equal(rankApplications([a,b],'helper',{helper:{target:a.target,appId:a.appId}})[0].entry,a)
 assert.deepEqual(rankApplications([a,b],'explorer'),[])
})

test('real Windows scan lists the apps a user can actually see on the Start Menu', async (t) => {
	if (process.platform !== 'win32') return t.skip('windows only')
	remove()
	const listed = await listInstalled({force: true})
	if (!listed.ok) return t.skip('scanner unavailable: ' + JSON.stringify(listed.error))
	assert.equal(listed.apps.length > 0, true, 'expected at least one installed shortcut')
	assert.equal(existsSync(index), true)
	assert.equal(readFileSync(index, 'utf8').includes('"version":2'), true)
	const qq = await resolveInstalled('QQ')
	if (qq.ok) assert.match(qq.entry.target, /\.exe$/i)
})

test('real scanner enumerates an explicit root descriptor array instead of dropping every .lnk', async (t) => {
	if (process.platform !== 'win32') return t.skip('windows only')
	const root = mkdtempSync(join(tmpdir(), 'skydive-root-'))
	const probeIndex = join(root, 'index.json')
	const link = join(root, 'SkydiveFixture.lnk')
	const previousRoots = process.env.SKYDI_APP_ROOTS
	const previousIndex = process.env.SKYDI_APP_INDEX
	try {
		const quote = s => s.replace(/'/g, "''")
		const create = `$s=(New-Object -ComObject WScript.Shell).CreateShortcut('${quote(link)}');$s.TargetPath='${quote(process.execPath)}';$s.Save()`
		execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', create], {windowsHide: true, timeout: 10000})
		process.env.SKYDI_APP_ROOTS = root
		process.env.SKYDI_APP_INDEX = probeIndex
		const scanned = await loadIndex({force: true})
		assert.equal(scanned.ok, true)
		assert.equal(scanned.entries.some(e => e.name === 'SkydiveFixture' && e.source === 'shortcut' && e.target.toLowerCase() === process.execPath.toLowerCase()), true)
	} finally {
		if (previousRoots === undefined) delete process.env.SKYDI_APP_ROOTS
		else process.env.SKYDI_APP_ROOTS = previousRoots
		if (previousIndex === undefined) delete process.env.SKYDI_APP_INDEX
		else process.env.SKYDI_APP_INDEX = previousIndex
		try { rmSync(root, {recursive: true, force: true}) } catch {}
	}
})
