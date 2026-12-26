# Third-party components

The plugin source is MIT licensed. Third-party models, Python and binary dependencies retain their own terms. The voice pack built for 2.4.0 includes the following components.

- [SenseVoice-Small](https://huggingface.co/FunAudioLLM/SenseVoiceSmall) by FunAudioLLM, converted to ONNX by the [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) project. The model card marks it `license: other` with the [FunASR MODEL_LICENSE](https://github.com/modelscope/FunASR/blob/main/MODEL_LICENSE), which is independent of this plugin's MIT license — check that it fits your use before redistributing or shipping the pack commercially. Files: `voice/sensevoice/model.int8.onnx`, `voice/sensevoice/tokens.txt`.
- [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) 1.12.27 (Apache-2.0) for inference, with its bundled `onnxruntime.dll`.
- [Silero VAD](https://github.com/snakers4/silero-vad) (MIT) for speech detection, plus [sounddevice](https://github.com/spatialaudio/python-sounddevice) (BSD) and [PortAudio](https://github.com/PortAudio/portaudio) (MIT) for capture.
- [CPython embedded distribution](https://www.python.org/downloads/windows/) 3.13, PSF license in `voice/runtime/LICENSE.txt`.
- [NumPy](https://numpy.org/) (BSD-3-Clause) for audio buffering.

Whisper is no longer bundled. Older installs that still have `voice/small` keep working through the `faster-whisper` fallback path, which then relies on [CTranslate2](https://github.com/OpenNMT/CTranslate2) and [PyAV](https://github.com/PyAV-Org/PyAV) as installed there. Wheel versions of the current pack are recorded in `voice/versions.txt`; bundled notices are under `voice/runtime/packages` and `voice/licenses`.
## Bundled in the plugin package (since 3.1.2)

- [js-levenshtein](https://github.com/gustf/js-levenshtein) 1.1.6 by Gustaf Andersson, MIT. Bundled since 3.5.5 as `vendor/js-levenshtein.cjs` from upstream `index.js` (Git blob `e3ae013c88c12518ff4c60a59a3395466968064f`, only filename and trailing whitespace changed). License in `vendor/LICENSE-js-levenshtein.txt`.

- [agent-desktop](https://github.com/vercel-labs/agent-desktop) 1.4.1 by Vercel Labs, Apache-2.0. One platform binary is shipped inside this plugin: `vendor/agent-desktop-win32-x64.exe` (win32-x64, 4.28 MB, SHA-256 `48a53a92809ea506985ae67d3961327474670964899307e0657ca65ae811192c`, copied unmodified from the npm package `agent-desktop@1.4.1` -> `bin/agent-desktop-win32-x64.exe`). License text: `vendor/LICENSE-Apache-2.0.txt`. Upstream source: https://github.com/vercel-labs/agent-desktop
