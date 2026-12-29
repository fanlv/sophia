import { e2eFrontendURL } from '../fixtures/e2e-environment'
import { addReaderUser } from '../fixtures/reader-users'
import { expect, test, type APIRequestContext, type Page } from '../fixtures/test'

test.use({ locale: 'zh-CN', viewport: { width: 1360, height: 900 }, reducedMotion: 'reduce' })
test.describe.configure({ mode: 'default' })

const inbox = '/reader/?view=pushMessages'
const endpoint = '/api/v1/push/messages'
const titles = (page: Page) => page.getByRole('navigation', { name: /^(推送标题列表|Push message titles)$/ })
const statusNames = { all: /^(全部|All)$/, unread: /^(未读|Unread)$/, read: /^(已读|Read)$/ }
const filter = (page: Page, status: keyof typeof statusNames) =>
  page.getByRole('group', { name: /^(阅读状态|Read status)$/ }).getByRole('button', { name: statusNames[status] })

async function push(request: APIRequestContext, title: string, content = `正文 ${title}`) {
  const response = await request.post(endpoint, { data: { title, content } })
  expect(response.status(), await response.text()).toBe(202)
  return response.json() as Promise<{ id: string; createdAt: number }>
}

async function markRead(request: APIRequestContext, message: { id: string; createdAt: number }) {
  const response = await request.put(`${endpoint}/${message.id}/read`, {
    data: { createdAt: message.createdAt, readAt: Date.now() },
  })
  expect(response.ok(), await response.text()).toBe(true)
  return response.json() as Promise<{ readAt: number }>
}

test('Reader shows inbox loading in the reading area and keeps titles visible during refresh', async ({ page, request }) => {
  await push(request, '推送加载检查')
  const list = titles(page)
  const loading = page.getByRole('main').getByRole('status')
  const row = list.getByRole('button', { name: /推送加载检查/ })
  const inboxRequest = (url: URL) => url.pathname === endpoint
  const initialList = Promise.withResolvers<void>()
  await page.route(inboxRequest, async route => {
    await initialList.promise
    await route.continue()
  }, { times: 1 })
  try {
    await page.goto(inbox)
    await expect(loading).toHaveText(/加载中|Loading/)
    await expect(list).toHaveAttribute('aria-busy', 'true')
    await expect(list.getByRole('status')).toHaveCount(0)
  } finally {
    initialList.resolve()
  }
  await expect(row).toBeVisible()
  await expect(loading).toHaveCount(0)

  const refreshedList = Promise.withResolvers<void>()
  await page.route(inboxRequest, async route => {
    await refreshedList.promise
    await route.continue()
  }, { times: 1 })
  try {
    const sidebar = page.getByRole('complementary', { name: /^(收件箱|Inbox)$/ })
    await sidebar.getByRole('button', { name: /^(刷新|Refresh)$/ }).click()
    await expect(list).toHaveAttribute('aria-busy', 'true')
    await expect(row).toBeVisible()
    await expect(loading).toHaveCount(0)
  } finally {
    refreshedList.resolve()
  }
  await expect(list).toHaveAttribute('aria-busy', 'false')
})

