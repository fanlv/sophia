import { expect, test, type Page } from '../fixtures/test'
import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { graphFixtureProvider } from '../fixtures/graph'
import {
  e2eAuthHeaders,
  e2eHandoffJobID,
  e2eHandoffSessions,
  e2eModelID,
  e2ePagedHistoryFirstAnswer,
  e2ePagedHistoryFirstQuestion,
  e2ePagedHistoryJobID,
  e2ePagedHistoryLastAnswer,
  e2ePagedHistoryRecordCount,
  e2ePagedHistorySessionID,
} from '../fixtures/e2e-environment'

// The chat page loads only the newest history page and pulls earlier ones in
// as the user scrolls up. On a terminal job every SSE reconnect re-reads that
// newest page and merges it back, which is where the conversation used to get
// corrupted: everything the page did not cover was dropped, and live-only
// bubbles were swept to the end of the list so an older bubble rendered below
// the newest message.

const historyURLFragment = `/job/${e2ePagedHistoryJobID}/messages`

test.beforeEach(async ({ page }) => {
  await page.route(url => url.pathname === '/api/v1/ai-provider/usage', route => route.fulfill({ json: {} }))
})

test('opens all provider sessions in order and sends a provider switch on the same Job', async ({ page, request }) => {
  const endpoint = `/api/v1/job/${e2eHandoffJobID}/messages`
  const headers = e2eAuthHeaders()
  let cursor = ''
  for (const session of [...e2eHandoffSessions].reverse()) {
    for (const content of [session.answer, session.question]) {
      const response = await request.get(endpoint, {
        headers, params: { limit: 1, ...(cursor ? { before: cursor } : {}) },
      })
      expect(response.ok(), await response.text()).toBe(true)
      const history = await response.json()
      expect(history).toMatchObject({ sessionId: session.id, messages: [{ content }] })
      cursor = history.page.beforeCursor || ''
    }
  }
  expect(cursor).toBe('')

  const providers = [
    { id: 'codex', name: 'Codex' },
    { id: 'codebuddy', name: 'CodeBuddy' },
  ]
  await page.route('**/api/v1/ai-provider/list', route => route.fulfill({ json: {
    code: 0,
    job_enable: true,
    ai_provider_list: providers.map(({ id, name }) => ({
      ai_provider_id: id, type: id, display_name: name, model_id: e2eModelID, available: true,
    })),
  } }))
  await page.route(`**/api/v1/job/${e2eHandoffJobID}/message`, route => route.fulfill({
    json: { code: 0, status: 'started' },
  }))
  await page.addInitScript(() => localStorage.setItem('quartet-language', 'en'))
  await page.goto(`/?jobId=${e2eHandoffJobID}&sessionId=${e2eHandoffSessions[0].id}`)
  await expect(page).toHaveURL(url => url.searchParams.get('jobId') === e2eHandoffJobID && !url.searchParams.has('sessionId'))
  const list = page.getByTestId('message-list')
  const earlier = page.getByRole('button', { name: 'View earlier messages' })
  await expect.poll(async () => {
    if (await earlier.isVisible()) await earlier.evaluate((button: HTMLButtonElement) => button.click())
    return await renderedMessageIDs(page)
  }).toEqual(e2eHandoffSessions.flatMap(session => [`${session.id}-0`, `${session.id}-1`]))
  const switches = list.getByTestId('session-switch')
  await expect(switches).toHaveCount(e2eHandoffSessions.length - 1)
  const providerName = (id: string) => providers.find(provider => provider.id === id)?.name ?? id
  for (const [index, to] of e2eHandoffSessions.slice(1).entries()) {
    const from = e2eHandoffSessions[index]
    const fromId = from.id.slice(-6)
    const toId = to.id.slice(-6)
    const divider = switches.nth(index)
    await expect(divider).toHaveAccessibleName(
      `Session switched from ${providerName(from.provider)} (${fromId}) to ${providerName(to.provider)} (${toId})`,
    )
    await expect(divider.getByText(`(${fromId})`, { exact: true })).toBeVisible()
    await expect(divider.getByText(`(${toId})`, { exact: true })).toBeVisible()
  }
  await expect(list.getByTestId('provider-handoff')).toHaveCount(0)

  const picker = page.getByTestId('chat-input-footer').getByRole('button', { name: 'Model configuration', exact: true })
  await expect(picker).toContainText('Codex')
  await picker.click()
  await page.getByRole('button', { name: 'CodeBuddy', exact: true }).click()
  await expect(picker).toContainText('CodeBuddy')
  await page.keyboard.press('Escape')
  await page.getByTestId('chat-input-container').getByRole('textbox', { name: 'Message', exact: true }).fill('Continue this Job')
  const posted = page.waitForRequest(request => new URL(request.url()).pathname === `/api/v1/job/${e2eHandoffJobID}/message`)
  await page.getByTestId('chat-send-button').click()
  const body = (await posted).postDataJSON()
  expect(body).toMatchObject({ aiProviderType: 'codebuddy', messages: [{ content: 'Continue this Job' }] })
  expect(body.sessionId).toBeUndefined()
})

