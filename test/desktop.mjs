// desktop 适配器 / 工具层 / 快路径 的单元测试。
//
// 三段互不依赖：
//   1. CLI 契约  —— 真跑 agent-desktop，锁死我们依赖的信封字段（不碰用户的窗口）
//   2. 适配器    —— binary() 回退、home() 落点、run() 超时与错误透传（全部不抛）
//   3. 工具层+快路径 —— desktop 工具注册/枚举/错误透传；「打开 X」缓存命中不重新发现应用
//
// 工具层在 A 落地前会 skip，不会把未完成说成失败；skip 的原因写在标题里。
import test from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {existsSync, mkdirSync, readFileSync, rmSync} from 'node:fs'
import {homedir, tmpdir} from 'node:os'
import {dirname, join, resolve} from 'node:path'
import {fileURLToPath, pathToFileURL} from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const ADAPTER = pathToFileURL(join(ROOT, 'agent-desktop.mjs')).href

// skip 必须是布尔值：node 把 skip 的字符串当成"只记原因"，行为不够直白，
// 这里统一把原因塞进标题，一眼能看出在等谁。
const T = (name, reason, fn) => test(reason ? `${name} — ${reason}` : name, {skip: Boolean(reason)}, fn)

let adapter = null
try {
	adapter = await import(ADAPTER)
} catch {}
const bin = adapter ? adapter.binary() : null
const noAdapter = adapter ? null : 'agent-desktop.mjs 还不存在（A 负责）'
const noBinary = !noAdapter && !bin ? 'agent-desktop 未安装（设 SKYDI_AGENT_DESKTOP）' : null
const offline = noAdapter || noBinary

// 状态根必须落在私有目录：CLI 对 %TEMP% 下新建的目录会 PERM_DENIED
// （"private file DACL grants an untrusted principal"），所以在 skydive-private 下面试。
function testRoot() {
	const dir = join(dirname(adapter ? adapter.home() : join(homedir(), '.dsh', 'skydive-private', 'agent-desktop')), 'agent-desktop-test')
	mkdirSync(dir, {recursive: true})
	return dir
}

// ---------------------------------------------------------------- 1. CLI 契约

T('status 信封：ok、platform 与 state_root_privacy 都是我们依赖的字段', offline, async () => {
	// 用生产路径的状态根：privacy 检查看的是目录 DACL，换成临时目录测的就不是真实落点
	const r = await adapter.run(['status'], {timeoutMs: 20000, env: {AGENT_DESKTOP_HOME: adapter.home()}})
	assert.equal(r.ok, true, r.error && r.error.message)
	assert.equal(r.command, 'status')
	assert.equal(r.data.platform, 'windows')
	assert.equal(typeof r.data.version, 'string')
	// 浮窗自检依赖这条：状态根目录权限没问题
	assert.equal(r.data.state_root_privacy.ok, true, JSON.stringify(r.data.state_root_privacy))
	assert.equal(r.truncated, false)
})

T('home() 落在用户配置目录，不是 %TEMP%（否则 privacy 检查直接 PERM_DENIED）', offline, () => {
	const dir = adapter.home()
	assert.equal(existsSync(dir), true)
	const temp = resolve(tmpdir()).toLowerCase()
	assert.ok(!resolve(dir).toLowerCase().startsWith(temp), `状态根不该在临时目录里：${dir}`)
})

T('错误信封：CLI 的 code 会被原样翻成 error.code（工具层透传的基准）', offline, async () => {
	const r = await adapter.run(['snapshot', '--app', '__skydive_no_such_app__'], {timeoutMs: 20000, env: {AGENT_DESKTOP_HOME: testRoot()}})
	assert.equal(r.ok, false)
	assert.equal(r.error.code, 'APP_NOT_FOUND')
	assert.equal(typeof r.error.message, 'string')
	assert.equal(r.json.ok, false, '原始信封要保留，报错时能贴给用户')
})

// ---------------------------------------------------------------- 2. 适配器

T('binary()：SKYDI_AGENT_DESKTOP 指到坏路径时回退到真二进制，不抛', noAdapter, () => {
	// 子进程里跑：cachedBinary 是模块级状态，必须从干净的地方验证"第一时间"的回退
	const script = `
		import {binary} from ${JSON.stringify(ADAPTER)}
		process.stdout.write(JSON.stringify({hit: binary()}))
	`
	const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
		encoding: 'utf8',
		env: {...process.env, SKYDI_AGENT_DESKTOP: 'C:\\definitely\\not\\agent-desktop.exe'},
		timeout: 30000,
		windowsHide: true
	})
	assert.equal(r.status, 0, r.stderr)
	const {hit} = JSON.parse(r.stdout)
	assert.ok(hit, '坏路径不能把整条解析链打断')
	assert.notEqual(hit, 'C:\\definitely\\not\\agent-desktop.exe')
	assert.equal(existsSync(hit), true)
})

