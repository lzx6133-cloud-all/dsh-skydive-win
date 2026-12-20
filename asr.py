"""Local-only voice worker for the WPF panel. No recordings are saved."""
import re
import json
import os
from pathlib import Path
import sys
import threading
import ctypes
from concurrent.futures import ThreadPoolExecutor
from queue import Queue

os.environ['HF_HUB_OFFLINE']='1'
bundle=Path(__file__).resolve().parent/'voice'
if not (bundle/'runtime'/'python.exe').is_file():
    sys.path.insert(0,str(Path.home()/'.dsh'/'skydive-private'/'asr-deps'))
os.environ.pop('SD_ENABLE_ASIO',None)

def cuda_available():
    if os.environ.get('SKYDIVE_ASR_DEVICE')=='cpu':
        return False
    candidates=[Path(p)/'bin' for k,p in os.environ.items() if k.startswith('CUDA_PATH') and p]
    candidates.extend([Path(sys.prefix)/'Lib/site-packages/nvidia/cublas/bin',
                       Path.home()/'AppData/Local/Programs/Ollama/lib/ollama/cuda_v12'])
    candidates.extend(Path(p) for p in os.get_exec_path() if Path(p).is_absolute())
    for folder in candidates:
        if all((folder/name).is_file() for name in ('cublas64_12.dll','cublasLt64_12.dll')):
            os.environ['PATH']=str(folder)+os.pathsep+os.environ.get('PATH','')
            return True
    return False

has_cuda=cuda_available()
import numpy as np
from faster_whisper import WhisperModel
from faster_whisper.vad import get_speech_timestamps, VadOptions
import ctranslate2

# ctranslate2 的模型对象不是线程安全的：预览线程和整句识别必须互斥。
lock=threading.Lock()

def simplified(text):
    if not text:return ''
    buf=ctypes.create_unicode_buffer(2*len(text)+2)
    ok=ctypes.windll.kernel32.LCMapStringW(0x804,0x02000000,text,-1,buf,len(buf))
    return buf.value if ok else text

def load():
    model_path=str(bundle/'small') if (bundle/'small').exists() else 'small'
    if has_cuda:
        try:
            if ctranslate2.get_cuda_device_count():
                m=WhisperModel(model_path,device='cuda',compute_type='float16',local_files_only=True)
                # Run an actual decode before claiming that this machine supports CUDA.
                recognize(m,np.zeros(16000,dtype='float32'),True)
                return m
        except (RuntimeError,ValueError,OSError):
            pass
    return WhisperModel(model_path,device='cpu',compute_type='int8',cpu_threads=6,local_files_only=True)

def recognize(model, audio, preview=False):
    with lock:
        segments,_=model.transcribe(audio,language='zh',beam_size=1 if preview else 5,without_timestamps=preview,temperature=0,
            condition_on_previous_text=False,word_timestamps=not preview,
            initial_prompt='以下是普通话电脑操作指令，使用简体中文。微信，浏览器，文件夹，剪贴板，收藏夹，记事本，DeepSeek，Codex，Excel，Chrome。')
        text=[]
        scores=[]
        for s in segments:
            if s.no_speech_prob>0.65 or s.avg_logprob < -1.1:
                continue
            text.append(s.text)
            scores.extend(w.probability for w in s.words or [] if w.word.strip())
    phrase=simplified(''.join(text).strip().strip('，。！？'))
    phrase=re.sub(r'(?<=[一-鿿]) +(?=[一-鿿])','',phrase)
    phrase=phrase.replace('简贴板','剪贴板')
    phrase=re.sub(r'(网页|页面|网址)(加入|添加到)收藏家',r'\1\2收藏夹',phrase)
    phrase=re.sub(r'(粘贴到|复制到|打开|写入)计师本',r'\1记事本',phrase)
    score=float(np.mean(scores)) if scores and min(scores)>=.25 else 0.
    return phrase,score

def emit(kind, **values):
    print(json.dumps(dict(kind=kind, **values),ensure_ascii=True),flush=True)

# 一句话到 13 秒就强制切分，避免用户一直说下去导致字幕和指令无限积压。
MAX_UTTERANCE=16000*13
SILENCE_MS=520
PARTIAL_MS=700

class Preview:
    """Only one in-flight hypothesis. Never build a queue of stale audio."""
    def __init__(self,model):
        self.model=model
        self.pool=ThreadPoolExecutor(max_workers=1)
        self.future=None
        self.last=''
        self.closed=False
        self.period=6400 if model.model.device=='cuda' else 19200
        self.next_at=9600

    def update(self,data):
        if len(data)<self.next_at or (self.future and not self.future.done()):return
        self.next_at=len(data)+self.period
        self.future=self.pool.submit(self.decode,data.copy())

    def decode(self,audio):
        # Only show hypotheses after the voice detector has found speech.
        spans=get_speech_timestamps(audio.copy(),VadOptions(min_speech_duration_ms=140))
        if not spans or len(audio)-spans[-1]['end']>8000:return
        text,_=recognize(self.model,audio,True)
        if text and text!=self.last and not self.closed:
            self.last=text
            emit('partial',text=text)

    def close(self):
        self.closed=True
        self.pool.shutdown(wait=True,cancel_futures=True)