test('replies to a historical message in its original session and keeps the Job timeline in turn order', async ({ page, request }) => {
  test.setTimeout(60_000)
  const fixture = fileURLToPath(new URL('../fixtures/timer-ai-provider.cjs', import.meta.url))
  const providerResponse = await request.post('/api/v1/ai-provider/custom', {
    data: {
      display_name: 'Session reply test ACP',
      definition: { bin: process.execPath, acp_program: process.execPath, acp_args: [fixture, 'session-reply-test'] },
    },
  })
  expect(providerResponse.ok(), await providerResponse.text()).toBe(true)
  const { aiProvider } = await providerResponse.json()
  const firstProvider = aiProvider.ai_provider_id as string
  const secondProvider = await graphFixtureProvider(request)
  const created = await request.post('/api/v1/job/create', {
    data: { agentId: 'agent-1', mode: 'interactive', aiProviderType: firstProvider },
  })
  expect(created.ok(), await created.text()).toBe(true)
  const { jobId } = await created.json()
  const jobPath = `/api/v1/job/${jobId}`

  async function completedSession(id: string) {
    let sessionId = ''
    await expect.poll(async () => {
      const receipt = await (await request.get(`${jobPath}/message/${id}`)).json()
      sessionId = receipt.sessionId
      return receipt.messageState
    }, { timeout: 15_000 }).toBe('completed')
    return sessionId
  }

  async function sendTurn(provider: string, content: string) {
    const id = randomUUID()
    const response = await request.post(`${jobPath}/message`, {
      data: { clientMessageId: id, aiProviderType: provider, messages: [{ id, role: 'user', content }] },
    })
    expect(response.ok(), await response.text()).toBe(true)
    return { id, sessionId: await completedSession(id) }
  }

  const firstQuestion = 'First session question'
  const first = await sendTurn(firstProvider, firstQuestion)
  const second = await sendTurn(secondProvider, 'Second session question')
  expect(second.sessionId).not.toBe(first.sessionId)
  await page.addInitScript(() => localStorage.setItem('quartet-language', 'en'))
  await page.goto(`/?jobId=${jobId}`)
  const secondResponse = page.locator('[data-message-role="assistant"]').filter({ hasText: 'Timer received:' }).last()
  await expect(secondResponse.getByText(`sid: ${second.sessionId.slice(-6)}`)).toHaveAttribute('title', `Session ID: ${second.sessionId}`)
  await secondResponse.getByRole('button', { name: 'Reply', exact: true }).click()
  const composer = page.getByTestId('chat-input-container')
  const preview = composer.getByTestId('message-reply-preview')
  const sessionDestination = composer.locator('.job-session-destination')
  await expect(preview.getByText(`Reply to Main Agent · ${firstQuestion}`, { exact: true })).toBeVisible()
  await expect(sessionDestination).toHaveAttribute('title', `Session ID: ${second.sessionId}`)
  await expect(preview.getByTitle(homedir(), { exact: true })).toBeVisible()
  await expect(preview).toContainText('Timer received:')
  await preview.getByRole('button', { name: 'Cancel reply' }).click()
  await expect(preview).toHaveCount(0)
  const firstMessage = page.locator(`[data-message-id="${first.id}"]`)
  const earlier = page.getByRole('button', { name: 'View earlier messages' })
  await expect.poll(async () => {
    if (await earlier.isVisible()) await earlier.evaluate((button: HTMLButtonElement) => button.click())
    return firstMessage.count()
  }).toBe(1)
  await expect(firstMessage.getByText(`sid: ${first.sessionId.slice(-6)}`)).toHaveAttribute('title', `Session ID: ${first.sessionId}`)
  await firstMessage.getByRole('button', { name: 'Reply', exact: true }).click()
  await expect(preview.getByText(firstQuestion, { exact: true })).toBeVisible()
  await composer.getByRole('textbox', { name: 'Message', exact: true }).fill('Follow up in the first session')
  const posted = page.waitForRequest(req => new URL(req.url()).pathname === `${jobPath}/message`)
  await page.getByTestId('chat-send-button').click()
  const body = (await posted).postDataJSON()
  expect(body).toMatchObject({
    sessionId: first.sessionId, resumeSession: true, messages: [{ replyTo: first.id, quote: firstQuestion }],
  })
  expect(await completedSession(body.clientMessageId)).toBe(first.sessionId)
  const resumedSessionDivider = page.getByTestId('session-switch').and(page.getByRole('img', {
    name: new RegExp(String.raw`\(${second.sessionId.slice(-6)}\) to Session reply test ACP \(${first.sessionId.slice(-6)}\)`),
  }))
  await expect(resumedSessionDivider.locator('xpath=following-sibling::*[@data-message-id][1]'))
    .toHaveAttribute('data-message-id', body.clientMessageId)
  const duplicate = await request.post(`${jobPath}/message`, { data: body })
  expect(await duplicate.json()).toMatchObject({ status: 'duplicate' })

  await page.reload()
  const replyMessage = page.locator(`[data-message-id="${body.clientMessageId}"]`)
  await expect(replyMessage).toContainText('First session question')
  await expect(replyMessage).toHaveAttribute('data-session-id', first.sessionId)
  const users: string[] = []
  const visited = new Set<string>()
  let cursor = ''
  do {
    expect(visited.has(cursor)).toBe(false)
    visited.add(cursor)
    const response = await request.get(`${jobPath}/messages`, { params: { limit: 1, ...(cursor ? { before: cursor } : {}) } })
    expect(response.ok(), await response.text()).toBe(true)
    const history = await response.json()
    for (const message of history.messages) if (message.role === 'user') users.push(message.id)
    cursor = history.page.beforeCursor || ''
  } while (cursor)
  expect(users).toEqual([body.clientMessageId, second.id, first.id])

  const sessions = page.getByTestId('job-session-bar')
  const all = sessions.getByRole('button', { name: 'All', exact: true })
  const input = composer.getByRole('textbox', { name: 'Message', exact: true })
  await expect(sessions.getByRole('button')).toHaveCount(3)
  await expect(all).toHaveAttribute('aria-pressed', 'true')
  await input.fill('Job draft')
  await replyMessage.getByRole('button', { name: `View session ${first.sessionId.slice(-6)}` }).click()
  await expect(firstMessage).toBeVisible()
  await expect(replyMessage).toBeVisible()
  await expect(page.getByTestId('session-switch')).toHaveCount(0)
  await expect(input).toHaveValue('')
  await input.fill('Draft for the first session')
  await firstMessage.getByRole('button', { name: 'Reply', exact: true }).click()
  await expect(preview).toBeVisible()
  await expect(sessionDestination).toHaveCount(0)
  await sessions.locator(`[data-session-id="${second.sessionId}"]`).click()
  await expect(preview).toHaveCount(0)
  await expect(page.locator(`[data-message-id="${second.id}"]`)).toBeVisible()
  await expect(firstMessage).toHaveCount(0)
  await expect(replyMessage).toHaveCount(0)
  await expect(sessionDestination).toHaveCount(0)
  await expect(input).toHaveValue('')
  await input.fill('Continue the second session without a quote')
  const continued = page.waitForRequest(req => new URL(req.url()).pathname === `${jobPath}/message`)
  await page.getByTestId('chat-send-button').click()
  const followUp = (await continued).postDataJSON()
  expect(followUp).toMatchObject({ sessionId: second.sessionId, resumeSession: true })
  expect(followUp.messages[0].replyTo).toBeUndefined()
  for (const key of ['modelId', 'aiProviderType', 'environmentId', 'workdir', 'acpThoughtLevel']) {
    expect(followUp[key]).toBeUndefined()
  }
  expect(await completedSession(followUp.clientMessageId)).toBe(second.sessionId)
  await expect(page.locator(`[data-message-id="${followUp.clientMessageId}"]`)).toBeVisible()
  await expect(sessions.locator(`[data-session-id="${second.sessionId}"]`)).toHaveAttribute('aria-pressed', 'true')
  await sessions.locator(`[data-session-id="${first.sessionId}"]`).click()
  await expect(input).toHaveValue('Draft for the first session')
  await all.click()
  await expect(input).toHaveValue('Job draft')
  await expect(replyMessage).toBeVisible()
  await expect(page.locator(`[data-message-id="${followUp.clientMessageId}"]`)).toBeVisible()
})

