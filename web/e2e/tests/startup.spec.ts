import fs from 'node:fs/promises'
import path from 'node:path'
import type { Route } from '@playwright/test'

import { expect, showNewConversation, test, type APIRequestContext, type Page } from '../fixtures/test'
import {
  e2eAIProviderType,
  e2eAuthHeaders,
  e2eHandoffJobID,
  e2eInterruptedRunningJobID,
  e2eLegacyFirstModelID,
  e2eLegacyFirstModelJobID,
  e2eModelID,
  e2ePagedHistoryJobID,
  e2ePagedHistoryLastAnswer,
  e2ePagedHistorySessionID,
  e2ePagedHistoryShareToken,
  e2ePassword,
  e2eUsername,
  installE2EAuthCookie,
} from '../fixtures/e2e-environment'

// These tests exercise Sophia's regular APIs with jobs in an isolated backend.
// Chat streaming uses an installed ACP AI Provider discovered by that backend.

const MODEL_ID = e2eModelID

type E2ERunInfo = {
  localMemory: string
}

type E2EGraphConfig = {
  nodes: Array<Record<string, unknown>>
  edges: Array<Record<string, unknown>>
  variables?: Record<string, string>
  disabledVars?: string[]
  runConfig?: Record<string, unknown>
  agentId?: string
  workdir?: string
}

async function openAppWithAuth(page: Page, path = '/') {
  await page.addInitScript(() => {
    localStorage.setItem('quartet-language', 'en')
  })
  await page.goto(path)
  await expect(page.getByTestId('auth-gate')).toHaveCount(0)
}

async function expectHomeReady(page: Page) {
  await expect(page.getByTestId('auth-gate')).toHaveCount(0)
  await expect(page.getByRole('textbox', { name: /ask anything/i })).toBeVisible()
}

async function expectAgentReady(page: Page) {
  await expect(page.getByTestId('group-chat-home')).toBeVisible()
}

async function getE2ERunInfo(): Promise<E2ERunInfo> {
  const runDir = process.env.QUARTET_E2E_RUN_DIR
  if (!runDir) throw new Error('QUARTET_E2E_RUN_DIR is not set; E2E global setup did not run')
  const raw = await fs.readFile(path.join(runDir, 'env.json'), 'utf8')
  return JSON.parse(raw) as E2ERunInfo
}

async function pathExists(filePath: string) {
  try {
    await fs.stat(filePath)
    return true
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw err
  }
}

// createInteractiveJob creates an interactive job through the public API.
async function createInteractiveJob(request: APIRequestContext, agentId = 'agent-1', title?: string) {
  const headers = e2eAuthHeaders()
  const res = await request.post('/api/v1/job/create', {
    headers,
    data: { aiProviderType: e2eAIProviderType, modelId: MODEL_ID, agentId, mode: 'interactive' },
  })
  expect(res.ok(), `job create failed: ${res.status()} ${await res.text()}`).toBeTruthy()
  const created = await res.json()
  expect(created.jobId).toMatch(/^job-/)
  if (title) {
    const titleRes = await request.put(`/api/v1/job/${created.jobId}/title`, { headers, data: { title } })
    expect(titleRes.ok()).toBeTruthy()
  }
  return { jobId: created.jobId as string, headers }
}

async function createAgent(request: APIRequestContext, title: string, workdir: string) {
  const headers = e2eAuthHeaders()
  const res = await request.post('/api/v1/agent/create', {
    headers,
    data: { title, description: 'E2E agent', workdir },
  })
  expect(res.ok(), `agent create failed: ${res.status()} ${await res.text()}`).toBeTruthy()
  const created = await res.json()
  expect(created.id).toMatch(/^agent-/)
  return { agentId: created.id as string, headers }
}

async function waitForJobStatus(request: APIRequestContext, jobId: string, headers: Record<string, string>, expected: string) {
  return await expect.poll(async () => {
    const res = await request.get(`/api/v1/job/${jobId}`, { headers })
    expect(res.ok(), `job get failed: ${res.status()} ${await res.text()}`).toBeTruthy()
    const job = await res.json()
    return job.status as string
  }, { timeout: 30_000 }).toBe(expected)
}

async function getJobSnapshot(request: APIRequestContext, jobId: string, headers: Record<string, string>) {
  const res = await request.get(`/api/v1/job/${jobId}`, { headers })
  expect(res.ok(), `job get failed: ${res.status()} ${await res.text()}`).toBeTruthy()
  return await res.json()
}

type E2EJobSummary = {
  id: string
  title: string
  updatedAt: number
  pinnedAt?: number
}

async function getJobSummaryFromList(request: APIRequestContext, agentId: string, jobId: string, headers: Record<string, string>) {
  const res = await request.get(`/api/v1/job/list?agentId=${encodeURIComponent(agentId)}&limit=100`, { headers })
  expect(res.ok(), `job list failed: ${res.status()} ${await res.text()}`).toBeTruthy()
  const list = await res.json()
  const summary = (list.jobs as E2EJobSummary[]).find((j) => j.id === jobId)
  expect(summary, `job ${jobId} missing from agent ${agentId} list`).toBeTruthy()
  return summary!
}

function waitForTimestampTick() {
  return new Promise((resolve) => setTimeout(resolve, 50))
}

test('boots isolated backend and frontend with a user session', async ({ page, request }, testInfo) => {
  const workdir = testInfo.outputPath('home-agent')
  const agentName = 'E2E Home Agent'
  await fs.mkdir(workdir, { recursive: true })
  await createAgent(request, agentName, workdir)
  await openAppWithAuth(page)
  await expectAgentReady(page)
  const groupChat = page.getByTestId('group-chat-home')
  await expect(groupChat.getByTestId('home-header')).toHaveCount(0)
  const sidebar = page.getByTestId('app-sidebar')
  const home = sidebar.getByRole('button', { name: 'Group chat', exact: true })
  const compact = sidebar.getByRole('button', { name: 'Compact view', exact: true })
  await expect(home).toHaveAttribute('aria-current', 'page')
  await expect(compact).toBeVisible()
  const [homeButtonBounds, compactBounds] = await Promise.all([home.boundingBox(), compact.boundingBox()])
  expect(homeButtonBounds!.x + homeButtonBounds!.width).toBe(compactBounds!.x)
  expect(homeButtonBounds!.y + homeButtonBounds!.height / 2).toBe(compactBounds!.y + compactBounds!.height / 2)
  const settings = sidebar.getByTestId('settings-open-button')
  const [settingsBounds, homeBounds] = await Promise.all([settings.boundingBox(), groupChat.boundingBox()])
  expect(settingsBounds!.x + settingsBounds!.width).toBeLessThanOrEqual(homeBounds!.x)
  expect(settingsBounds!.y).toBeGreaterThan(homeBounds!.y)
  await sidebar.getByRole('button', { name: 'Collapse sidebar' }).click()
  await expect(sidebar).toHaveAttribute('data-collapsed', 'true')
  await page.reload()
  await expect(sidebar).toHaveAttribute('data-collapsed', 'true')
  const connection = sidebar.getByRole('button', { name: 'Connection status' })
  await expect(connection).toBeVisible()
  await expect(page.getByRole('button', { name: 'Connection status' })).toHaveCount(1)
  await connection.click()
  const connectionDetails = page.getByRole('dialog', { name: 'Connection status' })
  await expect(connectionDetails.getByRole('status')).toHaveText('Connected')
  await expect(connectionDetails.getByText('Cache status', { exact: true })).toBeVisible()
  await expect(connectionDetails.getByText('Task list is up to date')).toBeVisible()
  await expect(connectionDetails.getByText('Last successful sync', { exact: true })).toBeVisible()
  const lastSync = connectionDetails.locator('time')
  await expect(lastSync).toHaveAttribute('datetime', /^\d{4}-\d{2}-\d{2}T/)
  const initialSync = (await lastSync.getAttribute('datetime'))!
  const jobList = (url: URL) => url.pathname === '/api/v1/job/list'
  await page.route(jobList, route => route.fulfill({ status: 503, body: 'Fixture sync failure' }), { times: 1 })
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(connectionDetails.getByText('Task list needs to sync')).toBeVisible()
  await expect(lastSync).toHaveAttribute('datetime', initialSync)
  await page.route(jobList, route => route.fulfill({ status: 304 }), { times: 1 })
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(connectionDetails.getByText('Task list is up to date')).toBeVisible()
  await expect(lastSync).not.toHaveAttribute('datetime', initialSync)
  await connectionDetails.getByRole('button', { name: 'Close' }).click()
  await sidebar.getByRole('button', { name: 'Expand sidebar' }).click()
  await expect(sidebar).not.toHaveAttribute('data-collapsed')
  await expect(groupChat.getByTestId('group-chat-agent-selector')).toHaveCount(0)
  await expect(groupChat.getByRole('button', { name: 'All agents', exact: true })).toHaveCount(0)
  await expect(groupChat.getByRole('button', { name: 'New conversation', exact: true })).toHaveCount(0)
  const mentions = groupChat.getByRole('listbox', { name: 'Mention an agent' })
  const mainAgent = mentions.getByRole('option', { name: /^Main Agent/ })
  const composer = groupChat.getByRole('textbox', { name: 'Message' })
  await expect(composer).toHaveAttribute('placeholder', 'Send to the main agent, or use @ to mention agents')
  await expect(groupChat.getByRole('button', { name: 'Mention an agent' })).toHaveCount(0)
  await composer.pressSequentially('@')
  await expect(mainAgent).toBeVisible()
  await expect(composer).toBeFocused()
  await composer.press('Escape')
  await expect(mentions).toHaveCount(0)

  await composer.fill('Draft @sample')
  await expect(mentions.getByRole('option')).toHaveCount(0)
  await expect(composer).toHaveValue('Draft @sample')

  await composer.fill('Draft @Main')
  await expect(mainAgent).toBeVisible()
  await composer.press('Enter')
  await expect(composer).toHaveValue('Draft @Main Agent ')
  await expect(groupChat.locator('.composer-agent-mention')).toHaveText('@Main Agent')

  await composer.fill('Draft @Home')
  await mentions.getByRole('option', { name: new RegExp(`^${agentName}`) }).click()
  await expect(composer).toHaveValue(`Draft @${agentName} `)
})

