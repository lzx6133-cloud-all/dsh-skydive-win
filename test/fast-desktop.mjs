import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync, writeFileSync, readFileSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join, dirname} from 'node:path'
import {fileURLToPath} from 'node:url'
import {warmFastDesktop, fastListApps, fastFocus, fastLaunch, fastStartSearch, stopFastDesktop} from '../fast-desktop.mjs'
import {apply} from '../desktop-tool.mjs'
import {desktopEnvironment} from '../launch-env.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const directory = mkdtempSync(join(tmpdir(), 'skydive-fast-'))
const log = join(directory, 'requests.log')
writeFileSync(log, '')
const previous = {...process.env}
process.env.SKYDI_FAST_BINARY = join(here, 'fixtures', 'fast-helper.mjs')
process.env.SKYDI_FAST_TEST_LOG = log
const requests = () => readFileSync(log, 'utf8').trim().split('\n').filter(Boolean)
const pause = ms => new Promise(resolve => setTimeout(resolve, ms))

test.afterEach(() => stopFastDesktop())
test.beforeEach(() => writeFileSync(log, ''))
test.after(() => {
	process.env = previous
	rmSync(directory, {recursive: true, force: true})
})

test('GUI environment drops runtime overrides regardless of case without changing SDK or ordinary user settings',()=>{
 const input={Electron_run_as_NODE:'1',ELECTRON_NO_ASAR:'1',NODE_OPTIONS:'--inspect',node_path:'x',VSCODE_INSPECTOR_OPTIONS:'x',Path:'a',APPDATA:'b',USERPROFILE:'c',LANG:'zh_CN'}
 assert.deepEqual(desktopEnvironment(input),{Path:'a',APPDATA:'b',USERPROFILE:'c',LANG:'zh_CN'})
 assert.equal(input.Electron_run_as_NODE,'1')
})

test('startup warms both ping and visible-window enumeration', async () => {
	assert.equal(await warmFastDesktop(), true)
	assert.deepEqual(requests(), ['ping:', 'running:'])
})

test('running names and focus keep the adapter result shapes', async () => {
	assert.equal(await warmFastDesktop(), true)
	assert.deepEqual(await fastListApps(null), {ok: true, command: 'list-apps', data: {apps: [{name: 'explorer.exe'}, {name: 'chrome.exe'}]}, error: null})
	assert.deepEqual(await fastFocus('explorer.exe'), {ok: true, command: 'focus-window', data: {app: 'explorer.exe', pid: 1, title: 'explorer.exe', foreground: true}, error: null})
})

test('a cancelled pre-dispatch request is not sent to the helper', async () => {
	const abort = new AbortController()
	abort.abort()
	const result = await fastListApps(null, {signal: abort.signal})
	assert.equal(result.ok, false)
	assert.equal(result.error.code, 'CANCELLED')
	assert.deepEqual(requests(), [])
})

test('cancelling a dispatched launch reports uncertainty without replay', async () => {
	const abort = new AbortController()
	const pending = fastLaunch('C:\\Fake\\Silent.exe', {signal: abort.signal})
	while (!requests().some(line => line.startsWith('launch:'))) await pause(2)
	abort.abort()
	const result = await pending
	assert.equal(result.ok, false)
	assert.equal(result.error.code, 'CANCELLED')
	assert.equal(result.uncertain, false)
	await pause(50)
	assert.equal(requests().filter(line => line.startsWith('launch:')).length, 1)
})

test('a lost launch acknowledgement never falls back to a second launch', async () => {
	const result = await fastLaunch('C:\\Fake\\Silent.exe')
	assert.equal(result.ok, false)
	assert.equal(result.error.code, 'FAST_TIMEOUT')
	assert.equal(result.uncertain, true)
	await pause(50)
	assert.deepEqual(requests(), ['launch:C:\\Fake\\Silent.exe'])
})

test('Start search sends the query once, preserves unconfirmed dispatch and reports pre-dispatch failure', async () => {
	const ok = await fastStartSearch('记事本')
	assert.deepEqual(ok, {ok: true, command: 'start-search', data: {mode: 'start-search', foreground: 'ApplicationFrameHost'}, error: null})
	const uncertain = await fastStartSearch('unconfirmed-app')
	assert.equal(uncertain.ok, false)
	assert.equal(uncertain.error.code, 'START_SEARCH_UNCONFIRMED')
	assert.equal(uncertain.uncertain, true)
	assert.equal(uncertain.data.dispatched, true)
	const unavailable = await fastStartSearch('unavailable-app')
	assert.equal(unavailable.ok, false)
	assert.equal(unavailable.error.code, 'START_UI_UNAVAILABLE')
	assert.equal(unavailable.uncertain, false)
	await pause(40)
	assert.deepEqual(requests(), ['startSearch:记事本', 'startSearch:unconfirmed-app', 'startSearch:unavailable-app'])
})

test('desktop tool routes Store/Start entries through native Start search instead of bare explorer launch', async () => {
	const appIndex = join(directory, 'app-index.json')
	const previousIndex = process.env.SKYDI_APP_INDEX
	process.env.SKYDI_APP_INDEX = appIndex
	const explorer = join(process.env.SystemRoot || 'C:\\Windows', 'explorer.exe')
	writeFileSync(appIndex, JSON.stringify({version: 2, at: Date.now(), entries: [
		{name: 'FixtureStore', target: explorer, source: 'store', launch: 'store', appId: 'Fixture.Store!App'}
	]}))
	let spec
	try {
		apply({tools: {register(def) { spec = def; return () => {} }}, on() {}})
		const result = await spec.execute({action: 'launch', app: 'FixtureStore'})
		assert.equal(result.ok, true)
		assert.equal(result.output.app, 'FixtureStore')
		assert.deepEqual(requests(), ['startSearch:FixtureStore'])
	} finally {
		if (previousIndex === undefined) delete process.env.SKYDI_APP_INDEX
		else process.env.SKYDI_APP_INDEX = previousIndex
	}
})
