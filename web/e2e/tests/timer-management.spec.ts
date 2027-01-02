import { spawn, execFileSync, type ChildProcess } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { backendEnvironment, detached, isBackendReady, stopChild } from '../fixtures/processes'
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { request as playwrightRequest, type APIRequestContext, type APIResponse, type TestInfo } from '@playwright/test'
import type { AIProviderInfo } from '../../src/types'
import { test, expect, showNewConversation } from '../fixtures/test'
import { e2eBackendURL, findAvailableLoopbackPort } from '../fixtures/e2e-environment'

const endpoint = '/api/v1/schedule'
const nextMinute = () => {
  const now = Date.now()
  return new Date(Math.ceil((now + 8000) / 60_000) * 60_000)
}

async function json<T>(result: Promise<APIResponse>): Promise<T> {
  const response = await result
  const raw = await response.text()
  expect(response.ok(), `${response.url()}: ${response.status()} ${raw}`).toBeTruthy()
  return JSON.parse(raw) as T
}

type Schedule = {
  id: string; name: string; approvalPreview: string; planState: string; runCount: number;
  agentId: string; workdir: string; aiProviderId?: string; modelId?: string; nextRunAt?: number; workflowVersion?: string; maxRuns?: number;
}
type Execution = {
  id: string; scheduleId: string; jobId?: string; status: string; error?: string; trigger?: string;
  configuration?: { workflowVersion?: string };
}
type Workflow = { id: string; updatedAt: string; config: ReturnType<typeof graph> }

function graph(marker: string, delay = false) {
  return {
    nodes: [
      { id: 'start', type: 'start' },
      { id: 'shell', title: 'Timer shell', type: 'shell', config: { script: `${delay ? 'sleep 3\n' : ''}echo ${marker}` } },
      { id: 'end', type: 'end' },
    ],
    edges: [
      { id: 'first', sourceNodeId: 'start', targetNodeId: 'shell' },
      { id: 'second', sourceNodeId: 'shell', targetNodeId: 'end' },
    ],
  }
}

async function newGraph(api: APIRequestContext, delay = false) {
  const { workflow } = await json<{ workflow: Workflow }>(api.post('/api/v1/graph/workflow', {
    data: { name: `Timer E2E ${randomUUID()}`, config: graph('graph-timer-success', delay) },
  }))
  return workflow
}

async function newTimer(api: APIRequestContext, data: object, enabled = true) {
  const spec = { name: `Timer E2E ${randomUUID()}`, cronExpr: '0 0 1 1 *', timeZone: 'UTC', ...data, enabled }
  const preview = await json<Schedule>(api.post(`${endpoint}/preview`, { data: spec }))
  return (await json<{ schedule: Schedule }>(api.post(`${endpoint}/create`, {
    data: { ...spec, expectedApproval: preview.approvalPreview },
  }))).schedule
}

async function executions(api: APIRequestContext, scheduleId: string, executionId = '') {
  return (await json<{ executions: Execution[] }>(api.get(`${endpoint}/executions`, { params: { scheduleId, executionId } }))).executions
}

async function completed(api: APIRequestContext, scheduleId: string, executionId: string) {
  await expect.poll(async () => (await executions(api, scheduleId, executionId))[0]?.status, { timeout: 20_000 }).toBe('completed')
  return (await executions(api, scheduleId, executionId))[0]
}

async function createAIProvider(api: APIRequestContext, modelID = 'timer-test-model') {
  const fixture = fileURLToPath(new URL('../fixtures/timer-ai-provider.cjs', import.meta.url))
  const { aiProvider } = await json<{ aiProvider: { ai_provider_id: string } }>(api.post('/api/v1/ai-provider/custom', {
    data: {
      display_name: 'Timer deterministic ACP',
      definition: { bin: process.execPath, acp_program: process.execPath, acp_args: [fixture, modelID] },
    },
  }))
  return aiProvider.ai_provider_id
}

test('edits one-time timer dates and times from the desktop calendar', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('quartet-language', 'en'))
  await page.goto('/')
  await showNewConversation(page)
  const newTimer = /^(New timer|新增定时器)$/
  await page.getByRole('button', { name: /^(Timer management|定时任务管理)$/ }).click()
  await page.getByRole('button', { name: newTimer }).click()

  const modal = page.getByRole('dialog', { name: newTimer })
  await expect(modal.getByRole('combobox', { name: 'Agent', exact: true })).toHaveCount(0)
  await expect(modal.getByLabel('Working directory', { exact: true })).toHaveCount(0)
  await modal.getByRole('group', { name: /^(Schedule type|计划类型)$/ }).getByRole('button', { name: /^(One time|单次)$/ }).click()
  const scheduledTime = modal.getByLabel(/^(Scheduled time|计划时间)$/)
  const picker = modal.getByRole('button', { name: /^(Open date and time picker|打开日期和时间选择器)$/ })
  const grid = modal.getByRole('grid')
  await scheduledTime.fill('2032-03-15T09:30')
  await picker.click()
  await expect(scheduledTime).toHaveCSS('height', '32px')
  await expect(modal.locator('.schedule-calendar-popover')).toHaveCSS('width', '240px')
  await expect(grid.locator('[data-date="2032-03-15"]')).toBeFocused()
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('Enter')
  await expect(scheduledTime).toHaveValue('2032-03-16T09:30')

  await modal.locator('input[type="time"]').fill('10:25')
  await expect(scheduledTime).toHaveValue('2032-03-16T10:25')
  await expect(modal.getByRole('status')).toContainText('10:25')
  await page.keyboard.press('Escape')
  await expect(grid).toHaveCount(0)
  await expect(modal).toBeVisible()

  await picker.click()
  await modal.getByRole('button', { name: /^(Clear|清除)$/ }).click()
  await expect(scheduledTime).toHaveValue('')
  await expect(grid).toHaveCount(0)

  await page.setViewportSize({ width: 390, height: 844 })
  await expect(picker).toBeHidden()
  await expect(scheduledTime).toHaveCSS('height', '44px')
})

