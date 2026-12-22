#!/usr/bin/env node
// 真机 e2e：记事本里走完「打开文件 → snapshot 拿 ref → 输入一行字 → 核对标题 → 关闭」。
//
// 默认跳过（`node test/actuate.mjs` 直接 exit 0）。要真跑：
//     $env:SKY_E2E='1'; node test/actuate.mjs
//
// 为什么用临时文件而不是直接开记事本：机器上可能已经开着用户的记事本，里面有几十个
// 私人标签页。用 `launch notepad --arg <临时文件>` 会把这个文件作为**新标签页**加进
// 已有实例，我们只认标题前缀是文件名的那一页，也只往那一页里写，绝不碰别人的标签。
//
// 为什么用 set-value 而不是 type：agent-desktop 在无头上下文里拒绝 type
// （POLICY_DENIED: semantic action is unavailable and focus fallback is denied），
// 唯一可用的输入通道是 UIA ValuePattern.SetValue。这里仍然会先探一次 type，把原始
// JSON 留作证据，然后走 set-value。
import {existsSync, rmSync, writeFileSync, mkdirSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname, join} from 'node:path'
import {fileURLToPath, pathToFileURL} from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const APP = 'Notepad.exe'
const POLL_MS = 150
const DEADLINE_MS = 15000

if (process.env.SKY_E2E !== '1') {
	console.log('SKIP 真机 e2e 需要显式打开：$env:SKY_E2E=\'1\'; node test/actuate.mjs')
	console.log('     （它会启动/占用记事本、写入一个临时文件、再把它关掉）')
	process.exit(0)
}

if (!existsSync(join(ROOT, 'agent-desktop.mjs'))) {
	console.error('FAIL 找不到 agent-desktop.mjs：真机 e2e 依赖适配器，先让 A 落地。')
	process.exit(1)
}
const AD = await import(pathToFileURL(join(ROOT, 'agent-desktop.mjs')).href)
const binary = AD.binary()
if (!binary) {
	console.error('FAIL 找不到 agent-desktop 可执行文件：设置 SKYDI_AGENT_DESKTOP 或安装到 node 同级 node_modules。')
	process.exit(1)
}

// 状态根用适配器给的默认路径（~/.dsh/skydive-private/agent-desktop）。
// 注意别自己 mkdir 一个新的：预建目录继承的是宽松 DACL，CLI 会判
// "private file DACL grants an untrusted principal"（PERM_DENIED），
// 只有让 CLI 自己建才会得到私有 DACL。
const STATE_HOME = AD.home()
const OPT = {env: {AGENT_DESKTOP_HOME: STATE_HOME}}

const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)
const sample = join(tmpdir(), `skydive-e2e-${stamp}.txt`)
const base = sample.split('\\').pop()
const marker = `skydive marker ${stamp}`

const sleep = ms => new Promise(r => setTimeout(r, ms))
const steps = []
let failed = null

function raw(result) {
	// 失败时把 CLI 原始信封原样贴出来（stdout 优先，空则 stderr）
	const body = (result && (result.json || result.stdout || result.stderr)) || result
	return typeof body === 'string' ? body.trim().slice(0, 4000) : JSON.stringify(body, null, 2).slice(0, 4000)
}

async function step(name, fn) {
	const started = Date.now()
	try {
		const value = await fn()
		steps.push({name, ms: Date.now() - started, ok: true})
		console.log(`✔ ${name} (${Date.now() - started}ms)`)
		return value
	} catch (error) {
		const ms = Date.now() - started
		steps.push({name, ms, ok: false})
		console.log(`✖ ${name} (${ms}ms)`)
		console.log(`  ${error && error.message ? error.message : error}`)
		if (error && error.raw) console.log(`  CLI 原始 JSON:\n${error.raw.split('\n').map(l => '  ' + l).join('\n')}`)
		failed = error
		throw error
	}
}

function boom(message, result) {
	const error = new Error(message)
	if (result) error.raw = raw(result)
	return error
}

