import { randomUUID } from 'node:crypto'
import { devices } from '@playwright/test'
import { expect, test, type Page } from '../fixtures/test'
import { e2eFrontendURL, installE2EAuthCookie } from '../fixtures/e2e-environment'
import { graphFixtureProvider } from '../fixtures/graph'

const isGroupChat = (url: URL) => url.pathname === '/api/v1/job/group-chat'

function messages(first: number, count: number) {
  return Array.from({ length: count }, (_, index) => {
    const number = first + index
    return {
      id: `message-${number}`, jobId: `job-${number}`, sessionId: `session-${number}`,
      agentId: 'agent-1', agent: { id: 'agent-1', name: 'Main Agent' },
      title: 'Timeline test', workdir: '', role: 'user', timestamp: 1_700_000_000_000 + number * 1000,
      content: `Group timeline message ${number}`,
    }
  })
}

async function openGroupChat(page: Page) {
  await page.addInitScript(() => localStorage.setItem('quartet-language', 'en'))
  await page.goto('/')
  const list = page.getByTestId('group-chat-home').locator('.group-chat-timeline')
  await expect(list).toBeVisible({ timeout: 20_000 })
  return list
}

const distanceFromBottom = (node: HTMLElement) => node.scrollHeight - node.clientHeight - node.scrollTop

test('group chat keeps the latest message aligned through a keyboard viewport resize', async ({ page }) => {
  const viewport = { width: 393, height: 852 }
  await page.setViewportSize(viewport)
  await page.route(isGroupChat, route => route.fulfill({
    json: { messages: messages(1, 4), nextCursor: '', revision: 'keyboard' },
  }))

  const timeline = await openGroupChat(page)
  const latest = timeline.getByText('Group timeline message 4', { exact: true })
  const composer = page.getByTestId('group-chat-home').getByRole('textbox', { name: 'Message', exact: true })
  const gap = () => latest.evaluate(node =>
    node.closest('.group-chat-timeline')!.getBoundingClientRect().bottom - node.getBoundingClientRect().bottom)
  await expect(latest).toBeInViewport()
  const originalGap = await gap()

  await composer.focus()
  await page.setViewportSize({ ...viewport, height: 500 })
  await expect.poll(() => timeline.evaluate(node => node.scrollHeight - node.clientHeight)).toBeGreaterThan(0)
  await expect.poll(() => timeline.evaluate(distanceFromBottom)).toBeLessThanOrEqual(1)
  await expect(latest).toBeInViewport()

  await composer.blur()
  await page.setViewportSize(viewport)
  await expect.poll(() => timeline.evaluate(node => node.scrollHeight - node.clientHeight)).toBe(0)
  await expect.poll(async () => Math.abs(await gap() - originalGap)).toBeLessThanOrEqual(1)
  await expect(page.getByTestId('timeline-back-to-bottom')).toHaveCount(0)
})

test('mobile compact chat pairs a question and reply in a single full-width row', async ({ page }) => {
  await page.setViewportSize({ width: 393, height: 852 })
  const [first, question] = messages(1, 2)
  const runningSession = { ...question, title: 'Active conversation', mode: 'interactive', startedAt: question.timestamp }
  await page.route(isGroupChat, route => route.fulfill({
    json: { messages: [first, question, {
      ...question, id: 'reply-2', role: 'assistant', questionId: question.id, timestamp: question.timestamp + 100,
      content: 'Compact reply to question two', state: 'streaming', aiProviderId: 'codex', modelId: 'gpt-5.4',
    }, {
      ...question, id: 'message-3', timestamp: question.timestamp + 200, content: 'Another question in the same session', state: 'queued',
    }], runningSessions: [runningSession], nextCursor: '', revision: 'compact' },
  }))
  const timeline = await openGroupChat(page)
  const navigator = page.getByRole('button', { name: 'Jump to a user message', exact: true })
  await expect(navigator).toBeVisible()

  await page.getByRole('button', { name: 'Open navigation' }).click()
  const drawer = page.getByRole('dialog', { name: 'Main navigation' })
  const home = drawer.getByRole('button', { name: 'Group chat', exact: true })
  const compact = drawer.getByRole('button', { name: 'Compact view', exact: true })
  await compact.click({ trial: true })
  const [homeBounds, compactBounds] = await Promise.all([home.boundingBox(), compact.boundingBox()])
  expect(homeBounds!.y).toBe(compactBounds!.y)
  expect(homeBounds!.x + homeBounds!.width).toBe(compactBounds!.x)
  await compact.click()
  await expect(drawer).toBeHidden()

  const row = timeline.locator('[data-user-message-id="group-job-2:session-2:message-2"]')
  const preview = row.locator('.group-chat-preview')
  const [timelineBounds, previewBounds] = await Promise.all([timeline.boundingBox(), preview.boundingBox()])
  const { x, width } = previewBounds!
  expect(x - timelineBounds!.x).toBeCloseTo(12, 0)
  expect(timelineBounds!.x + timelineBounds!.width - x - width).toBeCloseTo(20, 0)
  await expect(timeline.locator('.group-chat-turn')).toHaveCount(3)
  await expect(preview.locator('.group-chat-preview-prompt')).toHaveText(question.content)
  await expect(preview.locator('.group-chat-preview-response')).toHaveText('Compact reply to question two')
  await expect(preview.locator('.group-chat-preview-footer')).toContainText('Running')
  await expect(navigator).toBeVisible()
  await page.getByTestId('running-chat-sessions').getByRole('button', { name: /Active conversation/ }).click()
  await expect(row).toBeFocused()
  await preview.click()
  await expect(preview).toHaveAttribute('aria-expanded', 'true')
  await expect(row.locator('.user-bubble')).toContainText(question.content)
  await expect(row.getByText('Compact reply to question two', { exact: true })).toBeVisible()
})

