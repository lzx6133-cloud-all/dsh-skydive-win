"""Voice worker for the WPF panel. No recordings are saved.

Backends, in order of preference:
  sensevoice  sherpa-onnx + SenseVoice int8 (accurate, non-autoregressive, ~0.3 s/utterance)
  whisper     faster-whisper (fallback for old installs)

VAD, in order of preference:
  silero_vad.onnx via sherpa-onnx (robust endpointing)
  energy gate on 20 ms frames (no extra dependency)

Protocol to the panel is unchanged: ready / listening / state / partial /
decoding / result / final / empty / error, one JSON object per line.
"""
import ctypes
from contextlib import contextmanager
import json
from itertools import count
import os
import re
import sys
import threading
from pathlib import Path
from queue import Queue, Empty

os.environ['HF_HUB_OFFLINE'] = '1'
os.environ.pop('SD_ENABLE_ASIO', None)

bundle = Path(os.environ.get('SKYDIVE_VOICE') or (Path(__file__).resolve().parent / 'voice')).absolute()
# A model override says nothing about the running interpreter. Only the
# legacy standalone CPython 3.12 installation uses the old binary wheels.
legacy = Path.home() / '.dsh' / 'skydive-private' / 'asr-deps'
runtime = Path(sys.executable).parent
if (sys.implementation.name == 'cpython' and sys.version_info[:2] == (3, 12)
        and not (runtime / 'python312._pth').exists()
        and not (runtime / 'packages').is_dir() and legacy.is_dir()):
    sys.path.append(str(legacy))


_model_lock = threading.RLock()


@contextmanager
def model_root():
    # Windows Python changes directory using wide characters. Give sherpa's
    # native loaders only ASCII paths while constructing a model synchronously.
    if os.name != 'nt' or str(bundle).isascii():
        yield bundle
        return
    with _model_lock:
        previous = os.getcwd()
        os.chdir(bundle)
        try:
            yield Path('.')
        finally:
            os.chdir(previous)

RATE = 16000
MAX_UTTERANCE = RATE * 13
SILENCE_MS = 520
PARTIAL_MS = 150
# 0.42 s：实测 0 split / 0 missed（0.35 会切段，0.5 白等 80 ms）。
VAD_MIN_SILENCE = float(os.environ.get('SKYDIVE_VAD_MIN_SILENCE', '0.42'))
VAD_MAX_SPEECH = float(os.environ.get('SKYDIVE_VAD_MAX_SPEECH', '9.0'))
VAD_MIN_SPEECH = float(os.environ.get('SKYDIVE_VAD_MIN_SPEECH', '0.06'))

# Terms the local models get wrong most often. voice-hotwords.txt adds more.
BUILTIN_HOTWORDS = [
    '剪贴板', '收藏夹', '记事本', '浏览器', '文件夹', '回收站', '任务管理器', '控制面板',
    '微信', '钉钉', '飞书', '浏览器开发者工具', '终端', '命令行', '资源管理器',
    '深度求索', '小红书', '知乎', '哔哩哔哩', '淘宝', '支付宝',
    'DeepSeek', 'Codex', 'Claude', 'Cursor', 'GitHub', 'npm', 'Python', 'PowerShell',
    'Excel', 'Word', 'Chrome', 'Edge', 'VS Code', 'Obsidian', 'Figma', 'Notion',
    'Skydive', 'DSH', 'MCP',
]


def tag_clean(text):
    """Drop SenseVoice's <|zh|><|NEUTRAL|><|Speech|> markers."""
    return re.sub(r'<\|[^|]*\|>', '', text or '')


def simplified(text):
    if not text:
        return ''
    buf = ctypes.create_unicode_buffer(2 * len(text) + 2)
    ok = ctypes.windll.kernel32.LCMapStringW(0x804, 0x02000000, text, -1, buf, len(buf))
    return buf.value if ok else text


