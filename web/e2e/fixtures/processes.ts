import { spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { once } from 'node:events'
import { fileURLToPath } from 'node:url'

const windows = process.platform === 'win32'
export const detached = !windows

// All servers, including replay and crash-recovery fixtures, use the same
// isolated command search path. Never fall through to a developer's CLI.
export function backendEnvironment(localMemory: string, port: number, certs: string): NodeJS.ProcessEnv {
  const runtime: NodeJS.ProcessEnv = {
    LOCAL_MEMORY: localMemory,
    SOPHIA_CERTS_DIR: certs,
    SOPHIA_ENABLE_HTTPS: '0',
    SOPHIA_LISTEN_ADDR: `127.0.0.1:${port}`,
    SOPHIA_ACP_PROBE_CONCURRENCY: '1',
  }
  if (process.env.QUARTET_E2E_REAL_PROVIDERS === '1') return { ...process.env, ...runtime }

  const home = path.join(localMemory, 'test-home')
  const bin = path.join(home, 'bin')
  fs.mkdirSync(bin, { recursive: true })
  const fixture = fileURLToPath(new URL('./timer-ai-provider.cjs', import.meta.url))
  const system = process.env.SystemRoot || 'C:\\Windows'
  const tools = windows ? [path.join(system, 'System32'), system] : ['/usr/bin', '/bin', '/usr/sbin', '/sbin']
  const env: NodeJS.ProcessEnv = {
    ...runtime,
    HOME: home, USERPROFILE: home, PATH: [bin, ...tools].join(path.delimiter),
    SOPHIA_PATH_ONLY: '1', LANG: process.env.LANG, TZ: process.env.TZ,
    TMPDIR: process.env.TMPDIR, TEMP: process.env.TEMP, TMP: process.env.TMP,
    SystemRoot: process.env.SystemRoot, PATHEXT: process.env.PATHEXT, ComSpec: process.env.ComSpec,
    QUARTET_E2E_RUN_DIR: process.env.QUARTET_E2E_RUN_DIR,
    E2E_NODE: process.execPath, E2E_ACP_FIXTURE: fixture,
  }
  for (const command of ['codex', 'codex-acp']) {
    const peer = command === 'codex-acp'
    const script = windows
      ? (peer ? '@"%E2E_NODE%" "%E2E_ACP_FIXTURE%" %*\r\n' : '@echo codex fixture 1.0.0\r\n')
      : '#!/bin/sh\n' + (peer ? 'exec "$E2E_NODE" "$E2E_ACP_FIXTURE" "$@"\n' : 'echo "codex fixture 1.0.0"\n')
    const file = path.join(bin, command + (windows ? '.cmd' : ''))
    if (!fs.existsSync(file)) fs.writeFileSync(file, script, { mode: 0o700, flag: 'wx' })
  }
  return env
}

export async function isBackendReady(url: string, proc: ChildProcess) {
  const response = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(1000) })
  if (!response.ok) return false
  const health = await response.json() as { instanceId?: string }
  return health.instanceId?.startsWith(`${proc.pid}-`) === true && proc.exitCode === null && proc.signalCode === null
}

export async function stopChild(proc: ChildProcess, crash = false) {
  const pid = proc.pid
  if (!pid || proc.exitCode !== null || proc.signalCode !== null) return
  const send = (signal: NodeJS.Signals) => {
    try {
      if (windows) proc.kill(signal)
      else process.kill(-pid, signal)
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ESRCH') throw err
    }
  }
  const wait = async (timeout: number) => {
    if (proc.exitCode !== null || proc.signalCode !== null) return true
    try {
      await once(proc, 'exit', { signal: AbortSignal.timeout(timeout) })
      return true
    } catch (err) {
      if ((err as Error).name !== 'AbortError') throw err
      return false
    }
  }
  if (!crash) {
    send('SIGTERM')
    if (await wait(25_000)) return
  }
  send('SIGKILL')
  if (!await wait(3000)) throw new Error(`E2E process ${pid} did not stop`)
}

// A separate process receives EOF even if the Playwright runner is killed.
// It only checks for this run's processes at teardown.
export async function startRunGuard(goTmp: string) {
  if (windows) return async () => {}
  const marker = process.env.QUARTET_E2E_RUN_TOKEN
  if (!marker) throw new Error('Missing Playwright run token')
  fs.writeFileSync(path.join(goTmp, '.sophia-e2e-owner'), marker, { flag: 'wx', mode: 0o600 })
  const guard = spawn(process.execPath, [fileURLToPath(new URL('./run-guard.cjs', import.meta.url)), marker, goTmp], {
    detached, stdio: ['pipe', 'ignore', 'inherit'],
  })
  await once(guard, 'spawn')
  const done = once(guard, 'exit')
  return async () => {
    guard.stdin.end()
    const [code, signal] = await done
    if (code !== 0) throw new Error(`E2E cleanup failed (${code ?? signal})`)
  }
}