test('group chat opens the message navigator from the side marks and pages on scroll', async ({ page }) => {
  await page.setViewportSize({ width: 393, height: 852 })
  const requests: string[] = []
  await page.route(isGroupChat, route => {
    const cursor = new URL(route.request().url()).searchParams.get('before')
    if (cursor) requests.push(cursor)
    return route.fulfill({ json: cursor
      ? { messages: messages(1, 20), nextCursor: '', revision: 'earlier' }
      : { messages: messages(21, 20), nextCursor: 'earlier', revision: 'recent' } })
  })
  const list = await openGroupChat(page)
  const trigger = page.getByRole('button', { name: 'Jump to a user message', exact: true })
  const panel = page.getByRole('region', { name: 'Jump to a user message', exact: true })
  await expect(trigger.locator('span')).toHaveCount(5)
  await expect(trigger.locator('[data-current="true"]')).toHaveCSS('width', '16px')
  await expect(trigger.locator('[data-current="false"]').first()).toHaveCSS('width', '9px')
  await expect(list.getByText('Group timeline message 40', { exact: true })).toBeInViewport()

  await trigger.hover()
  await expect(panel).toBeVisible()
  await page.mouse.move(0, 0)
  await expect(panel).toHaveCount(0)

  const initialBounds = (await trigger.boundingBox())!
  const x = initialBounds.x + initialBounds.width / 2
  const y = initialBounds.y + initialBounds.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x - 12, y - 100, { steps: 8 })
  await page.mouse.up()
  await expect(panel).toHaveCount(0)
  const movedBounds = (await trigger.boundingBox())!
  expect(movedBounds.x).toBeCloseTo(initialBounds.x)
  expect(movedBounds.y).toBeCloseTo(initialBounds.y - 100, 0)

  await trigger.click()

  const entries = panel.locator('.user-message-navigation-entries')
  const firstEarlier = panel.getByRole('button', { name: /^Group timeline message 1\b/ })
  const firstRecent = panel.getByRole('button', { name: /^Group timeline message 21\b/ })
  await expect.poll(() => entries.evaluate(node => node.scrollTop)).toBeGreaterThan(0)
  expect(requests).toEqual([])
  await entries.hover()
  await page.mouse.wheel(0, -2_000)
  await expect(firstEarlier).toHaveCount(1)
  expect(requests).toEqual(['earlier'])
  await expect(firstRecent).toBeInViewport()
  const restoredTop = (await firstRecent.boundingBox())!.y - (await entries.boundingBox())!.y
  expect(Math.abs(restoredTop)).toBeLessThan(1)

  await firstEarlier.click()
  await expect(panel).toHaveCount(0)
  await expect(list.getByText('Group timeline message 1', { exact: true })).toBeInViewport()
})

