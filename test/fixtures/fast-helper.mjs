// Deterministic protocol fixture for fast-desktop.mjs. It never starts or
// focuses a real application.
import { appendFileSync } from 'node:fs'
import readline from 'node:readline'

const log = process.env.SKYDI_FAST_TEST_LOG
const input = readline.createInterface({ input: process.stdin })
input.on('line', line => {
	const request = JSON.parse(line)
	const target = request.cmd === 'startSearch' ? request.query : request.app || ''
	appendFileSync(log, `${request.cmd}:${target}\n`)
	if (request.cmd === 'launch' && /silent/i.test(request.app || '')) return
	if (request.cmd === 'startSearch' && /unconfirmed/i.test(request.query || '')) {
		process.stdout.write(`${JSON.stringify({id: request.id, ok: false, uncertain: true, error: {code: 'START_SEARCH_UNCONFIRMED', message: 'not confirmed'}})}\n`)
		return
	}
	if (request.cmd === 'startSearch' && /unavailable/i.test(request.query || '')) {
		process.stdout.write(`${JSON.stringify({id: request.id, ok: false, error: {code: 'START_UI_UNAVAILABLE', message: 'not opened'}})}\n`)
		return
	}
	const data = request.cmd === 'ping' ? {pong: true}
		: request.cmd === 'running' ? {apps: ['explorer.exe', 'chrome.exe']}
		: request.cmd === 'focus' ? {app: request.app, pid: 1, title: request.app, foreground: true}
		: request.cmd === 'startSearch' ? {mode: 'start-search', foreground: 'ApplicationFrameHost'}
		: {app: request.app, pid: 2}
	process.stdout.write(`${JSON.stringify({id: request.id, ok: true, data})}\n`)
})