function expectOk(result, what) {
	if (!result || !result.ok) throw boom(`${what} 失败：${result?.error?.code || '未知错误'} ${result?.error?.message || ''}`.trim(), result)
	return result
}

async function windows() {
	const result = await AD.listWindows(APP, {timeoutMs: 15000, ...OPT})
	if (!result.ok) throw boom(`list-windows 失败：${result.error?.code}`, result)
	return Array.isArray(result.data) ? result.data : (result.data?.windows || [])
}

// 等某一页标签出现/消失：记事本打开文件和关闭标签都是异步的
async function waitFor(label, predicate, deadline = DEADLINE_MS) {
	const until = Date.now() + deadline
	let last = []
	while (Date.now() < until) {
		last = await windows()
		const hit = last.find(predicate)
		if (hit) return hit
		await sleep(POLL_MS)
	}
	throw boom(`${label}：等了 ${deadline}ms 没等到，当前窗口 ${JSON.stringify(last.map(w => w.title))}`)
}

function walk(node, visit) {
	if (!node || typeof node !== 'object') return
	visit(node)
	for (const child of [].concat(node.children || [])) walk(child, visit)
}

function findNode(tree, predicate) {
	let hit = null
	walk(tree, node => {
		if (!hit && predicate(node)) hit = node
	})
	return hit
}

// snapshot 只打印"我们关心的那一页"的信息，绝不把整棵树打进日志（里面有用户的私人标签名）
async function snapshotTab(windowId) {
	const result = await AD.snapshot(APP, {windowId, interactiveOnly: true, ...OPT})
	expectOk(result, 'snapshot')
	const data = result.data || {}
	// 只认 role=tab 的节点：窗口根节点的名字也是"<文件名> - Notepad"，会误匹配
	const tab = findNode(data.tree, node => node.ref_id && String(node.role || '') === 'tab' && String(node.name || '').startsWith(base))
	if (!tab) {
		const names = []
		walk(data.tree, node => {
			if (String(node?.role || '') === 'tab' && node?.name) names.push(String(node.name).replace(/\s+/g, ' ').slice(0, 14))
		})
		throw boom(`snapshot 里找不到标题为 ${base} 的标签页（现有标签 ${names.length} 个：${names.join('、')}）`, result)
	}
	return {result, data, tab}
}

// 记事本的编辑区不在标签页子树里（tablist 的兄弟节点），所以按 role=textfield 取；
// 调用方必须先确认我们的标签页是选中态，否则写的还是别人那一页。
function textfieldOf(data) {
	const fields = []
	walk(data.tree, node => {
		if (node.ref_id && String(node.role || '') === 'textfield') fields.push(node)
	})
	if (!fields.length) throw boom('快照里找不到 role=textfield 的编辑区')
	if (fields.length > 1) console.log(`  注意：快照里有 ${fields.length} 个 textfield，取第一个`)
	return fields[0]
}

// 关掉标签页之后 os.tmpdir 里的样本也要删掉；如果记事本本来没开，就连带关掉我们带起来的那份。
let wasRunning = true

