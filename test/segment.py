"""Segmenter 回归：用假 VAD 驱动，不需要麦克风，也不需要真模型。"""
import sys, os, numpy as np
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import asr

SPEECH = {"on": False}
def fake_vad(audio, opts=None):
    # 只看峰值电平判断这一窗里有没有人在说话。
    return [{"start": 0, "end": len(audio)}] if SPEECH["on"] and float(np.abs(audio).max()) > 0.05 else []
asr.get_speech_timestamps = fake_vad

def block(loud, n=1600):
    rng = np.random.default_rng(7)
    a = rng.normal(0, 0.3 if loud else 0.001, n).astype("float32")
    return a

def test_sentence_split():
    seg = asr.Segmenter()
    SPEECH["on"] = False
    for _ in range(3): assert seg.feed(block(False)) == (None, False)
    SPEECH["on"] = True
    got = None
    for _ in range(6):
        audio, forced = seg.feed(block(True))
        assert not forced
        if audio is not None: got = audio
    assert got is None, "说话中不应该提前切句"
    SPEECH["on"] = False
    for i in range(6):
        audio, forced = seg.feed(block(False))
        if audio is not None: got = audio
    assert got is not None, "停顿 500ms 之后必须收句"
    assert got.size >= 1600 * 3, "整句被裁得太短"
    print("split ok", got.size)

def test_forced_cut():
    seg = asr.Segmenter()
    SPEECH["on"] = True
    forced_at = None
    for i in range(140):
        audio, forced = seg.feed(block(True))
        if forced:
            forced_at = i
            assert audio is not None and audio.size >= asr.MAX_UTTERANCE * 0.9
            break
    assert forced_at is not None, "13 秒上限没有触发"
    assert seg.size() == 0, "强制切分后缓冲必须清空"
    print("forced ok at", forced_at)

def test_reset_and_preroll():
    seg = asr.Segmenter()
    SPEECH["on"] = False
    for _ in range(4): seg.feed(block(False))
    assert len(seg.pre) == 4, "静音预滚没有缓存"
    seg.reset()
    assert not seg.pre and not seg.utt and not seg.speaking
    print("pre-roll ok")

test_sentence_split()
test_forced_cut()
test_reset_and_preroll()
print("segment 3 checks OK")