test('Reader lists push titles by status and saves explicit read receipts', async ({ page, request }) => {
  const archived = await push(request, '已读日报')
  const selected = await push(request, '未读项目报告', [
    '这是 Reader 中的推送正文。', '', '[查看进度](#项目进度)', '', '## 项目进度', '', '| 事项 | 状态 |', '| --- | --- |', '| 示例 | 进行中 |',
    '', '```mermaid', 'flowchart LR', 'A[归档] --> B[阅读]', '```',
  ].join('\n'))
  await push(request, '另一条未读')
  await markRead(request, archived)

  await page.goto('/')
  const entry = page.getByRole('link', { name: 'Reader', exact: true })
  await expect(entry).toBeVisible()
  await expect(page.getByRole('button', { name: /^(推送消息|Push messages)$/ })).toHaveCount(0)
  const popupReady = page.waitForEvent('popup')
  await entry.click()
  const reader = await popupReady
  await expect(reader.getByLabel('环境', { exact: true })).toBeVisible()
  await reader.getByRole('link', { name: /^(推送消息|Push messages)$/ }).click()
  await expect(reader).toHaveURL(/\/reader\/\?view=pushMessages$/)
  await expect(reader.locator('.app-sidebar-tools')).toHaveCount(0)
  await expect(filter(reader, 'unread')).toHaveAttribute('aria-pressed', 'true')
  await expect(titles(reader).getByRole('button', { name: /未读项目报告/ })).toBeVisible()
  await expect(titles(reader).getByRole('button', { name: /另一条未读/ })).toBeVisible()
  await expect(titles(reader).getByRole('button', { name: /已读日报/ })).toHaveCount(0)

  await titles(reader).getByRole('button', { name: /未读项目报告/ }).click()
  await expect(reader).toHaveURL(new RegExp(`messageId=${selected.id}$`))
  await expect(reader.getByRole('heading', { name: '未读项目报告' })).toBeVisible()
  await expect(reader.getByText('这是 Reader 中的推送正文。')).toBeVisible()
  await expect(reader.locator('.prose table')).toContainText('进行中')
  await expect(reader.locator('.mermaid-block[data-mermaid="ready"] .mermaid-stage svg')).toBeVisible()
  expect((await (await request.get(`${endpoint}/${selected.id}`)).json()).readAt).toBeUndefined()

  const [linkedReader] = await Promise.all([
    reader.context().waitForEvent('page'),
    reader.getByRole('link', { name: '查看进度' }).click({ modifiers: ['ControlOrMeta'] }),
  ])
  try {
    await expect(linkedReader).toHaveURL(url => url.searchParams.get('messageId') === selected.id && decodeURIComponent(url.hash) === '#项目进度')
    await expect(linkedReader.getByRole('heading', { name: '项目进度' })).toBeVisible()
  } finally {
    await linkedReader.close()
  }

  const marked = reader.waitForResponse(response => response.url().endsWith(`/${selected.id}/read`) && response.request().method() === 'PUT')
  await reader.getByRole('button', { name: /^(标记为已读|Mark as read)$/ }).click()
  expect((await marked).ok()).toBe(true)
  await expect(reader.getByRole('status', { name: statusNames.read })).toBeVisible()
  await expect(titles(reader).getByRole('button', { name: /未读项目报告/ })).toHaveCount(0)
  await expect(reader.getByRole('heading', { name: '未读项目报告' })).toBeVisible()

  await filter(reader, 'read').click()
  await expect(titles(reader).getByRole('button', { name: /未读项目报告/ })).toBeVisible()
  await expect(titles(reader).getByRole('button', { name: /已读日报/ })).toBeVisible()
  await expect(titles(reader).getByRole('button', { name: /另一条未读/ })).toHaveCount(0)
  await filter(reader, 'all').click()
  await expect(titles(reader).getByRole('button', { name: /另一条未读/ })).toBeVisible()
  await expect(titles(reader).getByRole('button', { name: /已读日报/ })).toBeVisible()
  await reader.reload()
  await expect(reader.getByRole('status', { name: statusNames.read })).toBeVisible()
  await reader.getByRole('link', { name: /^(文件|Files)$/ }).click()
  await expect(reader.getByLabel('环境', { exact: true })).toBeVisible()

  await reader.goto(`/?view=pushMessages&messageId=${archived.id}`)
  await expect(reader).toHaveURL(new RegExp(`/reader/\\?view=pushMessages&messageId=${archived.id}$`))
  await expect(reader.getByRole('heading', { name: '已读日报' })).toBeVisible()
})

test('Reader recovers failed read marks and shares push articles on mobile', async ({ page, browser, request }) => {
  const notification = await push(request, '窄屏推送', '窄屏里的原文可以阅读和分享。')
  await page.setViewportSize({ width: 320, height: 700 })
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: async (text: string) => sessionStorage.setItem('e2eCopiedPushLink', text) },
    })
  })
  await page.goto(inbox)
  const row = titles(page).getByRole('button', { name: /窄屏推送/ })
  await row.click()
  await expect(page.getByRole('heading', { name: '窄屏推送' })).toBeVisible()
  await expect(titles(page)).toBeHidden()
  const mark = page.getByRole('button', { name: /^(标记为已读|Mark as read)$/ })
  const receipt = `**/push/messages/${notification.id}/read`
  await page.route(receipt, route => route.fulfill({ status: 503, json: { code: -1, msg: '模拟保存暂时不可用' } }), { times: 1 })
  await mark.click()
  await expect(page.getByRole('alert')).toContainText('模拟保存暂时不可用')
  await expect(mark).toBeEnabled()
  await mark.click()
  await expect(page.getByRole('status', { name: statusNames.read })).toBeVisible()
  expect(await page.evaluate(() => document.querySelector('.toolbar')!.scrollWidth)).toBeLessThanOrEqual(320)

  await page.getByRole('button', { name: '更多', exact: true }).click()
  await page.getByRole('button', { name: /^(分享|Share)$/ }).click()
  await expect(page.getByRole('button', { name: /^(已复制|Copied)$/ })).toBeVisible()
  const address = await page.evaluate(() => sessionStorage.getItem('e2eCopiedPushLink'))
  expect(address).toBeTruthy()
  const share = new URL(address!)
  expect(share.pathname).toBe('/')
  expect(share.searchParams.get('view')).toBe('file-preview')

  const guest = await browser.newContext()
  try {
    const preview = await guest.newPage()
    await preview.goto(share.href)
    await expect(preview.getByText('窄屏里的原文可以阅读和分享。')).toBeVisible()
  } finally {
    await guest.close()
  }
  await page.getByRole('button', { name: /^(取消分享|Stop sharing)$/ }).click()
  await expect(page.getByRole('button', { name: /^(分享|Share)$/ })).toBeVisible()
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: '展开侧边栏', exact: true }).click()
  await filter(page, 'read').click()
  await expect(row).toBeVisible()
})