test('group chat sends mentions in parallel and retries the failed Agent', async ({ page, request }, testInfo) => {
  const alphaDir = testInfo.outputPath('alpha')
  const betaDir = testInfo.outputPath('beta')
  await Promise.all([fs.mkdir(alphaDir, { recursive: true }), fs.mkdir(betaDir, { recursive: true })])
  await fs.writeFile(path.join(alphaDir, 'guide.md'), '# Guide\n')
  const alpha = await createAgent(request, 'Dispatch Alpha', alphaDir)
  const beta = await createAgent(request, 'Dispatch Beta', betaDir)
  const outgoing: Route[] = []
  const creates: string[] = []
  await page.route('**/api/v1/ai-provider/list', route => route.fulfill({
    json: { code: 0, job_enable: true, ai_provider_list: [{
      ai_provider_id: 'mention-e2e', type: 'mention-e2e', model_id: 'mention-model',
      display_name: 'Mention E2E', available: true,
    }] },
  }))
  await page.route('**/api/v1/job/create', route => {
    const { agentId } = route.request().postDataJSON()
    creates.push(agentId)
    return route.fulfill({ json: { jobId: 'mention-' + agentId } })
  })
  await page.route(url => url.pathname.startsWith('/api/v1/job/mention-') && url.pathname.endsWith('/message'),
    route => { outgoing.push(route) })
  const copiedFile = { name: 'guide.md', path: path.join(betaDir, 'guide.md'), size: 8 }
  const copyRequests: Array<{ jobId: string; path: string }> = []
  await page.route('**/api/v1/execution-environments/copy-attachment', route => {
    copyRequests.push(route.request().postDataJSON())
    return route.fulfill({ json: copiedFile })
  })
  const quote = {
    id: 'quote-e2e', jobId: 'quoted-job', sessionId: 'quoted-session', agentId: alpha.agentId,
    agent: { id: alpha.agentId, name: 'Dispatch Alpha' }, workdir: alphaDir, title: 'Quoted conversation',
    role: 'assistant', content: 'Original group reply', timestamp: Date.now(),
  }
  let timelineMessages = [quote]
  let timelineRevision = 'mention-e2e'
  await page.route(url => url.pathname === '/api/v1/job/group-chat', route =>
    route.fulfill({ json: { messages: timelineMessages, nextCursor: '', revision: timelineRevision } }))
  await page.addInitScript((agentId) => {
    const older = { id: 'previous-workspace-prompt', ts: 1, content: 'Previous workspace message' }
    const newer = { id: 'previous-agent-prompt', ts: 2, content: 'Previous Agent message' }
    localStorage.setItem('quartet:sent_history:ws-retired', JSON.stringify([older]))
    localStorage.setItem('quartet:sent_history:' + agentId, JSON.stringify({ v: 1, items: [newer, older] }))
  }, beta.agentId)

  let releaseAgents = () => {}
  const agentsLoading = new Promise<void>(resolve => { releaseAgents = resolve })
  await page.route('**/api/v1/agent/list', async route => {
    await agentsLoading
    await route.continue()
  })

  await openAppWithAuth(page)
  const groupChat = page.getByTestId('group-chat-home')
  const composer = groupChat.getByRole('textbox', { name: 'Message' })
  const mentionList = groupChat.getByRole('listbox', { name: 'Mention an agent' })
  try {
    await composer.fill('Review @Alpha')
    await expect(groupChat.getByText('No matching agents', { exact: true })).toBeVisible()
  } finally {
    releaseAgents()
  }
  await expect(mentionList.getByRole('option', { name: /Dispatch Alpha/ })).toBeVisible()
  await composer.press('Tab')
  await composer.pressSequentially('@Beta')
  await expect(mentionList.getByRole('option', { name: /Dispatch Beta/ })).toBeVisible()
  await composer.press('Enter')
  await expect(composer).toHaveValue('Review @Dispatch Alpha @Dispatch Beta ')
  await groupChat.getByRole('combobox', { name: 'Tool target' }).selectOption(alpha.agentId)
  await composer.pressSequentially('#guide')
  const guide = page.getByRole('option', { name: /guide\.md/ })
  await expect(guide).toBeVisible()
  await guide.click()
  await expect(composer).toHaveValue('Review @Dispatch Alpha @Dispatch Beta #guide.md ')
  const fileMention = groupChat.locator('.composer-file-mention')
  await expect(fileMention).toHaveText('#guide.md')
  const fileColor = await fileMention.evaluate(element => getComputedStyle(element).color)
  await expect(groupChat.locator('.chat-input-backdrop')).not.toHaveCSS('color', fileColor)

  const send = groupChat.getByRole('button', { name: 'Send', exact: true })
  await send.click()
  const confirmation = page.getByRole('dialog', { name: 'Copy files as attachments?' })
  await expect(confirmation).toContainText('Dispatch Beta')
  await confirmation.getByRole('button', { name: 'Cancel' }).click()
  await expect(composer).toHaveValue('Review @Dispatch Alpha @Dispatch Beta #guide.md ')
  expect(creates).toHaveLength(0)
  expect(copyRequests).toHaveLength(0)
  await send.click()
  const copyAndSend = confirmation.getByRole('button', { name: 'Copy and send' })
  await copyAndSend.click()
  await expect.poll(() => outgoing.length).toBe(2)
  expect(creates.sort()).toEqual([alpha.agentId, beta.agentId].sort())
  const success = outgoing.find(route => route.request().url().includes('mention-' + alpha.agentId))!
  const failure = outgoing.find(route => route.request().url().includes('mention-' + beta.agentId))!
  const alphaBody = success.request().postDataJSON()
  const betaBody = failure.request().postDataJSON()
  expect(alphaBody.messages[0].content).toMatch(/^Review \[#guide\.md\]\(file:\/\//)
  expect(alphaBody.messages[0].fileAttachments).toEqual([])
  expect(betaBody.messages[0].content).toBe('Review guide.md')
  expect(betaBody.messages[0].fileAttachments).toEqual([copiedFile])
  expect(copyRequests).toHaveLength(1)
  expect(copyRequests[0].jobId).toBe('mention-' + beta.agentId)
  expect(await fs.realpath(copyRequests[0].path)).toBe(await fs.realpath(path.join(alphaDir, 'guide.md')))
  expect(alphaBody.clientMessageId).not.toBe(betaBody.clientMessageId)
  const alphaBubble = groupChat.locator(`[data-message-id="${alphaBody.clientMessageId}"]`)
  const betaBubble = groupChat.locator(`[data-message-id="${betaBody.clientMessageId}"]`)
  await expect(alphaBubble.getByRole('status')).toHaveText('Sending…')
  await expect(betaBubble.getByRole('status')).toHaveText('Sending…')
  await Promise.all([
    success.fulfill({ json: { clientMessageId: alphaBody.clientMessageId } }),
    failure.fulfill({ status: 503, body: 'Beta temporarily unavailable' }),
  ])
  await expect(groupChat.getByRole('alert').filter({ hasText: 'Beta temporarily unavailable' })).toContainText('Dispatch Beta')
  await expect(alphaBubble).toContainText('Review')
  await expect(betaBubble).toHaveCount(0)
  await expect(composer).toHaveValue('Review @Dispatch Alpha @Dispatch Beta #guide.md ')
  await composer.press('Enter')
  await copyAndSend.click()
  await expect.poll(() => outgoing.length).toBe(3)
  expect(copyRequests).toHaveLength(1)
  expect(outgoing[2].request().url()).toBe(failure.request().url())
  expect(outgoing[2].request().postDataJSON()).toEqual(betaBody)
  expect(creates.filter(id => id === alpha.agentId)).toHaveLength(1)
  await outgoing[2].fulfill({ json: { clientMessageId: betaBody.clientMessageId } })
  await expect(composer).toHaveValue('')
  await expect(betaBubble).toContainText('Review')
  await expect(betaBubble.getByRole('status')).toHaveCount(0)
  timelineMessages = [quote, {
    ...quote, id: betaBody.clientMessageId, jobId: 'mention-' + beta.agentId, sessionId: 'beta-session',
    agentId: beta.agentId, agent: { id: beta.agentId, name: 'Dispatch Beta' }, workdir: betaDir,
    role: 'user', content: betaBody.messages[0].content,
  }]
  timelineRevision = 'mention-e2e-reconciled'
  await expect(betaBubble).toHaveCount(1)
  await expect(betaBubble).toHaveAttribute('data-session-id', 'beta-session')
  await expect(betaBubble).toHaveCount(1)

  await composer.press('ArrowUp')
  await expect(composer).toHaveValue('Review #guide.md')
  await composer.press('ArrowUp')
  await expect(composer).toHaveValue('Previous Agent message')
  await composer.press('ArrowUp')
  await expect(composer).toHaveValue('Previous workspace message')
  await composer.press('ArrowUp')
  await expect(composer).toHaveValue('Previous workspace message')
  await composer.press('ArrowDown')
  await expect(composer).toHaveValue('Previous Agent message')
  await composer.press('ArrowDown')
  await expect(composer).toHaveValue('Review #guide.md')
  await composer.press('ArrowDown')
  await expect(composer).toHaveValue('')

  await groupChat.getByRole('button', { name: 'Presets and history' }).click()
  await groupChat.getByRole('listbox', { name: 'Presets and history' })
    .getByRole('option', { name: 'Previous workspace message' }).click()
  await expect(composer).toHaveValue('Previous workspace message')

  await composer.fill('Draft @Beta')
  await expect(mentionList.getByRole('option', { name: /Dispatch Beta/ })).toBeVisible()
  await composer.press('Enter')
  await expect(composer).toHaveValue('Draft @Dispatch Beta ')
  const reply = groupChat.locator('.group-chat-message').filter({ hasText: quote.content })
  await reply.getByRole('button', { name: 'Reply', exact: true }).click()
  const replyPreview = groupChat.getByTestId('message-reply-preview')
  await expect(replyPreview.getByText('Reply to Dispatch Alpha · Quoted conversation', { exact: true })).toBeVisible()
  await expect(replyPreview.getByText(alphaDir, { exact: true })).toBeVisible()
  await expect(replyPreview.getByText(quote.content, { exact: true })).toBeVisible()
  await expect(composer).toHaveValue('Draft ')
  await composer.fill('Quoted @Alpha')
  await expect(mentionList).toHaveCount(0)
  await expect(groupChat.getByRole('button', { name: 'Mention an agent' })).toHaveCount(0)
  await expect(composer).toHaveValue('Quoted @Alpha')

  await replyPreview.getByRole('button', { name: 'Cancel reply' }).click()
  await composer.fill('Send to the main Agent')
  await composer.press('Enter')
  await expect.poll(() => outgoing.length).toBe(4)
  expect(creates.at(-1)).toBe('agent-1')
  const mainMessage = outgoing[3].request().postDataJSON()
  expect(mainMessage.messages[0].content).toBe('Send to the main Agent')
  await outgoing[3].abort('connectionrefused')
  await expect(groupChat.getByRole('alert').filter({ hasText: 'Send could not be confirmed.' })).toContainText('/message')
  await expect(composer).toHaveValue('Send to the main Agent')
  await composer.press('Enter')
  await expect.poll(() => outgoing.length).toBe(5)
  expect(outgoing[4].request().postDataJSON()).toEqual(mainMessage)
  await outgoing[4].fulfill({ json: { clientMessageId: mainMessage.clientMessageId } })
  await expect(composer).toHaveValue('')
})

for (const scenario of ['same provider', 'switch provider', 'keep Manus configuration']) {
  test(`group chat applies a preset to a quoted reply (${scenario})`, async ({ page }) => {
    const switchProvider = scenario === 'switch provider'
    const keepManus = scenario === 'keep Manus configuration'
    const originalProviderName = keepManus ? 'Manus' : 'Original Provider'
    const quote = {
      id: 'quoted-message', jobId: 'quoted-job', sessionId: 'quoted-session', agentId: 'agent-1',
      agent: { id: 'agent-1', name: 'Main Agent' }, workdir: '/tmp', title: 'Quoted conversation',
      role: 'assistant', content: 'Original group reply', timestamp: Date.now(),
      aiProviderId: keepManus ? 'manus' : 'original-provider', modelId: 'original-model', thoughtLevel: 'low',
    }
    const preset = {
      id: 'reply-preset', name: 'Review findings', content: 'Review the findings.',
      aiProviderId: switchProvider || keepManus ? 'preset-provider' : undefined, modelId: 'preset-model', thoughtLevel: 'high',
    }
    const textOnly = { id: 'text-only', name: 'Add examples', content: 'Include examples.' }
    const aiProviders = [
      { ai_provider_id: 'preset-provider', display_name: 'Preset Provider' },
      { ai_provider_id: quote.aiProviderId, display_name: originalProviderName },
    ].map(provider => ({
      ...provider, type: provider.ai_provider_id, available: true,
      models: { currentModelId: 'original-model', availableModels: [
        { modelId: 'original-model', name: 'Original Model' }, { modelId: 'preset-model', name: 'Preset Model' },
      ] },
      thoughtLevels: { currentThoughtLevelId: 'low', availableThoughtLevels: [
        { id: 'low', name: 'Low' }, { id: 'high', name: 'High' },
      ] },
    }))
    await page.route('**/api/v1/ai-provider/list', route =>
      route.fulfill({ json: { code: 0, job_enable: true, ai_provider_list: aiProviders } }))
    await page.route('**/api/v1/ai-provider/config', route =>
      route.fulfill({ json: { code: 0, thoughtLevels: aiProviders[0].thoughtLevels } }))
    await page.route('**/api/v1/config/message-presets/global', route =>
      route.fulfill({ json: { code: 0, revision: 'test-presets', config: { messages: [preset, textOnly] } } }))
    await page.route(url => url.pathname === '/api/v1/job/group-chat', route =>
      route.fulfill({ json: { messages: [quote], nextCursor: '', revision: 'test-quote' } }))
    const messagePath = `/api/v1/job/${quote.jobId}/message`
    await page.route(`**${messagePath}`, route =>
      route.fulfill({ json: { clientMessageId: route.request().postDataJSON().clientMessageId } }))

    await openAppWithAuth(page)
    const groupChat = page.getByTestId('group-chat-home')
    await groupChat.locator('.group-chat-message').filter({ hasText: quote.content })
      .getByRole('button', { name: 'Reply', exact: true }).click()
    const composer = groupChat.getByRole('textbox', { name: 'Message' })
    const draft = 'Existing draft'
    await composer.fill(draft)
    const footer = groupChat.getByTestId('chat-input-footer')
    const modelPicker = footer.getByRole('button', { name: 'Model configuration', exact: true })
    await expect(modelPicker).toContainText(`${originalProviderName} · Original Model`)
    const library = footer.getByRole('button', { name: 'Presets and history' })
    const presets = groupChat.getByRole('listbox', { name: 'Presets and history' })
    await library.click()
    await presets.getByRole('option', { name: preset.name }).click()
    await library.click()
    await presets.getByRole('option', { name: textOnly.name }).click()
    const content = [draft, preset.content, textOnly.content].join('\n\n')
    await expect(composer).toHaveValue(content)
    await expect(groupChat.getByTestId('message-reply-preview').getByText(quote.content, { exact: true })).toBeVisible()
    const modelAndThought = keepManus ? 'Original Model · Low' : 'Preset Model · High'
    await expect(modelPicker).toHaveText(`${switchProvider ? 'Preset Provider' : originalProviderName} · ${modelAndThought}`)

    const [sent] = await Promise.all([
      page.waitForRequest(request => new URL(request.url()).pathname === messagePath && request.method() === 'POST'),
      footer.getByRole('button', { name: 'Send', exact: true }).click(),
    ])
    const payload = sent.postDataJSON()
    expect(payload).toMatchObject({
      modelId: keepManus ? quote.modelId : preset.modelId,
      acpThoughtLevel: keepManus ? quote.thoughtLevel : preset.thoughtLevel,
      messages: [{ content, replyTo: quote.id, quote: quote.content }],
    })
    expect(payload.aiProviderType).toBe(switchProvider ? preset.aiProviderId : undefined)
    expect(payload.sessionId).toBe(switchProvider ? undefined : quote.sessionId)
    expect(payload.messages[0].replyToSessionId).toBe(switchProvider ? quote.sessionId : undefined)
  })
}

test('single-session composer switches Codex accounts and sends with preset configuration', async ({ page }) => {
  const models = [
    { modelId: e2eModelID, name: 'Original Model' },
    { modelId: 'preset-model', name: 'Preset Model' },
  ]
  const providers = [
    { ai_provider_id: 'codex', type: 'codex', display_name: 'Codex' },
    { ai_provider_id: 'codebuddy', type: 'codebuddy', display_name: 'CodeBuddy' },
  ].map(provider => ({
    ...provider, available: true, model_id: e2eModelID,
    models: { currentModelId: e2eModelID, availableModels: models },
  }))
  const preset = {
    id: 'review', name: 'Review findings', content: 'Review the findings.',
    aiProviderId: 'codebuddy', modelId: 'preset-model', thoughtLevel: 'high',
  }
  const textOnly = { id: 'examples', name: 'Add examples', content: 'Include examples.' }
  await page.route('**/api/v1/ai-provider/list', route =>
    route.fulfill({ json: { code: 0, job_enable: true, ai_provider_list: providers } }))
  await page.route('**/api/v1/ai-provider/config', route => {
    const selection = route.request().postDataJSON()
    return route.fulfill({ json: {
      code: 0,
      models: { currentModelId: selection.model, availableModels: models },
      thoughtLevels: { currentThoughtLevelId: selection.thoughtLevel ?? 'high', availableThoughtLevels: [{ id: 'high', name: 'High' }] },
    } })
  })
  const currentAccount = { id: 'current-codex', name: 'Everyday', email: 'current@example.com', auth_type: 'chatgpt' }
  const account = { id: 'alternate-codex', name: 'Alternate Codex account', email: 'alternate@example.com', auth_type: 'chatgpt' }
  const window = (used_percent: number, limit_window_seconds: number) => ({
    used_percent, limit_window_seconds, reset_after_seconds: 0, reset_at: 1_800_000_000,
  })
  const codexUsage = {
    plan_type: 'plus', email: currentAccount.email, reset_credits: 0,
    primary_window: window(12, 18_000), secondary_window: window(34, 604_800),
    spend_limit: { unit: 'usd', limit: 100, used: 25 },
  }
  const enterpriseUsage = {
    plan_type: 'ent26', email: account.email, reset_credits: 2,
    primary_window: window(24, 18_000), secondary_window: window(16, 604_800),
    spend_limit: { unit: 'usd', limit: 100, used: 61, used_percent: 61, reset_at: 1_800_000_000 },
  }
  let activeCodexUsage = codexUsage
  let codeBuddyUsageReady = true
  await page.route(url => url.pathname === '/api/v1/ai-provider/usage', route => {
    const type = new URL(route.request().url()).searchParams.get('type')
    return route.fulfill({ json: {
      code: 0,
      codex: type === 'codex' ? activeCodexUsage : undefined,
      codebuddy: type === 'codebuddy' && codeBuddyUsageReady ? { cost: 25, quota: 100 } : undefined,
    } })
  })
  await page.route('**/api/v1/ai-provider/codex/accounts', route => route.fulfill({ json: {
    code: 0, revision: 'stored', live_revision: 'active', accounts: [currentAccount, account],
    current: { account: currentAccount, managed_id: currentAccount.id },
  } }))
  await page.route('**/api/v1/ai-provider/codex/accounts/current/usage?*', route =>
    route.fulfill({ json: { code: 0, usage: activeCodexUsage } }))
  await page.route(`**/api/v1/ai-provider/codex/accounts/${account.id}/usage?*`, route =>
    route.fulfill({ json: { code: 0, usage: enterpriseUsage } }))
  const activatePath = `/api/v1/ai-provider/codex/accounts/${account.id}/activate`
  await page.route(`**${activatePath}`, route => {
    activeCodexUsage = enterpriseUsage
    return route.fulfill({ json: { code: 0 } })
  })
  await page.route('**/api/v1/config/message-presets/global', route =>
    route.fulfill({ json: { code: 0, revision: 'test-presets', config: { messages: [preset, textOnly] } } }))
  const messagePath = `/api/v1/job/${e2eHandoffJobID}/message`
  await page.route(`**${messagePath}`, route => route.fulfill({
    json: { code: 0, status: 'started', clientMessageId: route.request().postDataJSON().clientMessageId },
  }))

  await openAppWithAuth(page, `/?jobId=${e2eHandoffJobID}`)
  const chat = page.getByTestId('job-chat')
  const footer = chat.getByTestId('chat-input-footer')
  const modelPicker = footer.getByRole('button', { name: 'Model configuration', exact: true })
  await expect(modelPicker).toContainText('Codex · Original Model')
  await expect(footer.locator('.codex-spending')).toHaveText(/^\$25 \/ \$100\s*25%$/)
  await expect(footer.locator('.codex-spending .usage-ring')).toHaveText('25%')
  for (const [period, amount] of [['5h', '12%'], ['7d', '34%']]) {
    const quota = footer.getByRole('button', { name: `${period} · ${amount} used` })
    await expect(quota.locator('svg text')).toHaveText(period)
    await expect(quota.locator('.usage-ring-caption')).toHaveText(amount)
  }
  const resetCredits = footer.getByRole('button', { name: /Banked resets/ })
  await expect(resetCredits).toHaveCount(0)
  const controls = footer.locator(
    '.system-stats-summary, .chat-input-context .model-tag, .chat-model-configuration > .model-tag, .usage-readings > button, .refresh-button, .chat-btn',
  )
  const frames = await controls.evaluateAll(items => items.map(item => {
    const { left, right, top, height } = item.getBoundingClientRect()
    return { left, right, centerY: top + height / 2 }
  }))
  for (const [index, frame] of frames.slice(1).entries()) {
    expect(frame.centerY).toBeCloseTo(frames[0].centerY, 0)
    expect(frame.left).toBeGreaterThanOrEqual(frames[index].right)
  }
  const planButton = footer.getByRole('button', { name: /Switch Codex account/ })
  const planBadge = planButton.locator('.usage-inline-plan')
  const amount = footer.getByRole('button', { name: /Personal spending limit/ }).locator('.codex-spending strong')
  await expect(planBadge).toHaveText('Plus')
  await expect(planBadge).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
  const tooltip = page.getByRole('tooltip')
  const hourly = /5h · 12% used · 88% left · resets at \d{2}:\d{2}/
  const weekly = /7d · 34% used · 66% left · resets at \d{2}-\d{2} \d{2}:\d{2}/
  const codexDialog = page.getByRole('dialog', { name: 'Switch Codex account' })
  const closeCodexDialog = codexDialog.getByRole('button', { name: 'Close', exact: true })

  await planBadge.hover()
  await expect(tooltip).toContainText(hourly)
  await expect(tooltip).toContainText(weekly)
  await expect(codexDialog).toBeHidden()
  await planBadge.click()
  await expect(codexDialog).toBeVisible()
  await expect(tooltip).toBeHidden()
  await closeCodexDialog.click()

  for (const details of [hourly, weekly]) {
    const indicator = footer.getByRole('button', { name: details })
    await indicator.hover()
    await expect(tooltip).toContainText(details)
    await indicator.click()
    await page.mouse.move(0, 0)
    await expect(tooltip).toContainText(details)
    await indicator.press('Escape')
  }
  await amount.hover()
  await expect(tooltip).toContainText('$25.00 / $100.00 used')
  await amount.click()
  await expect(codexDialog.getByRole('heading', { name: 'Local · Current account' })).toBeVisible()
  await expect(codexDialog.getByRole('heading', { name: 'Other saved accounts' })).toBeVisible()
  await expect(codexDialog.locator('[aria-current="true"]')).toHaveText(/Everyday.*current@example.com.*Plus/)
  await expect(codexDialog.getByText('5h 12%', { exact: true })).toBeVisible()
  await expect(codexDialog.getByRole('button', { name: hourly }).getByText(/^resets at \d{2}:\d{2}$/)).toBeVisible()
  await expect(codexDialog.getByRole('button', { name: weekly }).getByText(/^resets at \d{2}-\d{2} \d{2}:\d{2}$/)).toBeVisible()
  await expect(codexDialog.getByText('Banked resets · 0', { exact: true })).toBeVisible()
  await expect(codexDialog.getByRole('button', { name: /Alternate Codex account.*Enterprise/ })).toBeVisible()
  await expect(codexDialog.getByRole('button', { name: /^5h · resets at/ }).getByText(/^resets at \d{2}:\d{2}$/)).toBeVisible()
  await expect(codexDialog.getByText('Banked resets · 2', { exact: true })).toBeVisible()
  await expect(codexDialog.getByText('$61.00 / $100.00', { exact: true })).toBeVisible()
  await expect(codexDialog.getByText(/\$39\.00 left · resets at \d{2}-\d{2} \d{2}:\d{2}/)).toBeVisible()
  await expect(codexDialog.getByText(/(?:24|16|61)%/)).toHaveCount(0)
  const activated = page.waitForRequest(request => new URL(request.url()).pathname === activatePath && request.method() === 'POST')
  await codexDialog.getByRole('button', { name: account.name }).click()
  expect((await activated).postDataJSON()).toMatchObject({ revision: 'stored', live_revision: 'active' })
  await expect(codexDialog).toBeHidden()
  await expect(planBadge).toHaveText('Enterprise')
  await expect(resetCredits).toHaveCount(0)
  await expect(footer.locator('.codex-spending')).toHaveText('$61 / $100')
  const [planBox, spendBox] = await Promise.all([
    planButton.boundingBox(),
    footer.locator('.codex-spending').boundingBox(),
  ])
  expect(spendBox!.x).toBeGreaterThanOrEqual(planBox!.x + planBox!.width)
  expect(spendBox!.y + spendBox!.height / 2).toBeCloseTo(planBox!.y + planBox!.height / 2, 0)
  await expect(footer.locator('.usage-ring')).toHaveCount(0)
  for (const control of [planBadge, amount]) {
    await control.hover()
    await expect(tooltip).toContainText('$61.00 / $100.00 used')
    await control.click()
    await expect(codexDialog).toBeVisible()
    await expect(tooltip).toBeHidden()
    await closeCodexDialog.click()
  }

  const composer = chat.getByTestId('chat-input')
  await composer.fill('Existing draft')
  const library = footer.getByRole('button', { name: 'Presets and history' })
  const presets = chat.getByRole('listbox', { name: 'Presets and history' })
  await library.click()
  const preview = page.waitForRequest(request => request.url().endsWith('/ai-provider/config') &&
    request.postDataJSON()?.target === 'thoughtLevel')
  await presets.getByRole('option', { name: preset.name }).click()
  const configuration = (await preview).postDataJSON()
  expect(configuration).toMatchObject({ aiProviderType: 'codebuddy', model: 'preset-model', thoughtLevel: 'high' })
  expect(configuration.sessionId).toBeUndefined()
  await expect(modelPicker).toHaveText('CodeBuddy · Preset Model · High')
  const codeBuddyQuota = footer.locator('[data-testid="ai-provider-usage-card"][data-provider="codebuddy"]')
  const refreshUsage = codeBuddyQuota.getByRole('button', { name: 'Refresh', exact: true })
  await expect(codeBuddyQuota.getByTestId('codebuddy-usage')).toHaveText(/¥25\s*\/\s*¥100/)
  codeBuddyUsageReady = false
  await refreshUsage.click()
  await expect(codeBuddyQuota).toHaveCount(0)
  await expect(footer.getByRole('button', { name: 'Refresh', exact: true })).toHaveCount(0)
  await expect(library).toHaveText('')
  await library.click()
  await presets.getByRole('option', { name: textOnly.name }).click()
  const content = ['Existing draft', preset.content, textOnly.content].join('\n\n')
  await expect(composer).toHaveValue(content)

  const sent = page.waitForRequest(request => new URL(request.url()).pathname === messagePath && request.method() === 'POST')
  await footer.getByTestId('chat-send-button').click()
  expect((await sent).postDataJSON()).toMatchObject({
    aiProviderType: 'codebuddy', modelId: 'preset-model', acpThoughtLevel: 'high', messages: [{ content }],
  })
})

test('running sessions reveal home replies and conversation links open the Job', async ({ page }) => {
  const session = {
    jobId: e2ePagedHistoryJobID,
    sessionId: e2ePagedHistorySessionID,
    agentId: 'agent-1',
    agent: { id: 'agent-1', name: 'Main Agent' },
    title: 'E2E Group Session',
    startedAt: Date.now(),
  }
  const reply = {
    ...session, id: 'group-chat-running-reply', role: 'assistant', state: 'streaming',
    content: 'Group chat active reply', timestamp: session.startedAt, replying: true,
  }
  const otherSession = { ...session, jobId: 'another-job', sessionId: 'another-session', title: 'E2E Other Session' }
  const otherReply = { ...reply, ...otherSession, id: 'other-reply', content: 'Other active reply' }
  const recentMessages = Array.from({ length: 85 }, (_, index) => ({
    ...session, id: `recent-${index}`, role: 'user', content: `Recent message ${index}`,
    timestamp: session.startedAt + index + 1,
  }))
  await page.route(requestUrl => requestUrl.pathname === '/api/v1/job/group-chat', route => {
    const requestedJobId = new URL(route.request().url()).searchParams.get('runningJobId')
    return route.fulfill({ json: {
      messages: requestedJobId === otherSession.jobId ? [otherReply] : [reply, ...recentMessages],
      runningSessions: [session, otherSession],
      nextCursor: '',
      revision: 'group-chat-link-fixture',
    } })
  })

  await openAppWithAuth(page)
  const homeUrl = page.url()
  const url = new URL(`/?jobId=${session.jobId}`, homeUrl).href
  const runningSessions = page.getByTestId('running-chat-sessions')
  const userRow = page.getByRole('article').filter({ hasText: 'Recent message 84' })
  await expect(userRow.getByText(session.title, { exact: true })).toBeVisible()
  const replyRow = page.getByRole('article').filter({ hasText: reply.content })
  await expect(replyRow).toHaveCount(0)
  await runningSessions.getByRole('button', { name: /E2E Group Session/ }).click()
  await expect(page).toHaveURL(homeUrl)
  await expect(replyRow).toBeInViewport()
  await expect(replyRow.getByText(session.title, { exact: true })).toBeVisible()
  await expect(replyRow).toBeFocused()
  const conversationLink = replyRow.getByRole('link', { name: 'Open conversation' })
  await expect(conversationLink).toHaveAttribute('title', session.title)
  await expect(conversationLink).toHaveAttribute('href', url)

  const [conversation] = await Promise.all([
    page.waitForEvent('popup'),
    conversationLink.click(),
  ])
  await expect(conversation).toHaveURL(url)
  await expect(conversation.getByText(e2ePagedHistoryLastAnswer, { exact: true })).toBeVisible()
  await expect(conversation.getByTestId('job-chat-header').getByTestId('job-agent-control')).toHaveAccessibleName('Main Agent')

  await conversation.reload()
  await expect(conversation).toHaveURL(url)
  await expect(conversation.getByText(e2ePagedHistoryLastAnswer, { exact: true })).toBeVisible()
  await conversation.getByRole('button', { name: 'Back to home' }).click()
  await expect(conversation).toHaveURL(homeUrl)
  await expectAgentReady(conversation)
  await conversation.close()
  await expectAgentReady(page)

  await runningSessions.getByRole('button', { name: 'View all' }).click()
  const allSessions = page.getByRole('dialog', { name: 'Running conversations' })
  await allSessions.getByRole('button', { name: otherSession.title }).click()
  const otherReplyRow = page.getByRole('article').filter({ hasText: otherReply.content })
  await expect(allSessions).toHaveCount(0)
  await expect(page).toHaveURL(homeUrl)
  await expect(otherReplyRow).toBeInViewport()
  await expect(otherReplyRow.getByText(otherSession.title, { exact: true })).toBeVisible()
  await expect(otherReplyRow).toBeFocused()

  await page.getByTestId('task-list-button').click()
  await page.getByRole('dialog', { name: 'Task list' }).getByRole('link', { name: 'E2E Paged History Job' }).click()
  await expect(page).toHaveURL(url)
  await expect(page.getByTestId('job-chat')).toHaveAttribute('data-job-id', session.jobId)
  await expect(page.getByText(e2ePagedHistoryLastAnswer, { exact: true })).toBeVisible()
})

test('Codex queue status replaces the running card and opens the conversation', async ({ page }) => {
  const session = {
    jobId: e2ePagedHistoryJobID,
    sessionId: e2ePagedHistorySessionID,
    agentId: 'agent-1',
    agent: { id: 'agent-1', name: 'Main Agent' },
    mode: 'interactive',
    status: 'running',
    title: 'Codex conversation',
    startedAt: Date.now() - 1000,
  }
  const scheduled = { ...session, jobId: 'scheduled-job', scheduleId: 'test-schedule', title: 'Scheduled conversation' }
  let waitReason: 'quota_waiting' | 'quota_account_waiting' | 'quota_dispatch_waiting' | undefined
  await page.route(`**/api/v1/job/${session.jobId}/message-queue`, route => route.fulfill({ json: {
    queue: {
      jobId: session.jobId, version: 1, items: [{
        id: 'waiting-message', state: 'queued', createdAt: session.startedAt,
        messages: [{ role: 'user', content: 'Queued conversation message' }],
        wait: { reason: 'quota_dispatch_waiting' },
      }],
    },
  } }))
  await page.route(url => url.pathname === '/api/v1/job/group-chat', route => route.fulfill({ json: {
    messages: [],
    runningSessions: waitReason
      ? [{ ...session, sessionId: '', status: 'pending', startedAt: 0, waitReason }]
      : [scheduled, session],
    nextCursor: '',
    revision: waitReason ?? 'running',
  } }))

  await openAppWithAuth(page)
  const bar = page.getByTestId('running-chat-sessions')
  const card = bar.getByRole('button', { name: /Codex conversation/ })
  const viewAll = bar.getByRole('button', { name: /^View all/ })
  await expect(card).toBeVisible()
  await expect(bar.getByText(scheduled.title, { exact: true })).toBeVisible()
  await expect(viewAll).toBeVisible()

  waitReason = 'quota_waiting'
  await expect(card.getByText('Queued for Codex quota', { exact: true })).toBeVisible()
  await expect(card).toHaveCount(1)
  await expect(bar.getByRole('checkbox')).toHaveCount(0)
  await expect(bar.getByText('Ended', { exact: true })).toHaveCount(0)
  await expect(bar.getByText(scheduled.title, { exact: true })).toHaveCount(0)
  await expect(viewAll).toHaveCount(0)

  waitReason = 'quota_account_waiting'
  await expect(card.getByText('Queued for original Codex account', { exact: true })).toBeVisible({ timeout: 8000 })
  waitReason = 'quota_dispatch_waiting'
  await expect(card.getByText('Queued for dispatch', { exact: true })).toBeVisible({ timeout: 8000 })

  await card.click()
  await expect(page.getByTestId('job-chat')).toHaveAttribute('data-job-id', session.jobId)
  const queuedMessage = page.getByTestId('chat-queued-item').filter({ hasText: 'Queued conversation message' })
  await expect(queuedMessage).toBeFocused()
  await expect.poll(() => queuedMessage.evaluate(element => element.getAnimations().length)).toBe(1)
  await expect.poll(() => queuedMessage.evaluate(element => element.getAnimations().length)).toBe(0)
})

for (const card of [
  { title: 'Scheduled conversation', status: 'running', scheduleId: 'test-schedule' },
  { title: 'Completed conversation outside the home timeline', completionVersion: 1 },
]) {
  test(`home card focuses the reply in the job detail for ${card.title}`, async ({ page }) => {
    const session = {
      ...card,
      jobId: e2ePagedHistoryJobID, sessionId: e2ePagedHistorySessionID,
      agentId: 'agent-1', agent: { id: 'agent-1', name: 'Main Agent' },
      mode: 'interactive', startedAt: Date.now() - 1000,
    }
    await page.route(url => url.pathname === '/api/v1/job/group-chat', route => route.fulfill({ json: {
      messages: [], nextCursor: '', revision: 'job-detail-focus',
      ...(card.completionVersion ? { endedSessions: [session] } : { runningSessions: [session] }),
    } }))

    await openAppWithAuth(page)
    await page.getByTestId('running-chat-sessions').getByRole('button', { name: new RegExp(card.title) }).click()
    await expect(page.getByTestId('job-chat')).toHaveAttribute('data-job-id', session.jobId)
    const reply = page.getByTestId('message-item').filter({ hasText: e2ePagedHistoryLastAnswer })
    await expect(reply).toBeFocused()
    await expect.poll(() => reply.evaluate(element => element.getAnimations().length)).toBe(1)
    await expect.poll(() => reply.evaluate(element => element.getAnimations().length)).toBe(0)
  })
}

test('auth gate asks for credentials when the session cookie is absent', async ({ page }) => {
  await page.context().clearCookies()
  await page.goto('/')

  await expect(page.getByTestId('auth-gate')).toHaveAttribute('data-stage', 'login')
  await expect(page.getByTestId('auth-gate-submit-button')).toBeDisabled()

  await page.getByTestId('auth-gate-username').fill(e2eUsername)
  await page.getByTestId('auth-gate-password').fill(e2ePassword)
  await expect(page.getByTestId('auth-gate-submit-button')).toBeEnabled()
  await page.getByTestId('auth-gate-submit-button').click()

  await expectAgentReady(page)
  await expect.poll(async () => (await page.context().cookies()).some((cookie) => cookie.name === 'quartet_session')).toBe(true)
})

test('auth gate rejects a wrong password and recovers with valid credentials', async ({ page }) => {
  await page.context().clearCookies()
  await page.goto('/')
  await expect(page.getByTestId('auth-gate')).toHaveAttribute('data-stage', 'login')
  await page.getByTestId('auth-gate-username').fill(e2eUsername)
  await page.getByTestId('auth-gate-password').fill('wrong-password1')
  await page.getByTestId('auth-gate-submit-button').click()
  await expect(page.getByText(/invalid username or password/)).toBeVisible()
  await page.getByTestId('auth-gate-password').fill(e2ePassword)
  await page.getByTestId('auth-gate-submit-button').click()
  await expectAgentReady(page)
  await installE2EAuthCookie(page)
})

test('private APIs require the session cookie and CSRF token', async ({ request }) => {
  const unauthenticated = await request.get('/api/v1/auth/me', {
    headers: { Cookie: '', 'X-CSRF-Token': '' },
  })
  expect(unauthenticated.status()).toBe(401)
  expect(await unauthenticated.text()).toContain('authentication required')

  const missingCSRF = await request.post('/api/v1/auth/logout', {
    headers: { 'X-CSRF-Token': '' },
  })
  expect(missingCSRF.status()).toBe(403)
  expect(await missingCSRF.text()).toContain('invalid CSRF token')

  const legacyHeader = await request.get('/api/v1/auth/me', {
    headers: { Cookie: '', 'X-CSRF-Token': '', 'X-AI_PROVIDER-AUTH': 'legacy-token-must-not-work' },
  })
  expect(legacyHeader.status()).toBe(401)
})

test('legacy Loop job creation and control routes stay removed', async ({ request }) => {
  const headers = e2eAuthHeaders()
  const create = await request.post('/api/v1/job/create', {
    headers,
    data: { aiProviderType: e2eAIProviderType, modelId: MODEL_ID, agentId: 'agent-1', mode: 'loop' },
  })
  expect(create.status()).toBe(400)
  expect(await create.text()).toContain('mode must be interactive')

  const interactive = await createInteractiveJob(request)
  const start = await request.post(`/api/v1/job/${interactive.jobId}/start`, { headers })
  expect(start.status()).toBe(404)

  const templates = await request.get('/api/v1/template/list', { headers })
  expect(templates.status()).toBe(404)
})

test('RBAC applies immediately through forced password change and logout', async ({ request }) => {
  const suffix = Date.now().toString(36)
  const username = `viewer-${suffix}`
  const temporaryPassword = `temporary-${suffix}-1`
  const permanentPassword = `permanent-${suffix}-2`

  const createRole = await request.post('/api/v1/roles', {
    data: {
      name: `Agent reader ${suffix}`,
      description: 'E2E agent-only role',
      permissions: ['agent.read'],
    },
  })
  expect(createRole.ok(), await createRole.text()).toBeTruthy()
  const createdRole = (await createRole.json()).role as { id: string; version: number }
  const roleID = createdRole.id

  const createUser = await request.post('/api/v1/users', {
    data: { username, displayName: username, password: temporaryPassword, roleIds: [roleID] },
  })
  expect(createUser.ok(), await createUser.text()).toBeTruthy()
  const userID = (await createUser.json()).user.id as string

  const login = await request.post('/api/v1/auth/login', {
    data: { username, password: temporaryPassword },
  })
  expect(login.ok(), await login.text()).toBeTruthy()
  const loginPrincipal = await login.json() as { csrfToken: string; user: { mustChangePassword: boolean } }
  expect(loginPrincipal.user.mustChangePassword).toBe(true)
  const loginCookie = login.headers()['set-cookie']?.match(/quartet_session=([^;]+)/)?.[1]
  expect(loginCookie).toBeTruthy()

  const temporaryHeaders = {
    Cookie: `quartet_session=${loginCookie}`,
    'X-CSRF-Token': loginPrincipal.csrfToken,
  }
  const blockedBeforePasswordChange = await request.get('/api/v1/agent/list', { headers: temporaryHeaders })
  expect(blockedBeforePasswordChange.status()).toBe(403)
  expect(await blockedBeforePasswordChange.text()).toContain('password change required')

  const changePassword = await request.put('/api/v1/auth/password', {
    headers: temporaryHeaders,
    data: { currentPassword: temporaryPassword, newPassword: permanentPassword },
  })
  expect(changePassword.ok(), await changePassword.text()).toBeTruthy()
  const principal = await changePassword.json() as { csrfToken: string; user: { mustChangePassword: boolean } }
  expect(principal.user.mustChangePassword).toBe(false)
  const sessionCookie = changePassword.headers()['set-cookie']?.match(/quartet_session=([^;]+)/)?.[1]
  expect(sessionCookie).toBeTruthy()
  const userHeaders = { Cookie: `quartet_session=${sessionCookie}`, 'X-CSRF-Token': principal.csrfToken }

  expect((await request.get('/api/v1/agent/list', { headers: userHeaders })).ok()).toBe(true)
  const deniedJobs = await request.get('/api/v1/job/list', { headers: userHeaders })
  expect(deniedJobs.status()).toBe(403)
  expect(await deniedJobs.text()).toContain('job.read is required')

  const updateRole = await request.put(`/api/v1/roles/${roleID}`, {
    data: {
      version: createdRole.version,
      name: `Agent reader ${suffix}`,
      description: 'E2E agent and job reader role',
      permissions: ['job.read', 'agent.read'],
    },
  })
  expect(updateRole.ok(), await updateRole.text()).toBeTruthy()
  expect((await request.get('/api/v1/job/list', { headers: userHeaders })).ok()).toBe(true)

  expect((await request.post('/api/v1/auth/logout', { headers: userHeaders })).ok()).toBe(true)
  expect((await request.get('/api/v1/auth/me', { headers: userHeaders })).status()).toBe(401)

  const relogin = await request.post('/api/v1/auth/login', { data: { username, password: permanentPassword } })
  expect(relogin.ok(), await relogin.text()).toBeTruthy()
  const reloginPrincipal = await relogin.json() as { csrfToken: string }
  const reloginCookie = relogin.headers()['set-cookie']?.match(/quartet_session=([^;]+)/)?.[1]
  expect(reloginCookie).toBeTruthy()
  const reloginHeaders = { Cookie: `quartet_session=${reloginCookie}`, 'X-CSRF-Token': reloginPrincipal.csrfToken }

  const currentUser = await request.get(`/api/v1/users/${userID}`)
  expect(currentUser.ok(), await currentUser.text()).toBeTruthy()
  const currentVersion = (await currentUser.json()).user.version as number
  expect((await request.put(`/api/v1/users/${userID}`, { data: { version: currentVersion, status: 'disabled' } })).ok()).toBe(true)
  expect((await request.get('/api/v1/auth/me', { headers: reloginHeaders })).status()).toBe(401)

  const disabledUser = await request.get(`/api/v1/users/${userID}`)
  expect(disabledUser.ok(), await disabledUser.text()).toBeTruthy()
  const disabledVersion = (await disabledUser.json()).user.version as number
  expect((await request.delete(`/api/v1/users/${userID}`, { data: { version: disabledVersion } })).ok()).toBe(true)
  expect((await request.get(`/api/v1/users/${userID}`)).status()).toBe(404)
  const updatedRoleVersion = (await updateRole.json()).role.version as number
  expect((await request.delete(`/api/v1/roles/${roleID}`, { data: { version: updatedRoleVersion } })).ok()).toBe(true)
})

test('admin can create a role and user in the UI and the user completes forced password change', async ({ page, request }) => {
  const suffix = Date.now().toString(36)
  const roleName = `Browser Reader ${suffix}`
  const username = `browser-${suffix}`
  const temporaryPassword = `temporary-${suffix}-1`
  const permanentPassword = `permanent-${suffix}-2`

  await openAppWithAuth(page)
  await page.getByTestId('settings-open-button').click()
  await expect(page.locator('[data-settings-tab="roles"]')).toHaveCount(0)
  await expect(page.locator('[data-settings-tab="users"]')).toHaveCount(0)
  await page.locator('[data-settings-tab="account"]').click()
  await expect(page.locator('[data-settings-subtab="account"]')).toBeVisible()
  await expect(page.locator('[data-settings-subtab="general"]')).toBeVisible()
  await expect(page.locator('[data-settings-subtab="roles"]')).toBeVisible()
  await expect(page.locator('[data-settings-subtab="users"]')).toBeVisible()
  await page.locator('[data-settings-subtab="roles"]').click()
  await page.getByTestId('role-name-input').fill(roleName)
  await page.locator('[data-permission-id="agent.read"]').check()
  const roleCreated = page.waitForResponse((response) =>
    response.request().method() === 'POST' && new URL(response.url()).pathname === '/api/v1/roles',
  )
  await page.getByTestId('role-save-button').click()
  expect((await roleCreated).ok()).toBe(true)
  await expect(page.locator('.auth-admin-list button').filter({ hasText: roleName })).toBeVisible()

  await page.locator('[data-settings-subtab="users"]').click()
  await page.getByTestId('user-username-input').fill(username)
  await page.getByTestId('user-display-name-input').fill(`Browser user ${suffix}`)
  await page.getByTestId('user-password-input').fill(temporaryPassword)
  await page.locator('[data-role-id="member"]').uncheck()
  const rolesResponse = await request.get('/api/v1/roles')
  expect(rolesResponse.ok(), await rolesResponse.text()).toBeTruthy()
  const browserRole = ((await rolesResponse.json()).roles as Array<{ id: string; name: string }>).find((role) => role.name === roleName)
  expect(browserRole).toBeTruthy()
  await page.locator(`[data-role-id="${browserRole!.id}"]`).check()
  const userCreated = page.waitForResponse((response) =>
    response.request().method() === 'POST' && new URL(response.url()).pathname === '/api/v1/users',
  )
  await page.getByTestId('user-create-button').click()
  expect((await userCreated).ok()).toBe(true)
  await expect(page.locator('.auth-admin-list button').filter({ hasText: username })).toBeVisible()

  await page.locator('[data-settings-subtab="roles"]').click()
  await expect(page.locator('.auth-admin-list button').filter({ hasText: roleName })).toContainText('1 user')

  await page.context().clearCookies()
  await page.reload()
  await expect(page.getByTestId('auth-gate')).toHaveAttribute('data-stage', 'login')

  await page.getByTestId('auth-gate-username').fill(username)
  await page.getByTestId('auth-gate-password').fill(temporaryPassword)
  await page.getByTestId('auth-gate-submit-button').click()
  await expect(page.getByTestId('auth-gate')).toHaveAttribute('data-stage', 'changePassword')
  await page.getByTestId('auth-gate-current-password').fill(temporaryPassword)
  await page.getByTestId('auth-gate-new-password').fill(permanentPassword)
  await page.getByTestId('auth-gate-change-password').click()
  await expectAgentReady(page)

  await page.getByTestId('settings-open-button').click()
  await expect(page.locator('[data-settings-tab="account"]')).toBeVisible()
  await expect(page.locator('[data-settings-tab="users"]')).toHaveCount(0)
  await expect(page.locator('[data-settings-tab="roles"]')).toHaveCount(0)
  await page.locator('[data-settings-tab="account"]').click()
  await expect(page.locator('[data-settings-subtab="account"]')).toBeVisible()
  await expect(page.locator('[data-settings-subtab="general"]')).toHaveCount(0)
  await expect(page.locator('[data-settings-subtab="users"]')).toHaveCount(0)
  await expect(page.locator('[data-settings-subtab="roles"]')).toHaveCount(0)
  await expect(page.getByTestId('settings-content').getByRole('button', { name: 'Sign out' })).toHaveCount(0)
  const signOut = page.getByTestId('settings-modal').locator('footer').getByRole('button', { name: 'Sign out' })
  const signOutDialog = page.getByRole('dialog', { name: 'Sign out of Sophia?' })
  await signOut.click()
  await signOutDialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(signOut).toBeVisible()
  await signOut.click()
  await signOutDialog.getByRole('button', { name: 'Sign out' }).click()
  await expect(page.getByTestId('auth-gate')).toHaveAttribute('data-stage', 'login')

  // The browser and API fixtures start with the same administrator session.
  // Logging out through the UI correctly revokes it, so obtain a fresh admin
  // session for fixture cleanup instead of weakening the logout assertion.
  const adminLogin = await request.post('/api/v1/auth/login', {
    data: { username: e2eUsername, password: e2ePassword },
  })
  expect(adminLogin.ok(), await adminLogin.text()).toBeTruthy()
  const adminPrincipal = await adminLogin.json() as { csrfToken: string }
  const adminCookie = adminLogin.headers()['set-cookie']?.match(/quartet_session=([^;]+)/)?.[1]
  expect(adminCookie).toBeTruthy()
  const adminHeaders = { Cookie: `quartet_session=${adminCookie}`, 'X-CSRF-Token': adminPrincipal.csrfToken }

  const users = await request.get('/api/v1/users', { headers: adminHeaders })
  expect(users.ok(), await users.text()).toBeTruthy()
  const user = ((await users.json()).users as Array<{ id: string; username: string; version: number }>).find((item) => item.username === username)
  expect(user).toBeTruthy()
  expect((await request.delete(`/api/v1/users/${user!.id}`, { headers: adminHeaders, data: { version: user!.version } })).ok()).toBe(true)
  const roles = await request.get('/api/v1/roles', { headers: adminHeaders })
  expect(roles.ok(), await roles.text()).toBeTruthy()
  const role = ((await roles.json()).roles as Array<{ id: string; name: string; version: number }>).find((item) => item.name === roleName)
  expect(role).toBeTruthy()
  expect((await request.delete(`/api/v1/roles/${role!.id}`, { headers: adminHeaders, data: { version: role!.version } })).ok()).toBe(true)
})

test('auth gate shows probe failure and retry can recover in a real browser', async ({ page }) => {
  // React StrictMode may run the mount effect twice in development. Fail the
  // first two health probes so the gate remains on the probe-failed branch
  // until the user-visible Retry action is clicked.
  let remainingFailedHealthProbes = 2
  await page.route('**/api/v1/health', async (route) => {
    if (remainingFailedHealthProbes > 0) {
      remainingFailedHealthProbes -= 1
      await route.fulfill({
        status: 503,
        contentType: 'application/json',
        body: JSON.stringify({ error: 'e2e injected health probe failure' }),
      })
      return
    }
    await route.fallback()
  })

  await page.addInitScript(() => {
    localStorage.setItem('quartet-language', 'en')
  })

  await page.goto('/')

  await expect(page.getByTestId('auth-gate')).toHaveAttribute('data-stage', 'probeFailed')
  await expect(page.getByTestId('auth-gate-retry-button')).toBeVisible()

  await page.getByTestId('auth-gate-retry-button').click()

  await expectAgentReady(page)
})

test('the mobile home header opens settings without resizing the page', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const { promise: settingsModuleReady, resolve: releaseSettingsModule } = Promise.withResolvers<void>()
  await page.route(url => url.pathname.endsWith('/settings/GeneralSettings.tsx'), async (route) => {
    await settingsModuleReady
    await route.continue()
  })

  await openAppWithAuth(page)
  const menu = page.getByRole('button', { name: 'Open navigation' })
  const drawer = page.getByRole('dialog', { name: 'Main navigation' })
  const settingsButton = page.getByTestId('settings-open-button')
  const modal = page.getByTestId('settings-modal')
  const agent = page.locator('.app-main')
  await expectAgentReady(page)
  await expect(page.getByTestId('home-header')).toHaveCount(0)
  const [menuBounds, timelineBounds] = await Promise.all([
    menu.boundingBox(), page.getByTestId('group-chat-home').getByRole('region', { name: 'Message', exact: true }).boundingBox(),
  ])
  expect(timelineBounds!.y).toBeGreaterThanOrEqual(menuBounds!.y + menuBounds!.height)
  const agentBounds = await agent.boundingBox()
  await expect(settingsButton).toBeVisible()
  await menu.click()
  await expect(drawer.getByRole('button', { name: 'Close navigation' })).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(drawer).toBeHidden()
  await expect(menu).toBeFocused()

  await menu.click()
  await drawer.getByRole('button', { name: 'Timer management' }).click()
  await expect(drawer).toBeHidden()
  await expect(page).toHaveURL(/view=timers/)
  await menu.click()
  await expect(drawer.getByRole('button', { name: 'Timer management' })).toHaveAttribute('aria-current', 'page')
  await drawer.getByRole('button', { name: 'Group chat' }).click()
  await expect(page.getByTestId('group-chat-home')).toBeVisible()

  try {
    await settingsButton.click()
    await expect(drawer).toBeHidden()
    await expect(modal.getByRole('status')).toHaveText('Loading...')
    expect(await agent.boundingBox()).toEqual(agentBounds)

    await modal.getByTestId('settings-close-button').click()
    await expect(modal).toHaveCount(0)
    await expect(settingsButton).toBeFocused()
  } finally {
    releaseSettingsModule()
  }

  await settingsButton.click()
  await expect(modal.getByTestId('settings-language-select')).toBeVisible()
  expect(await agent.boundingBox()).toEqual(agentBounds)
})

test('switches language from settings in real browser', async ({ page, request }) => {
  await openAppWithAuth(page)

  await page.getByTestId('settings-open-button').click()
  const settings = page.getByTestId('settings-modal')
  await expect(settings).toBeVisible()
  await expect(settings.getByRole('button', { name: 'AI Providers', exact: true })).toBeVisible()
  await expect(page.getByTestId('settings-content')).toHaveAttribute('data-active-tab', 'general')
  await expect(page.getByTestId('settings-language-select')).toHaveValue('en')

  try {
    const [saved] = await Promise.all([
      page.waitForResponse(response => response.url().endsWith('/api/v1/config/settings/language')),
      page.getByTestId('settings-language-select').selectOption('zh'),
    ])
    expect(saved.ok(), await saved.text()).toBe(true)

    await expect(page.getByTestId('settings-modal')).toContainText('设置')
    await expect(settings.getByRole('button', { name: 'AI 提供商', exact: true })).toBeVisible()
    await expect(page.getByTestId('settings-content')).toContainText('用户配置')
    await expect(page.getByTestId('settings-language-select')).toHaveValue('zh')
    await expect(page.locator('html')).toHaveAttribute('lang', 'zh')
    await expect.poll(async () => page.evaluate(() => localStorage.getItem('quartet-language'))).toBe('zh')

    await expect(page.locator('[data-settings-tab="lark"]')).toHaveCount(0)
    await expect(page.locator('[data-settings-tab="wechat"]')).toHaveCount(0)
    await page.locator('[data-settings-tab="notifications"]').click()
    await expect(settings.getByRole('tablist', { name: '通知与集成' }).getByRole('tab')).toHaveText([
      'APNs 推送', 'Lark 配置', '微信配置', 'Shell 通知',
    ])
    await expect(page.getByTestId('settings-content')).toHaveAttribute('data-active-tab', 'apns')
    await page.locator('[data-settings-subtab="wechat"]').click()
    await expect(page.getByTestId('settings-content')).toHaveAttribute('data-active-tab', 'wechat')
    await expect(page.getByTestId('settings-modal').locator('footer').getByRole('button', { name: '退出登录' })).toBeVisible()
  } finally {
    const restored = await request.put('/api/v1/config/settings/language', { data: { language: 'en' } })
    expect(restored.ok(), await restored.text()).toBe(true)
  }
})

test('keeps composing text and does not send when Enter is pressed during IME composition', async ({ page }) => {
  let createJobRequests = 0
  await page.route('**/api/v1/job/create', async (route) => {
    createJobRequests += 1
    await route.fulfill({
      status: 500,
      contentType: 'application/json',
      body: JSON.stringify({ error: 'chat input IME composition test should not create a job' }),
    })
  })

  await openAppWithAuth(page)

  await showNewConversation(page)
  const input = page.getByRole('textbox', { name: /ask anything/i })
  await input.fill('拼')
  await input.focus()
  await input.dispatchEvent('compositionstart', { data: '拼' })
  await input.dispatchEvent('compositionupdate', { data: '拼' })
  await input.dispatchEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 229, which: 229, isComposing: true })

  await expect(input).toHaveValue('拼')
  await expect.poll(() => createJobRequests).toBe(0)

  await input.dispatchEvent('compositionend', { data: '拼' })
  await page.keyboard.press('Enter')
  await expect.poll(() => createJobRequests).toBe(1)
})