async function main() {
	console.log(`状态根   ${STATE_HOME}`)
	console.log(`二进制   ${binary}`)
	console.log(`样本     ${sample}`)
	console.log(`标记文字 ${marker}`)
	console.log('')

	writeFileSync(sample, '', 'utf8')

	const before = await step('list-windows（launch 前）', async () => {
		const list = await windows()
		console.log(`  ${APP} 已有 ${list.length} 个窗口：${JSON.stringify(list.map(w => w.title).slice(0, 4))}`)
		return list
	})
	wasRunning = before.length > 0

	await step('launch notepad --arg 样本', async () => {
		// launchTimeout 必须显式给：CLI 默认会等被启动的进程"就绪"，实测要 30 秒；
		// 记事本其实已经把文件交给已有实例了，标签页早就在，这里只需要它尽快返回。
		const result = await AD.launch('notepad', {args: [sample], launchTimeout: 3000, ...OPT})
		if (!result.ok) throw boom(`launch 失败：${result.error?.code} ${result.error?.message}`, result)
		const win = result.data?.window
		console.log(`  ${win ? `window ${win.id} ${win.title}` : `返回 ${JSON.stringify(result.data).slice(0, 200)}`}`)
		return result
	})

	const win = await step(`等标签页「${base}」出现`, () => waitFor('标签页', w => String(w.title || '').includes(base)))
	console.log(`  窗口 ${win.id} 标题 ${win.title}`)

	const snap0 = await step('snapshot 拿到标签页 ref', async () => {
		const snap = await snapshotTab(win.id)
		console.log(`  ref=${tabRef(snap.tab)} name=${JSON.stringify(String(snap.tab.name).slice(0, 40))} states=${JSON.stringify(snap.tab.states || [])} refs=${snap.data.ref_count ?? '?'}`)
		if ((snap.tab.states || []).includes('selected')) return snap
		const clicked = await AD.click(tabRef(snap.tab), {timeout: 8000, ...OPT})
		expectOk(clicked, `点击标签页 ${tabRef(snap.tab)}`)
		console.log('  标签页当时不是选中态，已点一次')
		await sleep(400)
		return snapshotTab(win.id)
	})
	if (!(snap0.tab.states || []).includes('selected')) throw boom('我们的标签页始终不是选中态，不敢往里写字')

	const field = await step('找文本区域 ref', async () => {
		const node = textfieldOf(snap0.data)
		console.log(`  ref=${tabRef(node)} role=${JSON.stringify(node.role)} value=${JSON.stringify(String(node.value ?? '').slice(0, 40))}`)
		return node
	})

	const typing = await step('type（无头策略探测）', async () => {
		const result = await AD.typeText(marker, {ref: tabRef(field), ...OPT})
		if (result.ok) {
			console.log('  type 竟然可用（CLI 版本行为有变？）')
			return {used: 'type', result}
		}
		console.log(`  type 被拒：${result.error?.code} — 无头上下文里的预期行为，改用 set-value`)
		console.log(`  原始 JSON: ${raw(result).split('\n').slice(0, 6).join(' ')}`)
		return {used: 'set-value', result}
	})

	await step('set-value 写入一行字', async () => {
		if (typing.result.ok) return typing.result
		const result = await AD.setValue(tabRef(field), marker, OPT)
		if (!result.ok) throw boom(`set-value 失败：${result.error?.code} ${result.error?.message}`, result)
		console.log(`  ${raw(result).split('\n').slice(0, 8).join(' ')}`)
		return result
	})

	await step('回读：文本确实进了我们的标签页', async () => {
		const fresh = await snapshotTab(win.id)
		if (!(fresh.tab.states || []).includes('selected')) throw boom('回读时我们的标签页不是选中态，读到的可能不是我们的内容', fresh.result)
		const node = textfieldOf(fresh.data)
		const value = String(node.value ?? '')
		if (!value.includes(marker)) throw boom(`文本没落进去：拿到 ${JSON.stringify(value.slice(0, 80))}`, fresh.result)
		console.log(`  value=${JSON.stringify(value.slice(0, 80))}`)
		return value
	})

	await step('list-windows 校验标题', async () => {
		const list = await windows()
		const hit = list.find(w => String(w.title || '').includes(base))
		if (!hit) throw boom(`list-windows 里没有含 ${base} 的标题：${JSON.stringify(list.map(w => w.title))}`)
		console.log(`  ${hit.id} ${hit.title}`)
		return hit
	})

	await step('关闭我们自己那一页', async () => {
		const snap = await snapshotTab(win.id)
		const closer = findNode(snap.data.tree, node => /button/.test(String(node?.role || '')) && /关闭/.test(String(node?.name || '')) && node.ref_id)
		if (closer) {
			expectOk(await AD.click(tabRef(closer), {timeout: 8000, ...OPT}), '点击标签页关闭按钮')
		} else {
			expectOk(await AD.press('ctrl+w', {app: APP, ...OPT}), 'press ctrl+w')
		}
		return waitFor(`标签页「${base}」消失`, w => !String(w.title || '').includes(base), 12000)
	})

	console.log('')
	console.log(`PASS ${steps.length} 步全过，总耗时 ${steps.reduce((n, s) => n + s.ms, 0)}ms`)
	console.log(steps.map(s => `  ${s.ok ? '✔' : '✖'} ${String(s.ms).padStart(6)}ms  ${s.name}`).join('\n'))
}

