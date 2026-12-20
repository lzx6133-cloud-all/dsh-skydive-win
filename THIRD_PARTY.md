# Third-party components

The plugin source is MIT licensed. Third-party models, Python and binary dependencies retain their own terms. The offline build includes the following components.

- [Whisper Small](https://huggingface.co/Systran/faster-whisper-small/tree/536b0662742c02347bc0e980a01041f333bce120), converted from OpenAI Whisper. The model card is in `voice/small/README.md` and the MIT notice is in `voice/licenses/Whisper.txt`.
- [CPython embedded distribution](https://www.python.org/downloads/windows/), including the PSF license in `voice/runtime/LICENSE.txt`.
- [faster-whisper](https://github.com/SYSTRAN/faster-whisper) and [CTranslate2](https://github.com/OpenNMT/CTranslate2) for inference. [Silero VAD](https://github.com/snakers4/silero-vad) for speech detection, [sounddevice](https://github.com/spatialaudio/python-sounddevice) and [PortAudio](https://github.com/PortAudio/portaudio) for capture.
- Python wheel versions are recorded in `voice/versions.txt`. Bundled notices are under `voice/runtime/packages` and `voice/licenses`. PyAV includes dynamically linked [FFmpeg](https://ffmpeg.org/) libraries. See [PyAV source and wheel build recipes](https://github.com/PyAV-Org/PyAV/tree/v19.0.2) and [FFmpeg source](https://ffmpeg.org/download.html).
- GPU acceleration can use separately installed NVIDIA drivers and cuBLAS. Neither is included. The CTranslate2 wheel includes its own native runtime components.