test('creates and runs a Prompt timer in Web and opens its archived Job from the execution list', async ({ page, request }) => {
  test.setTimeout(65_000)
  const aiProviderId = await createAIProvider(request)
  await expect.poll(async () => {
    const { ai_provider_list } = await json<{ ai_provider_list: AIProviderInfo[] }>(request.get('/api/v1/ai-provider/list'))
    const aiProvider = ai_provider_list.find(item => item.ai_provider_id === aiProviderId)
    return aiProvider?.models?.availableModels.some(model => model.modelId === 'timer-test-model') ?? false
  }, { timeout: 15_000 }).toBe(true)
  const workdir = await fs.realpath(await fs.mkdtemp(path.join(process.env.QUARTET_E2E_RUN_DIR!, 'prompt-agent-')))
  const agent = await json<{ id: string }>(request.post('/api/v1/agent/create', {
    data: { title: 'Timer Prompt Agent', workdir, defaultAIProvider: aiProviderId, defaultModel: 'timer-test-model' },
  }))
  const name = `Browser Prompt ${randomUUID()}`
  await page.addInitScript(() => localStorage.setItem('quartet-language', 'en'))
  await page.goto('/')
  await showNewConversation(page)
  await expect(page.getByTestId('task-list-button')).toBeVisible()
  await expect(page.getByText('Scheduled Tasks', { exact: true })).toHaveCount(0)
  await expect(page.getByLabel('Hide scheduled tasks')).toHaveCount(0)
  await page.getByRole('button', { name: 'Timer management' }).click()
  await page.getByRole('button', { name: 'New timer' }).click()
  const modal = page.getByRole('dialog')
  const agentPicker = modal.getByRole('combobox', { name: 'Agent', exact: true })
  await modal.getByLabel('Name', { exact: true }).fill(name)
  await modal.getByRole('group', { name: 'Execution type' }).getByRole('button', { name: 'Prompt', exact: true }).click()
  await modal.getByLabel('Prompt', { exact: true }).fill('Summarize the timer test')
  await agentPicker.selectOption(agent.id)
  await expect(modal.getByRole('button', { name: 'Select AI Provider', exact: true })).toHaveCount(0)
  await expect(modal.getByRole('button', { name: 'Select model', exact: true })).toHaveCount(0)
  await expect(modal.getByLabel('Working directory', { exact: true })).toHaveCount(0)
  await modal.getByRole('combobox', { name: 'Frequency' }).selectOption('')
  await modal.getByLabel('Cron expression').fill('0 0 1 1 *')
  await modal.getByText('Execution limits', { exact: true }).click()
  await modal.getByLabel('Execution limit').fill('2')
  await modal.getByRole('button', { name: 'Confirm execution settings' }).click()
  await expect(modal).toContainText('Confirm execution settings')
  await expect(modal).toContainText('Summarize the timer test')
  const creation = page.waitForResponse(response => response.url().endsWith('/schedule/create') && response.ok())
  await modal.getByRole('button', { name: 'Confirm and enable' }).click()
  const { schedule } = await (await creation).json() as { schedule: Schedule }
  expect(schedule).toMatchObject({ agentId: agent.id, workdir, aiProviderId, modelId: 'timer-test-model' })
  const plan = page.getByRole('button', { name: new RegExp(name) })
  const latestJob = page.getByTestId(`schedule-latest-job-${schedule.id}`)
  await expect(page.locator('.timer-entry').filter({ has: plan })).toContainText('Enabled')
  await expect(latestJob).toHaveCount(0)

  await page.locator('.timer-record').filter({ has: plan }).getByRole('button', { name: 'Edit', exact: true }).click()
  await expect(agentPicker).toHaveValue(agent.id)
  await expect(modal.getByRole('button', { name: 'Select AI Provider', exact: true })).toHaveCount(0)
  await modal.getByRole('button', { name: 'Cancel', exact: true }).click()

  const results: Execution[] = []
  for (let n = 0; n < 2; n++) {
    if (n > 0) {
      await page.getByRole('button', { name: 'Timers', exact: true }).click()
      if (await plan.getAttribute('aria-expanded') !== 'true') await plan.click()
    }
    const launch = page.waitForResponse(response => response.url().endsWith('/run') && response.ok())
    await page.getByRole('button', { name: 'Run now', exact: true }).click()
    const entry = await (await launch).json() as Execution
    results.push(await completed(request, schedule.id, entry.id))
  }
  expect(results[0].jobId).not.toBe(results[1].jobId)
  const saved = await json<Schedule>(request.get(`${endpoint}/${schedule.id}`))
  expect(saved).toMatchObject({ planState: 'ended', runCount: 2 })

  await page.getByRole('button', { name: 'Timers', exact: true }).click()
  await expect(latestJob).toHaveAttribute('href', new RegExp(`jobId=${results[1].jobId}&`))
  const [latestJobPage] = await Promise.all([page.waitForEvent('popup'), latestJob.click()])
  await expect(latestJobPage.getByTestId('job-chat')).toHaveAttribute('data-job-id', results[1].jobId!)
  await expect(latestJobPage.getByText('Timer received: Summarize the timer test', { exact: false }).last()).toBeVisible()
  await latestJobPage.close()

  await json(request.delete(`${endpoint}/${schedule.id}`))
  await page.goto(`/?view=timers&timerTab=executions&timerScheduleId=${schedule.id}`)
  await expect(page.locator('.timer-tabs').getByRole('button')).toHaveText(['Timers', 'Executions'])
  const filters = page.getByRole('group', { name: 'Filter records' })
  await expect(filters.getByRole('combobox')).toHaveValue(schedule.id)
  await expect(filters.getByRole('button')).toHaveText(['Clear filters'])
  await expect(page.locator('.timer-columns > span')).toHaveText(['Name', 'Triggered at', 'Started at', 'Finished at', 'Status', 'Job'])
  const jobLinks = page.getByRole('link', { name: 'Job', exact: true })
  await expect(jobLinks).toHaveCount(2)
  await expect(jobLinks.nth(1)).toHaveAttribute('href', new RegExp(`jobId=${results[0].jobId}&`))
  const [jobPage] = await Promise.all([page.waitForEvent('popup'), jobLinks.first().click()])
  await expect(jobPage.getByTestId('job-chat')).toHaveAttribute('data-job-id', results[1].jobId!)
  await expect(jobPage.getByText('Timer received: Summarize the timer test', { exact: false }).last()).toBeVisible()
  await jobPage.getByRole('button', { name: 'Back to home' }).click()
  await expect(jobPage).toHaveURL(url => url.searchParams.get('view') === 'timers'
    && url.searchParams.get('timerScheduleId') === schedule.id
    && url.searchParams.get('timerExecutionId') === results[1].id
    && !url.searchParams.has('jobId'))
  await expect(jobPage.getByTestId(`timer-execution-${results[1].id}`)).toBeVisible()
  await expect(jobLinks).toHaveCount(2)
  await jobPage.close()
  const execution = page.getByTestId(`timer-execution-${results[1].id}`)
  const executionTimes = execution.locator('time')
  await expect(execution.getByRole('button', { name })).toHaveCount(0)
  await expect(executionTimes).toHaveCount(3)
  await expect(executionTimes.first()).toHaveText(/^\d{2}:\d{2}:\d{2}$/)
  await expect(page.locator('.timer-execution-day').first()).toBeVisible()
  const desktopViewport = page.viewportSize()!
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(execution.getByText('Started at', { exact: true })).toBeVisible()
  await expect(executionTimes.nth(2)).toBeInViewport()
  await page.setViewportSize(desktopViewport)
  const measured = await executions(request, schedule.id)
  expect(measured.map(entry => entry.id)).toEqual(results.map(entry => entry.id).reverse())

  await page.route(url => url.pathname === `${endpoint}/executions`, route => {
    const cursor = new URL(route.request().url()).searchParams.get('cursor')
    const json = cursor === 'next-page' ? { executions: [results[0]], nextCursor: '' } : {
      executions: [{
        ...results[1], triggeredAt: '2020-12-31T23:59:59Z', startedAt: null, finishedAt: '2021-01-02T00:01:00+08:00',
        configuration: { timeZone: 'Asia/Shanghai' },
      }],
      nextCursor: 'next-page',
    }
    return route.fulfill({ json })
  })
  await page.reload()
  await expect(page.locator('.timer-execution-day')).toHaveText('Friday, January 1, 2021')
  await expect(executionTimes).toHaveText(['07:59:59', '2021-01-02 00:01:00'])
  await expect(executionTimes.first()).toHaveAttribute('aria-label', '2021-01-01 07:59:59')
  await page.getByRole('button', { name: 'Load more', exact: true }).click()
  await expect(page.getByTestId(`timer-execution-${results[0].id}`)).toBeVisible()
  await expect(jobLinks).toHaveCount(2)
  await expect(page.locator('.timer-execution-day')).toHaveCount(2)
  await page.goto('/')
  const home = page.getByTestId('group-chat-home')
  const replies = home.getByRole('article').filter({ has: page.locator('.assistant-reply-provider') })
  const timerReplies = replies.filter({ hasText: 'Timer received: Summarize the timer test' })
  await expect(home.getByText('Summarize the timer test', { exact: true })).toHaveCount(2)
  await expect(timerReplies).toHaveCount(2)
  await expect(timerReplies.last().getByText(`⏰ ${name}`, { exact: true })).toBeVisible()
  const conversationLink = timerReplies.last().getByRole('link', { name: 'Open conversation' })
  const jobUrl = new URL(`/?jobId=${results[1].jobId}`, page.url()).href
  await expect(conversationLink).toHaveAttribute('href', jobUrl)
  const [conversation] = await Promise.all([page.waitForEvent('popup'), conversationLink.click()])
  await expect(conversation.getByTestId('job-chat')).toHaveAttribute('data-job-id', results[1].jobId!)
  await conversation.close()

  await timerReplies.last().getByRole('button', { name: 'Reply', exact: true }).click()
  await home.getByRole('textbox', { name: 'Message' }).fill('Follow up on the timer result')
  await home.getByRole('button', { name: 'Send', exact: true }).click()
  const followUp = replies.filter({ hasText: 'Follow up on the timer result' })
  await expect(followUp.getByRole('link', { name: 'Open conversation' })).toHaveAttribute('href', jobUrl)

  await showNewConversation(page)
  await expect(page.getByTestId('task-list-button')).toBeVisible()
  await expect(page.getByText(name, { exact: true })).toHaveCount(0)
})