/**
 * Serves the job event stream as a response that completes immediately, so the
 * SSE client keeps reconnecting on its own. Each successful reconnect runs the
 * production recovery path (onReconnect -> newest-page reload) without needing
 * a live aiProvider or a real network fault. Must be installed before navigation:
 * routes only apply to requests started after they are added.
 */
async function stubFlappingEventStream(page: Page) {
  await page.route('**/api/v1/job/*/events*', async (route) => {
    await route.fulfill({
      status: 200,
      headers: { 'Cache-Control': 'no-store' },
      contentType: 'text/event-stream',
      body: ': keep-alive\n\n',
    })
  })
}

async function openPagedHistoryJob(page: Page) {
  await page.addInitScript(() => {
    localStorage.setItem('quartet-language', 'en')
  })
  await page.goto(`/?agentId=agent-1&jobId=${e2ePagedHistoryJobID}`)
  await expect(page.getByTestId('auth-gate')).toHaveCount(0)
  await expect(page.getByTestId('job-chat')).toBeVisible({ timeout: 30_000 })
  await expect(page.getByText(e2ePagedHistoryLastAnswer, { exact: true })).toBeVisible({ timeout: 30_000 })
}

/** Scrolls the transcript to the top until the opening question is rendered. */
async function pageBackToFirstQuestion(page: Page) {
  const list = page.getByTestId('message-list')
  const firstQuestion = page.getByText(e2ePagedHistoryFirstQuestion, { exact: true })
  await expect.poll(async () => {
    await list.evaluate((el) => { el.scrollTop = 0 })
    await page.waitForTimeout(200)
    return await firstQuestion.count()
  }, { timeout: 40_000, message: 'backwards paging never reached the opening question' }).toBeGreaterThan(0)
}

