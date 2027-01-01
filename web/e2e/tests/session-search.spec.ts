import { expect, test } from '../fixtures/test'
import {
  e2eHandoffJobID,
  e2eHandoffSessions,
  e2ePagedHistoryFirstQuestion,
  e2ePagedHistoryJobID,
  e2ePagedHistorySessionID,
} from '../fixtures/e2e-environment'

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('quartet-language', 'en'))
  await page.route(url => url.pathname === '/api/v1/ai-provider/usage', route => route.fulfill({ json: {} }))
})

test('opens Cmd+K on the home page and finds an older message in its transcript', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByTestId('group-chat-home')).toBeVisible()
  await expect(page.getByTestId('app-sidebar').getByRole('button', { name: 'Search conversations', exact: true })).toHaveCount(0)
  await page.keyboard.press('Meta+k')

  const search = page.getByRole('dialog', { name: 'Search conversations' })
  const input = search.getByRole('combobox')
  await expect(input).toBeFocused()
  await input.fill(e2ePagedHistoryFirstQuestion.toLowerCase())
  await expect(search.getByRole('option')).toHaveCount(1)
  await expect(search.locator('mark')).toHaveText(e2ePagedHistoryFirstQuestion)
  await input.press('Enter')

  const messageId = `${e2ePagedHistorySessionID}-seed-0`
  await expect(page).toHaveURL(url =>
    url.searchParams.get('jobId') === e2ePagedHistoryJobID &&
    url.searchParams.get('sessionId') === e2ePagedHistorySessionID &&
    url.searchParams.get('messageId') === messageId)
  const row = page.getByTestId('message-list').locator(`[data-message-id="${messageId}"]`)
  await expect(row).toBeFocused()
  await expect(row).toBeInViewport()

  await page.reload()
  await expect(row).toBeFocused()
  await expect(row).toBeInViewport()
})

test('searches preceding provider sessions and opens the selected assistant reply', async ({ page }) => {
  await page.goto(`/?jobId=${e2eHandoffJobID}`)
  await expect(page.getByTestId('message-list')).toBeVisible()
  await page.keyboard.press('Control+k')
  const search = page.getByRole('dialog', { name: 'Search conversations' })
  await search.getByRole('combobox').fill('handoff answer')
  await expect(search.getByRole('option')).toHaveCount(e2eHandoffSessions.length)
  const firstSession = e2eHandoffSessions[0]
  await search.getByRole('option', { name: new RegExp(firstSession.answer) }).click()
  const row = page.getByTestId('message-list').locator(`[data-message-id="${firstSession.id}-1"]`)
  await expect(row).toHaveText(new RegExp(firstSession.answer))
  await expect(row).toBeFocused()
  await expect(row).toBeInViewport()
})

test('pages through matches without repeating results', async ({ request }) => {
  const endpoint = '/api/v1/sessions/search'
  const anonymous = await request.get(endpoint, {
    headers: { Cookie: '' }, params: { q: 'e2e-paged-filler-' },
  })
  expect(anonymous.status()).toBe(401)

  const first = await request.get(endpoint, { params: { q: 'e2e-paged-filler-' } })
  expect(first.ok(), await first.text()).toBe(true)
  const { results, nextCursor } = await first.json()
  expect(results).toHaveLength(30)
  expect(nextCursor).toBeTruthy()

  const second = await request.get(endpoint, { params: { q: 'e2e-paged-filler-', after: nextCursor } })
  expect(second.ok(), await second.text()).toBe(true)
  const following = (await second.json()).results
  expect(following).toHaveLength(30)
  expect(new Set([...results, ...following].map(result => result.messageId)).size).toBe(60)
})
