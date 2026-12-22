// The `deepseek-asr` provider that plugs into the service above.
import { loadBundled } from './speech-bundled.mjs';

const mod = await loadBundled(['dsh-speech-to-text-deepseek', 'lib', 'index.js'], ' DeepSeek 云端语音识别插件');

export const Config = mod.Config;
export const apply = mod.apply;
export const inject = mod.inject;
export const name = mod.name;