function renderedMessageIDs(page: Page) {
  return page.locator('[data-testid="message-item"]').evaluateAll(
    (nodes) => nodes.map((node) => (node as HTMLElement).dataset.messageId ?? ''),
  )
}

/** Waits for the next reconnect-driven newest-page reload to land. */
async function waitForNewestPageReload(page: Page) {
  await page.waitForRequest(
    (request) => request.url().includes(historyURLFragment),
    { timeout: 60_000 },
  )
  // Let the merged list commit before asserting on the DOM.
  await page.waitForTimeout(1_500)
}

test('keeps paged-in history when a reconnect reloads the newest page', async ({ page }) => {
  test.setTimeout(180_000)
  await stubFlappingEventStream(page)
  await openPagedHistoryJob(page)

  // The opening question is far outside the newest page, so it only appears
  // after the upward scroll has pulled earlier pages in.
  await expect(page.getByText(e2ePagedHistoryFirstQuestion, { exact: true })).toHaveCount(0)
  await pageBackToFirstQuestion(page)
  const renderedBefore = (await renderedMessageIDs(page)).length

  await waitForNewestPageReload(page)

  // Everything the user paged in must survive the reload, exactly once.
  await expect(page.getByText(e2ePagedHistoryFirstQuestion, { exact: true })).toHaveCount(1)
  await expect(page.getByText(e2ePagedHistoryFirstAnswer, { exact: true })).toHaveCount(1)
  await expect(page.getByText(e2ePagedHistoryLastAnswer, { exact: true })).toHaveCount(1)
  expect((await renderedMessageIDs(page)).length).toBeGreaterThanOrEqual(renderedBefore)
})