async function configureRole(api: APIRequestContext, permissions: string[], baseURL = e2eBackendURL) {
  const username = `timer-${randomUUID().slice(0, 8)}`
  const password = `Test-${randomUUID()}`
  const { role } = await json<{ role: { id: string } }>(api.post('/api/v1/roles', {
    data: { name: username, permissions },
  }))
  await json(api.post('/api/v1/users', { data: { username, displayName: username, password, roleIds: [role.id] } }))
  const context = await playwrightRequest.newContext({ baseURL })
  try {
    const { csrfToken } = await json<{ csrfToken: string }>(context.post('/api/v1/auth/login', { data: { username, password } }))
    const headers = { 'X-CSRF-Token': csrfToken }
    await json(context.put('/api/v1/auth/password', {
      headers, data: { currentPassword: password, newPassword: `Permanent-${randomUUID()}` },
    }))
    const principal = await json<{ csrfToken: string }>(context.get('/api/v1/auth/me'))
    return { context, headers: { 'X-CSRF-Token': principal.csrfToken } }
  } catch (err) {
    await context.dispose()
    throw err
  }
}

test('checks timer permissions, freezes the version, and deduplicates concurrent requests', async ({ request, page }) => {
  test.setTimeout(65_000)
  const workflow = await newGraph(request, true)
  const timer = await newTimer(request, { graphWorkflowId: workflow.id })
  const { context: limited, headers } = await configureRole(request, ['schedule.write', 'schedule.read', 'workflow.write', 'workflow.read', 'agent.read'])
  try {
    const body = { name: 'Config-only Graph timer', cronExpr: '0 0 1 1 *', kind: 'graph', graphWorkflowId: workflow.id }
    expect((await limited.post(`${endpoint}/create`, { headers, data: { ...body, enabled: true } })).status()).toBe(403)
    const disabled = await json<{ schedule: Schedule }>(limited.post(`${endpoint}/create`, { headers, data: { ...body, enabled: false } }))
    expect(disabled.schedule.planState).toBe('disabled')
    expect((await limited.put(`${endpoint}/${disabled.schedule.id}`, { headers, data: { enabled: true } })).status()).toBe(403)
    expect((await limited.put(`${endpoint}/${timer.id}`, { headers, data: { maxRuns: 3 } })).status()).toBe(403)
    expect((await limited.post(`${endpoint}/${timer.id}/run`, { headers, data: { clientRequestId: 'forbidden' } })).status()).toBe(403)
    expect((await limited.get(`${endpoint}/sessions`)).status()).toBe(403)

    const { workflow: revised } = await json<{ workflow: Workflow }>(limited.put(`/api/v1/graph/workflow/${workflow.id}`, {
      headers, data: { name: 'Revised Timer Graph', updatedAt: workflow.updatedAt, config: graph('updated-timer-graph', true) },
    }))
    const current = await json<Schedule>(request.get(`${endpoint}/${timer.id}`))
    expect(current).toMatchObject({ planState: 'enabled', workflowVersion: timer.workflowVersion })
    await page.addInitScript(() => localStorage.setItem('quartet-language', 'en'))
    await page.goto('/?view=timers')
    const plan = page.getByRole('button', { name: timer.name })
    const row = page.locator('.timer-record').filter({ has: plan })
    await expect(row.locator('[data-status="enabled"]')).toHaveText('Enabled')
    await plan.click()
    await expect(row.getByRole('button', { name: 'Run now', exact: true })).toBeEnabled()

    const run = (id: string) => request.post(`${endpoint}/${timer.id}/run`, { data: { clientRequestId: id } })
    const first = await Promise.all([run('same-submission'), run('same-submission')])
    const [a, b] = await Promise.all(first.map(reply => json<Execution>(Promise.resolve(reply))))
    expect(a.id).toBe(b.id)
    expect((await run('concurrency')).status()).toBe(409)
    const record = await completed(request, timer.id, a.id)
    expect(record.configuration?.workflowVersion).toBe(timer.workflowVersion)
    expect((await executions(request, timer.id))).toHaveLength(1)
    expect(record.jobId).toBeTruthy()
    const sessions = await json<{ sessions: { nodeId: string }[] }>(request.get(`${endpoint}/sessions`, { params: { executionId: a.id } }))
    expect(sessions.sessions.map(session => session.nodeId)).toContain('shell')
    await page.goto(`/?view=timers&timerTab=executions&timerScheduleId=${timer.id}&timerExecutionId=${a.id}`)
    const [jobPage] = await Promise.all([page.waitForEvent('popup'), page.getByRole('link', { name: 'Job', exact: true }).click()])
    await expect(jobPage.getByTestId('job-chat')).toHaveAttribute('data-job-id', record.jobId!)
    await expect(jobPage.getByTestId('graph-run-progress')).toBeVisible()
    await jobPage.close()

    const change = { maxRuns: 3 }
    const preview = await json<Schedule>(request.post(`${endpoint}/${timer.id}/preview`, { data: change }))
    expect(preview.workflowVersion).not.toBe(timer.workflowVersion)
    expect((await request.put(`${endpoint}/${timer.id}`, {
      data: { ...change, expectedApproval: timer.approvalPreview },
    })).status()).toBe(409)
    const edited = await json<Schedule>(request.put(`${endpoint}/${timer.id}`, {
      data: { ...change, expectedApproval: preview.approvalPreview },
    }))
    expect(edited).toMatchObject({ planState: 'enabled', workflowVersion: preview.workflowVersion, maxRuns: 3 })

    await json(request.delete(`/api/v1/graph/workflow/${workflow.id}`, { data: { updatedAt: revised.updatedAt } }))
    const failed = await json<Execution>(run('missing-workflow'))
    await expect.poll(async () => (await executions(request, timer.id, failed.id))[0]).toMatchObject({
      status: 'failed', error: expect.stringContaining('workflow'),
    })
    expect(await json<Schedule>(request.get(`${endpoint}/${timer.id}`))).toMatchObject({ planState: 'enabled', runCount: 2 })
  } finally {
    await limited.dispose()
  }
})

