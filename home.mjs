import {homedir} from 'node:os'
import {join, resolve} from 'node:path'

/** Resolve the DSH data directory, honoring DSH_HOME exactly like the host. */
export function dshHome(env=process.env){
 const configured=typeof env?.DSH_HOME==='string'?env.DSH_HOME.trim():''
 return configured?resolve(configured):join(homedir(),'.dsh')
}
export const home=dshHome()