test('newest-page reload keeps transcript order and renders no message twice', async ({ page }) => {
  test.setTimeout(180_000)
  await stubFlappingEventStream(page)
  await openPagedHistoryJob(page)
  await pageBackToFirstQuestion(page)
  const orderBefore = await renderedMessageIDs(page)

  await waitForNewestPageReload(page)
  const orderAfter = await renderedMessageIDs(page)

  // No id may render twice, and everything that was on screen before the
  // reload must still be in the same relative order — an older bubble
  // re-appearing below a newer one is exactly the reported symptom.
  expect(new Set(orderAfter).size).toBe(orderAfter.length)
  const survivors = orderBefore.filter((id) => orderAfter.includes(id))
  expect(survivors.length).toBeGreaterThan(0)
  expect(orderAfter.filter((id) => survivors.includes(id))).toEqual(survivors)
})

test('an empty newest page does not blank the transcript', async ({ page }) => {
  test.setTimeout(180_000)
  await stubFlappingEventStream(page)
  await openPagedHistoryJob(page)
  const renderedBefore = (await renderedMessageIDs(page)).length
  expect(renderedBefore).toBeGreaterThan(0)

  // A newest page that comes back empty (transcript not flushed yet) must
  // leave the rendered conversation alone rather than clearing it.
  await page.route(`**${historyURLFragment}*`, async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ sessionId: e2ePagedHistorySessionID, messages: [], page: { hasMoreBefore: false } }),
    })
  })

  await waitForNewestPageReload(page)

  await expect(page.getByText(e2ePagedHistoryLastAnswer, { exact: true })).toHaveCount(1)
  expect((await renderedMessageIDs(page)).length).toBe(renderedBefore)
})

test('the chat page does not loop resolving an unresolvable AI Provider reference', async ({ page }) => {
  test.setTimeout(60_000)
  let resolveCalls = 0
  page.on('request', (request) => {
    if (request.url().includes('/api/v1/ai-provider/display-info/resolve')) resolveCalls += 1
  })

  // The seeded session references an AI Provider that is not installed here, so the
  // page can never resolve it. Re-asking forever starved the browser's
  // per-origin connection pool and kept the page re-rendering.
  await openPagedHistoryJob(page)
  await page.waitForTimeout(5_000)
  const afterIdle = resolveCalls
  await page.waitForTimeout(5_000)

  expect(resolveCalls).toBeLessThanOrEqual(afterIdle + 1)
  expect(resolveCalls).toBeLessThan(10)
})

// The message queue reports the message the backend is currently running as
// `active`, and the run persists it before the AI Provider produces anything. On a
// turn long enough to push it out of the newest page it is therefore on disk
// but ABOVE the loaded window, and treating "not in the rendered list" as "not
// sent yet" appended the user's own question below the replies to it.
const runningQueueActiveID = `${e2ePagedHistorySessionID}-seed-0`

async function stubQueueRunningTheOpeningQuestion(page: Page) {
  await page.route('**/api/v1/job/*/message-queue*', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        code: 0,
        queue: {
          jobId: e2ePagedHistoryJobID,
          version: 1,
          paused: false,
          willContinue: true,
          items: [],
          active: {
            id: runningQueueActiveID,
            state: 'processing',
            // Fixed epoch timestamp: unambiguously older than every record the
            // newest page carries, whatever wall clock the fixture seeded with.
            createdAt: 1,
            messages: [{ content: e2ePagedHistoryFirstQuestion }],
          },
        },
      }),
    })
  })
}

