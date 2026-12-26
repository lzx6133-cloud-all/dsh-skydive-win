"""Run real preview, endpointing and relay on synthetic speech, without a mic or network."""
import base64
import os
import sys
import threading
import time
import wave
from pathlib import Path

import numpy as np
import sounddevice as sd

root = Path(__file__).resolve().parents[1]
sys.path.insert(0, os.environ.get('SKYDIVE_TEST_ROOT', str(root)))
import asr

samples = root / 'build' / 'acc' / 'samples'


def audio(name):
    with wave.open(str(samples / name), 'rb') as wav:
        assert wav.getnchannels() == 1 and wav.getsampwidth() == 2
        chunk = np.frombuffer(wav.readframes(wav.getnframes()), dtype='<i2') / 32768
        return asr.resample_audio(chunk, wav.getframerate())


class Replay:
    def __init__(self, **kwargs):
        self.pos = 0
        self.waveform = np.concatenate([np.zeros(4800), audio('wechat-clean.wav'),
                                        np.zeros(9600), audio('stop-clean.wav'), np.zeros(18000)]).astype('float32')

    def __enter__(self):
        return self

    def __exit__(self, *args):
        pass

    def read(self, n):
        time.sleep(n / asr.RATE)
        block = self.waveform[self.pos:self.pos+n]
        self.pos += n
        if len(block) < n:
            stop.set()
            block = np.zeros(n, 'float32')
        return block[:, None], False


stop = threading.Event()
events = []
model = asr.SenseBackend()
model.warm()
relay = asr.CloudStream()
sd.InputStream = Replay


def observe(kind, **payload):
    events.append((kind, payload))
    if kind == 'audio':
        assert base64.b64decode(payload['wav'])[:4] == b'RIFF'
        # Keep provider asynchronous, as it is in the installed panel.
        reply = base64.b64encode(next(v['text'] for k,v in events if k=='local' and v['segment']==payload['segment']).encode('utf8'))
        threading.Timer(.1, relay.reply, args=(payload['key'], reply)).start()


asr.emit = observe
asr.stream_mode(model, stop, threading.Event(), relay=relay)
results = [v for k,v in events if k == 'local']
print('local endpoint results', [v['text'] for v in results])
assert len(results)==2 and '微信' in results[0]['text'] and '停' in results[1]['text']
for item in results:
    messages=[(k,v['revision']) for k,v in events if v.get('segment')==item['segment']]
    kinds=[k for k,v in messages]
    print('segment', item['segment'], messages)
    assert [rev for k,rev in messages] == list(range(1,len(messages)+1))
    assert kinds[-3:]==['local','audio','final']
    if item==results[0]:
        assert 'partial' in kinds
assert all(v['source']=='cloud' for k,v in events if k=='final')
print('Dual replay with SenseVoice, VAD and simulated host transcript OK')
