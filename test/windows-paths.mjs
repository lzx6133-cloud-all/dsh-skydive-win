import assert from 'node:assert/strict'
import {join,dirname,resolve} from 'node:path'
import {tmpdir} from 'node:os'
import {pathToFileURL} from 'node:url'
import fs from 'node:fs'
import {spawnSync,spawn} from 'node:child_process'
import {createInterface} from 'node:readline'
import {once} from 'node:events'

const repo=resolve(process.env.SKYDIVE_PLUGIN_ROOT||'.')
const {resolveCli,cliCandidates}=await import(pathToFileURL(join(repo,'config.mjs')))
const tmp=fs.mkdtempSync(join(tmpdir(),'dsh-paths-'))
const home=join(tmp,'测试 用户名 Ω')
const plugin=join(home,'.dsh','profiles','desktop','node_modules','dsh-skydive-win')
const voice=join(plugin,'voice')
const source=process.env.SKYDIVE_VOICE
try{
 const [app,asar]=cliCandidates([home])
 assert.equal(resolveCli([home]),undefined)
 for(const p of [app,asar])fs.mkdirSync(dirname(p),{recursive:true})
 fs.writeFileSync(asar,'valid')
 fs.mkdirSync(app)
 assert.equal(resolveCli([home]),asar)
 fs.rmdirSync(app)
 fs.writeFileSync(app,'')
 assert.equal(resolveCli([home]),asar)
 fs.writeFileSync(app,'valid')
 assert.equal(resolveCli([tmp,home]),app)
 fs.unlinkSync(asar)
 assert.equal(resolveCli([home]),app)
 console.log('CLI: missing / directory / empty / ASAR only / both / app only OK')
 if(source){
  fs.mkdirSync(join(voice,'sensevoice'),{recursive:true})
  for(const name of ['sensevoice/model.int8.onnx','sensevoice/tokens.txt','silero_vad.onnx']){
   const from=join(source,name),to=join(voice,name)
   try{fs.linkSync(from,to)}catch{fs.copyFileSync(from,to)}
  }
  fs.cpSync(join(source,'runtime'),join(voice,'runtime'),{recursive:true})
  fs.copyFileSync(join(repo,'asr.py'),join(plugin,'asr.py'))
  const exe=join(voice,'runtime','python.exe')
  const legacy=join(home,'.dsh','skydive-private','asr-deps')
  fs.mkdirSync(legacy,{recursive:true})
  fs.writeFileSync(join(legacy,'numpy.py'),'raise RuntimeError("legacy module loaded")')
  const env={...process.env,USERPROFILE:home,HOME:home,PYTHONPATH:legacy}
  delete env.SKYDIVE_VOICE
  const args=['-I','-B','-u','-X','utf8']
  const p=spawn(exe,[...args,'asr.py'],{cwd:plugin,env,windowsHide:true})
  let errors=''
  p.stderr.on('data',d=>errors+=d)
  try{
   const lines=createInterface({input:p.stdout})
   const [line]=await Promise.race([once(lines,'line',{signal:AbortSignal.timeout(30000)}),once(p,'exit').then(()=>{throw Error(errors)})])
   const msg=JSON.parse(line)
   assert.equal(msg.kind,'ready');assert.equal(msg.backend,'sensevoice')
   console.log('Chinese path: worker ready',msg.backend,msg.device)
  }finally{
   if(p.exitCode===null){const done=once(p,'exit');p.stdin.end();await done}
  }
  // Deliberately point the same interpreter at a model-only directory.
  const models=join(home,'只有模型')
  fs.mkdirSync(models)
  fs.copyFileSync(join(voice,'silero_vad.onnx'),join(models,'silero_vad.onnx'))
  const probe=spawnSync(exe,[...args,'-c',[
   'import os, runpy, sys',
   'before=os.getcwd()',
   'a=runpy.run_path("asr.py")',
   'assert str(a["legacy"]) not in sys.path',
   'import numpy',
   'assert os.path.commonpath([numpy.__file__,os.path.dirname(sys.executable)])==os.path.dirname(sys.executable)',
   'a["SileroVad"]()',
   'assert os.getcwd()==before',
   'try:',
   '    with a["model_root"](): raise ValueError("probe")',
   'except ValueError: pass',
   'assert os.getcwd()==before',
   'print("Silero + isolated NumPy",numpy.__version__,"+ CWD recovery OK")'
  ].join('\n')],{cwd:plugin,env:{...env,SKYDIVE_VOICE:models},windowsHide:true,encoding:'utf8',timeout:30000})
  assert.equal(probe.status,0,probe.stderr);console.log(probe.stdout.trim())
  const file=spawnSync(process.execPath,['test/asr-file.mjs'],{env:{...env,SKYDIVE_PLUGIN_ROOT:plugin,SKYDIVE_VOICE:voice},windowsHide:true,encoding:'utf8',timeout:120000})
  console.log(file.stdout)
  assert.equal(file.status,0,file.stderr);assert.match(file.stdout,/ok   sensevoice/)
 }
}finally{fs.rmSync(tmp,{force:true,recursive:true,maxRetries:3,retryDelay:250})}
