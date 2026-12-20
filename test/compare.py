import json,sys,tempfile,threading,time
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
import asr
import numpy as np
import soundfile as sf
from scipy.signal import resample_poly

class Playback:
    def __init__(self, audio):
        self.audio=np.pad(audio,(4800,480000))
        self.offset=0
    def read(self,n):
        self.offset+=n
        return self.audio[self.offset-n:self.offset,None],False

samples=json.loads((Path(tempfile.gettempdir())/'skydive-asr-compare'/'samples.json').read_text('utf-8-sig'))
model=asr.load()
ok=0
print("Silence test")
assert asr.capture(Playback(np.zeros(16000,dtype=np.float32)),False,threading.Event())[0] is None
for s in samples:
    a,rate=sf.read(s['path'],dtype='float32')
    a=resample_poly(a,16000,rate)
    data,limit=asr.capture(Playback(a),True,threading.Event())
    assert data is not None and not limit, s['expected']
    start=time.monotonic()
    result,score=asr.recognize(model,data)
    print(s['expected'],result,round(score,3),round(time.monotonic()-start,2),flush=True)
    ok+=result==s['expected']
print('Windows',sum(s['windows']==s['expected'] for s in samples),'Whisper',ok,'total',len(samples))
assert ok>=len(samples)*0.75