test('mobile chat configuration keeps touch targets and adapts to large text', async ({ browser }) => {
  const viewport = { width: 393, height: 852 }
  const context = await browser.newContext({ ...devices['iPhone 15'], viewport, screen: viewport, baseURL: e2eFrontendURL })
  try {
    const page = await context.newPage()
    await installE2EAuthCookie(page)
    const provider = {
      ai_provider_id: 'mobile-fixture', type: 'codex', display_name: 'Test provider with a long display name',
      model_id: 'quick', available: true,
      models: { availableModels: [{ modelId: 'quick', name: 'Quick model' }, { modelId: 'deep', name: 'Deep model' }], currentModelId: 'quick' },
      thoughtLevels: { availableThoughtLevels: [{ id: 'high', name: 'High' }], currentThoughtLevelId: 'high' },
    }
    const environmentName = 'Test execution environment with a long name for checking the composer on narrow screens'
    await page.route('**/api/v1/execution-environments', route => route.fulfill({
      json: { environments: [
        { id: 'fixture-environment', name: environmentName, status: 'online', canExecute: true },
        { id: 'short-environment', name: 'MacbookPro', status: 'online', canExecute: true },
      ] },
    }))
    await page.route(url => url.pathname === '/api/v1/ai-provider/list', route => route.fulfill({
      json: { code: 0, job_enable: true, ai_provider_list: [provider] },
    }))
    await page.route(/\/api\/v1\/execution-environments\/(fixture-environment|short-environment)\/metrics$/, route => route.fulfill({
      json: { hostname: 'Test Mac', cpu: null, memory: null, disk: null, errors: [] },
    }))
    await page.route('**/api/v1/ai-provider/config', route => route.fulfill({
      json: { code: 0, thoughtLevels: route.request().postDataJSON().model === 'quick' ? provider.thoughtLevels : {
        availableThoughtLevels: [{ id: 'medium', name: 'Medium' }, { id: 'max', name: 'Max' }], currentThoughtLevelId: 'medium',
      } },
    }))
    await page.route('**/api/v1/ai-provider/usage?type=codex', route => route.fulfill({
      json: {
        code: 0,
        codex: {
          plan_type: 'pro', reset_credits: 0,
          primary_window: { used_percent: 20, limit_window_seconds: 18_000, reset_at: 0, reset_after_seconds: 0 },
          secondary_window: { used_percent: 45, limit_window_seconds: 604_800, reset_at: 0, reset_after_seconds: 0 },
        },
      },
    }))
    await page.route(isGroupChat, route => route.fulfill({ json: { messages: messages(1, 2), nextCursor: '', revision: 'mobile' } }))
    const timeline = await openGroupChat(page)

    const footer = page.getByTestId('chat-input-footer')
    const trigger = footer.getByRole('button', { name: 'Model configuration', exact: true })
    const panel = page.locator('.chat-model-configuration .mobile-dropdown-sheet')
    const refresh = footer.getByRole('button', { name: 'Refresh', exact: true })
    const history = footer.getByRole('button', { name: 'Presets and history', exact: true })
    const send = footer.getByRole('button', { name: 'Send', exact: true })
    const actions = footer.locator('.chat-input-actions')
    const scrollableControls = footer.locator('.chat-input-controls')
    const contextStrip = footer.locator('.chat-input-context')
    const resourceReadings = contextStrip.locator('.system-stats-summary-metric > span')
    const usage = footer.getByTestId('ai-provider-usage-card')
    const messageNavigator = page.getByRole('button', { name: 'Jump to a user message', exact: true })
    await expect(footer.getByRole('button', { name: '5h · 20% used · 80% left', exact: true })).toBeVisible()
    const wideWidth = 640
    const narrowWidth = 320
    const actionWidths: number[] = []
    for (const width of [wideWidth, viewport.width, narrowWidth]) {
      if (page.viewportSize()?.width !== width) await page.setViewportSize({ ...viewport, width })
      await expect(timeline).toHaveCSS('width', `${width}px`)
      await expect(messageNavigator).toHaveCSS('width', '44px')
      await expect(messageNavigator).toHaveCSS('height', '44px')
      await expect(trigger).toBeVisible()
      const configurationValues = trigger.locator('.choice-picker-value > span')
      await expect(configurationValues).toHaveCount(3)
      expect(await configurationValues.evaluateAll(values => {
        const top = values[0].getBoundingClientRect().top
        return values.every(value => value.getBoundingClientRect().top === top)
      })).toBe(true)
      const bounds = await trigger.boundingBox()
      expect(bounds?.height).toBeGreaterThanOrEqual(44)
      expect(bounds?.width).toBeGreaterThanOrEqual(44)
      await trigger.tap({ position: { x: 22, y: 3 } })
      await expect(panel).toBeInViewport()
      await page.keyboard.press('Escape')
      await expect(trigger).toBeFocused()
      await expect(refresh).toHaveCSS('width', '44px')
      await expect(refresh).toHaveCSS('height', '44px')
      await expect(history).toHaveText('')
      const controls = actions.getByRole('button')
      await expect(controls).toHaveCount(3)
      const frames = await controls.evaluateAll(buttons => buttons.map(button => {
        const { left, right, top, width, height } = button.getBoundingClientRect()
        return { left, right, width, height, centerY: top + height / 2 }
      }))
      actionWidths.push(frames[0].width)
      const gap = frames[1].left - frames[0].right
      for (const frame of frames) expect(frame.width).toBeCloseTo(frame.height, 1)
      for (let index = 1; index < frames.length; index += 1) {
        expect(frames[index].centerY).toBeCloseTo(frames[0].centerY, 0)
        expect(frames[index].left - frames[index - 1].right).toBeCloseTo(gap, 0)
      }
      expect(gap).toBeGreaterThanOrEqual(0)
      expect(gap).toBeLessThanOrEqual(4)
      if (width === wideWidth) await expect(resourceReadings.first()).toBeVisible()
      if (width === narrowWidth) await expect(resourceReadings.first()).toBeHidden()
      const [contextBox, configurationBox, usageBox] = await Promise.all([
        contextStrip.boundingBox(), trigger.boundingBox(), usage.boundingBox(),
      ])
      for (const box of [contextBox, configurationBox, usageBox]) {
        expect(box!.y + box!.height / 2).toBeCloseTo(frames[0].centerY, 0)
      }
      expect(configurationBox!.x).toBeGreaterThanOrEqual(contextBox!.x + contextBox!.width)
      expect(usageBox!.x).toBeGreaterThanOrEqual(configurationBox!.x + configurationBox!.width)
      await expect(send).toBeInViewport({ ratio: 1 })
      await refresh.scrollIntoViewIfNeeded()
      await expect(refresh).toBeInViewport({ ratio: 0.98 })
      await expect(send).toBeInViewport({ ratio: 1 })
      if (width === narrowWidth) {
        expect(await scrollableControls.evaluate(row => row.scrollLeft)).toBeGreaterThan(0)
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width)
    }
    expect(actionWidths.at(-1)!).toBeLessThan(actionWidths[0])

    await page.locator('html').evaluate(node => { node.style.fontSize = '200%' })
    await trigger.tap()
    const fields = panel.locator('.chat-model-configuration-field')
    await expect(fields).toHaveCount(3)
    const [providerField, modelField, thoughtField] = await fields.evaluateAll(buttons =>
      buttons.map(button => ({ y: button.getBoundingClientRect().top, height: button.getBoundingClientRect().height })))
    expect(providerField.y).toBe(modelField.y)
    expect(providerField.height).toBe(modelField.height)
    expect(thoughtField.y).toBeGreaterThan(modelField.y)
    const allModels = panel.getByRole('region', { name: 'All models' })
    const favorites = panel.getByRole('region', { name: 'Favorites' })
    const favoriteDeep = { name: 'Favorite Deep model', exact: true }
    await expect(allModels.getByRole('button', { name: 'Default', exact: true })).toBeVisible()
    await allModels.getByRole('button', favoriteDeep).tap()
    await expect(allModels.getByRole('button', favoriteDeep)).toHaveAttribute('aria-pressed', 'true')
    await favorites.getByRole('button', { name: 'Deep model', exact: true }).tap()
    await panel.getByRole('button', { name: 'Thinking level', exact: true }).tap()
    await expect(panel.getByRole('button', { name: 'High', exact: true })).toHaveCount(0)
    await panel.getByRole('button', { name: 'Max', exact: true }).tap()
    await expect(panel.getByRole('button', { name: 'Max', exact: true })).toHaveAttribute('aria-pressed', 'true')
    const close = panel.getByRole('button', { name: 'Close', exact: true })
    await expect(close).toHaveCSS('height', '44px')
    await close.tap()
    await expect(panel).toHaveCount(0)
    await expect(trigger).toBeFocused()
    await expect(trigger).toHaveText(`${provider.display_name} · Deep model · Max`)

    await trigger.tap()
    await expect(favorites.getByRole('button', { name: 'Deep model', exact: true })).toHaveAttribute('aria-pressed', 'true')
    await allModels.getByRole('button', { name: 'Default', exact: true }).tap()
    await expect(allModels.getByRole('button', { name: 'Quick model', exact: true })).toHaveAttribute('aria-pressed', 'true')
    await favorites.getByRole('button', favoriteDeep).tap()
    await expect(favorites).toHaveCount(0)
    await close.tap()

    const environmentPicker = footer.getByRole('button', { name: 'Execution environments', exact: true })
    await environmentPicker.tap()
    await page.getByRole('button', { name: new RegExp(environmentName) }).tap()
    const environmentLabel = environmentPicker.locator('.choice-picker-name')
    await expect(environmentLabel).toHaveText(environmentName)
    await expect(environmentLabel).toHaveCSS('white-space', 'nowrap')
    await expect(environmentPicker).toHaveAttribute('title', environmentName)
    expect(await environmentLabel.evaluate(label => {
      const range = document.createRange()
      range.selectNodeContents(label)
      const baselines = new Set(Array.from(range.getClientRects(), rect => rect.top))
      return baselines.size === 1 && label.scrollWidth > label.clientWidth
    })).toBe(true)
    await expect(resourceReadings.first()).toBeHidden()
    await expect(contextStrip.locator('.system-stats-summary-metric > svg').first()).toBeVisible()
    const meters = contextStrip.locator('.system-stats-summary-metric > meter')
    await expect(meters).toHaveCount(3)
    for (const meter of await meters.all()) await expect(meter).toBeVisible()
    const [historyBox, uploadBox] = await Promise.all([history.boundingBox(), actions.locator('.upload-btn').boundingBox()])
    expect(uploadBox!.x - historyBox!.x - historyBox!.width).toBeCloseTo(2, 0)
    await expect(send).toBeInViewport({ ratio: 1 })
    expect(await actions.evaluate(row => row.scrollWidth)).toBe(await actions.evaluate(row => row.clientWidth))

    await page.setViewportSize({ ...viewport, width: 240 })
    await expect(send).toBeInViewport({ ratio: 1 })
    expect(await actions.evaluate(row => row.scrollWidth)).toBe(await actions.evaluate(row => row.clientWidth))

    await page.setViewportSize({ ...viewport, width: wideWidth })
    await environmentPicker.tap()
    await page.getByRole('button', { name: /MacbookPro/ }).tap()
    await expect(environmentLabel).toHaveText('MacbookPro')
    await expect(resourceReadings.first()).toBeVisible()

    await expect(messageNavigator.locator('span')).toHaveCount(2)
    await messageNavigator.tap()
    await expect(page.getByRole('region', { name: 'Jump to a user message', exact: true })).toBeInViewport()
  } finally {
    await context.close()
  }
})

