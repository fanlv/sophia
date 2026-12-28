import { expect, test, type Page } from '../../fixtures/test'
import { e2eAuthHeaders, e2eHandoffJobID, e2eHandoffSessions, e2ePagedHistoryJobID } from '../../fixtures/e2e-environment'

const groupPage = (url: URL) => url.pathname === '/api/v1/job/group-chat'
const deleteLabel = { name: 'Delete Job', exact: true }

async function openHome(page: Page) {
  await page.addInitScript(() => localStorage.setItem('quartet-language', 'en'))
  await page.goto('/')
  const timeline = page.getByTestId('group-chat-home').getByRole('region', { name: 'Message', exact: true })
  await expect(timeline).toBeVisible()
  return timeline
}

test('home message delete cancels safely, preserves messages on error, and deletes the entire job', async ({ page, request }) => {
  const endpoint = '/api/v1/job/' + e2eHandoffJobID
  let attempted = 0
  await page.route(url => url.pathname === endpoint, route => {
    if (route.request().method() !== 'DELETE') return route.continue()
    attempted++
    if (attempted === 1) return route.fulfill({ status: 500, body: 'Isolated delete failure detail' })
    return route.continue()
  })

  const timeline = await openHome(page)
  await expect(timeline.locator('[data-job-id="' + e2ePagedHistoryJobID + '"]').last()).toBeVisible()
  await page.getByRole('button', { name: 'Jump to a user message', exact: true }).click()
  await page.getByRole('region', { name: 'Jump to a user message', exact: true })
    .getByRole('button', { name: /^Handoff question 1\b/ }).click()
  const jobRows = timeline.locator('[data-job-id="' + e2eHandoffJobID + '"]')
  const assistantRow = jobRows.filter({ hasText: e2eHandoffSessions[0].answer })
  const deleteButton = assistantRow.getByRole('button', deleteLabel)
  const confirmation = page.getByRole('dialog', deleteLabel)
  await expect(jobRows).toHaveCount(6)
  await deleteButton.click()
  await expect(confirmation).toContainText('E2E Handoff History')
  await expect(confirmation).toContainText('all its sessions and messages are deleted')
  await confirmation.getByRole('button', { name: 'Cancel', exact: true }).click()
  expect(attempted).toBe(0)
  await expect(jobRows).toHaveCount(6)

  await deleteButton.click()
  await confirmation.getByRole('button', { name: 'Delete', exact: true }).click()
  await expect(page.getByText(/Isolated delete failure detail/)).toBeVisible()
  await expect(jobRows).toHaveCount(6)

  await deleteButton.click()
  await confirmation.getByRole('button', { name: 'Delete', exact: true }).click()
  await expect(jobRows).toHaveCount(0)
  expect(attempted).toBe(2)
  await expect(timeline.locator('[data-job-id="' + e2ePagedHistoryJobID + '"]').last()).toBeVisible()
  expect((await request.get(endpoint, { headers: e2eAuthHeaders() })).status()).toBe(404)

  await page.getByTestId('task-list-button').click()
  const taskList = page.getByRole('dialog', { name: 'Task list' })
  await expect(taskList.getByRole('link', { name: 'E2E Paged History Job' })).toBeVisible()
  await expect(taskList.getByRole('link', { name: 'E2E Handoff History' })).toHaveCount(0)
})

const groupMessage = (number: number) => ({
  id: 'message-' + number, jobId: 'isolated-job-' + number, sessionId: 'session-' + number,
  agentId: 'agent-1', agent: { id: 'agent-1', name: 'Main Agent' }, title: 'Fixture Job',
  workdir: '', role: 'user', timestamp: 1_700_000_000_000 + number * 1000, content: 'Fixture message ' + number,
})

test('home message delete removes a job from loaded earlier history while browsing', async ({ page }) => {
  const target = groupMessage(3)
  const older = [groupMessage(1), groupMessage(2), target, { ...groupMessage(4), jobId: target.jobId, role: 'assistant' }, groupMessage(5)]
  const latest = Array.from({ length: 25 }, (_, index) => groupMessage(6 + index))
  await page.route(groupPage, route => {
    const query = new URL(route.request().url()).searchParams
    return route.fulfill({ json: query.has('before')
      ? { messages: older, nextCursor: '', revision: 'older' }
      : { messages: query.has('revision') ? [] : latest, nextCursor: 'older', revision: 'latest', unchanged: query.has('revision') } })
  })
  let submitted = false
  await page.route('**/api/v1/job/' + target.jobId, route => {
    expect(route.request().method()).toBe('DELETE')
    submitted = true
    return route.fulfill({ json: { code: 0, status: 'ok' } })
  })

  const timeline = await openHome(page)
  await expect(timeline.getByText('Fixture message 30', { exact: true })).toBeInViewport()
  await timeline.evaluate(node => { node.scrollTop = 0 })
  const jobRows = timeline.locator('[data-job-id="' + target.jobId + '"]')
  await expect(jobRows).toHaveCount(2)
  await jobRows.first().getByRole('button', deleteLabel).click()
  await page.getByRole('dialog', deleteLabel).getByRole('button', { name: 'Delete', exact: true }).click()
  await expect(jobRows).toHaveCount(0)
  expect(submitted).toBeTruthy()
  await expect(timeline.getByText('Fixture message 5', { exact: true })).toBeVisible()
  await expect(page.getByTestId('timeline-back-to-bottom')).toBeVisible()
  await page.getByTestId('timeline-back-to-bottom').click()
  await expect(timeline.getByText('Fixture message 30', { exact: true })).toBeInViewport()
  await expect(jobRows).toHaveCount(0)
})

test('home message delete is hidden without manage permission', async ({ page }) => {
  await page.route('**/api/v1/auth/me', async route => {
    const response = await route.fetch()
    const principal = await response.json()
    principal.permissions = principal.permissions.filter((permission: string) => permission !== 'job.manage')
    return route.fulfill({ response, json: principal })
  })
  await page.route(groupPage, route => route.fulfill({
    json: { messages: [groupMessage(1)], nextCursor: '', revision: 'read-only' },
  }))
  const timeline = await openHome(page)
  await expect(timeline.getByText('Fixture message 1', { exact: true })).toBeVisible()
  await expect(timeline.getByRole('button', deleteLabel)).toHaveCount(0)
})
