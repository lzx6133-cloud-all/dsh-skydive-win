// Default export: DSH's speech-to-text registry service (`ctx.speechToText`).
import { loadBundled } from './speech-bundled.mjs';

const mod = await loadBundled(['dsh-experimental-speech-to-text', 'lib', 'index.js'], '语音识别服务');

export default mod.default;
export const SpeechTranscriptionError = mod.SpeechTranscriptionError;