for (const outsideHead of [false, true]) {
  test(`stopping a reply while browsing the home timeline (${outsideHead ? 'located reply' : 'recent reply'})`, async ({ page }) => {
    const [question, ...recent] = messages(1, 40)
    const session = { ...question, mode: 'interactive', title: 'Active session', startedAt: question.timestamp }
    const reply = {
      ...session, id: 'running-reply', role: 'assistant', state: 'streaming', replying: true,
      content: 'Partial answer',
      activity: [{
        id: 'tool-1', kind: 'tool', content: '', startedAt: session.startedAt,
        toolCallName: 'read_file', toolCallStatus: 'Processing',
      }],
    }
    let stopped = false
    let confirmed = false
    await page.route(`**/api/v1/job/${session.jobId}/stop`, route => {
      stopped = true
      return route.fulfill({ json: { code: 0, status: 'stopped' } })
    })
    await page.route(`**/api/v1/job/${session.jobId}/home-chat-confirmation`, route => {
      expect(route.request().postDataJSON()).toEqual({ version: 1 })
      confirmed = true
      return route.fulfill({ json: { code: 0 } })
    })
    await page.route(isGroupChat, route => {
      const query = new URL(route.request().url()).searchParams
      if (query.get('runningJobId') === session.jobId) {
        return route.fulfill({ json: { messages: [reply], nextCursor: '', revision: '' } })
      }
      const revision = confirmed ? 'confirmed' : stopped ? 'stopped' : 'running'
      const currentReply = stopped ? {
        ...reply, state: undefined, replying: undefined, finishedAt: session.startedAt + 1200,
        activity: [{ ...reply.activity[0], toolCallStatus: 'Placeholder' }],
      } : reply
      if (query.get('completedJobId') === session.jobId && query.get('completionVersion') === '1') {
        return route.fulfill({ json: { messages: [], locatedMessage: currentReply, nextCursor: '', revision: '' } })
      }
      return route.fulfill({ json: query.get('revision') === revision
        ? { unchanged: true, messages: [], nextCursor: '', revision }
        : {
          messages: outsideHead ? recent : [{ ...question, state: stopped ? undefined : 'processing' }, currentReply, ...recent],
          runningSessions: stopped ? undefined : [session],
          endedSessions: stopped && !confirmed ? [{ ...session, completionVersion: 1 }] : undefined,
          nextCursor: '', revision,
        } })
    })

    const list = await openGroupChat(page)
    const homeUrl = page.url()
    const running = page.getByTestId('running-chat-sessions')
    const viewAll = running.getByRole('button', { name: /^View all/ })
    const confirmName = `Mark “${session.title}” as seen`
    await running.getByRole('button', { name: session.title }).click()
    await expect(viewAll).toHaveCount(0)
    await expect(running.getByRole('checkbox', { name: confirmName })).toHaveCount(0)
    const card = list.getByRole('article').filter({ hasText: reply.content })
    const process = card.getByTestId('reply-process-header')
    const stop = card.getByRole('button', { name: 'Stop', exact: true })
    await expect(card).toBeInViewport()
    await expect(card).toBeFocused()
    const restingBackground = 'rgba(0, 0, 0, 0)'
    await expect(card).not.toHaveCSS('background-color', restingBackground)
    await expect(card).toHaveCSS('background-color', restingBackground)
    await running.getByRole('button', { name: session.title }).click()
    await expect(card).not.toHaveCSS('background-color', restingBackground)
    await expect(process).toHaveAttribute('data-active', 'true')
    await process.click()
    await expect(card.locator('[data-tool-status="processing"]')).toHaveCount(1)

    await stop.click()
    await expect(running.getByText('Ended', { exact: true })).toBeVisible()
    await expect(running.locator('.duration-badge--running')).toHaveCount(0)
    await expect(process).toHaveAttribute('data-active', 'false')
    await expect(process).toContainText('Execution ended')
    await expect(card.locator('[data-tool-status="processing"]')).toHaveCount(0)
    await expect(card.locator('.duration-badge--running')).toHaveCount(0)
    await expect(stop).toHaveCount(0)
    await expect(card).toBeInViewport()
    await expect(page.getByTestId('timeline-back-to-bottom')).toBeVisible()
    if (!outsideHead) await expect(list.getByText('Working', { exact: true })).toHaveCount(0)

    await page.reload()
    await expect(running.getByText('Ended', { exact: true })).toBeVisible()
    await expect(viewAll).toHaveCount(0)
    if (outsideHead) await expect(card).toHaveCount(0)
    await running.getByRole('button', { name: new RegExp(session.title) }).click()
    await expect(page).toHaveURL(homeUrl)
    await expect(card).toBeInViewport()
    await expect(card).toBeFocused()
    await expect(card).not.toHaveCSS('background-color', restingBackground)
    await expect(card).toHaveCSS('background-color', restingBackground)
    await expect(process).toHaveAttribute('data-active', 'false')

    const checkbox = running.getByRole('checkbox', { name: confirmName })
    await checkbox.check()
    await expect(checkbox).toBeChecked()
    await expect(running.locator('.running-chat-hidden-icon')).toBeVisible()
    await expect(running).toHaveCount(0)
    const refreshed = page.waitForResponse(response => isGroupChat(new URL(response.url())))
    await page.reload()
    await refreshed
    await expect(running).toHaveCount(0)
  })
}