test('opens the full Graph failure from the timer execution list', async ({ page, request }) => {
  const config = graph('timer-graph-error')
  const shell = config.nodes.find(node => node.type === 'shell')!
  shell.config = { script: 'echo timer-graph-error >&2\nexit 17' }
  const { workflow } = await json<{ workflow: Workflow }>(request.post('/api/v1/graph/workflow', {
    data: { name: `Failing timer ${randomUUID()}`, config },
  }))
  const timer = await newTimer(request, { graphWorkflowId: workflow.id })
  const execution = await json<Execution>(request.post(`${endpoint}/${timer.id}/run`, {
    data: { clientRequestId: 'fail-timer' },
  }))
  await expect.poll(async () => (await executions(request, timer.id, execution.id))[0]?.status).toBe('failed')
  const [record] = await executions(request, timer.id, execution.id)
  expect(record.jobId).toBeTruthy()

  await page.addInitScript(() => localStorage.setItem('quartet-language', 'en'))
  await page.route(url => url.pathname === `${endpoint}/executions`, async route => {
    const response = await route.fetch()
    const data = await response.json() as { executions: Execution[]; nextCursor: string }
    return route.fulfill({ response, json: {
      ...data, executions: data.executions.map(entry => entry.id === record.id ? { ...entry, error: undefined } : entry),
    } })
  })
  await page.goto(`/?view=timers&timerTab=executions&timerScheduleId=${timer.id}`)
  const row = page.getByTestId(`timer-execution-${execution.id}`)
  await expect(row.getByRole('link', { name: 'Job', exact: true })).toBeVisible()
  await row.getByText('View full error', { exact: true }).click()
  await expect(row.locator('.error-disclosure pre')).toContainText('timer-graph-error')
})

