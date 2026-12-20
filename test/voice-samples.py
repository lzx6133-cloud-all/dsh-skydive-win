import json,os,tempfile
from pathlib import Path
import soundfile as sf,numpy as np
from scipy.signal import resample_poly
folder=Path(tempfile.gettempdir())/'skydive-asr-compare'
samples=json.loads((folder/'samples.json').read_text('utf-8-sig'))
for i,s in enumerate(samples):
    a,rate=sf.read(s['path'],dtype='float32')
    np.save(folder/(str(i)+'.npy'),resample_poly(a,16000,rate))
(folder/'input.json').write_text(json.dumps([s['expected'] for s in samples]),encoding='utf8')