test('home marks all ended cards as seen and keeps failed confirmations available to retry', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 852 })
  const [running, queued, ...ended] = messages(1, 9).map((row, index) => ({
    ...row, startedAt: row.timestamp, title: `Conversation ${index + 1}`,
    completionVersion: index >= 2 ? index : undefined,
  }))
  const failed = ended[ended.length - 1]
  const runningSessions = [{ ...running, status: 'running' }, { ...queued, status: 'pending' }]
  const saved = new Set<string>()
  const attempts = new Map<string, number>()
  const releaseFailure = Promise.withResolvers<void>()
  await page.route('**/api/v1/job/*/home-chat-confirmation', async route => {
    const jobId = new URL(route.request().url()).pathname.split('/').at(-2)!
    const card = ended.find(session => session.jobId === jobId)
    expect(card).toBeDefined()
    expect(route.request().method()).toBe('PUT')
    expect(route.request().postDataJSON()).toEqual({ version: card!.completionVersion })
    const attempt = (attempts.get(jobId) ?? 0) + 1
    attempts.set(jobId, attempt)
    if (jobId === failed.jobId && attempt === 1) {
      await releaseFailure.promise
      return route.fulfill({ status: 503, body: 'Confirmation storage unavailable' })
    }
    saved.add(jobId)
    return route.fulfill({ json: { code: 0 } })
  })
  await page.route(isGroupChat, route => route.fulfill({ json: {
    messages: [], runningSessions, endedSessions: ended.filter(card => !saved.has(card.jobId)),
    nextCursor: '', revision: `confirmed-${saved.size}`,
  } }))

  await openGroupChat(page)
  const preview = page.getByTestId('running-chat-sessions')
  const cards = preview.locator('.running-chat-card')
  await expect(cards.nth(2)).toBeInViewport({ ratio: 0.95 })
  await expect(cards.nth(3)).not.toBeInViewport()
  await page.setViewportSize({ width: 990, height: 852 })
  await expect(cards.nth(1)).toBeInViewport({ ratio: 0.95 })
  await expect(cards.nth(2)).not.toBeInViewport()
  await page.setViewportSize({ width: 393, height: 852 })
  await expect(cards.first()).toBeInViewport({ ratio: 0.95 })
  await expect(cards.nth(1)).not.toBeInViewport()

  const previous = preview.getByRole('button', { name: 'Previous conversation' })
  const next = preview.getByRole('button', { name: 'Next conversation' })
  await expect(previous).toBeDisabled()
  await next.click()
  await expect(cards.nth(1)).toBeInViewport({ ratio: 0.95 })
  await previous.click()
  await expect(cards.first()).toBeInViewport({ ratio: 0.95 })

  const dialog = page.getByTestId('running-chat-sessions-list-modal')
  await preview.getByRole('button', { name: `View all (${runningSessions.length + ended.length})`, exact: true }).click()
  const confirmAll = dialog.getByRole('button', { name: 'Mark all as seen' })
  await expect(dialog.getByRole('checkbox')).toHaveCount(ended.length)
  try {
    await confirmAll.click()
    await expect(confirmAll).toBeDisabled()
  } finally {
    releaseFailure.resolve()
  }

  await expect(dialog.getByRole('alert')).toContainText('Confirmation storage unavailable')
  await expect(dialog.getByRole('checkbox')).toHaveCount(1)
  await expect(dialog.getByRole('checkbox', { name: `Mark “${failed.title}” as seen` })).not.toBeChecked()
  await expect(preview.getByRole('checkbox')).toHaveCount(1)
  expect([...attempts.keys()].sort()).toEqual(ended.map(card => card.jobId).sort())

  await confirmAll.click()
  await expect(confirmAll).toHaveCount(0)
  await expect(dialog.getByRole('alert')).toHaveCount(0)
  expect(attempts.get(failed.jobId)).toBe(2)
  for (const session of runningSessions) {
    await expect(dialog.getByRole('button', { name: new RegExp(session.title) })).toBeVisible()
  }
  await expect(preview.getByRole('checkbox')).toHaveCount(0)
  await page.reload()
  await expect(preview.getByRole('button', { name: new RegExp(running.title) })).toBeVisible()
  await expect(preview.getByRole('checkbox')).toHaveCount(0)
})