test('uses updated Agent defaults on the next automatic workflow run', async ({ request }) => {
  test.setTimeout(135_000)
  const firstModel = 'timer-first-model'
  const nextModel = 'timer-next-model'
  const firstProvider = await createAIProvider(request, firstModel)
  const nextProvider = await createAIProvider(request, nextModel)
  const workdir = await fs.realpath(await fs.mkdtemp(path.join(process.env.QUARTET_E2E_RUN_DIR!, 'timer-agent-')))
  const agent = await json<{ id: string; version: number }>(request.post('/api/v1/agent/create', {
    data: { title: 'Timer Agent defaults', workdir, defaultAIProvider: firstProvider, defaultModel: firstModel },
  }))
  const workflowDir = path.join(workdir, 'workflow')
  await fs.mkdir(workflowDir)
  const { workflow } = await json<{ workflow: { id: string } }>(request.post('/api/v1/graph/workflow', {
    data: {
      name: 'Timer workflow with Agent defaults',
      config: {
        workdir: workflowDir,
        nodes: [
          { id: 'start', type: 'start' },
          { id: 'summary', type: 'prompt', config: { agentId: agent.id, prompt: 'Summarize this episode', sessionStrategy: 'new' } },
          { id: 'fixed', type: 'prompt', config: { aiProviderType: firstProvider, modelId: firstModel, prompt: 'Check the summary', sessionStrategy: 'new' } },
          { id: 'end', type: 'end' },
        ],
        edges: [
          { id: 'prepare', sourceNodeId: 'start', targetNodeId: 'summary' },
          { id: 'check', sourceNodeId: 'summary', targetNodeId: 'fixed' },
          { id: 'finish', sourceNodeId: 'fixed', targetNodeId: 'end' },
        ],
      },
    },
  }))

  const at = new Date(Math.ceil((Date.now() + 25_000) / 60_000) * 60_000)
  const timer = await newTimer(request, {
    graphWorkflowId: workflow.id, maxRuns: 3,
    cronExpr: `${at.getUTCMinutes()} ${at.getUTCHours()} * * *`,
  })
  expect(timer).toMatchObject({ agentId: agent.id, workdir: workflowDir, nextRunAt: at.getTime() })

  const runNow = async () => {
    const entry = await json<Execution>(request.post(`${endpoint}/${timer.id}/run`, {
      data: { clientRequestId: randomUUID(), expectedApproval: timer.approvalPreview },
    }))
    return completed(request, timer.id, entry.id)
  }
  const sessions = (executionId: string) => json<{ sessions: { nodeId: string; aiProviderId: string; modelId: string }[] }>(
    request.get(`${endpoint}/sessions`, { params: { executionId } }),
  )
  const first = await runNow()
  const originalSessions = await sessions(first.id)
  const fixedNode = { nodeId: 'fixed', aiProviderId: firstProvider, modelId: firstModel }
  expect(originalSessions.sessions).toEqual(expect.arrayContaining([
    expect.objectContaining({ nodeId: 'summary', aiProviderId: firstProvider, modelId: firstModel }),
    expect.objectContaining(fixedNode),
  ]))

  await json(request.patch(`/api/v1/agent/${agent.id}`, {
    data: { expectedVersion: agent.version, defaultAIProvider: nextProvider, defaultModel: nextModel },
  }))
  let automatic: Execution | undefined
  await expect.poll(async () => {
    automatic = (await executions(request, timer.id)).find(entry => entry.trigger === 'automatic')
    return automatic?.id
  }, { timeout: 95_000, intervals: [1_000, 2_000] }).toBeDefined()
  const automaticResult = await completed(request, timer.id, automatic!.id)
  const manualResult = await runNow()
  for (const entry of [automaticResult, manualResult]) {
    expect(entry.configuration?.workflowVersion).toBe(timer.workflowVersion)
    expect((await sessions(entry.id)).sessions).toEqual(expect.arrayContaining([
      expect.objectContaining({ nodeId: 'summary', aiProviderId: nextProvider, modelId: nextModel }),
      expect.objectContaining(fixedNode),
    ]))
  }
  expect(await sessions(first.id)).toEqual(originalSessions)
})

