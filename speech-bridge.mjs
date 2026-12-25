// Optional host speech integration.
//
// DSH's cloud ASR lives in two @deepseek-ai packages that ship inside the DSH
// installation, not in this plugin.  Declaring them as rows in cordis.patch.yml
// ties the plugin card's health to host-private modules: when a DSH build moves
// a package, changes a Config field, or the profile copy cannot resolve it, the
// row fails and the whole card turns red even though the panel is fine.
//
// So nothing host-specific is declared statically.  Instead the plugin probes
// and mounts the host's own SpeechToText service (plus the deepseek-asr
// provider) as child plugins inside its own fiber.  Every failure is contained
// here: the returned state is "degraded" with a short reason, the panel falls
// back to the local voice pack, and the plugin card stays healthy.
import { loadBundled } from './speech-bundled.mjs'

const SERVICE = ['dsh-experimental-speech-to-text', 'lib', 'index.js']
// The official voice-input bundle configures the service with these values:
// defaultProvider "auto" must pick from a non-empty autoOrder that never
// contains "auto" itself.
const SERVICE_CONFIG = { defaultProvider: 'auto', autoOrder: ['deepseek-asr'] }
const PROVIDER = ['dsh-speech-to-text-deepseek', 'lib', 'index.js']

let state = { phase: 'idle', cloud: false, reason: '' }
let loading

/** Latest result of the optional host speech probe (never throws). */
export function speechBridgeState() {
  return { ...state }
}

/** Optional lookup: ctx.speechToText needs an inject declaration, ctx.reflect.get does not. */
export function hostSpeechService(ctx) {
  try {
    const service = ctx?.reflect?.get?.('speechToText') ?? ctx?.get?.('speechToText')
    return service ?? null
  } catch {
    return null
  }
}

function describe(error) {
  const raw = String(error?.message ?? error ?? '')
  const first = raw.split('\n').map(line => line.trim()).find(Boolean) ?? ''
  return first.replace(/\s+/g, ' ').slice(0, 180) || '未知错误'
}

async function active(fiber, timeout = 4000) {
  const until = Date.now() + timeout
  while (fiber?.state !== 2 && Date.now() < until && !fiber?._error) await new Promise(done => setTimeout(done, 50))
  return fiber?.state === 2
}

/**
 * Probe and mount the host speech service as child plugins of `ctx`.
 * Resolves to the final state; never rejects.
 */
export function mountSpeech(ctx, onState) {
  if (loading) return loading
  const report = next => {
    state = { ...state, ...next }
    try { onState?.(state) } catch {}
    return state
  }
  loading = (async () => {
    report({ phase: 'probing', cloud: false, reason: '' })
    if (String(process.env.SKYDIVE_SPEECH || '').toLowerCase() === 'off') {
      return report({ phase: 'degraded', cloud: false, reason: '已按 SKYDIVE_SPEECH=off 关闭宿主语音' })
    }
    let speechClass
    try {
      const mod = await loadBundled(SERVICE, '语音识别服务')
      speechClass = mod?.default
      if (typeof speechClass !== 'function') throw new Error('宿主语音服务模块没有实例类')
    } catch (error) {
      return report({ phase: 'degraded', cloud: false, reason: describe(error) })
    }
    try {
      const fiber = await ctx.plugin(speechClass, SERVICE_CONFIG)
      if (!(await active(fiber)) || !hostSpeechService(ctx)) {
        return report({ phase: 'degraded', cloud: false, reason: '宿主语音服务未激活' })
      }
    } catch (error) {
      return report({ phase: 'degraded', cloud: false, reason: describe(error) })
    }
    let provider
    try {
      const mod = await loadBundled(PROVIDER, 'DeepSeek 云端语音识别插件')
      provider = { name: mod?.name, inject: mod?.inject, Config: mod?.Config, apply: mod?.apply }
      if (typeof provider.apply !== 'function') throw new Error('宿主语音 provider 模块没有 apply')
    } catch (error) {
      return report({ phase: 'degraded', cloud: false, reason: describe(error) })
    }
    try {
      const fiber = await ctx.plugin(provider, {})
      // deepseekAuth 或服务依赖可能比本插件晚一步就绪，短暂等待；仍未激活就降级。
      if (!(await active(fiber))) {
        return report({ phase: 'degraded', cloud: false, reason: 'DeepSeek 云端语音 provider 未激活' })
      }
    } catch (error) {
      return report({ phase: 'degraded', cloud: false, reason: describe(error) })
    }
    return report({ phase: 'ready', cloud: true, reason: '' })
  })().catch(error => report({ phase: 'degraded', cloud: false, reason: describe(error) }))
  return loading
}

/** Test seam: forget the cached probe/mount promise. */
export function resetSpeechBridgeForTest() {
  loading = undefined
  state = { phase: 'idle', cloud: false, reason: '' }
}
