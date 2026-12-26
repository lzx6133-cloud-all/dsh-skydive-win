// The DSH SDK is booted with an Electron executable in Node mode. Native
// automation workers must never pass that runtime configuration to GUI apps.
// Work on copies, including case variants supplied by Windows launchers.
export function desktopEnvironment(env=process.env){
 const result={...env}
 for(const key of Object.keys(result)){
  if(/^(?:ELECTRON_.*|NODE_OPTIONS|NODE_PATH|VSCODE_INSPECTOR_OPTIONS)$/i.test(key))delete result[key]
 }
 return result
}
