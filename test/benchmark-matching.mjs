// Read an existing snapshot only. No scans, launches, model calls or profile writes.
import {readFileSync} from 'node:fs'
import {resolve,join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {indexFile,preferDesktopEntries,normalizeName} from '../installed-apps.mjs'
const root=resolve(process.argv[2]||'.')
const {rankApplications,matchApplications}=await import(pathToFileURL(join(root,'app-ai.mjs')).href)
const {entries}=JSON.parse(readFileSync(indexFile(),'utf8'))
const items=preferDesktopEntries(entries)
const id=e=>(e.appId||e.target).toLowerCase()
const unique=items.filter(e=>!items.some(f=>normalizeName(e.name)===normalizeName(f.name)&&id(e)!==id(f)))
let correct=0,wrong=0
for(const e of unique){
 const {entry}=matchApplications(rankApplications(entries,e.name))
 if(entry){if(id(entry)===id(e))correct++;else wrong++}
}
const names=unique.slice(0,24).map(e=>e.name)
function time(queries,n){
 const samples=[]
 for(let i=-200;i<n;i++){
  const q=queries[Math.abs(i)%queries.length],start=performance.now()
  matchApplications(rankApplications(entries,q))
  if(i>=0)samples.push((performance.now()-start)*1000)
 }
 samples.sort((a,b)=>a-b)
 return [0.5,0.95].map(p=>Number(samples[Math.floor(n*p)].toFixed(2)))
}
console.log(JSON.stringify({entries:entries.length,unique:unique.length,correct,wrong,unresolved:unique.length-correct-wrong,unit:'us [p50,p95]',repeat:time(names.slice(0,1),1500),rotate24:time(names,1500),rotateAll:time(unique.map(e=>e.name),1000)}))
