import test from 'node:test'
import assert from 'node:assert/strict'
import {PassThrough} from 'node:stream'
import {EventEmitter} from 'node:events'
import {mkdtempSync, mkdirSync, writeFileSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import childProcess from 'node:child_process'
import {syncBuiltinESMExports} from 'node:module'

const route = {provider: 'test-provider', model: 'test-model', reasoningEffort: 'max', cwd: 'sample'}
const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
async function until(check, label, limit = 1500, diagnostic) {
	const end = Date.now() + limit
	while (Date.now() < end) {
		if (check()) return
		await pause(5)
	}
	throw Error(`等待超时：${label}${diagnostic ? ' ' + JSON.stringify(diagnostic()) : ''}`)
}

test('宿主路由：手动/语音/执行中追加统一过模型前台，聊天可答复、动作/故障走原执行且不泄漏', async t => {
	const previous = process.env.USERPROFILE
	const temp = mkdtempSync(join(tmpdir(), 'skydive-intent-route-'))
	process.env.USERPROFILE = temp
	mkdirSync(join(temp, '.dsh', 'skydive-private'), {recursive: true})
	writeFileSync(join(temp, '.dsh', 'skydive-private', 'no-voice-pack'), '')
	const oldSpawn = childProcess.spawn
	const events = []
	let rpc, created = 0
	let mode = 'chat'
	let slowRelease
	let markBusy = false
	let recoverLeft = 0
	const panel = Object.assign(new EventEmitter(), {stdin: new PassThrough(), stdout: new PassThrough()})
	panel.stdin.on('data', d => {
		for (const line of String(d).split('\n')) if (line.trim()) events.push(JSON.parse(line))
	})
	childProcess.spawn = () => { created++; return panel }
	syncBuiltinESMExports()
	const {DesktopTask} = await import('../desktop.mjs')
	const originalSend = DesktopTask.prototype.send
	const originalSteer = DesktopTask.prototype.steer
	const originalInstead = DesktopTask.prototype.instead
	const sent = [], steered = [], insteadCalls = [], calls = [], observed = []
	DesktopTask.prototype.send = function(text, choice, replacing) {
		sent.push({text, choice, replacing, task: this})
		if (markBusy) { this.busy = true; this.prompted = true; this.runId = 'run-active' }
		return true
	}
	DesktopTask.prototype.steer = function(text) { steered.push({text, task: this}); return true }
	DesktopTask.prototype.instead = function(text) { insteadCalls.push({text, task: this}); return true }
	const clean = []
	try {
		const {apply} = await import('../index.js')
		const llm = {async prepareCall(config, signal, configure) {
			calls.push({config, signal})
			const effective = configure ? configure(config, {defaultMaxTokens: 16384}) : config
			return {config: effective, async *stream(request) {
				observed.push(request)
				if (mode === 'chat') yield {type: 'text-delta', text: '{"intent":"chat","reply":"你好，我是电脑助手。"}'}
				else if (mode === 'action') yield {type: 'text-delta', text: '{"intent":"action","reply":""}'}
				else if (mode === 'bad') yield {type: 'text-delta', text: '不是 JSON'}
				else if (mode === 'recover') {
					if (recoverLeft-- > 0) yield {type: 'text-delta', text: '先说明一下，不是信封'}
					else yield {type: 'text-delta', text: '{"intent":"action","reply":""}'}
				}
				else if (mode === 'slow') {
					await new Promise(resolve => { slowRelease = resolve })
					yield {type: 'text-delta', text: '{"intent":"chat","reply":"迟到的回复"}'}
				}
			}}
		}}
		const ctx = {effect: fn => clean.push(fn()), inject: (keys, fn) => fn(ctx), llm,
			connection: {rpc: {handle(path, fn) { rpc = fn; return () => {} }}}}
		apply(ctx)
		const call = async (op, extra = {}) => (await rpc('panel', {op, client: 'test', ...extra}, new AbortController().signal, {principal: {kind: 'owner'}})).value
		await call('show')
		const sid = events[0].sid
		const send = (key, text, kind = 'send') => panel.stdout.write(JSON.stringify({kind, key, sid, text, app: '', note: '', fast: false}) + '\n')
		const routeRequest = async (key, text, kind = 'send') => {
			send(key, text, kind)
			const pending = await call('wait')
			assert.equal(pending.ticket, key)
			await call('selection', {ticket: key, model: route})
		}
		const ack = key => events.find(e => e.kind === 'ack' && e.key === key)
		const hasChat = key => events.some(e => e.kind === 'chat' && e.key === key)

		// 手动输入与实时语音共用同一入口；使用当前 max 强度及足够的分类预算。
		await routeRequest('hello', '你好')
		await until(() => hasChat('hello'), 'chat 回复')
		assert.equal(ack('hello').error, '')
		assert.equal(sent.length, 0, '聊天绝不能启动桌面任务')
		assert.equal(created, 1, '聊天不创建第二个子进程或调用电脑工具')
		assert.equal(calls.at(-1).config.reasoningEffort, 'max')
		assert.equal(calls.at(-1).config.maxTokens, 8192)
		assert.equal(observed.at(-1).tools.length, 0)
		assert.equal(observed.at(-1).reasoningEffort, 'max')

		mode = 'action'
		await routeRequest('open-it', '把那个东西打开')
		await until(() => sent.length === 1, 'action 发送到原任务')
		await until(() => ack('open-it'), 'action 回执')
		assert.match(sent[0].text, /把那个东西打开/)
		assert.equal(hasChat('open-it'), false)
		assert.equal(sent[0].choice.model, 'test-model')

		// 分类器输出坏格式会重试一次；仍失败时保守回退动作，不吞指令也不误判聊天。
		mode = 'bad'
		const beforeBad = observed.length
		await routeRequest('fallback', '帮我处理一下')
		await until(() => sent.length === 2, '异常分类保守回退')
		assert.match(sent[1].text, /帮我处理一下/)
		assert.equal(observed.length, beforeBad + 2)
		assert.equal(created, 1)

		mode = 'recover'
		recoverLeft = 1
		const beforeRecover = observed.length
		await routeRequest('recover', '让它安静下来')
		await until(() => sent.length === 3, '第二次合法信封进入执行')
		await until(() => ack('recover'), 'recover 回执')
		assert.equal(ack('recover').error, '')
		assert.equal(observed.length, beforeRecover + 2)
		assert.match(observed.at(-1).system, /只输出一个合法 JSON/)
		assert.equal(hasChat('recover'), false)

		// 分类等待中收到停止：取消模型流，不允许迟到的回复显示或进入桌面执行。
		mode = 'slow'
		await routeRequest('cancel-me', '慢请求')
		await until(() => typeof slowRelease === 'function', '模型流已开始')
		panel.stdout.write(JSON.stringify({kind: 'stop', key: 'cancel-me', sid}) + '\n')
		await until(() => ack('cancel-me'), '停止回执', 1500, () => events.slice(-8))
		slowRelease()
		await pause(30)
		assert.equal(sent.length, 3)
		assert.equal(steered.length, 0)
		assert.equal(hasChat('cancel-me'), false)

		// 让原任务进入执行状态；此后 voice UI 发来的追加也用 steer 标识。
		mode = 'action'
		markBusy = true
		await routeRequest('start-long', '开始执行长任务')
		await until(() => sent.length === 4, '任务进入 busy')
		const active = sent.at(-1).task
		assert.equal(active.busy, true)
		markBusy = false

		// 执行中闲聊也展示答案，且绝不能走 task.steer 去打断或污染任务。
		mode = 'chat'
		await routeRequest('busy-chat', '今天天气怎么样', 'steer')
		await until(() => hasChat('busy-chat'), '执行期间仍展示聊天回复')
		assert.equal(ack('busy-chat').error, '')
		assert.equal(steered.length, 0)
		assert.equal(sent.length, 4)
		assert.equal(active.busy, true)

		// 旧关键词识别不了的指令会完整到达模型；action 经原 steer 通道执行。
		mode = 'action'
		await routeRequest('busy-act', '让电脑安静一点', 'steer')
		await until(() => steered.length === 1, 'busy action 经 steer')
		await until(() => ack('busy-act'), 'steer 回执')
		assert.equal(steered[0].text, '让电脑安静一点')
		assert.equal(steered[0].task, active)
		assert.equal(sent.length, 4)
		assert.equal(hasChat('busy-act'), false)

		// 分类故障时追加指令仍可执行，不因为不懂格式而丢掉真实控制。
		mode = 'bad'
		const beforeBusyBad = observed.length
		await routeRequest('busy-bad', '那个东西关小一点', 'steer')
		await until(() => steered.length === 2, 'busy 坏格式回退执行')
		await until(() => ack('busy-bad'), 'busy fallback 回执')
		assert.equal(steered[1].text, '那个东西关小一点')
		assert.equal(observed.length, beforeBusyBad + 2)
		assert.equal(ack('busy-bad').error, '')
		active.busy = active.prompted = false
		const screen = (kind, ticket, grant) => panel.stdout.write(JSON.stringify({kind, sid, ticket, grant}) + '\n')
		const grant = 'c'.repeat(32)
		screen('screen-mode', 'unknown', grant)
		await until(() => events.some(e => e.kind === 'screen-revoked'), '拒绝伪造授权')
		assert.equal(active.screen.grant, '')
		screen('screen-identify', 'identify')
		assert.equal((await call('wait')).ticket, 'identify')
		await call('selection', {ticket: 'identify', model: route})
		await until(() => events.some(e => e.kind === 'screen-identity' && e.label === route.provider + ' / ' + route.model), '显示接收方')
		screen('screen-mode', 'identify', grant)
		await until(() => active.screen.grant === grant, '授权已确认')
		await call('recipient', {model: {...route, provider: 'changed'}})
		assert.equal(active.screen.grant, '')
		assert.equal(events.filter(e => e.kind === 'screen-revoked').length, 2)
	} finally {
		DesktopTask.prototype.send = originalSend
		DesktopTask.prototype.steer = originalSteer
		DesktopTask.prototype.instead = originalInstead
		for (const fn of clean.reverse()) { try { fn() } catch {} }
		childProcess.spawn = oldSpawn
		syncBuiltinESMExports()
		process.env.USERPROFILE = previous
		rmSync(temp, {recursive: true, force: true})
	}
})