test('sidebar tools stay available while switching pages and jobs', async ({ page, request }, testInfo) => {
  // Create real jobs through the business API; ordering is by creation time.
  const first = await createInteractiveJob(request, 'agent-1', 'E2E Real Job One')
  const second = await createInteractiveJob(request, 'agent-1', 'E2E Real Job Two')
  const workdir = testInfo.outputPath('task-list-agent')
  await fs.mkdir(workdir, { recursive: true })
  const agent = await createAgent(request, 'E2E Task List Agent', workdir)
  const other = await createInteractiveJob(request, agent.agentId, 'E2E Other Agent Job')

  await openAppWithAuth(page, '/?agentId=agent-1')
  await showNewConversation(page)
  const trigger = page.getByTestId('task-list-button')
  const dialog = page.getByRole('dialog', { name: 'Task list' })
  await expect(dialog).toBeHidden()
  await trigger.click()
  await expect(dialog).toBeVisible()
  await expect(dialog.locator('.system-stats-summary, .connection-indicator')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await expect(trigger).toBeFocused()
  await trigger.click()
  await dialog.getByRole('combobox', { name: 'Filter by agent' }).selectOption('agent-1')
  const history = page.getByTestId('home-job-history')
  await expect(history).toBeVisible()
  const rows = history.locator('.home-job-history-rows').first()
  await expect(rows).toHaveCSS('grid-template-columns', /^[\d.]+px [\d.]+px$/)

  for (const job of [first, second]) {
    const item = page.locator(`[data-testid="home-job-history-row"][data-job-id="${job.jobId}"]`)
    await expect(item).toBeVisible()
    await expect(item.getByRole('link')).toHaveAttribute('href', new RegExp(`jobId=${job.jobId}(?:&|$)`))
    await expect(item.getByRole('link')).not.toHaveAttribute('href', /[?&]agentId=/)
    await expect(item.locator('.home-job-history-row-status-icon')).toBeVisible()
  }

  await page.setViewportSize({ width: 390, height: 844 })
  await expect(rows).toHaveCSS('grid-template-columns', /^[\d.]+px$/)
  await page.locator(`[data-testid="home-job-history-row"][data-job-id="${second.jobId}"]`).click()
  await expect(dialog).toBeHidden()
  await expect(page.getByTestId('job-chat')).toHaveAttribute('data-job-id', second.jobId)
  await expect(page.getByTestId('job-chat-header')).toContainText('E2E Real Job Two')

  const menu = page.getByRole('button', { name: 'Open navigation' })
  const chatTrigger = page.getByTestId('app-sidebar').getByTestId('task-list-button')
  await menu.click()
  await chatTrigger.click()
  await expect(dialog).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(menu).toBeFocused()
  await expect(page.getByTestId('job-chat')).toHaveAttribute('data-job-id', second.jobId)

  await menu.click()
  await chatTrigger.click()
  const filter = dialog.getByRole('combobox', { name: 'Filter', exact: true })
  await expect(filter).toHaveValue('agent-1')
  await filter.selectOption(agent.agentId)
  await dialog.getByRole('link', { name: 'E2E Other Agent Job' }).click()
  await expect(dialog).toBeHidden()
  await expect(page.getByTestId('job-chat')).toHaveAttribute('data-job-id', other.jobId)
  await expect(page).toHaveURL(url => url.searchParams.get('jobId') === other.jobId && !url.searchParams.has('agentId'))
  await page.goBack()
  await expect(page.getByTestId('job-chat')).toHaveAttribute('data-job-id', second.jobId)

  await page.setViewportSize({ width: 1440, height: 900 })
  const sidebar = page.getByTestId('app-sidebar')
  const tools = sidebar.getByRole('group', { name: 'Tools', exact: true })
  const toolLabels = ['Task list', 'File browser', 'Project Conventions', 'Terminal']
  await expect(tools.getByRole('button')).toHaveText(toolLabels)
  const toolsTop = (await tools.boundingBox())!.y
  for (const name of ['Statistics', 'Group chat', 'Timer management', 'Graph workflows']) {
    const navigation = sidebar.getByRole('button', { name, exact: true })
    await navigation.click()
    await expect(navigation).toHaveAttribute('aria-current', 'page')
    await expect(tools.getByRole('button')).toHaveText(toolLabels)
    expect((await tools.boundingBox())!.y).toBe(toolsTop)
    await expect(tools.getByRole('button', { name: 'Open terminal' })).toBeEnabled()
    await expect(tools.getByRole('button', { name: 'Project Conventions' })).toBeEnabled()
  }
  await tools.getByTestId('task-list-button').click()
  await expect(dialog.getByRole('combobox', { name: 'Filter by agent' })).toHaveValue(agent.agentId)
  await dialog.getByRole('link', { name: 'E2E Other Agent Job' }).click()
  await expect(page.getByTestId('job-chat')).toHaveAttribute('data-job-id', other.jobId)
  await expect(page).toHaveURL(url => url.searchParams.get('jobId') === other.jobId && !url.searchParams.has('view'))
  await page.getByRole('button', { name: 'Back to home' }).click()
  await expect(page).toHaveURL('/')
  await expectAgentReady(page)
})

test('home resumes the last opened conversation in each agent', async ({ page, request }, testInfo) => {
  const studioPath = testInfo.outputPath('studio')
  const labPath = testInfo.outputPath('lab')
  await Promise.all([fs.mkdir(studioPath, { recursive: true }), fs.mkdir(labPath, { recursive: true })])
  const studio = await createAgent(request, 'E2E Conversation Studio', studioPath)
  const lab = await createAgent(request, 'E2E Conversation Lab', labPath)
  const studioChat = await createInteractiveJob(request, studio.agentId, 'E2E Studio Conversation')
  await createInteractiveJob(request, studio.agentId, 'E2E Unopened Studio Conversation')
  const labChat = await createInteractiveJob(request, lab.agentId, 'E2E Lab Conversation')

  await openAppWithAuth(page, `/?agentId=${studio.agentId}`)
  await page.getByTestId('task-list-button').click()
  await page.getByRole('combobox', { name: 'Filter by agent' }).selectOption(studio.agentId)
  await page.locator(`[data-testid="home-job-history-row"][data-job-id="${studioChat.jobId}"]`).click()
  const header = page.getByTestId('job-chat-header')
  await expect(header).toContainText('E2E Studio Conversation')

  await page.goto(`/?agentId=${studio.agentId}`)
  await expect(header).toContainText('E2E Studio Conversation')

  const switchAgent = async (agentId: string) => {
    const trigger = page.getByTestId('job-agent-control').or(page.getByTestId('agent-footer'))
    await expect(trigger).toBeEnabled()
    await trigger.click()
    await page.locator(`[data-testid="agent-switch-item"][data-agent-id="${agentId}"]`).click()
  }
  await switchAgent(lab.agentId)
  await expectHomeReady(page)
  await expect(page.getByTestId('agent-footer')).toContainText('E2E Conversation Lab')
  await expect(page.getByTestId('home-header').getByRole('heading')).toHaveText('E2E Conversation Lab')

  await page.goto(`/?agentId=${studio.agentId}&jobId=${labChat.jobId}`)
  await expect(header).toContainText('E2E Lab Conversation')
  await expect(header.getByTestId('job-agent-control')).toHaveAttribute('data-agent-id', lab.agentId)
  await expect(page).toHaveURL(url => url.searchParams.get('jobId') === labChat.jobId && !url.searchParams.has('agentId'))
  await switchAgent(studio.agentId)
  await expect(header).toContainText('E2E Studio Conversation')
  await switchAgent(lab.agentId)
  await expect(header).toContainText('E2E Lab Conversation')

  const creates: string[] = []
  page.on('request', req => {
    if (req.method() === 'POST' && new URL(req.url()).pathname === '/api/v1/job/create') creates.push(req.url())
  })
  await page.getByRole('button', { name: 'New Chat', exact: true }).click()
  await expect(page).toHaveURL(url => url.searchParams.get('agentId') === lab.agentId
    && url.searchParams.get('view') === 'newConversation' && !url.searchParams.has('jobId'))
  const provider = page.getByRole('button', { name: 'Model configuration', exact: true })
  await provider.click()
  await expect(provider).toHaveAttribute('aria-expanded', 'true')
  expect(creates).toHaveLength(0)
  await page.goBack()
  await expect(header).toContainText('E2E Lab Conversation')

  await page.getByRole('button', { name: 'Back to home' }).click()
  await expect(page).toHaveURL('/')
  await expectAgentReady(page)
  await page.reload()
  await expectAgentReady(page)

  const deleted = await request.delete(`/api/v1/job/${labChat.jobId}`, { headers: labChat.headers })
  expect(deleted.ok(), await deleted.text()).toBeTruthy()
  await page.goto(`/?agentId=${lab.agentId}`)
  await expect(page.getByTestId('job-missing-notice')).toContainText('HTTP 404')
  await expectHomeReady(page)
  await page.reload()
  await expectHomeReady(page)
  await expect(page.getByTestId('job-missing-notice')).toHaveCount(0)
})

test('agent links load a Job when the browser has no conversation history', async ({ page, request }) => {
  const stale = await createInteractiveJob(request, 'agent-1', 'E2E Deleted Home Conversation')
  const template = { agentId: 'agent-1', mode: 'interactive', sessionCount: 1 }
  const latest = { ...template, id: e2ePagedHistoryJobID, updatedAt: 100 }
  await page.route(url => url.pathname === '/api/v1/job/list' && url.searchParams.get('agentId') === 'agent-1', route => {
    expect(route.request().url()).toContain('excludeScheduled=true')
    const cursor = new URL(route.request().url()).searchParams.get('cursor')
    return route.fulfill({ json: cursor === 'next-page' ? { jobs: [latest] } : {
      jobs: [
        { ...template, id: 'job-older-pinned-fixture', updatedAt: 90, pinnedAt: 90 },
        { ...template, id: 'job-empty-fixture', updatedAt: 130, sessionCount: 0 },
        { ...template, id: 'job-scheduled-fixture', updatedAt: 120, scheduleId: 'schedule-fixture' },
        { ...template, id: 'job-graph-fixture', updatedAt: 110, mode: 'graph' },
      ],
      hasMore: true,
      nextCursor: 'next-page',
    } })
  })

  const agentLink = '/?agentId=agent-1'
  const chat = page.getByTestId('job-chat')
  await openAppWithAuth(page, '/?workspaceId=ws-1')
  await expect(chat).toHaveAttribute('data-job-id', latest.id)
  await expect(page.getByText(e2ePagedHistoryLastAnswer, { exact: true })).toBeVisible()

  // Older clients used this same agent URL for the empty composer.
  await page.getByRole('button', { name: 'Back to home' }).click()
  await expectAgentReady(page)
  await page.evaluate(link => history.replaceState({ newConversation: true }, '', link), agentLink)
  await page.reload()
  await expect(page.getByText(e2ePagedHistoryLastAnswer, { exact: true })).toBeVisible()

  await page.getByRole('button', { name: 'Back to home' }).click()
  await expectAgentReady(page)
  await page.evaluate(link => {
    history.replaceState({ newConversation: true }, '', link)
    history.pushState({}, '', link + '&view=newConversation')
  }, agentLink)
  await page.goBack()
  await expect(chat).toHaveAttribute('data-job-id', latest.id)
  await expect(page.getByText(e2ePagedHistoryLastAnswer, { exact: true })).toBeVisible()

  await page.goto(`${agentLink}&jobId=${stale.jobId}`)
  await expect(page.getByTestId('job-chat-header')).toContainText('E2E Deleted Home Conversation')
  const deleted = await request.delete(`/api/v1/job/${stale.jobId}`, { headers: stale.headers })
  expect(deleted.ok(), await deleted.text()).toBeTruthy()
  await page.goto(agentLink)
  await expect(page.getByTestId('job-missing-notice')).toContainText('HTTP 404')
  await expect(chat).toHaveAttribute('data-job-id', latest.id)
  await expect(page.getByText(e2ePagedHistoryLastAnswer, { exact: true })).toBeVisible()

  await page.goto(`/?workspaceId=ws-1&jobId=${latest.id}&sessionId=${e2ePagedHistorySessionID}`)
  await expect(page).toHaveURL(url => url.searchParams.get('jobId') === latest.id &&
    !url.searchParams.has('sessionId') && !url.searchParams.has('agentId') && !url.searchParams.has('workspaceId'))
  await expect(page.getByText(e2ePagedHistoryLastAnswer, { exact: true })).toBeVisible()

  await page.context().clearCookies()
  await page.goto(`/?workspaceId=ws-1&jobId=${latest.id}&shareToken=${e2ePagedHistoryShareToken}`)
  await expect(page).toHaveURL(url => url.searchParams.get('shareToken') === e2ePagedHistoryShareToken &&
    url.searchParams.get('jobId') === latest.id && !url.searchParams.has('workspaceId'))
  await expect(page.getByText('From Main Agent', { exact: true })).toBeVisible()
  await expect(page.getByText(e2ePagedHistoryLastAnswer, { exact: true })).toBeVisible()
})

test('startup load backfills legacy job FirstModelID into job list summaries', async ({ request }) => {
  const headers = e2eAuthHeaders()

  const detail = await getJobSnapshot(request, e2eLegacyFirstModelJobID, headers)
  expect(detail.firstModelId).toBe(e2eLegacyFirstModelID)

  const listRes = await request.get('/api/v1/job/list?agentId=agent-1&limit=100', { headers })
  expect(listRes.ok(), `job list failed: ${listRes.status()} ${await listRes.text()}`).toBeTruthy()
  const list = await listRes.json()
  const summary = (list.jobs as Array<{ id: string; modelId?: string; sessionCount?: number }>)
    .find((job) => job.id === e2eLegacyFirstModelJobID)
  expect(summary).toBeTruthy()
  expect(summary?.modelId).toBe(e2eLegacyFirstModelID)
  expect(summary?.sessionCount).toBe(2)
})

test('startup recovers interrupted jobs and allows confirming their home cards', async ({ page, request }) => {
  const headers = e2eAuthHeaders()

  const detail = await getJobSnapshot(request, e2eInterruptedRunningJobID, headers)
  expect(detail.status).toBe('failed')
  expect(detail.progress?.lastError).toBe('interrupted: process restarted while running')
  expect(detail.progress).toBeTruthy()

  const { localMemory } = await getE2ERunInfo()
  const raw = await fs.readFile(
    path.join(localMemory, 'quartet', 'data', 'jobs', e2eInterruptedRunningJobID, '.meta', 'job.json'),
    'utf8',
  )
  const persisted = JSON.parse(raw)
  expect(persisted.status).toBe('failed')
  expect(persisted.progress?.lastError).toBe('interrupted: process restarted while running')
  expect(persisted.homeChatCompletion?.version).toBeGreaterThan(0)

  await openAppWithAuth(page)
  const cards = page.getByTestId('running-chat-sessions')
  const confirm = cards.getByRole('checkbox', { name: `Mark “${detail.title}” as seen` })
  await expect(confirm).toBeVisible()
  await cards.getByRole('button', { name: new RegExp(detail.title) }).click()
  await expect(page).toHaveURL(url => url.searchParams.get('jobId') === e2eInterruptedRunningJobID)
  const header = page.getByTestId('job-chat-header')
  await expect(header).toBeFocused()
  await expect.poll(() => header.evaluate(element => element.getAnimations().length)).toBe(1)
  await page.goBack()
  await confirm.check()
  await expect(confirm).toHaveCount(0)

  const reloaded = page.waitForResponse(response => new URL(response.url()).pathname === '/api/v1/job/group-chat')
  await page.reload()
  expect((await reloaded).ok()).toBeTruthy()
  await expect(confirm).toHaveCount(0)
  expect((await getJobSnapshot(request, e2eInterruptedRunningJobID, headers)).status).toBe('failed')
})

test('home job history rename persists through the real API', async ({ page, request }) => {
  const headers = e2eAuthHeaders()
  const job = await createInteractiveJob(request, 'agent-1', 'E2E Rename Source')

  await openAppWithAuth(page, '/?agentId=agent-1')
  await showNewConversation(page)
  await page.getByTestId('task-list-button').click()
  const item = page.locator(`[data-testid="home-job-history-row"][data-job-id="${job.jobId}"]`)
  await expect(item).toBeVisible()
  await item.click()
  await expect(page.getByTestId('job-chat')).toHaveAttribute('data-job-id', job.jobId)

  await page.getByTestId('job-title-edit-button').click()
  const renameInput = page.getByTestId('job-title-input')
  await expect(renameInput).toBeVisible()
  const renamedTitle = 'E2E Renamed Title'
  await renameInput.fill(renamedTitle)
  await renameInput.press('Enter')
  await expect(page.getByTestId('job-chat-header')).toContainText(renamedTitle)

  const listRes = await request.get('/api/v1/job/list?agentId=agent-1&limit=10', { headers })
  expect(listRes.ok()).toBeTruthy()
  const list = await listRes.json()
  expect(list.jobs.find((j: { id: string }) => j.id === job.jobId)?.title).toBe(renamedTitle)

  // Empty rename keeps the prior title.
  await page.getByTestId('job-title-edit-button').click()
  await expect(renameInput).toBeVisible()
  await renameInput.fill('   ')
  await renameInput.press('Enter')
  await expect(page.getByTestId('job-title-error')).toContainText('Title cannot be empty')
  await page.getByTestId('job-title-cancel-button').click()
  await expect(page.getByTestId('job-chat-header')).toContainText(renamedTitle)
})

test('job list ETag changes after list-affecting mutations', async ({ request }) => {
  const headers = e2eAuthHeaders()
  const job = await createInteractiveJob(request, 'agent-1', 'E2E List Version Source')

  const firstList = await request.get('/api/v1/job/list?agentId=agent-1&limit=25', { headers })
  expect(firstList.ok(), `initial job list failed: ${firstList.status()} ${await firstList.text()}`).toBeTruthy()
  const firstETag = firstList.headers()['etag']
  expect(firstETag).toBeTruthy()
  const firstBody = await firstList.json()
  const firstVersion = firstBody.version as number
  expect(firstBody.jobs.find((j: { id: string }) => j.id === job.jobId)?.title).toBe('E2E List Version Source')

  const cachedList = await request.get('/api/v1/job/list?agentId=agent-1&limit=25', {
    headers: { ...headers, 'If-None-Match': firstETag },
  })
  expect(cachedList.status()).toBe(304)

  const renamedTitle = 'E2E List Version Renamed'
  const renameRes = await request.put(`/api/v1/job/${job.jobId}/title`, { headers, data: { title: renamedTitle } })
  expect(renameRes.ok(), `rename failed: ${renameRes.status()} ${await renameRes.text()}`).toBeTruthy()

  const staleCachedList = await request.get('/api/v1/job/list?agentId=agent-1&limit=25', {
    headers: { ...headers, 'If-None-Match': firstETag },
  })
  expect(staleCachedList.ok(), `stale ETag should revalidate: ${staleCachedList.status()} ${await staleCachedList.text()}`).toBeTruthy()
  const secondETag = staleCachedList.headers()['etag']
  expect(secondETag).toBeTruthy()
  expect(secondETag).not.toBe(firstETag)
  const secondBody = await staleCachedList.json()
  expect(secondBody.version).toBeGreaterThan(firstVersion)
  expect(secondBody.jobs.find((j: { id: string }) => j.id === job.jobId)?.title).toBe(renamedTitle)

  const freshCachedList = await request.get('/api/v1/job/list?agentId=agent-1&limit=25', {
    headers: { ...headers, 'If-None-Match': secondETag },
  })
  expect(freshCachedList.status()).toBe(304)
})

test('pinning a job updates UpdatedAt and invalidates the real job list cache', async ({ request }) => {
  const headers = e2eAuthHeaders()
  const { localMemory } = await getE2ERunInfo()
  const workdir = path.join(localMemory, `e2e-pin-api-${Date.now()}`)
  await fs.mkdir(workdir, { recursive: true })
  const agent = await createAgent(request, 'E2E Pin API Agent', workdir)
  const job = await createInteractiveJob(request, agent.agentId, 'E2E Pin API Target')
  const listURL = `/api/v1/job/list?agentId=${encodeURIComponent(agent.agentId)}&limit=100`

  const firstList = await request.get(listURL, { headers })
  expect(firstList.ok(), `initial job list failed: ${firstList.status()} ${await firstList.text()}`).toBeTruthy()
  const firstETag = firstList.headers()['etag']
  expect(firstETag).toBeTruthy()
  const firstBody = await firstList.json()
  const before = (firstBody.jobs as E2EJobSummary[]).find((j) => j.id === job.jobId)
  expect(before).toBeTruthy()
  expect(before?.pinnedAt || 0).toBe(0)

  await waitForTimestampTick()
  const pinRes = await request.put(`/api/v1/job/${job.jobId}/pin`, { headers, data: { pinned: true } })
  expect(pinRes.ok(), `pin failed: ${pinRes.status()} ${await pinRes.text()}`).toBeTruthy()
  const pinBody = await pinRes.json() as { pinned: boolean; pinnedAt: number; updatedAt: number }
  expect(pinBody.pinned).toBe(true)
  expect(pinBody.pinnedAt).toBeGreaterThan(0)
  expect(pinBody.updatedAt).toBeGreaterThan(before!.updatedAt)

  const staleCachedList = await request.get(listURL, { headers: { ...headers, 'If-None-Match': firstETag } })
  expect(staleCachedList.ok(), `pin should invalidate list ETag: ${staleCachedList.status()} ${await staleCachedList.text()}`).toBeTruthy()
  expect(staleCachedList.headers()['etag']).not.toBe(firstETag)

  const afterPin = await getJobSummaryFromList(request, agent.agentId, job.jobId, headers)
  expect(afterPin.pinnedAt).toBe(pinBody.pinnedAt)
  expect(afterPin.updatedAt).toBe(pinBody.updatedAt)

  await waitForTimestampTick()
  const unpinRes = await request.put(`/api/v1/job/${job.jobId}/pin`, { headers, data: { pinned: false } })
  expect(unpinRes.ok(), `unpin failed: ${unpinRes.status()} ${await unpinRes.text()}`).toBeTruthy()
  const unpinBody = await unpinRes.json() as { pinned: boolean; pinnedAt: number; updatedAt: number }
  expect(unpinBody.pinned).toBe(false)
  expect(unpinBody.pinnedAt).toBe(0)
  expect(unpinBody.updatedAt).toBeGreaterThan(afterPin.updatedAt)

  const afterUnpin = await getJobSummaryFromList(request, agent.agentId, job.jobId, headers)
  expect(afterUnpin.pinnedAt || 0).toBe(0)
  expect(afterUnpin.updatedAt).toBe(unpinBody.updatedAt)
})

test('home job history uses pin response UpdatedAt when a job is unpinned', async ({ page, request }) => {
  const { localMemory } = await getE2ERunInfo()
  const workdir = path.join(localMemory, `e2e-pin-ui-${Date.now()}`)
  await fs.mkdir(workdir, { recursive: true })
  const agent = await createAgent(request, 'E2E Pin UI Agent', workdir)
  const older = await createInteractiveJob(request, agent.agentId, 'E2E Pin UI Older')
  await waitForTimestampTick()
  const newer = await createInteractiveJob(request, agent.agentId, 'E2E Pin UI Newer')

  const allowedJobIds = new Set([older.jobId, newer.jobId])
  await page.route('**/api/v1/job/list**', async (route) => {
    const response = await route.fetch()
    if (!response.ok()) {
      await route.fulfill({
        status: response.status(),
        headers: response.headers(),
        body: await response.text(),
      })
      return
    }
    const data = await response.json()
    await route.fulfill({
      status: response.status(),
      contentType: 'application/json',
      body: JSON.stringify({
        ...data,
        jobs: (data.jobs as E2EJobSummary[]).filter((j) => allowedJobIds.has(j.id)),
        nextCursor: '',
        hasMore: false,
        dailyStats: {},
      }),
    })
  })

  await openAppWithAuth(page)
  await showNewConversation(page)
  await page.getByTestId('task-list-button').click()
  await expect(page.getByTestId('home-job-history')).toBeVisible()

  const rowIds = async () => await page.locator('[data-testid="home-job-history-row"]').evaluateAll((rows) =>
    rows.map((row) => row.getAttribute('data-job-id')).filter(Boolean),
  )
  await expect.poll(rowIds).toEqual([newer.jobId, older.jobId])

  const olderRow = page.locator(`[data-testid="home-job-history-row"][data-job-id="${older.jobId}"]`)
  await olderRow.getByTestId('home-job-history-row-pin').click()
  await expect(olderRow).toHaveAttribute('data-pinned', 'true')
  await expect.poll(rowIds).toEqual([older.jobId, newer.jobId])

  await waitForTimestampTick()
  await olderRow.getByTestId('home-job-history-row-pin').click()
  await expect(olderRow).toHaveAttribute('data-pinned', 'false')
  await expect.poll(rowIds).toEqual([older.jobId, newer.jobId])

  const afterUnpin = await getJobSummaryFromList(request, agent.agentId, older.jobId, older.headers)
  const untouchedNewer = await getJobSummaryFromList(request, agent.agentId, newer.jobId, newer.headers)
  expect(afterUnpin.updatedAt).toBeGreaterThan(untouchedNewer.updatedAt)
})

test('home job history delete requires confirmation and persists removal', async ({ page, request }) => {
  const headers = e2eAuthHeaders()
  const keep = await createInteractiveJob(request, 'agent-1', 'E2E Delete Keep')
  const remove = await createInteractiveJob(request, 'agent-1', 'E2E Delete Target')

  await openAppWithAuth(page, '/?agentId=agent-1')
  await showNewConversation(page)
  await page.getByTestId('task-list-button').click()
  await expect(page.getByTestId('home-job-history')).toBeVisible()

  const deleteItem = page.locator(`[data-testid="home-job-history-row"][data-job-id="${remove.jobId}"]`)
  const confirmation = page.getByRole('dialog', { name: 'Delete Job' })
  await expect(deleteItem).toBeVisible()
  await deleteItem.getByTestId('home-job-history-row-delete').click()
  await expect(confirmation).toBeVisible()
  await expect(confirmation).toContainText('E2E Delete Target')

  // Cancel leaves it in place.
  await confirmation.getByRole('button', { name: 'Cancel' }).click()
  await expect(confirmation).toHaveCount(0)
  await expect(deleteItem).toBeVisible()

  // Confirm removes it from the list and the backend.
  await deleteItem.getByTestId('home-job-history-row-delete').click()
  await confirmation.getByRole('button', { name: 'Delete', exact: true }).click()
  await expect(deleteItem).toHaveCount(0)
  await expect(page.locator(`[data-testid="home-job-history-row"][data-job-id="${keep.jobId}"]`)).toBeVisible()

  const listRes = await request.get('/api/v1/job/list?agentId=agent-1&limit=10', { headers })
  expect(listRes.ok()).toBeTruthy()
  const list = await listRes.json()
  expect(list.jobs.find((j: { id: string }) => j.id === remove.jobId)).toBeUndefined()

  const { localMemory } = await getE2ERunInfo()
  await expect.poll(() => pathExists(path.join(localMemory, 'quartet', 'data', 'jobs', remove.jobId))).toBe(false)
})

test('streams a real assistant reply through the chat UI', async ({ page }) => {
  await openAppWithAuth(page, '/?agentId=agent-1')

  await showNewConversation(page)
  const input = page.getByRole('textbox', { name: /ask anything/i })
  await input.fill('Reply with a short greeting.')
  await page.keyboard.press('Enter')

  // A new job is created and the chat view opens. We assert structural signals
  // only — the live model's wording is non-deterministic.
  await expect(page.getByTestId('job-chat')).toBeVisible({ timeout: 30_000 })
  await expect(page.locator('[data-testid="message-item"][data-message-role="user"]').first())
    .toBeVisible({ timeout: 30_000 })
  await expect(page.locator('[data-testid="message-item"][data-message-role="assistant"]').first())
    .toBeVisible({ timeout: 120_000 })

  // The run reaches a non-running state (idle) once the model finishes.
  await expect(page.getByTestId('chat-send-button')).toBeVisible({ timeout: 120_000 })
})

const scheduleHeaders = e2eAuthHeaders()

function validShellGraphConfig(marker: string, agentId: string, workdir: string): E2EGraphConfig {
  return {
    nodes: [
      { id: 'start', type: 'start', title: 'Start', layout: { x: 80, y: 160 } },
      { id: 'shell', type: 'shell', title: 'Echo', config: { script: `echo ${marker}` }, layout: { x: 320, y: 160 } },
      { id: 'end', type: 'end', title: 'End', layout: { x: 560, y: 160 } },
    ],
    edges: [
      { id: 'edge-start-shell', sourceNodeId: 'start', targetNodeId: 'shell' },
      { id: 'edge-shell-end', sourceNodeId: 'shell', targetNodeId: 'end' },
    ],
    variables: {},
    disabledVars: [],
    runConfig: { concurrencyLimit: 1 },
    agentId,
    workdir,
  }
}

async function waitForScheduleStatus(request: APIRequestContext, scheduleId: string, expected: string) {
  return await expect.poll(async () => {
    const res = await request.get(`/api/v1/schedule/${scheduleId}`, { headers: scheduleHeaders })
    expect(res.ok(), `schedule get failed: ${res.status()} ${await res.text()}`).toBeTruthy()
    const schedule = await res.json()
    return schedule.lastStatus as string
  }, { timeout: 30_000 }).toBe(expected)
}

async function waitForTimerJob(request: APIRequestContext, scheduleId: string, executionId: string) {
  let jobId = ''
  await expect.poll(async () => {
    const result = await request.get('/api/v1/schedule/executions', {
      headers: scheduleHeaders, params: { scheduleId, executionId },
    })
    expect(result.ok(), await result.text()).toBeTruthy()
    jobId = (await result.json()).executions[0]?.jobId || ''
    return jobId
  }).toMatch(/^job-/)
  return jobId
}

test('scheduled graph workflow triggers, releases concurrency, and records missing workflow failures', async ({ request }) => {
  const { localMemory } = await getE2ERunInfo()
  const workdir = path.join(localMemory, `e2e-graph-schedule-${Date.now()}`)
  await fs.mkdir(workdir, { recursive: true })
  const agent = await createAgent(request, 'E2E Graph Schedule Agent', workdir)
  const marker = `graph-schedule-${Date.now()}`
  const workflowNamePrefix = `E2E Graph Schedule Workflow ${Date.now()}`

  const createWorkflowRes = await request.post('/api/v1/graph/workflow', {
    headers: scheduleHeaders,
    data: {
      name: `${workflowNamePrefix} A`,
      agentId: agent.agentId,
      config: validShellGraphConfig(marker, agent.agentId, workdir),
    },
  })
  expect(createWorkflowRes.ok(), `graph workflow create failed: ${createWorkflowRes.status()} ${await createWorkflowRes.text()}`).toBeTruthy()
  const workflow = (await createWorkflowRes.json()).workflow as { id: string; updatedAt: string }

  const createScheduleRes = await request.post('/api/v1/schedule/create', {
    headers: scheduleHeaders,
    data: {
      name: `E2E Graph Schedule ${Date.now()}`,
      cronExpr: '0 0 1 1 *',
      graphWorkflowId: workflow.id,
      agentId: agent.agentId,
      enabled: false,
      maxConcurrent: 1,
    },
  })
  expect(createScheduleRes.ok(), `schedule create failed: ${createScheduleRes.status()} ${await createScheduleRes.text()}`).toBeTruthy()
  const createdSchedule = (await createScheduleRes.json()).schedule as { id: string; graphWorkflowId: string }
  expect(createdSchedule.graphWorkflowId).toBe(workflow.id)
  const scheduleId = createdSchedule.id

  const firstRunRes = await request.post(`/api/v1/schedule/${scheduleId}/run`, { headers: scheduleHeaders, data: { clientRequestId: 'first' } })
  expect(firstRunRes.ok(), `first schedule run failed: ${firstRunRes.status()} ${await firstRunRes.text()}`).toBeTruthy()
  const firstJobID = await waitForTimerJob(request, scheduleId, (await firstRunRes.json()).id)
  expect(firstJobID).toMatch(/^job-/)

  await waitForJobStatus(request, firstJobID, scheduleHeaders, 'completed')
  await waitForScheduleStatus(request, scheduleId, 'completed')

  const firstJob = await getJobSnapshot(request, firstJobID, scheduleHeaders)
  expect(firstJob.mode).toBe('graph')
  expect(firstJob.scheduleId).toBe(scheduleId)
  expect(firstJob.graphRunId).toMatch(/^grun-/)

  const afterFirstRes = await request.get(`/api/v1/schedule/${scheduleId}`, { headers: scheduleHeaders })
  const afterFirst = await afterFirstRes.json()
  expect(afterFirst.lastRunJobID).toBe(firstJobID)
  expect(afterFirst.lastTriggerError || '').toBe('')
  expect(afterFirst.runCount).toBeGreaterThanOrEqual(1)

  const secondRunRes = await request.post(`/api/v1/schedule/${scheduleId}/run`, { headers: scheduleHeaders, data: { clientRequestId: 'second' } })
  expect(secondRunRes.ok(), `second schedule run should prove concurrency was released: ${secondRunRes.status()} ${await secondRunRes.text()}`).toBeTruthy()
  const secondExecutionID = (await secondRunRes.json()).id
  const secondJobID = await waitForTimerJob(request, scheduleId, secondExecutionID)
  await waitForJobStatus(request, secondJobID, scheduleHeaders, 'completed')
  await waitForScheduleStatus(request, scheduleId, 'completed')
  const afterSecondRes = await request.get(`/api/v1/schedule/${scheduleId}`, { headers: scheduleHeaders })
  expect(afterSecondRes.ok(), `schedule get failed: ${afterSecondRes.status()} ${await afterSecondRes.text()}`).toBeTruthy()
  const afterSecond = await afterSecondRes.json()

  const secondJob = await getJobSnapshot(request, secondJobID, scheduleHeaders)
  expect(secondJob.mode).toBe('graph')
  expect(secondJob.graphRunId).toMatch(/^grun-/)
  expect(secondJob.graphRunId).not.toBe(firstJob.graphRunId)

  const deleteWorkflowRes = await request.delete(`/api/v1/graph/workflow/${workflow.id}`, {
    headers: scheduleHeaders,
    data: { updatedAt: workflow.updatedAt },
  })
  expect(deleteWorkflowRes.ok(), `workflow delete failed: ${deleteWorkflowRes.status()} ${await deleteWorkflowRes.text()}`).toBeTruthy()

  const failedRunRes = await request.post(`/api/v1/schedule/${scheduleId}/run`, { headers: scheduleHeaders, data: { clientRequestId: 'fail' } })
  expect(failedRunRes.ok()).toBeTruthy()
  const failedRecord = await failedRunRes.json()
  expect(failedRecord.status).toBe('failed')
  expect(failedRecord.error).toContain(workflow.id)

  const failedScheduleRes = await request.get(`/api/v1/schedule/${scheduleId}`, { headers: scheduleHeaders })
  expect(failedScheduleRes.ok(), `schedule get failed: ${failedScheduleRes.status()} ${await failedScheduleRes.text()}`).toBeTruthy()
  const failedSchedule = await failedScheduleRes.json()
  expect(failedSchedule.lastStatus).toBe('failed')
  expect(failedSchedule.lastRunJobID).toBeUndefined()
  expect(failedSchedule.latestJob).toEqual({ jobId: secondJobID, executionId: secondExecutionID, agentId: agent.agentId })
  expect(failedSchedule.lastTriggerError).toContain(workflow.id)
  expect(failedSchedule.lastTriggerError).toContain('workflow')
  expect(failedSchedule.runCount).toBe(afterSecond.runCount + 1)

  const retryFailureRes = await request.post(`/api/v1/schedule/${scheduleId}/run`, { headers: scheduleHeaders, data: { clientRequestId: 'another-failure' } })
  expect(retryFailureRes.ok()).toBeTruthy()
  expect((await retryFailureRes.json()).error).toContain(workflow.id)

  const replacementWorkflowRes = await request.post('/api/v1/graph/workflow', {
    headers: scheduleHeaders,
    data: {
      name: `${workflowNamePrefix} B`,
      agentId: agent.agentId,
      config: validShellGraphConfig(`${marker}-replacement`, agent.agentId, workdir),
    },
  })
  expect(replacementWorkflowRes.ok(), `replacement graph workflow create failed: ${replacementWorkflowRes.status()} ${await replacementWorkflowRes.text()}`).toBeTruthy()
  const replacementWorkflow = (await replacementWorkflowRes.json()).workflow as { id: string }

  const updateScheduleRes = await request.put(`/api/v1/schedule/${scheduleId}`, {
    headers: scheduleHeaders,
    data: {
      graphWorkflowId: replacementWorkflow.id,
    },
  })
  expect(updateScheduleRes.ok(), `schedule update failed: ${updateScheduleRes.status()} ${await updateScheduleRes.text()}`).toBeTruthy()

  const recoveryRunRes = await request.post(`/api/v1/schedule/${scheduleId}/run`, { headers: scheduleHeaders, data: { clientRequestId: 'recovery' } })
  expect(recoveryRunRes.ok(), `schedule run after replacing workflow failed: ${recoveryRunRes.status()} ${await recoveryRunRes.text()}`).toBeTruthy()
  const recoveryJobID = await waitForTimerJob(request, scheduleId, (await recoveryRunRes.json()).id)
  await waitForJobStatus(request, recoveryJobID, scheduleHeaders, 'completed')
  await waitForScheduleStatus(request, scheduleId, 'completed')

  const recoveredScheduleRes = await request.get(`/api/v1/schedule/${scheduleId}`, { headers: scheduleHeaders })
  expect(recoveredScheduleRes.ok(), `schedule get failed: ${recoveredScheduleRes.status()} ${await recoveredScheduleRes.text()}`).toBeTruthy()
  const recoveredSchedule = await recoveredScheduleRes.json()
  expect(recoveredSchedule.lastRunJobID).toBe(recoveryJobID)
  expect(recoveredSchedule.lastTriggerError || '').toBe('')
  expect(recoveredSchedule.graphWorkflowId).toBe(replacementWorkflow.id)
})