def load_hotwords():
    words = list(BUILTIN_HOTWORDS)
    for name in ('voice-hotwords.txt',):
        for folder in (Path(__file__).resolve().parent, Path.home() / '.dsh' / 'skydive-private'):
            path = folder / name
            try:
                for line in path.read_text(encoding='utf-8').splitlines():
                    line = line.strip()
                    if line and not line.startswith('#') and line not in words:
                        words.append(line)
            except OSError:
                pass
    return words


HOTWORDS = load_hotwords()
ASCII_WORD = re.compile(r'[A-Za-z][A-Za-z0-9 .+#-]{0,24}')


def nearby(a, b):
    """Cheap similarity for same-length-ish CJK/ASCII tokens (no pinyin deps)."""
    if not a or not b or abs(len(a) - len(b)) > 1:
        return 0.0
    same = sum(1 for x, y in zip(a, b) if x == y)
    return same / max(len(a), len(b))


def fix_hotwords(text):
    """Snap near-miss tokens onto the vocabulary: jian tie ban -> jian qie ban."""
    if not text or not HOTWORDS:
        return text
    # ASCII terms first: models like to lower-case or split them.
    def ascii_fix(match):
        word = match.group(0)
        low = word.lower().strip()
        for term in HOTWORDS:
            if not term.isascii():
                continue
            if low == term.lower() or nearby(low, term.lower()) >= 0.85:
                return term
        return word
    text = ASCII_WORD.sub(ascii_fix, text)
    # CJK: compare each 2..4 char window against terms of the same length.
    terms = [t for t in HOTWORDS if not t.isascii() and 2 <= len(t) <= 5]
    for term in terms:
        n = len(term)
        for i in range(0, max(0, len(text) - n + 1)):
            window = text[i:i + n]
            if window != term and window.isascii() is False and nearby(window, term) >= 0.75:
                text = text[:i] + term + text[i + n:]
                break
    text = text.replace('简贴板', '剪贴板').replace('剪切版', '剪贴板')
    return text


FILLER_HEAD = re.compile(
    r'^(?:(?:嗯|呃|啊|哦|唉|哎|闻(?=那个|嗯|呃|啊|哦|唉|哎|，|,)|那个|然后|就是|这个)[，,。！？!?、：:\s]*)+')
FILLER_MID = re.compile(r'(?<=[，,。！？!?、：:\s])(?:嗯|呃|啊|哦|唉|哎)[，,。！？!?、：:\s]*')

# Only applied to utterance-initial command text; see fix_apps().
APP_FIXES = [
    ('卫信', '微信'), ('威信', '微信'), ('徽信', '微信'), ('维信', '微信'),
    ('记事薄', '记事本'), ('记事簿', '记事本'), ('记市本', '记事本'),
    ('记是本', '记事本'), ('记时本', '记事本'),
    ('计惯信', '计算器'), ('计换器', '计算器'), ('计算起', '计算器'),
    ('记算器', '计算器'), ('计算q', '计算器'),
    ('游览器', '浏览器'), ('流览器', '浏览器'), ('浏览起', '浏览器'),
    ('大肥蚁', '大肥鱼'), ('大飞鱼', '大肥鱼'), ('大肥渔', '大肥鱼'),
    ('大肥于', '大肥鱼'), ('大肥余', '大肥鱼'), ('大肥雨', '大肥鱼'),
    ('排对', '排队'),
]
COMMAND_HEAD = re.compile(
    r'^(?:请|帮我|麻烦|打开|启动|关闭|切换|回到|返回|显示|隐藏|退出|截|继续|取消|停|最大化|最小化|大肥鱼)')


def strip_fillers(text):
    """Drop hesitation at the start and standalone 嗯/呃 after punctuation."""
    previous = None
    while previous != text:
        previous = text
        text = FILLER_HEAD.sub('', text)
        text = FILLER_MID.sub('', text)
    return text.strip()


def fix_apps(text):
    """Normalize common app-name misrecognitions, but only in command context."""
    if text in ('结合', '结屏', '截兔', '切图'):
        return '截图'
    if not COMMAND_HEAD.match(text):
        return text
    for wrong, right in APP_FIXES:
        if wrong in text:
            text = text.replace(wrong, right)
    return text