class Segmenter:
    """把连续音频切成一句话：只看最近一窗的语音活动，避免整段反复跑 VAD。"""
    def __init__(self,rate=16000):
        self.rate=rate
        self.pre=[]
        self.utt=[]
        self.speaking=False
        self.silent=0.0
        self.window=VadOptions(threshold=.46,min_speech_duration_ms=180,min_silence_duration_ms=260,speech_pad_ms=60)

    def reset(self):
        self.pre=[]
        self.utt=[]
        self.speaking=False
        self.silent=0.0

    def size(self):
        return sum(len(x) for x in self.utt)

    def feed(self,block):
        """返回 (整句音频 or None, 是否被长度上限强行切断)。"""
        ms=len(block)/self.rate*1000
        win=np.concatenate(self.pre[-5:]+[block]) if self.pre else block
        spans=get_speech_timestamps(win.copy(),self.window) if win.size>=self.rate//2 else []
        if spans:
            if not self.speaking:
                self.utt=list(self.pre[-6:])
                self.speaking=True
            self.utt.append(block)
            self.silent=0.0
        elif self.speaking:
            self.utt.append(block)
            self.silent+=ms
        else:
            self.pre.append(block)
            self.pre=self.pre[-8:]
            return None,False
        forced=self.size()>=MAX_UTTERANCE
        if not forced and self.silent<SILENCE_MS:
            return None,False
        audio=np.concatenate(self.utt)
        if not forced:audio=audio[:max(1600,len(audio)-int(self.rate*self.silent/1000)+int(self.rate*0.18))]
        self.reset()
        return audio.copy(),forced


def capture(stream, auto, stop, preview=None):
    # Retain leading consonants and negations. Only trim long stretches of silence.
    data=np.zeros(16000*30,dtype=np.float32)
    pos=0
    opts=VadOptions(threshold=.46,min_speech_duration_ms=160,min_silence_duration_ms=350,speech_pad_ms=180)
    emit('listening')
    while pos<len(data) and not stop.is_set():
        block,overflow=stream.read(1600)
        if overflow:
            raise RuntimeError('overflow')
        data[pos:pos+1600]=block[:,0]
        pos+=1600
        if preview is not None:preview.update(data[:pos])
        if auto and pos%3200==0:
            start=max(0,pos-48000)
            spans=get_speech_timestamps(data[start:pos].copy(),opts)
            if spans and pos-start-spans[-1]['end']>=8800:
                break
    if not pos:
        return None,False
    spans=get_speech_timestamps(data[:pos].copy(),opts)
    if not spans:
        return None,False
    return data[max(0,spans[0]['start']-6400):pos].copy(),pos==len(data)


class Reader:
    """Dedicated capture thread: decoding never starves the microphone."""
    def __init__(self,stream,stop):
        self.stream=stream
        self.stop=stop
        self.queue=Queue(maxsize=320)
        self.overflow=False
        self.thread=threading.Thread(target=self.run,daemon=True)
        self.thread.start()

    def run(self):
        while not self.stop.is_set():
            try:
                block,overflow=self.stream.read(1600)
            except Exception:
                return
            if overflow:self.overflow=True
            try:
                self.queue.put(block[:,0],timeout=.5)
            except Exception:
                pass

    def next(self):
        try:
            return self.queue.get(timeout=.2)
        except Exception:
            return None


def stream_mode(model, stop, flush, preview):
    """实时模式：一直听，按句输出 final；执行 AI 时也不停麦克风。"""
    import sounddevice as sd
    seg=Segmenter()
    part=Preview(model)
    emit('state',listening=True)
    with sd.InputStream(channels=1,samplerate=16000,dtype='float32',latency='high') as stream:
        reader=Reader(stream,stop)
        last_partial=0
        while not stop.is_set():
            if flush.is_set():
                flush.clear()
                seg.reset()
                part.close()
                part=Preview(model)
                continue
            block=reader.next()
            if block is None:continue
            audio,forced=seg.feed(block)
            if audio is None:
                if seg.speaking:
                    now=len(seg.utt)*1000/16000
                    if now-last_partial>=PARTIAL_MS:
                        last_partial=now
                        part.update(np.concatenate(seg.utt) if seg.utt else np.zeros(0,dtype=np.float32))
                continue
            last_partial=0
            part.close()
            part=Preview(model)
            if audio.size<1600*3:
                continue
            text,score=recognize(model,audio)
            if forced:score=0.
            emit('final',text=text,score=score,ms=int(audio.size/16))
        emit('state',listening=False)


def worker():
    import sounddevice as sd
    commands=Queue()
    stop=threading.Event()
    flush=threading.Event()
    def reader():
        for line in sys.stdin:
            line=line.strip().lstrip('\ufeff')
            if line=='finish':
                stop.set()
            elif line=='flush':
                flush.set()
            elif line in ('manual','auto','stream'):
                commands.put(line)
        os._exit(0)  # parent went away; drop microphone and all buffered audio
    threading.Thread(target=reader,daemon=True).start()
    model=load()
    emit('ready',device=model.model.device)
    while True:
        mode=commands.get()
        try:
            if mode=='stream':
                stream_mode(model,stop,flush,None)
            else:
                preview=None
                try:
                    with sd.InputStream(channels=1,samplerate=16000,dtype='float32',latency='high') as stream:
                        audio,limit=capture(stream,mode=='auto',stop,preview)
                finally:
                    if preview is not None:preview.close()
                if audio is None:
                    emit('empty')
                else:
                    emit('decoding')
                    text,score=recognize(model,audio)
                    del audio
                    emit('result',text=text,score=0 if limit else score)
        except Exception:
            emit('error')
        finally:
            stop.clear()
            flush.clear()

if __name__=='__main__':
    worker()