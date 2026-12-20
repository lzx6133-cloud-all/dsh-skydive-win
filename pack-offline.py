"""Create an offline DSH tarball from explicitly selected plugin and voice files."""
import hashlib, json, tarfile
from pathlib import Path
root=Path(__file__).resolve().parent
pkg=json.loads((root/'package.json').read_text('utf-8-sig'))
dest=root/'build'/f"{pkg['name']}-{pkg['version']}-offline.tgz"
voice=root/'build/voice'
def sha(path):
    with path.open('rb') as f:return hashlib.file_digest(f,'sha256').hexdigest()
if sha(root/'HarnessPanel.exe')!=json.loads((root/'integrity.json').read_text('utf-8-sig'))['HarnessPanel.exe']:
    raise ValueError('Rebuild the panel before packing')
if sha(voice/'small/model.bin')!='3e305921506d8872816023e4c273e75d2419fb89b24da97b4fe7bce14170d671':
    raise ValueError('Whisper Small model is missing or damaged')
manifest=json.loads((root/'build/voice-files.json').read_text('utf-8'))
for name in ['runtime/python.exe','runtime/python313.dll','small/tokenizer.json','runtime/packages/faster_whisper/__init__.py']:
    if name not in manifest:raise ValueError(name)
def clean(info):
    if not info.isfile():raise ValueError(info.name)
    info.uname=info.gname=''
    info.uid=info.gid=info.mtime=0
    return info
with tarfile.open(dest,'w:gz',compresslevel=1) as tar:
    for file in ['package.json',*pkg['files']]:
        tar.add(root/file,'package/'+file,filter=clean)
    for file,expected in sorted(manifest.items()):
        path=voice/file
        if not path.resolve().is_relative_to(voice.resolve()) or sha(path)!=expected:raise ValueError(file)
        tar.add(path,'package/voice/'+file,filter=clean)
    tar.add(root/'build/voice-files.json','package/voice-files.json',filter=clean)
dest.with_suffix('.tgz.sha256').write_text(sha(dest)+'  '+dest.name+'\n',encoding='ascii')
print(dest,dest.stat().st_size)