def tidy(text):
    text = simplified(tag_clean(text)).strip().strip('，。！？、')
    text = strip_fillers(text)
    text = re.sub(r'(?<=[一-鿿]) +(?=[一-鿿])', '', text)
    return fix_apps(fix_hotwords(text))


class EnergyVad:
    """Fallback endpointing when sherpa-onnx is unavailable."""

    def __init__(self, frame_ms=20, silence_ms=SILENCE_MS, pad_ms=200):
        self.frame = RATE * frame_ms // 1000
        self.silence = silence_ms
        self.pad = RATE * pad_ms // 1000
        self.noise = 0.004
        self.buf = []
        self.speaking = False
        self.quiet = 0

    def reset(self):
        self.buf = []
        self.speaking = False
        self.quiet = 0

    def feed(self, block):
        """Return finished utterance (float32) or None."""
        for start in range(0, len(block) - self.frame + 1, self.frame):
            frame = block[start:start + self.frame]
            rms = float((frame * frame).mean()) ** 0.5
            voice = rms > max(self.noise * 3.2, 0.006)
            if not voice:
                self.noise = 0.98 * self.noise + 0.02 * rms
            if voice:
                if not self.speaking:
                    self.buf = [frame]
                    self.speaking = True
                else:
                    self.buf.append(frame)
                self.quiet = 0
            elif self.speaking:
                self.buf.append(frame)
                self.quiet += self.frame * 1000 // RATE
                if self.quiet >= self.silence:
                    out = gather(self.buf)
                    self.reset()
                    return out
        if self.speaking and sum(len(x) for x in self.buf) >= MAX_UTTERANCE:
            out = gather(self.buf)
            self.reset()
            return out
        return None

    def progress(self):
        return gather(self.buf) if self.speaking and self.buf else None


def gather(chunks):
    import numpy as np
    if not chunks:
        return np.zeros(0, dtype='float32')
    return np.concatenate(chunks).astype('float32')


def silero_vad_available():
    return (bundle / 'silero_vad.onnx').is_file()