test('home shows only the latest card for a job across runs', async ({ page }) => {
  const [question] = messages(1, 1)
  const first = { ...question, title: 'Repeated job', startedAt: question.timestamp, completionVersion: 1 }
  const second = { ...first, sessionId: 'second-session', startedAt: first.startedAt + 1000, completionVersion: 2 }
  const third = { ...first, sessionId: 'third-session', startedAt: second.startedAt + 1000, completionVersion: undefined }
  const { user } = await (await page.request.get('/api/v1/auth/me')).json()
  await page.addInitScript(({ userId, sessions }) => {
    const cards = sessions.map(session => ({ id: `${session.jobId}:ended:${session.completionVersion}`, session, ended: true }))
    localStorage.setItem(`sophia:home-session-cards:${userId}`, JSON.stringify({ cards }))
  }, { userId: user.id, sessions: [first, second] })

  const firstPoll = Promise.withResolvers<void>()
  let running = true
  let attempts = 0
  await page.route(`**/api/v1/job/${third.jobId}/home-chat-confirmation`, route => {
    expect(route.request().postDataJSON()).toEqual({ version: 3 })
    attempts++
    if (attempts === 1) return route.fulfill({ status: 503, body: 'Confirmation storage unavailable' })
    return route.fulfill({ json: { code: 0 } })
  })
  await page.route(isGroupChat, async route => {
    await firstPoll.promise
    await route.fulfill({ json: {
      messages: [], nextCursor: '', revision: running ? 'running' : 'ended',
      runningSessions: running ? [third] : [],
      endedSessions: !running && attempts < 2 ? [{ ...third, completionVersion: 3 }] : [],
    } })
  })

  const preview = page.getByTestId('running-chat-sessions')
  const cards = preview.locator('.running-chat-card')
  try {
    await openGroupChat(page)
    await expect(cards).toHaveCount(1)
    await expect(cards.locator('[data-session-id="second-session"]')).toBeVisible()
  } finally {
    firstPoll.resolve()
  }

  await expect(cards.locator('[data-session-id="third-session"]')).toBeVisible()
  await expect(cards).toHaveCount(1)
  await expect(preview.getByText('Ended', { exact: true })).toHaveCount(0)

  running = false
  await expect(preview.getByText('Ended', { exact: true })).toBeVisible()
  await expect(cards).toHaveCount(1)
  const confirm = preview.getByRole('checkbox', { name: 'Mark “Repeated job” as seen' })
  await confirm.click()
  await expect(page.getByRole('alert').filter({ hasText: 'Confirmation storage unavailable' })).toContainText('HTTP 503')
  await expect(confirm).not.toBeChecked()
  await confirm.check()
  await expect(preview).toHaveCount(0)
})

