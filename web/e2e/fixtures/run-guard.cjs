// Detached from Playwright. No polling while tests run. Only on pipe EOF,
// find processes tied to the unique test executable, Vite title or browser.
const { execFileSync } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')
const { setTimeout: delay } = require('node:timers/promises')

const [token, dir] = process.argv.slice(2)
if (!/^[a-f0-9-]{36}$/.test(token) || !path.isAbsolute(dir)) throw new Error('Invalid test run identity')
const backend = path.join(dir, 'sophia-e2e')
const browserArg = '--sophia-e2e-run=' + token

function owned() {
  const output = execFileSync('ps', ['-Aww', '-o', 'uid=,pid=,pgid=,args='], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })
  const targets = new Set()
  for (const row of output.split('\n')) {
    const match = row.trimEnd().match(/^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.+)$/)
    if (!match) continue
    const [, uid, pid, group, cmd] = match
    if (+uid !== process.getuid() || +pid <= 1 || +pid === process.pid) continue
    const browser = cmd.includes('--user-data-dir=') && (cmd.split(/\s+/).includes(browserArg) ||
      cmd.includes('--user-data-dir=' + path.join(dir, 'profiles') + '/'))
    if (cmd !== backend && cmd !== 'sophia-vite-' + token && !browser) continue
    // Only a dedicated group leader can authorize a group signal.
    targets.add(pid === group ? -Number(pid) : Number(pid))
  }
  return targets
}

async function cleanup() {
  for (const signal of ['SIGTERM', 'SIGKILL']) {
    const targets = owned()
    if (!targets.size) return
    for (const target of targets) {
      try { process.kill(target, signal) } catch (err) {
        if (err.code !== 'ESRCH') throw err
      }
    }
    for (let i = 0; i < (signal === 'SIGTERM' ? 25 : 5); i++) {
      await delay(250)
      if (!owned().size) return
    }
  }
  throw new Error('E2E processes still running after cleanup')
}

process.stdin.resume()
process.stdin.on('end', () => cleanup().then(() => {
  // Runner SIGKILL bypasses Playwright's finally block. Only remove the
  // private scratch directory. Retain logs under the separate run directory.
  if (path.basename(dir).startsWith('quartet-e2e-go-tmp-') && !fs.lstatSync(dir).isSymbolicLink() &&
      fs.readFileSync(path.join(dir, '.sophia-e2e-owner'), 'utf8') === token) {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}).catch(err => {
  console.error(err)
  process.exitCode = 1
}))