test('the running message stays above the loaded window instead of below its replies', async ({ page }) => {
  test.setTimeout(180_000)
  await stubQueueRunningTheOpeningQuestion(page)
  await stubFlappingEventStream(page)
  await openPagedHistoryJob(page)

  // Pinned to the front of the window, not appended after the newest reply.
  await expect.poll(async () => (await renderedMessageIDs(page))[0], {
    timeout: 30_000,
    message: 'the running message never rendered above the loaded window',
  }).toBe(runningQueueActiveID)
  const idsOnLoad = await renderedMessageIDs(page)
  expect(idsOnLoad[idsOnLoad.length - 1]).not.toBe(runningQueueActiveID)
  await expect(page.getByText(e2ePagedHistoryFirstQuestion, { exact: true })).toHaveCount(1)

  // A newest-page reload must not move it back to the end of the list.
  await waitForNewestPageReload(page)
  expect((await renderedMessageIDs(page))[0]).toBe(runningQueueActiveID)

  // Paging back brings in the real record. Poll on the opening ANSWER, not the
  // question: the pinned stand-in already renders the question's text, so
  // waiting on that would pass without any paging happening at all.
  const list = page.getByTestId('message-list')
  const firstAnswer = page.getByText(e2ePagedHistoryFirstAnswer, { exact: true })
  await expect.poll(async () => {
    await list.evaluate((el) => { el.scrollTop = 0 })
    await page.waitForTimeout(200)
    return await firstAnswer.count()
  }, { timeout: 60_000, message: 'backwards paging never reached the opening exchange' }).toBeGreaterThan(0)

  // The real record supersedes the stand-in: still exactly one opening
  // question, still at the top, and nothing is pinned any more.
  await expect(page.getByText(e2ePagedHistoryFirstQuestion, { exact: true })).toHaveCount(1)
  await expect(page.locator('[data-round-head-pinned="true"]')).toHaveCount(0)
  const idsAfterPaging = await renderedMessageIDs(page)
  expect(idsAfterPaging[0]).toBe(runningQueueActiveID)
  expect(new Set(idsAfterPaging).size).toBe(idsAfterPaging.length)
})

test('keeps the newest page on open and retains revealed history after returning to the bottom', async ({ page }) => {
  test.setTimeout(180_000)
  await openPagedHistoryJob(page)

  // The newest page already fills the viewport. Prefetching the previous page
  // must not insert its messages before the reader scrolls up.
  expect(await renderedMessageIDs(page)).toHaveLength(80)

  const list = page.getByTestId('message-list')
  const firstQuestion = page.getByText(e2ePagedHistoryFirstQuestion, { exact: true })
  await expect.poll(async () => {
    await list.evaluate((el) => { el.scrollTop = 0 })
    await page.waitForTimeout(200)
    return await firstQuestion.count()
  }, { timeout: 40_000, message: 'backwards paging never reached the opening question' }).toBeGreaterThan(0)

  // The whole transcript is loaded now: nothing may be hidden above the top,
  // which is what silently dropped the opening exchange out of the render.
  const ids = await renderedMessageIDs(page)
  expect(ids[0]).toBe(`${e2ePagedHistorySessionID}-seed-0`)
  expect(ids).toHaveLength(e2ePagedHistoryRecordCount)
  await expect(page.getByTestId('message-history-loader')).toHaveCount(0)

  const backToBottom = page.getByTestId('timeline-back-to-bottom')
  await backToBottom.click()
  await expect(backToBottom).toHaveCount(0)
  await expect.poll(() => list.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight)).toBeLessThan(2)
  expect(await renderedMessageIDs(page)).toEqual(ids)
  await expect(page.getByTestId('message-history-loader')).toHaveCount(0)
})

const foldedThoughts = Array.from({ length: 79 }, (_, index) => ({
  id: `thought-${index}`,
  role: 'assistant',
  content: 'A step in the process',
  isThinking: true,
}))

