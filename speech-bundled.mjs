// DSH ships the speech plugins inside its own installation
// (<resources>/app.asar/dsh/node_modules/@deepseek-ai/...).  A bundle that lives
// elsewhere (a linked plugin folder or the profile's package store) cannot
// resolve those bare package names from its own patch file, so the loader
// would mark the rows as failed.  These helpers import the very same files
// from the running installation instead: same module URLs as the host uses,
// so the cordis Service classes are the host's own instances.
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

const ASAR = /[\\/]app\.asar[\\/]/i;

function roots() {
  const out = [];
  // The desktop host is started as:
  //   DeepSeek Harness.exe --expose-internals <...>/dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/index.js <...>/dsh <profile> ...
  for (const a of process.argv) {
    if (typeof a !== 'string') continue;
    // Plain `dsh` CLI installs (npm/pnpm) look like
    //   <prefix>/node_modules/@deepseek-ai/dsh/lib/bin.js
    // or <prefix>/node_modules/@deepseek-ai/dsh-desktop-host/lib/index.js.
    // The first ".../dsh/" in such a path is the package itself, not the
    // installation root, so anchor on node_modules/@deepseek-ai instead.
    const pkg = /^(.*?)[\\/]node_modules[\\/]@deepseek-ai[\\/]/i.exec(a);
    if (pkg) out.push(pkg[1]);
    const m = /^(.*?[\\/]dsh)(?=[\\/]|$)/i.exec(a);
    if (m && /node_modules|[\\/]app\.asar[\\/]/i.test(a)) out.push(m[1]);
  }
  if (typeof process.resourcesPath === 'string') {
    out.push(join(process.resourcesPath, 'app.asar', 'dsh'));
    out.push(join(process.resourcesPath, 'app', 'dsh'));
  }
  const base = dirname(process.execPath);
  out.push(join(base, 'resources', 'app.asar', 'dsh'));
  out.push(join(base, 'resources', 'app', 'dsh'));
  return [...new Set(out)];
}

export async function loadBundled(parts, label) {
  let lastErr;
  for (const root of roots()) {
    const file = join(root, 'node_modules', '@deepseek-ai', ...parts);
    if (!ASAR.test(file) && !existsSync(file)) continue;
    try {
      return await import(pathToFileURL(file).href);
    } catch (err) {
      lastErr = err;
    }
  }
  const first = lastErr ? `（${lastErr.code ?? lastErr.name}: ${String(lastErr.message).split('\n')[0]}）` : '';
  throw new Error(`Skydive 需要 DSH 自带的${label}，但在当前安装目录里没找到${first}；请确认 DSH >= 0.3.0-rc.4 且安装完整`);
}