async function isolatedTimerBackend(info: TestInfo, label = 'isolated') {
  const { backendBinary, repoRoot } = JSON.parse(await fs.readFile(path.join(process.env.QUARTET_E2E_RUN_DIR!, 'env.json'), 'utf8')) as {
    backendBinary: string; repoRoot: string;
  }
  const localMemory = info.outputPath(label, 'memory')
  await fs.mkdir(localMemory, { recursive: true })
  const certs = info.outputPath(label, 'certs-empty')
  await fs.mkdir(certs, { recursive: true })
  const port = await findAvailableLoopbackPort()
  const address = `http://127.0.0.1:${port}`
  const logPath = info.outputPath(label, 'backend.log')
  const log = await fs.open(logPath, 'a')
  let backend: ChildProcess | undefined
  // Explicit stop simulates a crash. Routine teardown uses graceful shutdown.
  const stop = async () => {
    if (backend) await stopChild(backend, true)
  }
  const start = async () => {
    const logStart = (await log.stat()).size
    const proc = spawn(backendBinary, [], {
      cwd: repoRoot, stdio: ['ignore', log.fd, log.fd],
      detached, env: backendEnvironment(localMemory, port, certs),
    })
    backend = proc
    await expect.poll(async () => {
      const recentLog = (await fs.readFile(logPath)).subarray(logStart).toString('utf8')
      if (proc.exitCode !== null || proc.signalCode !== null) {
        throw new Error(`Timer backend exited before ${address} was ready\n${recentLog.slice(-3_000)}`)
      }
      if (!recentLog.includes(`Server is running on ${address}`)) return false
      try {
        return await isBackendReady(address + '/api/v1/health', proc)
      } catch {
        return false
      }
    }, { timeout: 15_000 }).toBe(true)
  }
  const close = async () => {
    if (backend) await stopChild(backend)
    await log.close()
  }
  try {
    await start()
  } catch (err) {
    await close()
    throw err
  }
  return { address, localMemory, repoRoot, start, stop, close }
}

async function initIsolated(api: APIRequestContext) {
  const credentials = { username: 'timer-admin', password: 'Timer-Test-Password-1' }
  return json<{ csrfToken: string }>(api.post('/api/v1/auth/init', {
    data: { ...credentials, confirmPassword: credentials.password },
  }))
}

async function writeJSON(filename: string, data: object) {
  await fs.mkdir(path.dirname(filename), { recursive: true })
  await fs.writeFile(filename, JSON.stringify(data))
}

