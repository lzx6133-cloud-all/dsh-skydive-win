"""Use 16 kHz synthetic samples with no live microphone or local Python dependencies."""
import json, os, sys, time, statistics
from pathlib import Path
root=Path(sys.argv[1]).resolve()
sys.path.insert(0,str(root))
import asr
import sounddevice
import numpy as np
assert Path(np.__file__).is_relative_to(root/'voice')
assert Path(sounddevice.__file__).is_relative_to(root/'voice')
assert asr.bundle==root/'voice'
samples=Path(sys.argv[2])
start=time.perf_counter()
model=asr.load()
print(model.model.device,'cold seconds',round(time.perf_counter()-start,2))
if len(sys.argv)>3:assert model.model.device==sys.argv[3]
class Feed:
    def __init__(self,audio,live):
        self.data=np.pad(audio,(2400,480000))
        self.live=live
        self.offset=0
    def read(self,n):
        if self.live: time.sleep(n/16000)
        self.offset+=n
        return self.data[self.offset-n:self.offset,None],False

cases=json.loads((samples/'input.json').read_text('utf8'))
timings=[]
hits=0
for i,expected in enumerate(cases):
    audio=np.load(samples/(str(i)+'.npy'))
    live=i==2
    preview=asr.Preview(model) if live else None
    seen=[]
    start=time.perf_counter()
    def show(kind,**kw):
        if kind=='partial':
            seen.append(kw['text'])
            print('partial',round(time.perf_counter()-start,2),kw['text'])
    asr.emit=show
    frames,limit=asr.capture(Feed(audio,live),True,asr.threading.Event(),preview)
    if preview:
        preview.close()
        assert seen,'No live hypothesis'
    assert not limit and frames is not None
    t=time.perf_counter()
    text,score=asr.recognize(model,frames)
    timings.append(time.perf_counter()-t)
    if text!=expected:print('changed',expected,text)
    hits+=text==expected
    if live:print('final',text,'in',round(timings[-1],3))
print('correct',hits,len(cases),'median seconds',round(statistics.median(timings),3))
assert hits>=len(cases)*.75