T('home()：默认落在 ~/.dsh/skydive-private/agent-desktop，显式变量优先', noAdapter, () => {
	const script = `
		import {home} from ${JSON.stringify(ADAPTER)}
		import {homedir} from 'node:os'
		import {join} from 'node:path'
		delete process.env.AGENT_DESKTOP_HOME
		process.stdout.write(JSON.stringify({dir: home(), expect: join(homedir(), '.dsh', 'skydive-private', 'agent-desktop')}))
	`
	const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], {encoding: 'utf8', timeout: 30000, windowsHide: true})
	assert.equal(r.status, 0, r.stderr)
	const {dir, expect} = JSON.parse(r.stdout)
	assert.equal(dir, expect)
	// CLI 确实要求状态根存在，所以这里跟踪"现状：home() 顺手建目录"；
	// 但预建目录会让 CLI 首启报 PERM_DENIED —— 见下面那条 todo，别把现状当成应该。
	assert.equal(existsSync(dir), true, '现状：home() 顺手建目录（首启会踩 DACL，见 todo）')

	if (process.env.AGENT_DESKTOP_HOME) assert.equal(adapter.home(), process.env.AGENT_DESKTOP_HOME)
})

// 已确认的真机缺陷（待 A 修，先登记不拦闸门）：
// 由别的进程 mkdir 出来的状态根，agent-desktop 会判定
//   state_root_privacy.ok = false / code PERM_DENIED
//   "private file DACL grants an untrusted principal"
// 也就是说新机器首启时每次调用都会踩到；修法：不预建，或建完用 icacls 只留
// 当前用户 + SYSTEM + Administrators（去掉继承）。
// 本地能复现：删掉 ~/.dsh/skydive-private/agent-desktop 后再跑 status。
test.todo('home() 不预建状态根（预建的 DACL 会让 CLI 首启 PERM_DENIED）—— 待 A')

T('run()：超时返回 TIMEOUT 且不抛，进程被收掉', noAdapter, async () => {
	// 用 node 自己当"不返回的可执行文件"，不依赖 CLI 有没有 wait 子命令
	const started = Date.now()
	const r = await adapter.run(['-e', 'setTimeout(() => {}, 30000)'], {binary: process.execPath, timeoutMs: 400})
	const ms = Date.now() - started
	assert.equal(r.ok, false)
	assert.equal(r.error.code, 'TIMEOUT')
	assert.match(r.error.message, /400ms/)
	assert.ok(ms < 8000, `应当很快返回，实际 ${ms}ms`)
	assert.equal(r.exitCode, null)
})

T('run()：坏二进制不抛，只给结构化错误', noAdapter, async () => {
	const r = await adapter.run(['status'], {binary: 'C:\\definitely\\not\\agent-desktop.exe', timeoutMs: 5000})
	assert.equal(r.ok, false)
	assert.ok(['ENOENT', 'SPAWN_FAILED'].includes(r.error.code), `unexpected code ${r.error.code}`)
	assert.equal(typeof r.error.message, 'string')
})

// ---------------------------------------------------------------- 3. 工具层

// agent-desktop 的子命令就是 desktop 工具的 action 枚举（见 desktop-tool.mjs 的 ACTIONS）
// list_installed_apps 是插件自己的动作（读本地快捷方式索引），其余与 agent-desktop 子命令一一对应。
const TOOL_ACTIONS = ['status', 'list_apps', 'list_installed_apps', 'list_windows', 'snapshot', 'find', 'click', 'type', 'set_value', 'key', 'scroll', 'launch', 'focus', 'screenshot', 'raw']

function fakeContext() {
	const defs = []
	const remember = value => {
		if (!value || typeof value !== 'object') return
		const def = value.definition && typeof value.definition === 'object' ? value.definition : value
		if (def.name) defs.push(def)
	}
	const tools = {
		register: remember,
		add: remember,
		define: (name, def) => remember({...def, name}),
		get: name => defs.find(d => d.name === name),
		list: () => defs
	}
	return new Proxy({
		tools,
		defs,
		effect: () => {},
		on: () => () => {},
		get: () => undefined,
		set: () => {},
		provide: () => {},
		inject: [],
		logger: {info() {}, warn() {}, error() {}, debug() {}},
		schema: {parse: v => v},
		command: () => {},
		connection: {rpc: {handle: () => {}, call: () => {}, invoke: () => {}}},
		webServer: {get: () => {}, route: () => {}},
		subprocess: {spawn: () => ({})},
		tool: remember
	}, {get: (target, key) => key in target ? target[key] : () => {}, has: () => true})
}