// eslint-disable-next-line no-empty-pattern
test('recovers accepted Jobs and releases ambiguous runs after a real restart', async ({}, info) => {
  test.setTimeout(100_000)
  const server = await isolatedTimerBackend(info)
  const guest = await playwrightRequest.newContext({ baseURL: server.address })
  let api: APIRequestContext | undefined
  try {
    const principal = await initIsolated(guest)
    api = await playwrightRequest.newContext({
      baseURL: server.address, storageState: await guest.storageState(), extraHTTPHeaders: { 'X-CSRF-Token': principal.csrfToken },
    })
    const workflow = await newGraph(api)
    const repeat = await newTimer(api, { graphWorkflowId: workflow.id, cronExpr: '0 0 1 1 *' })
    const aiProviderId = await createAIProvider(api)
    const prompt = await newTimer(api, {
      kind: 'prompt', prompt: 'Continue the saved Prompt Job', aiProviderId, modelId: 'timer-test-model',
    })
    const launch = await json<Execution>(api.post(`${endpoint}/${repeat.id}/run`, { data: { clientRequestId: 'launched-before-restart' } }))
    const alreadyLaunched = await completed(api, repeat.id, launch.id)
    const storage = path.join(server.localMemory, 'var', 'sophia', 'state', 'schedules', 'timers')
    const repeatFile = path.join(storage, repeat.id + '.json')
    const ledger = JSON.parse(await fs.readFile(repeatFile, 'utf8'))
    const promptFile = path.join(storage, prompt.id + '.json')
    const promptLedger = JSON.parse(await fs.readFile(promptFile, 'utf8'))
    const observed = ledger.entries.find((entry: Execution) => entry.id === alreadyLaunched.id)
    observed.status = 'dispatching'
    delete observed.jobId
    const acceptedID = 'run-restart-before-job'
    const pendingID = 'run-restart-before-dispatch'
    const ambiguousID = 'run-restart-unknown'
    const fixtureJobID = (id: string) => 'job-idem-' + createHash('sha256').update('timer:' + id).digest('hex').slice(0, 32)
    const originalTime = new Date(Date.now() - 5000).toISOString()
    const seed = (id: string, status: string) => ({
      id, scheduleId: repeat.id, kind: 'graph', name: repeat.name, workflowId: workflow.id, agentId: repeat.agentId,
      trigger: 'manual', triggeredAt: originalTime, status, target: ledger.approvedTarget,
    })
    await server.stop()
    ledger.entries = [
      observed,
      seed(acceptedID, 'accepted'),
      seed(pendingID, 'dispatching'),
      seed(ambiguousID, 'dispatching'),
    ]
    // The production Job writer has persisted the Job, but no graph is bound yet.
    const jobID = fixtureJobID(pendingID)
    const jobDir = path.join(server.localMemory, 'sophia', 'data', 'jobs', jobID)
    await writeJSON(path.join(jobDir, '.meta', 'job.json'), {
      id: jobID, scheduleId: repeat.id, title: 'Prior timer Job', mode: 'graph', status: 'pending',
      agentId: repeat.agentId, workdir: repeat.workdir, createdAt: originalTime, updatedAt: originalTime,
      creationClientMessageId: pendingID, creationPayloadHash: pendingID,
    })
    await writeJSON(repeatFile, ledger)

    const promptID = 'run-restart-prompt-before-dispatch'
    const promptJobID = fixtureJobID(promptID)
    promptLedger.entries = [{
      ...seed(promptID, 'accepted'), scheduleId: prompt.id, name: prompt.name, kind: 'prompt',
      agentId: prompt.agentId, workflowId: undefined, target: promptLedger.approvedTarget,
    }]
    const promptJobDir = path.join(server.localMemory, 'sophia', 'data', 'jobs', promptJobID)
    await writeJSON(path.join(promptJobDir, '.meta', 'job.json'), {
      id: promptJobID, scheduleId: prompt.id, title: 'Prior Prompt Job', mode: 'interactive', status: 'pending',
      agentId: prompt.agentId, workdir: prompt.workdir, createdAt: originalTime, updatedAt: originalTime,
      creationClientMessageId: promptID, creationPayloadHash: promptID,
    })
    await writeJSON(promptFile, promptLedger)

    await server.start()
    expect((await completed(api, repeat.id, alreadyLaunched.id)).jobId).toBe(alreadyLaunched.jobId)
    expect((await completed(api, prompt.id, promptID)).jobId).toBe(promptJobID)
    expect((await json<Schedule>(api.get(`${endpoint}/${prompt.id}`))).runCount).toBe(1)
    expect((await completed(api, repeat.id, pendingID)).jobId).toBe(jobID)
    expect((await completed(api, repeat.id, acceptedID)).jobId).toBe(fixtureJobID(acceptedID))
    const interrupted = (await executions(api, repeat.id, ambiguousID))[0]
    expect(interrupted.status).toBe('interrupted')
    expect(interrupted.error).toContain('could not confirm')
    const followUp = await json<Execution>(api.post(`${endpoint}/${repeat.id}/run`, { data: { clientRequestId: 'after-restart' } }))
    await completed(api, repeat.id, followUp.id)
    expect((await json<Schedule>(api.get(`${endpoint}/${repeat.id}`))).runCount).toBe(5)
    const files = await fs.readdir(path.dirname(jobDir))
    expect(files.filter(id => id === jobID)).toHaveLength(1)

    const cli = info.outputPath('sophia-cli')
    execFileSync('go', ['build', '-o', cli, './cmd/sophia-cli'], { cwd: server.repoRoot })
    const cliSessionFile = info.outputPath('cli-session.json')
    const { cookies } = await guest.storageState()
    const cookie = cookies.find(item => item.name === 'quartet_session')?.value
    expect(cookie).toBeTruthy()
    await fs.writeFile(cliSessionFile, JSON.stringify({
      sessions: { [server.address]: { cookie, csrfToken: principal.csrfToken } },
    }), { mode: 0o600 })
    const cliEnv = {
      ...process.env,
      SOPHIA_BASE_URL: server.address,
      SOPHIA_CLI_SESSION_FILE: cliSessionFile,
      SOPHIA_PAIRED_INSTALLATION: '',
    }
    const fromCLI = JSON.parse(execFileSync(cli, ['schedule', 'create', '--name', 'CLI timer', '--cron', '0 8 * * *',
      '--workflow', workflow.id, '--timezone', 'UTC', '--disabled'], { env: cliEnv, encoding: 'utf8' })) as Schedule
    expect((await json<Schedule>(api.get(`${endpoint}/${fromCLI.id}`))).planState).toBe('disabled')

    const listed = JSON.parse(execFileSync(cli, ['schedule', 'get', repeat.id], { env: cliEnv, encoding: 'utf8' })) as Schedule
    expect(listed.runCount).toBe(5)
    await fs.rm(cliSessionFile)

    const sameUser = await configureRole(api, [
      'schedule.write', 'schedule.read', 'schedule.execute', 'workflow.read', 'agent.read',
      'job.execute', 'job.read', 'ai-provider.read', 'message-presets.read', 'recent-dirs.read',
    ], server.address)
    try {
      const promptOnly = await json<Execution>(sameUser.context.post(`${endpoint}/${prompt.id}/run`, {
        headers: sameUser.headers, data: { clientRequestId: 'prompt-without-graph-permission' },
      }))
      await completed(sameUser.context, prompt.id, promptOnly.id)
      expect(await executions(api, prompt.id, promptOnly.id)).toEqual([])
      expect((await sameUser.context.post(`${endpoint}/${repeat.id}/run`, {
        headers: sameUser.headers, data: { clientRequestId: 'graph-without-graph-permission' },
      })).status()).toBe(403)
    } finally {
      await sameUser.context.dispose()
    }
  } finally {
    await api?.dispose()
    await guest.dispose()
    await server.close()
  }
})

