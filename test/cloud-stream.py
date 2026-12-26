"""Offline cloud IPC regression. No microphone or network required."""
import base64
import queue
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import asr

events = queue.Queue()
if '--model' in sys.argv:
    import wave
    import numpy as np
    with wave.open(sys.argv[-1], 'rb') as wav:
        data = np.frombuffer(wav.readframes(wav.getnframes()), dtype='<i2').astype('float32') / 32768
        if wav.getframerate() != asr.RATE:
            data = asr.resample_audio(data, wav.getframerate())
    asr.emit = lambda kind, **data: events.put((kind, data))
    relay = asr.CloudStream()
    relay.submit(data)
    kind, request = events.get(timeout=5)
    assert kind == 'audio' and base64.b64decode(request['wav'])[:4] == b'RIFF'
    relay.reply(request['key'], '')
    assert events.get(timeout=5)[0] == 'fallback'
    assert events.get(timeout=20)[1]['backend'] == 'sensevoice'
    result = events.get(timeout=8)[1]['text']
    assert '微信' in result, result
    print('Original PCM recovered by SenseVoice:', result)
    sys.exit(0)

asr.emit = lambda kind, **data: events.put((kind, data))
asr.wav_bytes = lambda audio: str(audio[0])


class Model:
    device = 'cpu'
    kind = 'stub'

    def decode(self, audio):
        return str(audio[0]), .92


asr.load_backend = lambda: (Model(), [])


def get(kind):
    name, data = events.get(timeout=2)
    assert name == kind, (kind, name)
    return data


r = asr.CloudStream(timeout=.3)
r.submit([1])
r.submit([2])
first = get('audio')['key']
r.reply('stale', 'bad')
r.reply(first, base64.b64encode('第一句'.encode()))
assert get('final')['text'] == '第一句'
second = get('audio')['key']
assert second != first
r.reset()
r.reply(second, 'YWJj')
r.submit([3])
r.submit([4])
third = get('audio')['key']
r.reply(third, '')
get('fallback')
get('ready')
assert [get('final')['text'] for i in range(2)] == ['3', '4']
r = asr.CloudStream(timeout=.12)
r.submit([5])
late = get('audio')['key']
for i in range(7):
    r.submit([i])
assert get('skipped')['reason'] == 'full'
get('fallback')
get('ready')
r.reply(late, 'YWJj')
assert [get('final')['text'] for i in range(7)] == list('5012345')
assert events.empty()
print('Cloud queue, flush, fallback, timeout, overflow and late reply OK')

r = asr.CloudStream(timeout=.8)
segment = asr.SpeechSegment()
segment.send('partial', text='打开')
p = get('partial')
r.submit([1],segment,('打开微信', .82))
local = get('local')
a = get('audio')
assert p['segment']==local['segment']==a['segment']
assert [p['revision'],local['revision'],a['revision']]==[1,2,3]
r.submit([2],asr.SpeechSegment(),('停',.6))
assert get('local')['text']=='停'
r.reset()
r.reply(a['key'],'YWJj')
r.submit([3],asr.SpeechSegment(),('打开设置',.82))
get('local')
req=get('audio')
r.reply(req['key'],base64.b64encode('打开浏览器'.encode()))
final=get('final')
assert final['text']=='打开浏览器' and final['revision']==3
r.submit([4],asr.SpeechSegment(),('接管',.82))
get('local')
r.reply(get('audio')['key'],'-')
assert get('final')['text']=='接管' and not r.local
r.submit([4],asr.SpeechSegment(),('打开微信',.82))
get('local')
r.reply(get('audio')['key'],'')
get('fallback')
assert get('final')['text']=='打开微信'
assert events.empty()
print('Dual preview, local stop ahead of cloud, revision, correction and cached fallback OK')