function tabRef(node) {
	return String(node?.ref_id || node?.ref || '')
}

// 收尾：把我们自己那一页关掉。失败的 e2e 不能把用户的编辑器留在半截状态。
// 只认标题前缀是本例文件名的标签页；如果冒出保存对话框，只有对话框里提到的确实是
// 我们的文件才点"不保存"（那是我们刚写进去的字），绝不替用户决定别人的文档。
async function closeOurTab() {
	const list = await windows()
	const win = list.find(w => String(w.title || '').includes(base))
	if (!win) return false
	const snap = await AD.snapshot(APP, {windowId: win.id, interactiveOnly: true, ...OPT})
	if (!snap.ok) {
		expectOk(await AD.press('ctrl+w', {app: APP, ...OPT}), 'press ctrl+w')
	} else {
		const tab = findNode(snap.data.tree, node => String(node?.name || '').startsWith(base))
		const closer = tab && findNode(tab, node => /button/.test(String(node?.role || '')) && /关闭/.test(String(node?.name || '')) && node.ref_id)
		if (closer) expectOk(await AD.click(tabRef(closer), {timeout: 8000, ...OPT}), '点击标签页关闭按钮')
		else expectOk(await AD.press('ctrl+w', {app: APP, ...OPT}), 'press ctrl+w')
	}
	await sleep(700)
	if (!(await windows()).some(w => String(w.title || '').includes(base))) return true
	// 可能有"要保存吗"的对话框：只处理明确提到我们文件的
	const dialog = await AD.snapshot(APP, {windowId: (await windows()).find(w => String(w.title || '').includes(base))?.id, interactiveOnly: true, ...OPT})
	if (dialog.ok) {
		const mentions = JSON.stringify(dialog.data.tree || '').includes(base)
		const discard = findNode(dialog.data.tree, node => /button/.test(String(node?.role || '')) && /不保存|Don't save/i.test(String(node?.name || '')) && node.ref_id)
		if (mentions && discard) {
			expectOk(await AD.click(tabRef(discard), {timeout: 8000, ...OPT}), '点击"不保存"')
			await sleep(700)
		}
	}
	return !(await windows()).some(w => String(w.title || '').includes(base))
}

try {
	await main()
} catch (error) {
	console.log('')
	console.log(`FAIL 停在「${steps.filter(s => !s.ok).map(s => s.name).join('、') || '启动阶段'}」`)
	console.log(`  用时 ${steps.reduce((n, s) => n + s.ms, 0)}ms`)
	if (error && error.raw) console.log(`CLI 原始 JSON:\n${error.raw}`)
	process.exitCode = 1
} finally {
	if (process.env.SKY_E2E_KEEP !== '1') {
		try {
			if (await closeOurTab()) console.log(`收尾：已关闭标签页「${base}」`)
			else if ((await windows()).some(w => String(w.title || '').includes(base))) console.log(`收尾：标签页「${base}」还开着（留给人工看）`)
		} catch (error) {
			console.log(`收尾：关闭标签页失败 ${error && error.message}`)
		}
		if (!wasRunning) {
			try {
				const closed = await AD.raw(['close-app', APP, '--force'], OPT)
				console.log(`收尾：close-app ${closed.ok ? 'ok' : closed.error?.code}`)
			} catch {}
		}
	}
	try {
		rmSync(sample, {force: true})
	} catch {}
}