async function loadTool() {
	const candidates = ['desktop-tool.mjs', 'agent-desktop.mjs', 'desktop.mjs', 'index.js']
	const problems = []
	for (const file of candidates) {
		const path = join(ROOT, file)
		if (!existsSync(path)) {
			problems.push(`${file} 不存在`)
			continue
		}
		let mod
		try {
			mod = await import(pathToFileURL(path).href)
		} catch (error) {
			problems.push(`${file}: ${error.message}`)
			continue
		}
		for (const value of Object.values(mod)) {
			if (!value || typeof value !== 'object') continue
			for (const named of [value, value.definition, value.tool, value.default]) {
				if (named && typeof named === 'object' && named.name === 'desktop' && typeof named.execute === 'function') return {def: named, file}
			}
		}
		for (const value of Object.values(mod)) {
			if (typeof value !== 'function' || !/^(install|register|apply|setup|provide)/i.test(value.name)) continue
			const ctx = fakeContext()
			try {
				await value(ctx)
			} catch (error) {
				problems.push(`${file}#${value.name} 抛了：${error.message}`)
				continue
			}
			const def = ctx.defs.find(d => d.name === 'desktop')
			if (def) return {def, file}
		}
		problems.push(`${file} 里没有 name==='desktop' 的工具定义`)
	}
	return {def: null, problems}
}

const tool = await loadTool()
const noTool = tool.def ? null : `待 A：desktop 工具未注册（${tool.problems.slice(0, 2).join('；')}）`

T('desktop 工具已注册，action 枚举与 CLI 一一对应且无 cua 残留', noTool, () => {
	const def = tool.def
	assert.equal(def.name, 'desktop')
	assert.equal(typeof def.execute, 'function', `${tool.file}: 缺 execute`)
	// 工具定义用的是 dsh-tools 的 ParameterSchemaSpec（参数名直接是 key），
	// 也有宿主会把它编译成 properties 形式；两种都认。
	const props = def.parameters?.properties || def.inputSchema?.properties || def.schema?.properties
		|| (def.parameters?.action ? def.parameters : null)
	assert.ok(props && props.action, `${tool.file}: 参数里没有 action`)
	const values = props.action.enum || props.action.items?.enum || []
	assert.ok(Array.isArray(values) && values.length, 'action 应当是 enum，模型才不会瞎猜')
	assert.deepEqual([...values].sort(), [...TOOL_ACTIONS].sort(), 'action 枚举要和 agent-desktop 的子命令一一对应')
	assert.ok(!/cua/i.test(JSON.stringify(props)), '工具参数里不该再出现 cua')
	assert.ok(!/cua/i.test(String(def.description ?? '')), '工具描述里不该再出现 cua')
})

T('缺参数时返回结构化错误（不抛）', noTool, async () => {
	const launch = await tool.def.execute({action: 'launch'})
	assert.equal(launch.ok, false)
	assert.equal(launch.error.code, 'APP_REQUIRED', `launch 缺 app 应该报 APP_REQUIRED：${JSON.stringify(launch)}`)
	assert.equal(typeof launch.elapsedMs, 'number')
	const typed = await tool.def.execute({action: 'type', text: 'x'})
	assert.equal(typed.ok, false)
	assert.equal(typed.error.code, 'TARGET_REQUIRED', `type 缺 target 应该报 TARGET_REQUIRED：${JSON.stringify(typed)}`)
})

T('未知 action 被 schema 挡住，并告诉模型可选值', noTool, async () => {
	let outcome
	try {
		outcome = await tool.def.execute({action: 'open_the_pod_bay_doors'})
	} catch (error) {
		outcome = error
	}
	if (outcome && typeof outcome === 'object' && 'ok' in outcome) assert.equal(outcome.ok, false)
	const text = JSON.stringify(outcome?.message ?? outcome?.error ?? outcome ?? null)
	assert.ok(/must be one of|UNKNOWN_ACTION/.test(text), `拒绝信息里应列出可选动作：${text.slice(0, 240)}`)
})

T('CLI 的 ok:false 会原样透传 code（APP_NOT_FOUND）', noTool || noBinary, async () => {
	const home = testRoot()
	const previous = process.env.AGENT_DESKTOP_HOME
	process.env.AGENT_DESKTOP_HOME = home
	try {
		const raw = await adapter.run(['snapshot', '--app', '__skydive_no_such_app__'], {timeoutMs: 20000, env: {AGENT_DESKTOP_HOME: home}})
		const r = await tool.def.execute({action: 'snapshot', app: '__skydive_no_such_app__', timeoutMs: 20000})
		assert.equal(r.ok, false)
		assert.equal(r.action, 'snapshot')
		assert.equal(r.error.code, raw.error.code, '工具层不许把 CLI 的错误码改写掉')
	} finally {
		if (previous === undefined) delete process.env.AGENT_DESKTOP_HOME
		else process.env.AGENT_DESKTOP_HOME = previous
	}
})