test('fires a one-time plan once and records a different one-time plan missed during downtime', async ({ request }, info) => {
  test.setTimeout(170_000)
  const server = await isolatedTimerBackend(info)
  const guest = await playwrightRequest.newContext({ baseURL: server.address })
  let offlineAPI: APIRequestContext | undefined
  try {
    const principal = await initIsolated(guest)
    offlineAPI = await playwrightRequest.newContext({
      baseURL: server.address, storageState: await guest.storageState(), extraHTTPHeaders: { 'X-CSRF-Token': principal.csrfToken },
    })
    const [onlineWorkflow, offlineWorkflow] = await Promise.all([newGraph(request), newGraph(offlineAPI)])
    const at = nextMinute()
    const [online, offline, manual] = await Promise.all([
      newTimer(request, { graphWorkflowId: onlineWorkflow.id, runAt: at.toISOString() }),
      newTimer(offlineAPI, { graphWorkflowId: offlineWorkflow.id, runAt: at.toISOString() }),
      newTimer(request, { graphWorkflowId: onlineWorkflow.id, runAt: at.toISOString() }),
    ])
    expect(online.nextRunAt).toBe(at.getTime())
    expect(offline.nextRunAt).toBe(at.getTime())
    const launch = await json<Execution>(request.post(`${endpoint}/${manual.id}/run`, { data: { clientRequestId: 'early-single' } }))
    await server.stop()
    await expect.poll(async () => (await executions(request, online.id))[0]?.status, {
      timeout: 85_000, intervals: [250, 1_000, 2_000],
    }).toBe('completed')
    const automatic = (await executions(request, online.id))[0]
    expect(automatic.jobId).toBeTruthy()
    expect((await executions(request, manual.id)).map(entry => entry.id)).toEqual([launch.id])
    expect((await json<Schedule>(request.get(`${endpoint}/${online.id}`))).runCount).toBe(1)

    // A missed minute is the whole minute, not just the first instant in it.
    // The isolated backend stays down until that minute has elapsed.
    await expect.poll(() => Date.now(), { timeout: 65_000, intervals: [1_000, 2_000] }).toBeGreaterThanOrEqual(at.getTime() + 60_000)
    await server.start()
    expect((await executions(offlineAPI, offline.id)).map(entry => entry.status)).toEqual(['missed'])
    expect(await json<Schedule>(offlineAPI.get(`${endpoint}/${offline.id}`))).toMatchObject({ runCount: 0, planState: 'ended' })
  } finally {
    await offlineAPI?.dispose()
    await guest.dispose()
    await server.close()
  }
})

// eslint-disable-next-line no-empty-pattern
test('keeps activation local when a definition is synchronized between backends', async ({}, info) => {
  test.setTimeout(45_000)
  const first = await isolatedTimerBackend(info, 'first')
  let second: Awaited<ReturnType<typeof isolatedTimerBackend>> | undefined
  const contexts: APIRequestContext[] = []
  const connect = async (address: string) => {
    const guest = await playwrightRequest.newContext({ baseURL: address })
    contexts.push(guest)
    const principal = await initIsolated(guest)
    const api = await playwrightRequest.newContext({
      baseURL: address, storageState: await guest.storageState(), extraHTTPHeaders: { 'X-CSRF-Token': principal.csrfToken },
    })
    contexts.push(api)
    return api
  }
  try {
    second = await isolatedTimerBackend(info, 'second')
    const [a, b] = await Promise.all([connect(first.address), connect(second.address)])
    const workflow = await newGraph(a)
    const timer = await newTimer(a, { graphWorkflowId: workflow.id })
    const copyConfig = async (from: string, to: string, ...filePath: string[]) => {
      const source = path.join(from, 'sophia', 'config', ...filePath)
      const target = path.join(to, 'sophia', 'config', ...filePath)
      await writeJSON(target, JSON.parse(await fs.readFile(source, 'utf8')))
    }
    await copyConfig(first.localMemory, second.localMemory, 'agents', timer.agentId, 'agent.json')
    const agentURL = `/api/v1/agent/${timer.agentId}`
    const syncedAgent = await json<{ version: number }>(b.get(agentURL))
    await json(b.patch(agentURL, { data: { workdir: timer.workdir, expectedVersion: syncedAgent.version } }))
    await copyConfig(first.localMemory, second.localMemory, 'graph-workflows', workflow.id + '.json')
    await copyConfig(first.localMemory, second.localMemory, 'schedules', timer.id + '.json')
    expect(await json<Schedule>(b.get(`${endpoint}/${timer.id}`))).toMatchObject({ planState: 'disabled', runCount: 0 })

    const limited = await configureRole(b, ['schedule.write', 'schedule.read', 'workflow.read', 'agent.read'], second.address)
    contexts.push(limited.context)
    await json(limited.context.put(`${endpoint}/${timer.id}`, { headers: limited.headers, data: { maxRuns: 3 } }))
    await copyConfig(second.localMemory, first.localMemory, 'schedules', timer.id + '.json')
    expect(await json<Schedule>(a.get(`${endpoint}/${timer.id}`))).toMatchObject({ planState: 'enabled', runCount: 0 })
    await first.stop()

    const ledger = path.join(first.localMemory, 'var', 'sophia', 'state', 'schedules', 'timers', timer.id + '.json')
    const saved = JSON.parse(await fs.readFile(ledger, 'utf8'))
    saved.pendingReason = 'Execution dependencies changed since local approval'
    saved.approvedTarget.task.cronExpr = '* * * * *'
    saved.checkedThrough = new Date(Math.floor(Date.now() / 60_000) * 60_000 - 60_000).toISOString()
    await writeJSON(ledger, saved)

    await first.start()
    const restored = await json<Schedule>(a.get(`${endpoint}/${timer.id}`))
    expect(restored).toMatchObject({ planState: 'enabled', workflowVersion: timer.workflowVersion })
    expect(restored.maxRuns ?? 0).toBe(0)
    const automatic = (await executions(a, timer.id)).find(entry => entry.trigger === 'automatic' && entry.status !== 'missed')
    expect(automatic).toBeDefined()
    await completed(a, timer.id, automatic!.id)
    expect(await json<Schedule>(b.get(`${endpoint}/${timer.id}`))).toMatchObject({ planState: 'disabled', runCount: 0 })
    const launch = await json<Execution>(a.post(`${endpoint}/${timer.id}/run`, { data: { clientRequestId: 'local-after-restart' } }))
    await completed(a, timer.id, launch.id)
  } finally {
    for (const context of contexts) await context.dispose()
    await second?.close()
    await first.close()
  }
})