test('home shares confirmations with an iOS client across turns', async ({ page, request }) => {
  const provider = await graphFixtureProvider(request)
  const created = await request.post('/api/v1/job/create', {
    data: { agentId: 'agent-1', mode: 'interactive', aiProviderType: provider, groupChat: true },
  })
  expect(created.ok(), await created.text()).toBeTruthy()
  const { jobId } = await created.json() as { jobId: string }
  const jobPath = `/api/v1/job/${jobId}`
  const title = 'Shared home confirmation'
  const named = await request.put(`${jobPath}/title`, { data: { title } })
  expect(named.ok(), await named.text()).toBeTruthy()

  const iosHeaders = { 'X-Sophia-Client': 'ios' }
  const iosHome = async (revision?: string) => {
    const result = await request.get('/api/v1/job/group-chat', { headers: iosHeaders, params: { revision: revision ?? '' } })
    expect(result.ok(), await result.text()).toBeTruthy()
    const snapshot = await result.json()
    const completion = snapshot.endedSessions?.find((session: { jobId: string }) => session.jobId === jobId)
    return { revision: snapshot.revision as string, version: completion?.completionVersion as number | undefined }
  }
  const sendTurn = async (content: string) => {
    const clientMessageId = randomUUID()
    const result = await request.post(`${jobPath}/message`, {
      data: { clientMessageId, messages: [{ id: clientMessageId, role: 'user', type: 'text', content }] },
    })
    expect(result.ok(), await result.text()).toBeTruthy()
  }
  const confirmFromIOS = async (version: number) => {
    const result = await request.put(`${jobPath}/home-chat-confirmation`, { headers: iosHeaders, data: { version } })
    expect(result.ok(), await result.text()).toBeTruthy()
  }

  await sendTurn('First confirmation turn')
  await expect.poll(async () => (await iosHome()).version ?? 0).toBeGreaterThan(0)
  const timeline = await openGroupChat(page)
  const homeUrl = page.url()
  const preview = page.getByTestId('running-chat-sessions')
  const sessionCard = preview.getByRole('button', { name: new RegExp(title) })
  const confirm = preview.getByRole('checkbox', { name: `Mark “${title}” as seen` })
  await expect(confirm).toBeVisible()
  const first = await iosHome()
  const firstVersion = first.version!
  await sessionCard.click()
  await expect(page).toHaveURL(homeUrl)
  await expect(timeline.getByRole('article').filter({ hasText: 'Timer received: First confirmation turn' })).toBeFocused()
  await confirm.check()
  await expect(confirm).toHaveCount(0)
  const afterWeb = await iosHome(first.revision)
  expect(afterWeb.revision).not.toBe(first.revision)
  expect(afterWeb.version).toBeUndefined()

  await sendTurn('Second confirmation turn')
  await expect.poll(async () => (await iosHome()).version ?? 0).toBeGreaterThan(firstVersion)
  const secondVersion = (await iosHome()).version!
  await confirmFromIOS(firstVersion)
  expect((await iosHome()).version).toBe(secondVersion)
  await expect(confirm).toBeVisible({ timeout: 8000 })
  await sessionCard.click()
  await expect(timeline.getByRole('article').filter({ hasText: 'Timer received: Second confirmation turn' })).toBeFocused()
  await confirmFromIOS(secondVersion)
  await confirmFromIOS(firstVersion)
  await expect(confirm).toHaveCount(0, { timeout: 8000 })
  await expect(page.getByText('Second confirmation turn', { exact: true })).toBeVisible()
  const reloaded = page.waitForResponse(response => isGroupChat(new URL(response.url())))
  await page.reload()
  await reloaded
  await expect(confirm).toHaveCount(0)
})