// ---------------------------------------------------------------- 4. 快路径

// 「打开 X」现在是进程内直连适配器：openApp(app, api) 里 api 可注入，
// 于是可以直接数它有没有偷偷重新枚举应用（listApps 每次约 70ms）。
async function instant() {
	return import(pathToFileURL(join(ROOT, 'instant.mjs')).href)
}

const okData = (data = {}) => ({ok: true, data, elapsedMs: 0})
const badData = code => ({ok: false, data: null, error: {code, message: code}, elapsedMs: 0})

function stubApi(handlers = {}) {
	const log = []
	return {
		log,
		names: () => log.map(row => row[0]),
		api: {
			listApps: async (...args) => (log.push(['listApps', ...args]), (handlers.listApps ?? (() => okData({apps: []})))(...args)),
			focus: async (name, options) => (log.push(['focus', name]), (handlers.focus ?? (() => badData('APP_NOT_FOUND')))(name, options)),
			launch: async (name, options) => (log.push(['launch', name]), (handlers.launch ?? (() => okData({app: name})))(name, options)),
		},
	}
}

T('缓存命中时「打开 X」不再枚举应用', noAdapter, async () => {
	const mod = await instant()
	assert.equal(typeof mod.openApp, 'function')
	assert.equal(typeof mod.rememberApp, 'function')
	mod.rememberApp('计算器', 'Calculator.exe')
	const {api, names} = stubApi({focus: () => okData({outcome: 'switched'})})
	const result = await mod.openApp('计算器', api)
	assert.equal(result.ok, true)
	assert.equal(result.outcome, 'switched')
	assert.deepEqual(names(), ['focus'], '缓存命中只许 focus 一次，不许再 listApps')
})

T('缓存的应用没了：退回枚举并刷新缓存', noAdapter, async () => {
	const mod = await instant()
	mod.rememberApp('画图', 'gone.exe')
	let calls = 0
	const {api, names} = stubApi({
		focus: () => (++calls === 1 ? badData('APP_NOT_FOUND') : okData({outcome: 'switched'})),
		// 别名表里「画图」写的是 Paint，所以枚举结果得叫 Paint.exe 才算命中
		listApps: () => okData({apps: [{name: 'Paint.exe', pid: 7}]}),
	})
	const result = await mod.openApp('画图', api)
	assert.equal(result.ok, true)
	assert.equal(result.name, 'Paint.exe')
	assert.deepEqual(names(), ['focus', 'listApps', 'focus'], `顺序应为 focus → listApps → focus，实际 ${names().join(' → ')}`)
});

T('冷启动先枚举再切窗口，不重复 launch', noAdapter, async () => {
	const mod = await instant()
	const {api, names} = stubApi({
		listApps: () => okData({apps: [{name: 'QQ.exe', pid: 9}]}),
		focus: () => okData({outcome: 'switched'}),
	})
	const result = await mod.openApp('QQ', api)
	assert.equal(result.outcome, 'switched')
	assert.deepEqual(names(), ['listApps', 'focus'])
})

T('枚举不到才 launch 已知别名', noAdapter, async () => {
	const mod = await instant()
	const {api, names} = stubApi({listApps: () => okData({apps: []}), focus: () => badData('APP_NOT_FOUND')})
	const result = await mod.openApp('网易云音乐', api)
	assert.equal(result.ok, true)
	assert.equal(result.outcome, 'dispatched')
	assert.ok(names().includes('launch'), `没枚举到就得 launch：${names().join(' → ')}`)
})

T('非法应用名（路径/分隔符）不碰适配器', noAdapter, async () => {
	const mod = await instant()
	const {api, log} = stubApi()
	const result = await mod.openApp('..\\\\不存在的应用', api)
	assert.equal(result.ok, false)
	assert.equal(result.outcome, 'unknown_app')
	assert.deepEqual(log, [])
})

T('快路径提示词与源码里都没有 cua 残留', noAdapter, async () => {
	const mod = await instant()
	assert.match(mod.policy, /desktop/, '提示词必须告诉模型用 desktop 工具')
	assert.match(mod.policy, /snapshot/, '提示词必须讲清 snapshot → ref 的流程')
	const source = readFileSync(join(ROOT, 'instant.mjs'), 'utf8')
	assert.ok(!/cua/i.test(source), 'instant.mjs 里不该再出现 cua（迁移残留）')
	assert.ok(!/cua_run_code/.test(source), 'instant.mjs 不该再生成 cua_run_code')
})