test('automatically fills a short collapsed transcript and hides the history control', async ({ page }) => {
  await page.route(`**${historyURLFragment}*`, async (route) => {
    const before = new URL(route.request().url()).searchParams.get('before')
    const messages = before === 'opening'
      ? [{ id: 'question', role: 'user', content: 'Opening question in the compact transcript' }]
      : before === 'process'
        ? foldedThoughts
        : [
          { id: 'progress', role: 'assistant', content: 'Preparing the answer' },
          { id: 'latest', role: 'assistant', content: e2ePagedHistoryLastAnswer },
          {
            id: 'round-usage', role: 'assistant', content: '',
            roundUsage: { id: 'round-usage', totalTokens: 100, estimated: false, startedAt: 1_000, finishedAt: 6_000, tokensPerSecond: 20 },
          },
        ]
    const nextCursor = before === 'opening' ? undefined : before === 'process' ? 'opening' : 'process'
    await route.fulfill({ json: {
      sessionId: e2ePagedHistorySessionID, sessionOrder: 1, messages,
      page: { hasMoreBefore: !!nextCursor, beforeCursor: nextCursor },
    } })
  })

  await openPagedHistoryJob(page)
  await expect(page.getByText('Opening question in the compact transcript')).toBeVisible()
  await expect(page.getByTestId('reply-process-header')).toHaveCount(1)
  await expect(page.getByTestId('message-history-loader')).toHaveCount(0)
  const replies = page.locator('[data-message-role="assistant"]')
  const finalReply = replies.filter({ hasText: e2ePagedHistoryLastAnswer })
  const sessionTitle = `Session ID: ${e2ePagedHistorySessionID}`
  await expect(replies.getByText('Preparing the answer', { exact: true })).toBeVisible()
  await expect(replies.getByTitle(sessionTitle)).toHaveCount(1)
  await expect(replies.getByRole('button', { name: 'Reply', exact: true })).toHaveCount(1)
  await expect(finalReply.getByTitle(sessionTitle)).toBeVisible()
  await expect(finalReply.getByRole('button', { name: 'Reply', exact: true })).toBeVisible()
  await expect(finalReply.getByTestId('message-tokens-per-second')).toHaveText('20 tok/s')
  expect(await page.getByTestId('message-list').evaluate((el) => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1)
})

test('loads several turns in one action when a raw page contains only one visible reply', async ({ page }) => {
  await page.route(`**${historyURLFragment}*`, async (route) => {
    const before = new URL(route.request().url()).searchParams.get('before')
    if (!before) {
      await route.continue()
      return
    }
    if (before === 'older-turns') {
      const messages = Array.from({ length: 4 }, (_, index) => [
        { id: `old-question-${index}`, role: 'user', content: `Earlier question ${index + 1}` },
        { id: `old-answer-${index}`, role: 'assistant', content: `Earlier answer ${index + 1}` },
      ]).flat()
      await route.fulfill({ json: { sessionId: e2ePagedHistorySessionID, messages, page: { hasMoreBefore: false } } })
      return
    }
    const messages = [...foldedThoughts, { id: 'reply', role: 'assistant', content: 'Previous reply' }]
    await route.fulfill({ json: { sessionId: e2ePagedHistorySessionID, messages, page: { hasMoreBefore: true, beforeCursor: 'older-turns' } } })
  })

  await openPagedHistoryJob(page)
  const latestAnswer = page.getByText(e2ePagedHistoryLastAnswer, { exact: true })
  const before = await latestAnswer.evaluate((el) => el.getBoundingClientRect().top)
  await page.getByRole('button', { name: 'View earlier messages' }).evaluate((button: HTMLButtonElement) => button.click())

  await expect(page.getByText('Earlier question 1', { exact: true })).toHaveCount(1)
  await expect(page.getByText('Earlier answer 4', { exact: true })).toHaveCount(1)
  await expect(page.getByText('Previous reply', { exact: true })).toHaveCount(1)
  await expect(page.getByTestId('message-history-loader')).toHaveCount(0)
  const after = await latestAnswer.evaluate((el) => el.getBoundingClientRect().top)
  expect(Math.abs(after - before)).toBeLessThan(3)
})