test('scrolling to the top pages once and keeps the visible row across a head refresh', async ({ page }) => {
  const recent = messages(21, 20)
  const earlier = messages(1, 20)
  const pendingPage = Promise.withResolvers<void>()
  let headUpdated = false
  const requestedCursors: string[] = []
  await page.route(isGroupChat, async route => {
    const query = new URL(route.request().url()).searchParams
    const cursor = query.get('before')
    if (cursor) {
      requestedCursors.push(cursor)
      await pendingPage.promise
      await route.fulfill({ json: { messages: [...earlier, recent[0]], revision: 'earlier', nextCursor: '' } })
      return
    }
    const revision = headUpdated ? 'updated' : 'recent'
    const nextCursor = headUpdated ? 'new-boundary' : 'old-boundary'
    const pageMessages = headUpdated ? [...recent.slice(1), ...messages(41, 1)] : recent
    await route.fulfill({ json: query.get('revision') === revision
      ? { unchanged: true, messages: [], revision, nextCursor }
      : { messages: pageMessages, revision, nextCursor } })
  })

  const list = await openGroupChat(page)
  const bottom = page.getByTestId('timeline-back-to-bottom')
  const firstRecent = list.getByText('Group timeline message 21', { exact: true })
  const firstEarlier = list.getByText('Group timeline message 1', { exact: true })
  await expect(list.getByText('Group timeline message 40', { exact: true })).toBeInViewport()
  await expect(bottom).toHaveCount(0)

  await list.hover()
  await page.mouse.wheel(0, -220)
  await expect(bottom).toHaveAccessibleName('Back to bottom')
  expect(requestedCursors).toEqual([])
  await list.evaluate(node => { node.scrollTop = 0 })
  await expect(page.getByTestId('group-chat-loading-earlier')).toBeVisible()
  await expect.poll(() => requestedCursors).toEqual(['old-boundary'])

  headUpdated = true
  await expect(bottom).toHaveAccessibleName('New messages')
  await expect(firstRecent).toBeInViewport()
  await list.evaluate(node => { node.scrollTop = 110 })
  const anchorY = await firstRecent.evaluate(node => node.getBoundingClientRect().top)
  pendingPage.resolve()
  await expect(firstEarlier).toHaveCount(1)
  await expect(firstRecent).toHaveCount(1)
  const restoredY = await firstRecent.evaluate(node => node.getBoundingClientRect().top)
  expect(Math.abs(restoredY - anchorY)).toBeLessThanOrEqual(1)
  expect(requestedCursors).toEqual(['old-boundary'])

  await bottom.click()
  await expect(list.getByText('Group timeline message 41', { exact: true })).toBeInViewport()
  await expect(firstRecent).toHaveCount(1)
  await expect(firstEarlier).toHaveCount(1)
  await expect(bottom).toHaveCount(0)
  await expect.poll(() => list.evaluate(distanceFromBottom)).toBeLessThanOrEqual(1)
})

test('a late history page cannot move the viewport after returning to the bottom', async ({ page }) => {
  const pendingPage = Promise.withResolvers<void>()
  const requestedPage = Promise.withResolvers<void>()
  const handledPage = Promise.withResolvers<void>()
  await page.route(isGroupChat, async route => {
    if (new URL(route.request().url()).searchParams.has('before')) {
      requestedPage.resolve()
      await pendingPage.promise
      await route.fulfill({ json: { messages: messages(1, 1), revision: 'older', nextCursor: '' } })
      handledPage.resolve()
    } else {
      await route.fulfill({ json: { messages: messages(21, 20), revision: 'recent', nextCursor: 'earlier' } })
    }
  })
  const list = await openGroupChat(page)
  await expect(list.getByText('Group timeline message 40', { exact: true })).toBeInViewport()
  await list.evaluate(node => { node.scrollTop = 0 })
  await expect(page.getByTestId('group-chat-loading-earlier')).toBeVisible()
  await requestedPage.promise
  await page.getByTestId('timeline-back-to-bottom').click()
  pendingPage.resolve()
  await handledPage.promise
  await expect(list.getByText('Group timeline message 40', { exact: true })).toBeInViewport()
  await expect(list.getByText('Group timeline message 1', { exact: true })).toHaveCount(0)
  await expect(page.getByTestId('timeline-back-to-bottom')).toHaveCount(0)
  await expect.poll(() => list.evaluate(distanceFromBottom)).toBeLessThanOrEqual(1)
})

test('a short timeline fills automatically and offers retry after a failed page', async ({ page }) => {
  let attempts = 0
  let latestPolls = 0
  await page.route(isGroupChat, async route => {
    if (new URL(route.request().url()).searchParams.has('before')) {
      attempts++
      if (attempts === 1) {
        await route.fulfill({ status: 500, body: 'Earlier page fixture error' })
      } else {
        await route.fulfill({ json: { messages: messages(1, 24), revision: 'older', nextCursor: '' } })
      }
      return
    }
    latestPolls++
    await route.fulfill({ json: { messages: messages(25, 1), revision: 'recent', nextCursor: 'earlier' } })
  })
  const list = await openGroupChat(page)
  const retry = page.getByRole('button', { name: 'Load earlier messages' })
  await expect(retry).toBeVisible()
  await expect(page.getByRole('alert')).toContainText('Earlier page fixture error')
  await expect.poll(() => latestPolls).toBeGreaterThan(1)
  expect(attempts).toBe(1)

  await retry.click()
  await expect(list.getByText('Group timeline message 1', { exact: true })).toHaveCount(1)
  await expect(list.getByText('Group timeline message 25', { exact: true })).toBeInViewport()
  await expect(retry).toHaveCount(0)
  expect(attempts).toBe(2)
})

test('a large initial page renders a bounded window and reveals cached rows first', async ({ page }) => {
  const recent = messages(1, 1000).map((row, index) => ({ ...row, jobId: `job-${index % 20}` }))
  let requestsForEarlier = 0
  await page.route(isGroupChat, route => {
    if (new URL(route.request().url()).searchParams.has('before')) requestsForEarlier++
    return route.fulfill({ json: { messages: recent, revision: 'recent', nextCursor: 'earlier' } })
  })
  const list = await openGroupChat(page)
  await expect(list.getByText('Group timeline message 1000', { exact: true })).toBeInViewport()
  await expect(list.locator('.group-chat-message')).toHaveCount(80)
  await list.evaluate(node => { node.scrollTop = 0 })
  await expect(list.locator('.group-chat-message')).toHaveCount(160)
  await expect(list.getByText('Group timeline message 921', { exact: true })).toBeInViewport()
  expect(requestsForEarlier).toBe(0)
})
