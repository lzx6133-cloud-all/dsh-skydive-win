"""Build an offline Windows voice bundle from pinned wheels and the official model."""
from pathlib import Path
import importlib.metadata as metadata
import sys, shutil, hashlib, os, json, zipfile, urllib.request, base64
root=Path(__file__).resolve().parent
build=root/'build'
out=build/'voice'
runtime=out/'runtime'
models=out/'small'
licenses=out/'licenses'
for d in [runtime,models,licenses]:d.mkdir(parents=True,exist_ok=True)

def digest(p):
    with p.open('rb') as f:return hashlib.file_digest(f,'sha256').hexdigest()
def fetch(dst,url,sha,src=None):
    if not dst.exists():
        if src and src.exists():shutil.copyfile(src,dst)
        else:urllib.request.urlretrieve(url,dst)
    if digest(dst)!=sha.lower():raise ValueError('Checksum mismatch: '+str(dst))

if sys.version_info[:2]!=(3,13) or sys.platform!='win32':raise SystemExit('Build using Windows x64 Python 3.13')
archive=build/'python.zip'
fetch(archive,'https://www.python.org/ftp/python/3.13.12/python-3.13.12-embed-amd64.zip','76f238f606250c87c6beac75dccd35ee99070a13490555936abb6cb64ecce3d0')
with zipfile.ZipFile(archive) as z:
    z.extractall(runtime)
    files=[runtime/n for n in z.namelist() if not n.endswith('/')]

(runtime/'python313._pth').write_text('python313.zip\n.\npackages\n',encoding='ascii')
rev='536b0662742c02347bc0e980a01041f333bce120'
cache=Path.home()/'.cache/huggingface/hub/models--Systran--faster-whisper-small/snapshots'/rev
for name,sha in {
'model.bin':'3E305921506D8872816023E4C273E75D2419FB89B24DA97B4FE7BCE14170D671',
'config.json':'B55496AC7940A7AE47D2C01EAB40EDFD8701FEEC1229D9CCE3B40014383FB828',
'tokenizer.json':'FB7B63191E9BB045082C79FD742A3106A12C99513AB30DF4A0D47FA6CB6FD0AB',
'vocabulary.txt':'34CE3FE1C5041027B3F8D42912270993F986DBC4BB34CF27F951E34A1E453913',
'README.md':'329373481008C7C38654AFF8ECDCF0163C211557CC7BA8E2EF6F2F84B4F75EC8'
}.items():fetch(models/name,f'https://huggingface.co/Systran/faster-whisper-small/resolve/{rev}/{name}',sha,cache/name)

files.extend(models/name for name in ('model.bin','config.json','tokenizer.json','vocabulary.txt','README.md'))
if '--local-deps' in sys.argv:sys.path.append(str(Path.home()/'.dsh/skydive-private/asr-deps'))
for pin in (root/'voice-requirements.txt').read_text().splitlines():
    name,version=pin.split('==')
    dist=metadata.distribution(name)
    if dist.version!=version:raise RuntimeError('Install '+pin)
    for item in dist.files:
        if '..' in item.parts or item.is_absolute() or not item.hash or item.hash.mode!='sha256':continue
        if item.name in ('direct_url.json','REQUESTED','INSTALLER') or item.suffix.lower() in ('.pyc','.pth','.dylib'):continue
        if item.parts[0]=='_sounddevice_data' and item.suffix=='.dll' and item.name!='libportaudio64bit.dll':continue
        if '.github' in item.parts:continue
        source=Path(item.locate())
        if base64.urlsafe_b64encode(bytes.fromhex(digest(source))).decode().rstrip('=')!=item.hash.value:
            raise RuntimeError('Wheel contents changed: '+str(item))
        dest=runtime/'packages'/item
        dest.parent.mkdir(parents=True,exist_ok=True)
        shutil.copyfile(source,dest)
        files.append(dest)
shutil.copyfile(root/'voice-requirements.txt',out/'versions.txt')
for name,url in {'Whisper':'openai/whisper/main/LICENSE','CTranslate2':'OpenNMT/CTranslate2/master/LICENSE','Tokenizers':'huggingface/tokenizers/main/LICENSE','Flatbuffers':'google/flatbuffers/master/LICENSE','Silero':'snakers4/silero-vad/master/LICENSE','PortAudio':'PortAudio/portaudio/master/LICENSE.txt','FFmpeg-LGPL':'FFmpeg/FFmpeg/master/COPYING.LGPLv2.1'}.items():
    dest=licenses/(name+'.txt')
    if not dest.exists():urllib.request.urlretrieve('https://raw.githubusercontent.com/'+url,dest)
    files.append(dest)
files.append(out/'versions.txt')
manifest={x.relative_to(out).as_posix():digest(x) for x in files}
(build/'voice-files.json').write_text(json.dumps(manifest,sort_keys=True,indent=2),encoding='utf8')
print('Voice bundle',out,len(manifest))
