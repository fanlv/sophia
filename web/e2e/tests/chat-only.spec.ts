import { randomUUID } from 'node:crypto'
import { execFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import type { APIRequestContext, Browser, Page } from '@playwright/test'
import { e2eBackendURL, e2eFrontendURL } from '../fixtures/e2e-environment'
import { detached, stopChild } from '../fixtures/processes'
import { expect, test } from '../fixtures/test'

test('chat-only accounts run on one paired daemon with separate private conversations', async ({ browser, page, request }, testInfo) => {
  test.setTimeout(60_000)
  const workdir = testInfo.outputPath('workspace')
  const bin = testInfo.outputPath('provider-bin')
  const home = testInfo.outputPath('daemon-home')
  await Promise.all([workdir, bin, home].map(dir => mkdir(dir, { recursive: true })))
  await writeFile(path.join(workdir, 'chat-workspace.marker'), 'shared test workspace\n')
  const fixture = fileURLToPath(new URL('../fixtures/timer-ai-provider.cjs', import.meta.url))
  const quote = (value: string) => "'" + value.replaceAll("'", "'\"'\"'") + "'"
  const executable = `#!/bin/sh\nif [ "$1" != --version ]; then test -f chat-workspace.marker || exit 1; fi\nexec ${quote(process.execPath)} ${quote(fixture)} "$@"\n`
  await Promise.all(['claude', 'claude-agent-acp'].map(name => writeFile(path.join(bin, name), executable, { mode: 0o755 })))
  const binary = testInfo.outputPath('daemon')
  await promisify(execFile)('go', ['build', '-o', binary, './web/e2e/fixtures/reader-daemon'], {
    cwd: new URL('../../..', import.meta.url),
  })
  const pairing = await request.post('/api/v1/execution-environments/pairing-code', { data: { name: 'Shared chat test daemon' } })
  expect(pairing.ok(), await pairing.text()).toBe(true)
  const { code } = await pairing.json()
  const daemon = spawn(binary, [e2eBackendURL, testInfo.outputPath('daemon-state')], {
    detached, stdio: ['pipe', 'pipe', 'pipe'], env: { HOME: home, PATH: `${bin}${path.delimiter}${process.env.PATH}` },
  })
  let errors = ''
  daemon.stderr.on('data', data => { errors += String(data) })
  let environmentId: string | undefined
  try {
    daemon.stdin.end(code)
    const id = await Promise.race([
      once(daemon.stdout, 'data').then(([data]) => String(data).split('\n')[0].trim()),
      once(daemon, 'exit').then(() => { throw new Error(errors) }),
    ])
    expect(id).toMatch(/^env-[a-f\d-]+$/)
    environmentId = id
    const update = await request.patch(`/api/v1/execution-environments/${id}`, { data: { roots: [workdir], grants: {} } })
    expect(update.ok(), await update.text()).toBe(true)
    async function environmentStatus() {
      const response = await request.get('/api/v1/execution-environments')
      const { environments } = await response.json() as { environments: Array<{ id: string; status: string }> }
      return environments.find(item => item.id === id)?.status
    }
    await expect.poll(environmentStatus).toBe('online')
    await verifyChatAccounts(browser, page, request, id, workdir, async () => {
      await stopChild(daemon)
      await expect.poll(environmentStatus).toBe('offline')
    })
  } finally {
    if (environmentId) await request.delete(`/api/v1/execution-environments/${environmentId}`)
    await stopChild(daemon)
  }
})

async function verifyChatAccounts(
  browser: Browser, adminPage: Page, request: APIRequestContext, environmentId: string, workdir: string,
  disconnectDaemon: () => Promise<void>,
) {
  const agentTitle = `Chat permissions ${randomUUID()}`
  const agentResponse = await request.post('/api/v1/agent/create', {
    data: { title: agentTitle, workdir, environmentId, defaultAIProvider: 'claude' },
  })
  expect(agentResponse.ok(), await agentResponse.text()).toBe(true)
  const { id: agentId } = await agentResponse.json()
  expect(agentId).toBeTruthy()

  async function chatAccount(useSettings = false) {
    const username = `chat-${randomUUID()}`
    const password = `${randomUUID()}-1`
    let created
    if (useSettings) {
      await adminPage.goto('/')
      await adminPage.getByTestId('settings-open-button').click()
      await adminPage.getByRole('tab', { name: 'Users', exact: true }).click({ timeout: 5_000 })
      await adminPage.getByTestId('user-username-input').fill(username)
      await adminPage.getByTestId('user-password-input').fill(password)
      await adminPage.locator('[data-role-id="chat-only"]').check()
      await expect(adminPage.locator('[data-role-id="member"]')).not.toBeChecked()
      await adminPage.getByRole('checkbox', { name: agentTitle }).check()
      const result = adminPage.waitForResponse(response => response.url().endsWith('/api/v1/users') && response.request().method() === 'POST')
      await adminPage.getByTestId('user-create-button').click()
      created = await result
    } else {
      created = await request.post('/api/v1/users', {
        data: { username, password, roleIds: ['chat-only'], chatAgentIds: [agentId] },
      })
    }
    expect(created.ok(), await created.text()).toBe(true)
    const context = await browser.newContext({ baseURL: e2eFrontendURL })
    await context.addInitScript(() => localStorage.setItem('quartet-language', 'en'))
    const login = await context.request.post('/api/v1/auth/login', { data: { username, password } })
    expect(login.ok(), await login.text()).toBe(true)
    const { csrfToken } = await login.json()
    expect((await context.request.get('/api/v1/job/list')).status()).toBe(403)
    const changed = await context.request.put('/api/v1/auth/password', {
      headers: { 'X-CSRF-Token': csrfToken },
      data: { currentPassword: password, newPassword: `${randomUUID()}-2` },
    })
    expect(changed.ok(), await changed.text()).toBe(true)
    const principal = await changed.json()
    return { context, user: principal.user, headers: { 'X-CSRF-Token': principal.csrfToken } }
  }

  const first = await chatAccount(true)
  const second = await chatAccount()
  try {
    expect((await (await second.context.request.get('/api/v1/job/list')).json()).jobs).toEqual([])
    const combinedRoles = await request.put(`/api/v1/users/${first.user.id}`, {
      data: { version: first.user.version, roleIds: ['chat-only', 'member'] },
    })
    expect(combinedRoles.status()).toBe(400)
    const jobIntent = { agentId, clientMessageId: randomUUID(), groupChat: true }
    const a = await first.context.request.post('/api/v1/job/create', { headers: first.headers, data: jobIntent })
    const b = await second.context.request.post('/api/v1/job/create', { headers: second.headers, data: jobIntent })
    expect(a.ok(), await a.text()).toBe(true)
    expect(b.ok(), await b.text()).toBe(true)
    const aID = (await a.json()).jobId as string
    const bID = (await b.json()).jobId as string
    expect(aID).not.toBe(bID)
    expect((await (await first.context.request.get('/api/v1/agent/list')).json()).agents.map((item: { id: string }) => item.id)).toEqual([agentId])
    const override = await first.context.request.post('/api/v1/job/create', {
      headers: first.headers, data: { agentId, environmentId: 'local' },
    })
    expect(override.status()).toBe(400)

    const page = await first.context.newPage()
    await page.goto(`/?jobId=${aID}`)
    const message = page.getByRole('textbox', { name: 'Type a message' })
    const marker = `private message ${randomUUID()}`
    await message.fill(marker)
    await page.reload()
    await expect(message).toHaveValue(marker)
    await page.getByRole('button', { name: 'Send', exact: true }).click()
    await expect.poll(async () => {
      const response = await first.context.request.get(`/api/v1/job/${aID}`)
      const { status, progress } = await response.json()
      if (status === 'failed') throw new Error(progress?.lastError ?? 'The shared daemon run failed')
      return status
    }, { timeout: 12_000 }).toBe('completed')
    await expect(page.getByText(marker, { exact: true })).toBeVisible()
    const answer = `Timer received: ${marker}`
    const response = page.locator('[data-message-role="assistant"]').filter({ hasText: answer })
    await expect(response.getByText(answer, { exact: true })).toBeVisible()
    await response.getByRole('button', { name: 'Reply', exact: true }).click()
    const preview = page.locator('.chat-only-composer').getByTestId('message-reply-preview')
    await expect(preview.getByText(answer, { exact: true })).toBeVisible()
    await expect(message).toBeFocused()
    await preview.getByRole('button', { name: 'Cancel reply' }).click()
    await expect(preview).toHaveCount(0)

    const own = await first.context.request.get(`/api/v1/job/${aID}`)
    const [sessionId] = (await own.json()).sessionIds as string[]
    expect(sessionId).toBeTruthy()
    const other = second.context.request
    const { jobs } = await (await other.get('/api/v1/job/list')).json()
    expect(jobs.map((job: { id: string }) => job.id)).toEqual([bID])
    expect((await other.get(`/api/v1/job/${aID}/events`)).status()).toBe(404)
    expect((await other.get(`/api/v1/sessions/${sessionId}/messages`)).status()).toBe(404)
    expect((await other.post(`/api/v1/job/${aID}/stop`, { headers: second.headers })).status()).toBe(404)
    const crossSession = await other.post(`/api/v1/job/${bID}/message`, {
      headers: second.headers,
      data: { sessionId, clientMessageId: randomUUID(), messages: [{ role: 'user', content: 'Check session ownership' }] },
    })
    expect(crossSession.status()).toBe(404)
    expect((await other.get('/api/v1/sessions/search', { params: { q: marker } }).then(response => response.json())).results).toEqual([])

    const ownSearch = await first.context.request.get('/api/v1/sessions/search', { params: { q: marker } })
    expect((await ownSearch.json()).results.map((match: { jobId: string }) => match.jobId)).toContain(aID)
    const sent = await other.post(`/api/v1/job/${bID}/message`, {
      headers: second.headers,
      data: { clientMessageId: randomUUID(), messages: [{ role: 'user', content: 'A separate conversation' }] },
    })
    expect(sent.ok(), await sent.text()).toBe(true)
    await expect.poll(async () => {
      const response = await other.get(`/api/v1/job/${bID}`)
      return (await response.json()).status
    }).toBe('completed')
    const separate = await other.get(`/api/v1/job/${bID}`)
    const [separateSession] = (await separate.json()).sessionIds as string[]
    expect(separateSession).toBeTruthy()
    expect(separateSession).not.toBe(sessionId)

    for (const route of ['/api/v1/list-dir', '/api/v1/project-conventions/directories', '/api/v1/reader/library',
      '/api/v1/push/messages', '/api/v1/terminal/environments', '/api/v1/config/settings/get', '/api/v1/execution-environments']) {
      expect((await other.get(route)).status(), route).toBe(403)
    }
    expect((await other.post('/api/v1/system/restart-web', { headers: second.headers })).status()).toBe(403)
    await expect(page.getByRole('button', { name: 'Settings', exact: true })).toHaveCount(0)
    await expect(page.getByRole('link', { name: 'Reader', exact: true })).toHaveCount(0)

    const revoked = await request.put(`/api/v1/users/${second.user.id}`, {
      data: { version: second.user.version, chatAgentIds: [] },
    })
    expect(revoked.ok(), await revoked.text()).toBe(true)
    second.user = (await revoked.json()).user
    expect((await other.get('/api/v1/job/list')).status()).toBe(401)
    expect((await first.context.request.get(`/api/v1/job/${aID}`)).ok()).toBe(true)

    await disconnectDaemon()
    await message.fill('Wait for the assigned daemon')
    await page.getByRole('button', { name: 'Send', exact: true }).click()
    await expect(page.getByText('Waiting for execution environment', { exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'Cancel queue' }).click()
    await expect(page.getByRole('button', { name: 'Cancel queue' })).toHaveCount(0)
  } finally {
    for (const account of [first, second]) {
      await account.context.close()
      await request.delete(`/api/v1/users/${account.user.id}`, { data: { version: account.user.version } })
    }
    await request.delete(`/api/v1/agent/${agentId}`)
  }
}