test('Reader paginates push messages by status across a page of unread messages', async ({ page, request }) => {
  const oldest = await push(request, '旧的已读公告')
  await markRead(request, oldest)
  for (let index = 1; index <= 52; index++) await push(request, `分页推送 ${index}`)

  await page.goto(inbox)
  const list = titles(page)
  await expect(list.getByRole('button', { name: /^分页推送/ })).toHaveCount(50)
  await expect(list.getByRole('button', { name: /^分页推送 1 / })).toHaveCount(0)
  await list.getByRole('button', { name: /^(加载更多|Load more)$/ }).click()
  await expect(list.getByRole('button', { name: /^分页推送/ })).toHaveCount(52)
  await filter(page, 'read').click()
  await expect(list.getByRole('button', { name: /旧的已读公告/ })).toBeVisible()
  await expect(list.getByRole('button', { name: /^分页推送/ })).toHaveCount(0)
  const legacy = await request.get(endpoint + '?unreadOnly=true')
  expect((await legacy.json()).messages.every((message: { readAt?: number }) => !message.readAt)).toBe(true)
  expect((await request.get(endpoint + '?status=invalid')).status()).toBe(400)
})

test('Reader isolates push archives and preserves file and push permissions', async ({ browser, request }) => {
  const message = await push(request, '私有推送')
  const guest = await browser.newContext({ baseURL: e2eFrontendURL, locale: 'zh-CN' })
  try {
    for (const path of [endpoint, `${endpoint}/${message.id}`]) {
      expect((await guest.request.get(path)).status()).toBe(401)
    }
    expect((await guest.request.put(`${endpoint}/${message.id}/read`)).status()).toBe(401)
    const login = await guest.newPage()
    await login.goto(inbox + `&messageId=${message.id}&shareToken=fake&jobId=fake`)
    await expect(login.getByTestId('auth-gate')).toHaveAttribute('data-stage', 'login')
    await expect(login.getByText('私有推送')).toHaveCount(0)
  } finally {
    await guest.close()
  }

  const filesOnly = await addReaderUser(request, ['file.read'])
  const jobsOnly = await addReaderUser(request, ['job.read'])
  try {
    expect((await request.get(endpoint, { headers: filesOnly.headers })).status()).toBe(403)
    const context = await browser.newContext({ baseURL: e2eFrontendURL, locale: 'zh-CN' })
    try {
      await context.addCookies([{ name: 'quartet_session', value: filesOnly.headers.Cookie.split('=')[1], url: e2eFrontendURL }])
      const limited = await context.newPage()
      await limited.goto(inbox)
      await expect(limited.getByText(/当前账号没有推送消息读取权限|This account does not have permission to read push messages/)).toBeVisible()
      await limited.getByRole('link', { name: /^(文件|Files)$/ }).click()
      await expect(limited.getByLabel('环境', { exact: true })).toBeVisible()
      await expect(limited.getByRole('link', { name: /^(推送消息|Push messages)$/ })).toHaveCount(0)

      await context.addCookies([{ name: 'quartet_session', value: jobsOnly.headers.Cookie.split('=')[1], url: e2eFrontendURL }])
      await limited.goto('/reader/')
      await expect(limited).toHaveURL(/view=pushMessages$/)
      await expect(limited.getByText(/暂无未读推送消息|No unread push messages/)).toBeVisible()
      await expect(limited.getByRole('link', { name: /^(文件|Files)$/ })).toHaveCount(0)
      expect((await context.request.get('/api/v1/reader/library')).status()).toBe(403)
      expect((await context.request.get(`${endpoint}/${message.id}`)).status()).toBe(404)
    } finally {
      await context.close()
    }
  } finally {
    await jobsOnly.dispose()
    await filesOnly.dispose()
  }
  expect((await request.put(`${endpoint}/${message.id}/read`, {
    headers: { 'X-CSRF-Token': '' }, data: { createdAt: message.createdAt, readAt: Date.now() },
  })).status()).toBe(403)
})