class SileroVad:
    """sherpa-onnx VoiceActivityDetector wrapper; 512-sample windows at 16 kHz."""

    def __init__(self):
        import sherpa_onnx
        cfg = sherpa_onnx.VadModelConfig()
        # 0.35：实测把「停」「打开它」这类轻声短句收回来，同时不引回声误判。
        cfg.silero_vad.threshold = float(os.environ.get('SKYDIVE_VAD_THRESHOLD', '0.35'))
        cfg.silero_vad.min_silence_duration = VAD_MIN_SILENCE
        cfg.silero_vad.max_speech_duration = VAD_MAX_SPEECH
        cfg.silero_vad.min_speech_duration = VAD_MIN_SPEECH
        cfg.sample_rate = RATE
        with model_root() as root:
            cfg.silero_vad.model = str(root / 'silero_vad.onnx')
            self.vad = sherpa_onnx.VoiceActivityDetector(cfg, buffer_size_in_seconds=30)
        from collections import deque
        self.history = deque(maxlen=1024)
        self.offset = self.previous_end = 0
        self.pending = []
        self.carry = None

    def reset(self):
        self.vad.reset()
        self.history.clear()
        self.offset = self.previous_end = 0
        self.carry = None
        self.pending = []

    def feed(self, block):
        import numpy as np
        data = block if self.carry is None else np.concatenate([self.carry, block])
        done = None
        offset = 0
        while offset + 512 <= len(data):
            window = data[offset:offset + 512]
            self.history.append((self.offset, window.copy()))
            self.offset += len(window)
            self.vad.accept_waveform(window)
            offset += 512
            if self.vad.is_speech_detected():
                if not self.pending:
                    begin = max(self.previous_end, self.offset - RATE // 2)
                    self.pending.extend(buf for pos, buf in self.history if begin <= pos < self.offset - len(window))
                self.pending.append(window)
            while not self.vad.empty():
                # sherpa-onnx pop() discards the segment and returns None.
                segment = self.vad.front
                samples = np.array(segment.samples, dtype='float32')
                # Recover quiet leading syllables clipped by Silero on subsequent commands.
                start = int(segment.start)
                begin = max(self.previous_end, start - RATE // 4)
                prefix = [buf[max(0, begin-pos):start-pos] for pos, buf in self.history
                          if pos < start and pos + len(buf) > begin]
                self.previous_end = start + samples.size
                self.vad.pop()
                if samples.size >= RATE // 5:
                    done = np.concatenate(prefix + [samples]) if prefix else samples
                self.pending = []
        self.carry = data[offset:].copy() if offset < len(data) else None
        return done

    def progress(self):
        return gather(self.pending) if self.pending else None


def rms_vad(audio, frame_ms=20, min_speech_ms=200, max_gap_ms=300):
    """Return [(start,end)] in samples for a buffer that already contains speech."""
    import numpy as np
    frame = RATE * frame_ms // 1000
    if audio.size < frame:
        return []
    frames = audio[:len(audio) // frame * frame].reshape(-1, frame)
    energy = (frames * frames).mean(axis=1) ** 0.5
    floor = float(np.percentile(energy, 20))
    voiced = energy > max(floor * 3.0, 0.006)
    spans = []
    start = None
    for i, flag in enumerate(voiced):
        if flag and start is None:
            start = i
        elif not flag and start is not None:
            if (i - start) * frame_ms >= min_speech_ms:
                spans.append((start * frame, i * frame))
            start = None
    if start is not None:
        spans.append((start * frame, len(voiced) * frame))
    if not spans:
        return []
    merged = [list(spans[0])]
    for begin, end in spans[1:]:
        if begin - merged[-1][1] <= RATE * max_gap_ms // 1000:
            merged[-1][1] = end
        else:
            merged.append([begin, end])
    return [(a, b) for a, b in merged]


def resample_audio(data, rate):
    """Resample to RATE, low-passing before decimation to avoid aliasing."""
    import numpy as np
    data = np.asarray(data, dtype='float32')
    if rate == RATE or data.size == 0:
        return data

    def lowpass(samples, cutoff):
        taps = 127
        n = np.arange(taps) - (taps - 1) / 2
        kernel = np.sinc(2 * cutoff * n) * np.hamming(taps)
        kernel /= kernel.sum()
        pad = taps // 2
        if len(samples) <= pad:
            padded = np.pad(samples, (pad, pad), mode='edge')
        else:
            padded = np.pad(samples, (pad, pad), mode='reflect')
        return np.convolve(padded, kernel, mode='valid').astype('float32')

    if rate > RATE:
        data = lowpass(data, 0.45 * RATE / rate)
        idx = np.linspace(0, len(data) - 1, int(len(data) * RATE / rate))
        return np.interp(idx, np.arange(len(data)), data).astype('float32')
    idx = np.linspace(0, len(data) - 1, int(len(data) * RATE / rate))
    out = np.interp(idx, np.arange(len(data)), data).astype('float32')
    return lowpass(out, 0.45 * rate / RATE)


class SpeechSegment:
    """One recording, one identity across partial/local/cloud results."""
    ids = count(1)

    def __init__(self):
        self.id = next(self.ids)
        self.version = 0

    def send(self, kind, **fields):
        # Preview is joined before endpointing, then ownership moves to the relay.
        self.version += 1
        emit(kind, segment=self.id, revision=self.version, **fields)


class Preview:
    """Keep one preview in flight and coalesce input on slow machines."""

    def __init__(self, decode):
        from concurrent.futures import ThreadPoolExecutor
        self.decode = decode
        self.segment = SpeechSegment()
        self.pool = ThreadPoolExecutor(max_workers=1)
        self.future = None
        self.shown = ''
        self.closed = False

    def update(self, audio):
        if audio is None or audio.size < RATE // 2 or self.closed:
            return
        if self.future and not self.future.done():
            return
        self.future = self.pool.submit(self.run, audio.copy())

    def run(self, audio):
        try:
            text, score = self.decode(audio, True)
        except Exception:
            return
        text = text or ''
        if self.closed or not text:
            return
        # Rewrites (including shorter ones) must invalidate a tentative step.
        stable = text == self.shown
        self.shown = text
        self.segment.send('partial', text=text, stable=stable, score=score)

    def close(self):
        self.closed = True
        self.pool.shutdown(wait=True, cancel_futures=True)


class SenseBackend:
    kind = 'sensevoice'
    device = 'cpu'

    def __init__(self):
        import sherpa_onnx
        folder = bundle / 'sensevoice'
        model = folder / 'model.int8.onnx'
        tokens = folder / 'tokens.txt'
        if not model.is_file() or not tokens.is_file():
            raise RuntimeError('sensevoice model missing')
        threads = max(2, min(6, os.cpu_count() or 4))
        with model_root() as root:
            self.rec = sherpa_onnx.OfflineRecognizer.from_sense_voice(
                model=str(root / 'sensevoice' / model.name),
                tokens=str(root / 'sensevoice' / tokens.name), num_threads=threads,
                use_itn=True, debug=False, language='zh')

    def score(self, text):
        """Heuristic confidence: SenseVoice exposes no per-token probability."""
        if not text:
            return 0.0
        value = 0.82
        if len(text) <= 3 and text not in ('回桌面', '截图', '截屏', '下一步', '关闭', '继续', '复制', '粘贴', '放大', '缩小'):
            value -= 0.12
        if re.search(r'(.)\1{3,}', text):
            value -= 0.25
        if len(set(text)) <= max(1, len(text) // 3):
            value -= 0.1
        return max(0.3, min(0.95, value))

    def decode(self, audio, preview=False):
        import numpy as np
        if audio is None or audio.size == 0:
            return '', 0.0
        stream = self.rec.create_stream()
        stream.accept_waveform(RATE, np.asarray(audio, dtype='float32'))
        self.rec.decode_stream(stream)
        text = tidy(getattr(stream.result, 'text', ''))
        return text, self.score(text)

    def warm(self):
        import numpy as np
        self.decode(np.zeros(RATE, dtype='float32'))


class WhisperBackend:
    kind = 'whisper'
    device = 'cpu'

    def __init__(self):
        import ctranslate2
        from faster_whisper import WhisperModel
        self.model = None
        path = str(bundle / 'small') if (bundle / 'small').exists() else 'small'
        if self.cuda():
            try:
                if ctranslate2.get_cuda_device_count():
                    model = WhisperModel(path, device='cuda', compute_type='float16', local_files_only=True)
                    self.model = model
                    self.device = 'cuda'
                    return
            except (RuntimeError, ValueError, OSError):
                self.model = None
        self.model = WhisperModel(path, device='cpu', compute_type='int8', cpu_threads=6, local_files_only=True)

    @staticmethod
    def cuda():
        if os.environ.get('SKYDIVE_ASR_DEVICE') == 'cpu':
            return False
        for name, value in list(os.environ.items()):
            if name.startswith('CUDA_PATH') and value:
                folder = Path(value) / 'bin'
                if all((folder / dll).is_file() for dll in ('cublas64_12.dll', 'cublasLt64_12.dll')):
                    os.environ['PATH'] = str(folder) + os.pathsep + os.environ.get('PATH', '')
                    return True
        return False

    def decode(self, audio, preview=False):
        prompt = '以下是普通话电脑操作指令，使用简体中文。' + '，'.join(HOTWORDS[:24]) + '。'
        options = dict(language='zh', beam_size=1 if preview else 5,
                       without_timestamps=preview, temperature=0.0,
                       condition_on_previous_text=False,
                       word_timestamps=not preview, initial_prompt=prompt)
        try:
            segments, _ = self.model.transcribe(audio, hotwords=HOTWORDS[:200], **options)
        except TypeError:  # older faster-whisper without hotwords
            segments, _ = self.model.transcribe(audio, **options)
        text, probs = [], []
        for seg in segments:
            if seg.no_speech_prob > 0.65 or seg.avg_logprob < -1.1:
                continue
            text.append(seg.text)
            probs.extend(w.probability for w in seg.words or [] if w.word.strip())
        phrase = tidy(''.join(text))
        score = float(sum(probs) / len(probs)) if probs and min(probs) >= 0.25 else 0.0
        return phrase, score


def load_backend():
    notes = []
    if (bundle / 'sensevoice' / 'model.int8.onnx').is_file():
        try:
            backend = SenseBackend()
            backend.warm()
            return backend, notes
        except Exception as error:  # sherpa missing, model corrupt, ...
            notes.append('sensevoice: ' + str(error)[:120])
    try:
        return WhisperBackend(), notes
    except Exception as error:
        notes.append('whisper: ' + str(error)[:120])
        raise RuntimeError('; '.join(notes))


_output = threading.Lock()


def emit(kind, **values):
    with _output:
        print(json.dumps(dict(kind=kind, **values), ensure_ascii=True), flush=True)


CLOUD_ASR = '--emit-audio' in sys.argv


class NullBackend:
    """Cloud-only capture when a local model cannot be loaded."""

    kind = 'cloud'
    device = 'cloud'

    def decode(self, audio, preview=False):
        return '', 0.0


class CloudStream:
    """Keep capture independent of slow providers. Only one outstanding request.
    A flush retires the current generation before acknowledging the boundary."""
    def __init__(self, timeout=8):
        self.timeout = timeout
        self.pending = Queue(maxsize=6)
        self.lock = threading.Lock()
        self.generation = 0
        self.ticket = None
        self.answer = threading.Event()
        self.local = False
        self.model = None
        threading.Thread(target=self.run, daemon=True).start()

    def submit(self, audio, segment=None, local_result=None):
        import time
        segment = segment or SpeechSegment()
        if local_result and local_result[0]:
            # Interrupts and previews must bypass a previous slow network request.
            segment.send('local', text=local_result[0], score=local_result[1])
        with self.lock:
            if self.pending.full():
                segment.send('skipped', reason='full')
                return
            self.pending.put_nowait((self.generation, time.monotonic(), audio.copy(), segment, local_result))

    def reset(self):
        with self.lock:
            self.generation += 1
            self.ticket = None
            self.answer.set()
            while True:
                try:
                    self.pending.get_nowait()
                except Empty:
                    break

    def reply(self, key, encoded):
        import base64
        with self.lock:
            if key != self.ticket or self.answer.is_set():
                return
            self.private_only = encoded == '-'
            try:
                self.text = base64.b64decode(encoded, validate=True).decode('utf8').strip()
            except ValueError:
                self.text = ''
            self.answer.set()

    def run(self):
        import time
        import uuid
        while True:
            audio = cached = None  # release the last segment while the queue is idle
            generation, at, audio, segment, cached = self.pending.get()
            with self.lock:
                if generation != self.generation:
                    continue
                if time.monotonic() - at > 15:
                    segment.send('skipped', reason='expired')
                    continue
                if not self.local:
                    self.text = ''
                    self.private_only = False
                    self.ticket = uuid.uuid4().hex
                    self.answer.clear()
                    segment.send('audio', key=self.ticket, wav=wav_bytes(audio))
            if not self.local:
                self.answer.wait(min(2.5, self.timeout) if cached and cached[0] else self.timeout)
                with self.lock:
                    if generation != self.generation:
                        continue
                    self.ticket = None
                    if self.text:
                        segment.send('final', text=self.text, score=1.0, source='cloud')
                        continue
                    if not self.private_only:
                        self.local = True
                        emit('fallback')
            try:
                if cached is not None:
                    text, score = cached
                else:
                    if self.model is None:
                        self.model, _ = load_backend()
                        emit('ready', device=self.model.device, backend=self.model.kind)
                    text, score = self.model.decode(audio)
                with self.lock:
                    if generation != self.generation:
                        continue
                    if time.monotonic() - at > 20:
                        segment.send('skipped', reason='expired')
                    elif text:
                        segment.send('final', text=text, score=score, source='local')
                    else:
                        segment.send('empty_segment')
            except Exception:
                with self.lock:
                    if generation == self.generation:
                        segment.send('local_failed')
            finally:
                del audio


def wav_bytes(audio):
    """16 kHz 单声道 PCM16 WAV，base64 交给面板转发。"""
    import base64
    import io
    import wave
    import numpy as np
    data = (np.clip(audio, -1.0, 1.0) * 32767.0).astype('<i2').tobytes()
    buffer = io.BytesIO()
    with wave.open(buffer, 'wb') as handle:
        handle.setnchannels(1)
        handle.setsampwidth(2)
        handle.setframerate(RATE)
        handle.writeframes(data)
    return base64.b64encode(buffer.getvalue()).decode('ascii')


def make_vad(backend):
    if silero_vad_available():
        try:
            return SileroVad(), 'silero'
        except Exception:
            pass
    return EnergyVad(), 'energy'


class Reader:
    """Dedicated capture thread: decoding never starves the microphone."""

    def __init__(self, stream, stop):
        self.stream = stream
        self.stop = stop
        self.queue = Queue(maxsize=48)
        self.overflow = False
        self.thread = threading.Thread(target=self.run, daemon=True)
        self.thread.start()

    def run(self):
        while not self.stop.is_set():
            try:
                block, overflow = self.stream.read(480)
            except Exception:
                return
            if overflow:
                self.overflow = True
            try:
                self.queue.put_nowait(block[:, 0])
            except Exception:
                self.overflow = True

    def next(self):
        try:
            return self.queue.get(timeout=.2)
        except Empty:
            if not self.thread.is_alive() and not self.stop.is_set():
                raise RuntimeError('audio reader stopped')
            return None


def stream_mode(backend, stop, flush, tickets=None, relay=None):
    import sounddevice as sd
    vad, kind = make_vad(backend)
    part = Preview(backend.decode)
    with sd.InputStream(channels=1, samplerate=RATE, dtype='float32', latency='high') as stream:
        reader = Reader(stream, stop)
        emit('state', listening=True, vad=kind, backend=backend.kind)
        last = 0.0
        clock = 0.0
        heartbeat = 2000.0
        while not stop.is_set():
            if reader.overflow:
                reader.overflow = False
                flush.set()
                if relay is not None:
                    relay.reset()
                emit('gap')
            if flush.is_set():
                flush.clear()
                ticket = None
                if tickets is not None:
                    while True:
                        try:
                            ticket = tickets.get_nowait()
                        except Empty:
                            break
                if relay is not None:
                    relay.reset()
                vad.reset()
                part.close()
                while True:
                    try:
                        reader.queue.get_nowait()
                    except Empty:
                        break
                if ticket:
                    emit('flushed', ticket=ticket)
                part = Preview(backend.decode)
                continue
            block = reader.next()
            if block is None:
                continue
            clock += len(block) * 1000 / RATE
            if clock >= heartbeat:
                emit('alive')
                heartbeat = clock + 2000
            audio = vad.feed(block)
            if audio is None:
                if clock - last < PARTIAL_MS:
                    continue
                current = vad.progress()
                if current is not None:
                    last = clock
                    part.update(current)
                continue
            last = clock
            part.close()
            segment = part.segment
            part = Preview(backend.decode)
            if audio.size < RATE // 5:
                segment.send('empty_segment')
                continue
            if relay is not None:
                cached = None
                if backend.kind != 'cloud':
                    try:
                        cached = backend.decode(audio)
                    except Exception:
                        pass  # A failed local model must not take down cloud recognition.
                if not cached or not cached[0]:
                    segment.send('pending')
                relay.submit(audio, segment, cached)
                continue
            text, score = backend.decode(audio)
            if not text:
                segment.send('empty_segment')
                continue
            segment.send('final', text=text, score=score, source='local', ms=int(audio.size / 16))
    emit('state', listening=False)


def capture(stream, auto, stop):
    """Manual/auto one-shot capture: keep leading consonants, trim only silence."""
    import numpy as np
    data = np.zeros(RATE * 30, dtype='float32')
    pos = 0
    emit('listening')
    vad = EnergyVad(silence_ms=450)
    while pos < len(data) and not stop.is_set():
        block, overflow = stream.read(1600)
        if overflow:
            raise RuntimeError('overflow')
        data[pos:pos + 1600] = block[:, 0]
        pos += 1600
        if auto and vad.feed(block[:, 0]) is not None:
            break
    if not pos:
        return None, False
    spans = rms_vad(data[:pos].copy())
    if not spans:
        return None, False
    start = max(0, spans[0][0] - 6400)
    return data[start:pos].copy(), pos == len(data)


def worker():
    # Load native numeric libraries before PortAudio and blocking stdin on Windows.
    import numpy
    import sounddevice as sd
    commands = Queue()
    stop = threading.Event()
    flush = threading.Event()
    tickets = Queue()
    relay = CloudStream() if CLOUD_ASR else None

    def reader():
        for line in sys.stdin:
            line = line.strip().lstrip('\ufeff')
            if relay and line.startswith('reply:') and line.count(':') == 2:
                relay.reply(*line.split(':', 2)[1:])
            elif line == 'finish':
                stop.set()
            elif line == 'flush' or line.startswith('flush:'):
                if ':' in line:
                    tickets.put(line.split(':', 1)[1])
                flush.set()
            elif line in ('manual', 'auto', 'stream'):
                commands.put(line)
        os._exit(0)

    if CLOUD_ASR:
        backend, notes = NullBackend(), []
        if (bundle / 'sensevoice' / 'model.int8.onnx').is_file():
            try:
                candidate = SenseBackend()
                candidate.warm()
                backend = candidate
            except Exception:
                notes.append('local preview unavailable')
    else:
        backend, notes = load_backend()
    threading.Thread(target=reader, daemon=True).start()
    emit('ready', device=backend.device, backend=backend.kind,
         dual=CLOUD_ASR and backend.kind != 'cloud', notes=' | '.join(notes))
    while True:
        mode = commands.get()
        try:
            if mode == 'stream':
                stream_mode(backend, stop, flush, tickets, relay)
            else:
                with sd.InputStream(channels=1, samplerate=RATE, dtype='float32', latency='high') as stream:
                    audio, limit = capture(stream, mode == 'auto', stop)
                if audio is None:
                    emit('empty')
                else:
                    emit('decoding')
                    text, score = backend.decode(audio)
                    del audio
                    emit('result', text=text, score=0 if limit else score)
        except Exception:
            emit('error')
        finally:
            if relay:
                relay.reset()
            stop.clear()
            flush.clear()


def transcribe_file(path, backend=None, notes=None):
    import numpy as np, wave
    with wave.open(path, 'rb') as handle:
        frames = handle.readframes(handle.getnframes())
        rate = handle.getframerate()
        channels = handle.getnchannels()
    data = np.frombuffer(frames, dtype='<i2').astype('float32') / 32768.0
    if channels > 1:
        data = data.reshape(-1, channels).mean(axis=1)
    if rate != RATE:
        data = resample_audio(data, rate)
    if backend is None:
        backend, notes = load_backend()
    text, score = backend.decode(data)
    return dict(kind='file', backend=backend.kind, text=text, score=score, notes=notes or [])


def transcribe_files(paths):
    """Decode several files with one model load; one JSON object per line."""
    backend = None
    notes = []
    for path in paths:
        if backend is None:
            backend, notes = load_backend()
        result = transcribe_file(path, backend, notes)
        result['path'] = path
        print(json.dumps(result, ensure_ascii=True), flush=True)


if __name__ == '__main__':
    if len(sys.argv) > 1 and sys.argv[1] == '--file':
        transcribe_files(sys.argv[2:])
    else:
        worker()
