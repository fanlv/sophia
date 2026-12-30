import { spawn, execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, realpath, symlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { e2eBackendURL, e2eFrontendURL, e2ePassword, e2eUsername } from '../fixtures/e2e-environment'
import { detached, stopChild } from '../fixtures/processes'
import { addReaderUser } from '../fixtures/reader-users'
import { expect, test, type Page } from '../fixtures/test'

declare global {
  interface Window {
    readerCopied: string[]
    readerPrinted: boolean
  }
}

test.use({ locale: 'zh-CN', viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' })
test.describe.configure({ mode: 'default' })

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a8b8AAAAASUVORK5CYII=', 'base64')
const readerApi = (endpoint: string, params: Record<string, string> = {}) =>
  `/api/v1/reader/${endpoint}?${new URLSearchParams(params)}`
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const title = (page: Page) => page.locator('.article-title')
const tree = (page: Page) => page.getByRole('navigation', { name: '目录树' })
const searchTitle = /^(搜索文件|Search files)$/
const searchButton = /^(搜索文件|Search files)/

type ReaderAccount = Awaited<ReturnType<typeof addReaderUser>>
const readerCookie = (account: ReaderAccount) => ({
  name: 'quartet_session', value: account.headers.Cookie.split('=')[1], url: e2eFrontendURL,
})
const directoryTest = test.extend<{ directoryAccount: ReaderAccount }>({
  directoryAccount: [async ({ page, request }, fixtureUse) => {
    const account = await addReaderUser(request, ['file.read'])
    try {
      await page.context().addCookies([readerCookie(account)])
      await fixtureUse(account)
    } finally {
      await account.dispose()
    }
  }, { auto: true }],
})

async function fixture(prefix: string) {
  return realpath(await mkdtemp(path.join(process.env.QUARTET_E2E_RUN_DIR!, 'local-memory', `reader-${prefix}-`)))
}

function pageForFile(file: string) {
  return `/reader/?${new URLSearchParams({ path: file })}`
}

async function openPath(page: Page, file: string) {
  await page.getByRole('button', { name: searchButton }).click()
  const search = page.getByRole('textbox', { name: searchTitle })
  await search.fill(file)
  await search.press('Enter')
}

async function clipboardFixture(page: Page) {
  await page.addInitScript(() => {
    window.readerCopied = []
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: async (text: string) => { window.readerCopied.push(text) } },
    })
    window.print = () => { window.readerPrinted = true }
  })
}

async function copyReaderShare(page: Page, name = /^(分享|Share)$/) {
  await page.getByRole('button', { name }).click()
  await expect(page.getByRole('button', { name: /^(已复制|Copied)$/ })).toBeVisible()
  return new URL((await page.evaluate(() => window.readerCopied.at(-1)))!)
}

async function expectNoHorizontalOverflow(page: Page) {
  expect(await page.evaluate(() => Array.from(
    document.querySelectorAll('body,.app,.workspace,#reading,.body-layout,.article,.toolbar'),
  ).filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.className))).toEqual([])
}

async function addLibraryDirectory(page: Page, directory: string) {
  await page.locator('.side-footer').getByRole('button', { name: '添加目录' }).click()
  const dialog = page.getByRole('dialog', { name: '添加目录' })
  await dialog.getByLabel('目录路径').fill(directory)
  await dialog.getByRole('button', { name: '添加目录', exact: true }).click()
  await expect(dialog).toHaveCount(0)
}

async function removeLibraryDirectory(page: Page, name: string) {
  await button(page, `管理目录 ${name}`).click()
  await tree(page).getByRole('button', { name: '移除目录', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '移除目录' })
  await dialog.getByRole('button', { name: '移除目录', exact: true }).click()
  await expect(dialog).toHaveCount(0)
}

test('Reader opens in its own tab and enforces sessions, CSRF, and file permission', async ({ page, browser, request }) => {
  await page.goto('/')
  const entry = page.getByRole('group', { name: /工具|Tools/ }).getByRole('link', { name: 'Reader' })
  const popupReady = page.waitForEvent('popup')
  await entry.click()
  const popup = await popupReady
  await expect(popup).toHaveURL(/\/reader\/$/)
  await expect(popup.getByRole('complementary', { name: '本地文库' })).toBeVisible()
  await expect(popup.getByLabel('环境', { exact: true })).toHaveValue('local')
  await expect(popup.locator('.app-sidebar-tools')).toHaveCount(0)
  await expect(page).not.toHaveURL(/\/reader\//)

  const dir = await fixture('auth')
  const file = path.join(dir, '登录验证.md')
  await writeFile(file, '# 登录验证')
  const anonymous = await browser.newContext({ baseURL: e2eFrontendURL })
  try {
    const routes = {
      GET: ['library', 'opened-dirs', 'index', 'search', 'fs/list', 'fs/file', 'image', 'comments'],
      POST: ['library', 'opened-dirs', 'fs/open', 'comments'], PATCH: ['comments'], PUT: ['opened-dirs', 'comments'],
      DELETE: ['library', 'opened-dirs', 'comments'],
    }
    for (const [method, endpoints] of Object.entries(routes)) {
      for (const endpoint of endpoints) {
        const result = await anonymous.request.fetch(readerApi(endpoint, { path: file }), { method })
        expect(result.status(), `${method} ${endpoint}`).toBe(401)
      }
    }
    const protectedPage = await anonymous.newPage()
    await protectedPage.goto(pageForFile(file) + '&shareToken=public&jobId=public')
    await expect(protectedPage.getByTestId('auth-gate')).toHaveAttribute('data-stage', 'login')
    await expect(protectedPage.locator('.workspace')).toHaveCount(0)
    await protectedPage.getByTestId('auth-gate-username').fill(e2eUsername)
    await protectedPage.getByTestId('auth-gate-password').fill(e2ePassword)
    await protectedPage.getByTestId('auth-gate-submit-button').click()
    await expect(title(protectedPage)).toHaveText('登录验证')
    expect((await anonymous.request.post(readerApi('fs/open'), { data: { path: file } })).status()).toBe(403)
    expect((await anonymous.request.delete(readerApi('opened-dirs', { path: dir }))).status()).toBe(403)
    await anonymous.clearCookies()
    await button(protectedPage, '刷新目录和正文').click()
    await expect(protectedPage.getByTestId('auth-gate')).toHaveAttribute('data-stage', 'login')
    await expect(title(protectedPage)).toHaveCount(0)
  } finally {
    await anonymous.close()
  }

  const restricted = await addReaderUser(request, ['agent.read'])
  try {
    expect((await request.get(readerApi('library'), { headers: restricted.headers })).status()).toBe(403)
    expect((await request.get(readerApi('opened-dirs'), { headers: restricted.headers })).status()).toBe(403)
  } finally {
    await restricted.dispose()
  }
})

test('Reader resizes the desktop sidebar and remembers its width across views', async ({ page }) => {
  await page.goto('/reader/')
  const sidebar = page.locator('.sidebar')
  const divider = page.getByRole('separator', { name: /^(调整侧边栏宽度|Resize sidebar)$/ })
  await expect(divider).toBeVisible()
  await expect(divider).toHaveCSS('cursor', 'col-resize')

  const { x, y, width, height } = (await divider.boundingBox())!
  const startWidth = Number(await divider.getAttribute('aria-valuenow'))
  const dragDistance = 180
  await page.mouse.move(x + width / 2, y + height / 2)
  await page.mouse.down()
  await page.mouse.move(x + width / 2 + dragDistance, y + height / 2, { steps: 4 })
  await expect(sidebar).toHaveCSS('width', `${startWidth + dragDistance}px`)
  await page.mouse.up()
  await page.reload()
  await expect(sidebar).toHaveCSS('width', `${startWidth + dragDistance}px`)

  await divider.press('ArrowLeft')
  const savedWidth = `${startWidth + dragDistance - 16}px`
  await expect(sidebar).toHaveCSS('width', savedWidth)
  await button(page, '收起侧边栏').click()
  await expect(divider).toHaveCount(0)
  await button(page, '展开侧边栏').click()
  await expect(sidebar).toHaveCSS('width', savedWidth)

  await page.setViewportSize({ width: 900, height: 800 })
  await expect(sidebar).toHaveCSS('width', '340px')
  await expectNoHorizontalOverflow(page)
  await page.setViewportSize({ width: 390, height: 844 })
  await button(page, '展开侧边栏').click()
  await expect(sidebar).toBeVisible()
  await expect(sidebar).toHaveCSS('width', '320px')
  await expect(divider).toHaveCount(0)

  await page.setViewportSize({ width: 1440, height: 900 })
  await expect(sidebar).toHaveCSS('width', savedWidth)
  await sidebar.getByRole('link', { name: /^(推送消息|Push messages)$/ }).click()
  await expect(page).toHaveURL(/view=pushMessages/)
  await expect(divider).toBeVisible()
  await expect(sidebar).toHaveCSS('width', savedWidth)
})

test('Reader preserves Markdown rendering, reading controls, and responsive layout', async ({ page }) => {
  test.setTimeout(45_000)
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  const external: string[] = []
  await page.route('https://example.invalid/**', route => {
    external.push(route.request().url())
    return route.abort()
  })
  await clipboardFixture(page)
  const dir = await fixture('rendering')
  await mkdir(path.join(dir, '旅行随笔'))
  await writeFile(path.join(dir, '旅行随笔', '山景.png'), png)
  const filler = Array.from({ length: 20 }, (_, i) => `第 ${i + 1} 段正文用于验证章节跳转和阅读位置恢复。`).join('\n\n')
  const article = path.join(dir, '旅行随笔', '山行.md')
  const guide = path.join(dir, 'Markdown 速查.md')
  await writeFile(article, `# 山行\n\n![山景](山景.png)\n\n## 清晨\n\n${filler}\n\n## 山脊\n\n${filler}\n\n## 午后\n\n山风拂过。\n`)
  await writeFile(path.join(dir, '旅行随笔', '清单.txt'), '[ ] 水壶\n<b>原样显示</b>')
  await writeFile(guide, [
    '# Markdown 速查', '', '## 示例', '', filler, '',
    '| 语法 | 功能 |', '| --- | --- |', '| 表格 | 排版 |', '',
    '- [x] 任务列表', '', '测试脚注[^note]。', '', '[^note]: 脚注正文。', '',
    '```js', 'const reader = true;', '```', '',
    '## 图表', '', '```mermaid', 'flowchart LR', 'A[目录] --> B[正文]', '```', '',
    '```mermaid', 'sequenceDiagram', 'Reader->>Library: Open', '```', '',
    '```mermaid', 'stateDiagram-v2', '[*] --> Reading', 'Reading --> [*]', '```', '',
    '```mermaid', 'pie title 文档类型', '"Markdown" : 75', '"纯文本" : 25', '```', '',
    '```mermaid', 'erDiagram', 'LIBRARY ||--o{ DOCUMENT : contains', '```', '',
    '```mermaid', 'A --> --> B[[[', '```', '',
    '[山行](旅行随笔/山行.md#山脊)', '', '![外部](https://example.invalid/pixel.png)', '',
    '<div>HTML 内容在这里</div>', '',
  ].join('\n'))

  await page.goto(pageForFile(article))
  await expect(title(page)).toHaveText('山行')
  const image = page.getByRole('img', { name: '山景' })
  await expect.poll(() => image.evaluate((element: HTMLImageElement) => element.naturalWidth)).toBe(1)
  await button(page, '放大图片：山景').click()
  await expect(page.getByRole('dialog', { name: '图片预览' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog', { name: '图片预览' })).toHaveCount(0)
  for (const [width, height] of [[1440, 900], [1280, 800], [1024, 768], [820, 1180], [768, 1024], [390, 844], [320, 660], [1920, 1080]]) {
    await page.setViewportSize({ width, height })
    await expect(page.locator('.outline')).toHaveCount(width > 1120 ? 1 : 0)
    await expect(page.getByRole('complementary', { name: '本地文库' })).toHaveCount(width > 820 ? 1 : 0)
    await expectNoHorizontalOverflow(page)
  }

  await page.setViewportSize({ width: 1440, height: 900 })
  await button(page, '阅读设置').click()
  await button(page, '增大字号').click()
  await button(page, '宋体').click()
  await button(page, '宽松').click()
  await button(page, '宽').click()
  await expect(page.locator('.prose')).toHaveCSS('font-size', '18px')
  await expect(page.locator('.prose')).toHaveCSS('line-height', '39.6px')
  await expect(page.locator('.app')).toHaveAttribute('data-font', 'serif')
  await expect(page.locator('.app')).toHaveAttribute('style', /--measure: 960px/)
  await button(page, '恢复默认设置').click()
  await button(page, '关闭设置').click()
  await button(page, '收藏文章').click()
  await button(page, '山脊').click()
  const reading = page.getByRole('main', { name: '阅读区' })
  const ridgeOffset = (reader: Page) => reader.getByRole('heading', { name: '山脊', exact: true })
    .evaluate(el => el.getBoundingClientRect().top - el.closest('main')!.getBoundingClientRect().top)
  await expect.poll(() => ridgeOffset(page)).toBeCloseTo(32, 0)
  await expect.poll(() => reading.evaluate(el => el.scrollTop)).toBeGreaterThan(400)
  const saved = await reading.evaluate(el => el.scrollTop)
  await button(page, '清单.txt').click()
  await expect(page.locator('.literal')).toContainText('<b>原样显示</b>')
  await button(page, '我的收藏').click()
  await page.getByRole('dialog', { name: '我的收藏' }).getByRole('button', { name: /山行\.md/ }).click()
  await expect(title(page)).toHaveText('山行')
  await expect.poll(() => reading.evaluate((el, value) => Math.abs(el.scrollTop - value), saved)).toBeLessThan(3)
  await button(page, '专注阅读').click()
  await expect(page.locator('.sidebar')).toBeHidden()
  await button(page, '文章大纲').click()
  await expect(page.locator('.outline.floating')).toBeVisible()
  await button(page, '关闭大纲').click()
  await page.keyboard.press('Escape')
  await expect(page.locator('.sidebar')).toBeVisible()
  await button(page, '回到顶部').click()
  await expect.poll(() => reading.evaluate(el => el.scrollTop)).toBe(0)
  await button(page, '取消收藏').click()

  await openPath(page, guide)
  await expect(title(page)).toHaveText('Markdown 速查')
  await expect(page.locator('.prose table')).toContainText('排版')
  await expect(page.locator('.prose input[type="checkbox"]')).toBeChecked()
  await expect(page.locator('.prose')).toContainText('脚注正文')
  await expect(page.locator('.hljs-keyword').first()).toHaveText('const')
  await page.locator('.code-block').getByRole('button', { name: '复制代码' }).click()
  await expect.poll(() => page.evaluate(() => window.readerCopied.at(-1))).toBe('const reader = true;')
  await expect(page.locator('.blocked')).toContainText('未加载外部图片')
  await expect(page.getByText('HTML 内容在这里')).toHaveCount(0)
  const charts = page.locator('.mermaid-block[data-mermaid="ready"] .mermaid-stage svg')
  await expect(charts).toHaveCount(5)
  await expect(page.locator('.mermaid-block[data-mermaid="error"] pre code')).toContainText('A --> --> B')
  await button(page, '切换深色模式').click()
  await expect.poll(() => charts.first().innerHTML()).toContain('#233858')
  await expect(page.locator('.app')).toHaveCSS('background-color', 'rgb(26, 30, 37)')
  await button(page, '阅读设置').click()
  await button(page, '纸张').click()
  await button(page, '关闭设置').click()
  await expect(page.locator('.app')).toHaveCSS('background-color', 'rgb(251, 246, 233)')
  await expect.poll(() => charts.first().innerHTML()).toContain('#f2e6cf')
  const diagram = page.locator('.mermaid-block').first()
  await diagram.getByRole('button', { name: '查看源码' }).click()
  await expect(diagram.locator('pre code')).toContainText('flowchart LR')
  await diagram.getByRole('button', { name: '查看图表' }).click()
  await diagram.getByRole('button', { name: '放大图表' }).click()
  const zoom = page.locator('.mermaid-lightbox')
  await expect(zoom.locator('.mermaid-zoom-canvas > svg')).toBeVisible()
  const initialZoom = await zoom.locator('.zoom-reset').innerText()
  await button(page, '放大图表比例').click()
  await expect(zoom.locator('.zoom-reset')).not.toHaveText(initialZoom)
  await page.keyboard.press('Escape')
  await expect(zoom).toHaveCount(0)

  const articleLink = page.getByRole('link', { name: '山行', exact: true })
  const [linkedReader] = await Promise.all([
    page.context().waitForEvent('page'),
    articleLink.click({ modifiers: ['ControlOrMeta'] }),
  ])
  try {
    await expect(title(linkedReader)).toHaveText('山行')
    await expect.poll(() => ridgeOffset(linkedReader)).toBeCloseTo(32, 0)
    await expect(title(page)).toHaveText('Markdown 速查')
  } finally {
    await linkedReader.close()
  }

  await articleLink.click()
  await expect(title(page)).toHaveText('山行')
  await expect(page).toHaveURL(url => url.searchParams.get('path') === article && decodeURIComponent(url.hash) === '#山脊')
  await expect.poll(() => reading.evaluate(el => el.scrollTop)).toBeGreaterThan(400)
  await button(page, '后退').click()
  await expect(title(page)).toHaveText('Markdown 速查')
  await expect(page).toHaveURL(url => url.searchParams.get('path') === guide && !url.hash)
  await page.keyboard.press('Alt+ArrowRight')
  await expect(title(page)).toHaveText('山行')
  await button(page, '更多').click()
  await button(page, '查看原文').click()
  await expect(page.locator('.literal')).toContainText('# 山行')
  await button(page, '返回阅读').click()
  await button(page, '更多').click()
  await button(page, '打印文档').click()
  await expect.poll(() => page.evaluate(() => window.readerPrinted)).toBe(true)
  await page.reload()
  await expect(title(page)).toHaveText('山行')
  await expect(page.locator('.app')).toHaveAttribute('data-theme', 'paper')
  expect(errors).toEqual([])
  expect(external).toEqual([])
})

directoryTest('Reader browses multiple directories, persists the library, and refreshes files', async ({ page, directoryAccount }) => {
  await clipboardFixture(page)
  const dir = await fixture('folders')
  const saved = path.join(dir, '常驻文库')
  const nested = path.join(saved, '子目录')
  const first = path.join(dir, '第一项目', '笔记')
  const second = path.join(dir, '第二项目', '笔记')
  await Promise.all([nested, first, second].map(name => mkdir(name, { recursive: true })))
  await writeFile(path.join(saved, 'README.md'), '# 常驻文档\n\n[二级笔记](子目录/二级.md)')
  await writeFile(path.join(nested, '二级.md'), '# 二级笔记')
  await Promise.all(Array.from({ length: 165 }, (_, i) => writeFile(path.join(nested, `note-${i + 1}.md`), `# 笔记 ${i + 1}`)))
  await writeFile(path.join(first, '首页.md'), '# 第一项目')
  await writeFile(path.join(first, '.隐藏.md'), '# 隐藏文档')
  await writeFile(path.join(first, '清单.txt'), '清单初始内容')
  await writeFile(path.join(path.dirname(first), '上层.md'), '# 上层文档')
  await writeFile(path.join(second, '说明.md'), '# 第二项目')
  await page.goto('/reader/')
  const sidebar = page.getByRole('complementary', { name: '本地文库' })
  await expect(sidebar.getByRole('button', { name: searchButton })).toBeVisible()
  await expect(sidebar.getByRole('textbox')).toHaveCount(0)

  await page.locator('.side-footer').getByRole('button', { name: '添加目录' }).click()
  const picker = page.getByRole('dialog', { name: '添加目录' })
  await picker.getByLabel('目录路径').fill(dir)
  await picker.getByRole('button', { name: '浏览…' }).click()
  await picker.getByRole('button', { name: '常驻文库' }).click()
  await expect(picker.getByLabel('目录路径')).toHaveValue(saved)
  await picker.getByRole('button', { name: '添加目录', exact: true }).click()
  await expect(title(page)).toHaveText('常驻文档')
  await page.keyboard.press('Control+k')
  const search = page.getByRole('textbox', { name: searchTitle })
  await search.fill('二级.md')
  await expect(page.getByRole('dialog', { name: searchTitle }).getByRole('button', { name: /^二级\.md / })).toBeVisible()
  await search.press('Enter')
  await expect(title(page)).toHaveText('二级笔记')
  await tree(page).locator('.more-files').click()
  await expect(tree(page).locator('.file-name')).toHaveCount(167)

  await openPath(page, '"' + path.join(first, '首页.md') + '"')
  await expect(title(page)).toHaveText('第一项目')
  await expect(tree(page).getByText('.隐藏.md', { exact: true })).toHaveCount(0)
  await button(page, '显示隐藏文件').click()
  await expect(tree(page).getByText('.隐藏.md', { exact: true })).toBeVisible()
  await button(page, '隐藏点开头文件').click()
  await expect(tree(page).getByText('.隐藏.md', { exact: true })).toHaveCount(0)
  await page.keyboard.press('/')
  const find = page.getByRole('textbox', { name: searchTitle })
  await find.fill(pathToFileURL(path.join(second, '说明.md')).href)
  await find.press('Enter')
  await expect(title(page)).toHaveText('第二项目')
  await expect(page.locator('.opened-folder.root')).toHaveCount(2)
  await expect(page.locator('.dir-hint')).toHaveText(['第二项目', '第一项目'])
  await button(page, '复制文档路径').click()
  await expect.poll(() => page.evaluate(() => window.readerCopied.at(-1))).toBe(path.join(second, '说明.md'))
  await page.locator('.opened-folder.root').first().getByRole('button', { name: '复制目录路径 笔记', exact: true }).click()
  await expect.poll(() => page.evaluate(() => window.readerCopied.at(-1))).toBe(second)
  await button(page, '全部折叠').click()
  await expect(tree(page).locator('[aria-current="page"]')).toHaveCount(0)
  await button(page, '定位当前文件').click()
  await expect(tree(page).locator('[aria-current="page"]')).toContainText('说明.md')
  await button(page, '最近阅读').click()
  await page.getByRole('dialog', { name: '最近阅读' }).getByRole('button', { name: /首页\.md/ }).click()
  await expect(title(page)).toHaveText('第一项目')

  const firstFolder = page.locator('.opened-folder.root').filter({ has: page.locator('.file-name').filter({ hasText: '首页.md' }) })
  await firstFolder.getByRole('button', { name: /^返回上一级/ }).click()
  await expect(tree(page).getByRole('button', { name: '上层.md' })).toBeVisible()
  await button(page, '清单.txt').click()
  await expect(page.locator('.literal')).toHaveText('清单初始内容')
  const checklist = path.join(first, '清单.txt')
  await expect(page).toHaveURL(url => url.searchParams.get('path') === checklist && url.searchParams.get('environmentId') === 'local')
  await writeFile(checklist, '刷新后的内容')
  await button(page, '刷新目录和正文').click()
  await expect(page.locator('.literal')).toHaveText('刷新后的内容')
  await page.evaluate(key => localStorage.removeItem(key), `sophia.reader.${directoryAccount.userId}.local.recent`)
  await page.reload()
  await expect(page.locator('.literal')).toHaveText('刷新后的内容')
  await expect(page.locator('.opened-folder.root')).toHaveCount(2)
  await expect(button(page, '管理目录 常驻文库')).toBeVisible()
  await button(page, '移除目录 第一项目').click()
  await expect(title(page)).toHaveText('第二项目')

  await openPath(page, path.join(dir, '不存在.md'))
  await expect(page.getByRole('alert')).toContainText('不存在.md')
  await page.keyboard.press('Escape')
  await removeLibraryDirectory(page, '常驻文库')
  await expect(button(page, '管理目录 常驻文库')).toHaveCount(0)
  expect(await readFile(path.join(saved, 'README.md'), 'utf8')).toContain('# 常驻文档')
  await button(page, '移除目录 笔记').click()
  await expect(page.locator('.tree-empty')).toBeVisible()
})

directoryTest('Reader imports and shares opened directories across browser contexts', async ({ page, browser, request, directoryAccount }) => {
  const dir = await fixture('sync-folders')
  const legacyDir = path.join(dir, '旧目录')
  const firstDir = path.join(dir, '桌面目录')
  const secondDir = path.join(dir, '另一端目录')
  await Promise.all([legacyDir, firstDir, secondDir].map(name => mkdir(name)))
  const firstFile = path.join(firstDir, 'README.md')
  const secondFile = path.join(secondDir, 'README.md')
  await Promise.all([writeFile(firstFile, '# 桌面说明'), writeFile(secondFile, '# 另一端说明')])
  const storageKey = `sophia.reader.${directoryAccount.userId}.local.openedDirs`
  await page.addInitScript(({ key, path }) => {
    localStorage.setItem(key, JSON.stringify([path]))
  }, { key: storageKey, path: legacyDir })

  const session = { headers: directoryAccount.headers }
  const sharedDirs = async () => {
    const response = await request.get(readerApi('opened-dirs'), session)
    expect(response.ok(), await response.text()).toBe(true)
    return (await response.json()).openedDirs as string[] | null
  }
  const peer = await browser.newContext({ baseURL: e2eFrontendURL, locale: 'zh-CN' })
  try {
    await peer.addCookies([readerCookie(directoryAccount)])
    const other = await peer.newPage()
    await other.goto('/reader/')
    await expect(other.locator('.tree-empty')).toBeVisible()
    expect(await sharedDirs()).toBeNull()

    await page.goto('/reader/')
    await expect(button(page, '旧目录')).toBeVisible()
    expect(await sharedDirs()).toEqual([legacyDir])
    const adminDirs = await request.get(readerApi('opened-dirs'))
    expect((await adminDirs.json()).openedDirs ?? []).not.toContain(legacyDir)
    await other.evaluate(() => window.dispatchEvent(new Event('focus')))
    await expect(button(other, '旧目录')).toBeVisible()
    expect(await other.evaluate(key => localStorage.getItem(key), storageKey)).toBeNull()

    await Promise.all([openPath(page, firstFile), openPath(other, secondFile)])
    await expect(title(page)).toHaveText('桌面说明')
    await expect(title(other)).toHaveText('另一端说明')
    expect((await sharedDirs())?.sort()).toEqual([legacyDir, firstDir, secondDir].sort())

    await button(other, '刷新目录和正文').click()
    await expect(button(other, '桌面目录')).toBeVisible()
    await tree(other).locator('.opened-folder.root').filter({ has: button(other, '另一端目录') })
      .getByRole('button', { name: /^返回上一级/ }).click()
    await expect(other.locator('.opened-folder.root')).toHaveCount(1)
    expect(await sharedDirs()).toEqual([dir])

    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await expect(page.locator('.opened-folder.root')).toHaveCount(1)
    await expect(button(page, `移除目录 ${path.basename(dir)}`)).toBeVisible()
    await button(page, `移除目录 ${path.basename(dir)}`).click()
    await expect(page.locator('.tree-empty')).toBeVisible()
    await other.reload()
    await expect(other.locator('.tree-empty')).toBeVisible()
    await page.reload()
    await expect(page.locator('.tree-empty')).toBeVisible()
    expect(await sharedDirs()).toEqual([])
  } finally {
    await peer.close()
  }
})

directoryTest('Reader searches file names and contents across added directories', async ({ page, request, directoryAccount }) => {
  const dir = await fixture('search')
  const opened = path.join(dir, '打开的目录')
  const nested = path.join(opened, 'a', 'b', 'c', 'd', 'e', 'f')
  const saved = path.join(dir, '保存的文库')
  await mkdir(nested, { recursive: true })
  await mkdir(saved)
  await Promise.all([
    writeFile(path.join(opened, 'README.md'), '# 起始文档'),
    writeFile(path.join(nested, '深层笔记.md'), '# 深层笔记\n\n跨层检索关键词'),
    writeFile(path.join(nested, '示意图.png'), png),
    writeFile(path.join(nested, '.隐藏.md'), '隐藏检索关键词'),
    writeFile(path.join(saved, '配置.json'), '{\n  "value": "SavedContentToken"\n}'),
    writeFile(path.join(dir, '范围之外.md'), '跨层检索关键词'),
  ])
  await page.goto(pageForFile(path.join(opened, 'README.md')))
  await expect(title(page)).toHaveText('起始文档')
  await addLibraryDirectory(page, saved)
  await expect(button(page, '管理目录 保存的文库')).toBeVisible()
  await expect(tree(page).getByRole('button', { name: 'a', exact: true })).toHaveAttribute('aria-expanded', 'false')
  await page.getByRole('button', { name: searchButton }).click()
  const dialog = page.getByRole('dialog', { name: searchTitle })
  const input = dialog.getByRole('textbox')

  await input.fill('示意图.png')
  await expect(dialog.getByRole('button', { name: /示意图\.png/ })).toBeVisible()
  await input.fill('savedcontenttoken')
  const config = dialog.getByRole('button', { name: /配置\.json/ })
  await expect(config).toContainText(/(?:第 2 行|Line 2) · "value": "SavedContentToken"/)
  const previewReady = page.context().waitForEvent('page')
  await config.click()
  const preview = await previewReady
  await expect(preview).toHaveURL(url => url.pathname === '/' && url.searchParams.get('line') === '2')
  await expect(preview.getByText(/SavedContentToken/).first()).toBeVisible()
  await preview.close()
  await input.fill('隐藏检索关键词')
  await expect(dialog.getByText(/没有匹配的文件|No matching files/)).toBeVisible()
  await input.fill('跨层检索关键词')
  const note = dialog.getByRole('button', { name: /深层笔记\.md/ })
  await expect(note).toContainText(/(?:第 3 行|Line 3) · 跨层检索关键词/)
  await expect(dialog.getByRole('button', { name: /范围之外\.md/ })).toHaveCount(0)
  await input.press('Enter')
  await expect(title(page)).toHaveText('深层笔记')

  await button(page, '显示隐藏文件').click()
  await page.getByRole('button', { name: searchButton }).click()
  await input.fill('隐藏检索关键词')
  await expect(dialog.getByRole('button', { name: /\.隐藏\.md/ })).toBeVisible()
  await input.press('Escape')
  await removeLibraryDirectory(page, '保存的文库')
  const removed = await request.get(readerApi('search', { q: 'SavedContentToken' }), { headers: directoryAccount.headers })
  await expect(removed.json()).resolves.toMatchObject({ files: [] })
})

test('Reader decodes text and applies file, image, and saved-root boundaries', async ({ page, request }) => {
  const dir = await fixture('formats')
  const library = path.join(dir, '格式文库')
  await mkdir(library)
  const gbk = path.join(library, '编码.txt')
  const gbkPrefix = 'a'.repeat(512) + '\n'
  const little = path.join(library, '小端.text')
  const big = path.join(library, '大端.log')
  const large = path.join(library, '大文档.md')
  const longLine = path.join(library, '长行.log')
  const unsupported = path.join(library, '其他.json')
  const binary = path.join(library, '二进制.md')
  const image = path.join(library, '图.svg')
  const outside = path.join(dir, '上级.md')
  await Promise.all([
    writeFile(gbk, Buffer.concat([Buffer.from(gbkPrefix), Buffer.from([0xd6, 0xd0, 0xce, 0xc4])])),
    writeFile(little, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('小端编码', 'utf16le')])),
    writeFile(big, Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from('大端编码', 'utf16le').swap16()])),
    writeFile(large, '大'.repeat(400_000)),
    writeFile(longLine, 'x'.repeat((32 << 10) - 2) + '跨缓冲匹配'),
    writeFile(unsupported, '{}'), writeFile(binary, Buffer.from([0, 1, 2])),
    writeFile(outside, '# 上级文档'),
    writeFile(image, '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"><rect width="1" height="1"/></svg>'),
  ])
  if (process.platform !== 'win32') await symlink(outside, path.join(library, '软链接.md'))

  for (const [file, text] of [[gbk, gbkPrefix + '中文'], [little, '小端编码'], [big, '大端编码']]) {
    const response = await request.get(readerApi('fs/file', { path: file }))
    expect(response.ok(), await response.text()).toBe(true)
    await expect(response.json()).resolves.toMatchObject({ text, plain: true })
  }
  for (const file of [unsupported, binary]) {
    expect((await request.get(readerApi('fs/file', { path: file }))).status()).toBe(415)
  }
  const tooLarge = path.join(library, '超过限制.md')
  await writeFile(tooLarge, Buffer.alloc(8 * 1024 * 1024 + 1))
  expect((await request.get(readerApi('fs/file', { path: tooLarge }))).status()).toBe(413)
  const svg = await request.get(readerApi('image', { path: image }))
  expect(svg.ok()).toBe(true)
  expect(svg.headers()['content-security-policy']).toContain('sandbox')
  expect(svg.headers()['cache-control']).toBe('no-store')

  const catalog = await request.post(readerApi('library'), { data: { path: library } })
  expect(catalog.ok(), await catalog.text()).toBe(true)
  const root = (await catalog.json()).roots[0].id as string
  try {
    const index = await request.get(readerApi('index', { root }))
    const files = (await index.json()).files as string[]
    expect(files).toContain('编码.txt')
    expect(files).not.toContain('其他.json')
    expect(files).not.toContain('软链接.md')
    expect((await request.get(readerApi('fs/file', { root, path: '../上级.md' }))).status()).toBe(403)
    if (process.platform !== 'win32') expect((await request.get(readerApi('fs/file', { root, path: '软链接.md' }))).status()).toBe(403)
    for (const [q, file, line] of [['中文', gbk, 2], ['小端编码', little, 1], ['大端编码', big, 1], ['跨缓冲匹配', longLine, 1]] as const) {
      const matches = await request.get(readerApi('search', { q }))
      expect(matches.ok(), await matches.text()).toBe(true)
      expect((await matches.json()).files).toEqual(expect.arrayContaining([expect.objectContaining({ path: file, line })]))
    }

    await page.goto(pageForFile(large))
    await expect(page.getByText('这份文档超过 1 MB，已用纯文本打开。')).toBeVisible()
    await expect(page.locator('.article')).toHaveAttribute('data-format', 'text')
  } finally {
    expect((await request.delete(readerApi('library', { root }))).ok()).toBe(true)
  }
  expect((await request.get(readerApi('fs/file', { root, path: '编码.txt' }))).status()).toBe(404)
})

async function selectText(page: Page, selector: string, needle: string) {
  const block = page.locator(selector).filter({ hasText: needle })
  await block.scrollIntoViewIfNeeded()
  await block.evaluate((root, text) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    const segments: Array<{ node: Node; start: number; end: number }> = []
    let full = ''
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const start = full.length
      full += node.nodeValue ?? ''
      segments.push({ node, start, end: full.length })
    }
    const start = full.indexOf(text)
    const end = start + text.length
    const first = segments.find(segment => start >= segment.start && start < segment.end)
    const last = segments.find(segment => end > segment.start && end <= segment.end)
    if (!first || !last) throw new Error(`Text selection not found: ${text}`)
    const range = document.createRange()
    range.setStart(first.node, start - first.start)
    range.setEnd(last.node, end - last.start)
    const selection = window.getSelection()!
    selection.removeAllRanges()
    selection.addRange(range)
  }, needle)
}

test('Reader adds a comment from a right-click selection with the selected source lines', async ({ page, request }) => {
  const file = path.join(await fixture('comment-selection'), '选区.md')
  await writeFile(file, [
    '---', 'owner: Example', '---', '', '# 选区', '',
    '第一行无需评论。',
    '第二行 **选区 &amp; 起点**。  ',
    '第三行经过 [链接](https://example.com) 到达终点。',
    '第四行无需评论。',
    '',
    '> ```js', '> const skipped = 0;', '> const first = 1;', '> const last = 2;', '> ```',
  ].join('\r\n'))
  await page.goto(pageForFile(file))
  const selection = page.locator('.comment-selection-bar')
  const composer = page.getByRole('dialog', { name: '添加评论' })
  const quote = '选区 & 起点。\n第三行经过 链接 到达终点。'
  await selectText(page, '.prose p', quote)
  await expect(selection).toContainText('第 8-9 行')

  const point = await page.evaluate(() => {
    const rect = [...window.getSelection()!.getRangeAt(0).getClientRects()].find(item => item.width > 0)!
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
  })
  await page.mouse.click(point.x, point.y, { button: 'right' })
  await page.getByRole('button', { name: '添加评论 · 第 8-9 行' }).click()
  await expect(composer.locator('.line-chip')).toHaveText('第 8-9 行')
  await composer.locator('textarea').fill('核对这两行')
  await composer.getByRole('button', { name: '保存评论' }).click()
  await expect(composer).toHaveCount(0)
  const response = await request.get(readerApi('comments', { path: file }))
  expect(response.ok()).toBe(true)
  expect((await response.json()).comments).toEqual([
    expect.objectContaining({ startLine: 8, endLine: 9, quote, content: '核对这两行' }),
  ])

  await selectText(page, '.code-block pre code', 'const first = 1;\nconst last = 2;')
  await expect(selection).toContainText('第 14-15 行')

  await button(page, '更多').click()
  await button(page, '查看原文').click()
  await page.locator('.literal').evaluate(root => {
    const start = root.querySelector('[data-line-start="8"]')!.firstChild!
    const after = root.querySelector('[data-line-start="10"]')!
    window.getSelection()!.setBaseAndExtent(after, 0, start, 0)
  })
  await expect(selection).toContainText('第 8-9 行')
  await selection.click()
  await expect(composer.locator('.line-chip')).toHaveText('第 8-9 行')
})

test('Reader anchors comments to source lines and supports editing, export, and undo', async ({ page }) => {
  await clipboardFixture(page)
  const dir = await fixture('comments')
  const md = path.join(dir, '方案评审.md')
  const txt = path.join(dir, '检查清单.txt')
  const markdown = [
    '---', 'owner: Example', '---', '', '# 方案评审', '',
    '第一行介绍背景与业务诉求，', '第二行描述核心超时重试机制，', '第三行说明灰度发布计划。', '',
    '## 关键代码', '', '```js', 'const timeout = 3000;', 'const retryLimit = 3;', '```', '',
    '## 架构图', '', '```mermaid', 'flowchart LR', '  A[请求] --> B[重试]', '```', '',
    '## 总结', '', '最后一行结论内容。',
  ].join('\n')
  const plain = '第一行配置检查\n第二行性能压测\n第三行回滚演练\n'
  await writeFile(md, markdown)
  await writeFile(txt, plain)
  await page.goto(pageForFile(md))
  await expect(title(page)).toHaveText('方案评审')
  await page.getByText('文档属性').click()
  await expect(page.locator('.front pre')).toContainText('owner: Example')
  await expect(page.locator('.mermaid-block[data-mermaid="ready"] svg').last()).toBeVisible()

  const selection = page.locator('.comment-selection-bar')
  const composer = page.locator('.comment-composer')
  const hover = page.locator('.comment-hover-trigger')
  const badge = page.locator('.comment-badge')
  const summary = page.getByRole('dialog', { name: /评论汇总/ })
  async function commentOnSelection(selector: string, quote: string, line: string, content: string, total: number) {
    await selectText(page, selector, quote)
    await expect(selection).toContainText(line)
    await selection.click()
    await expect(composer.locator('.line-chip')).toHaveText(line)
    const input = composer.locator('textarea')
    await input.fill(content)
    await input.press('Control+Enter')
    await expect(badge).toHaveText(String(total))
  }
  await commentOnSelection('.prose p', '超时重试', '第 8 行', '增加退避策略', 1)
  await commentOnSelection('.code-block pre code', 'const retryLimit = 3;', '第 15 行', '改为环境变量', 2)
  await page.locator('.mermaid-block').hover()
  await hover.click()
  await expect(composer.locator('.line-chip')).toHaveText('第 20-23 行')
  await composer.locator('textarea').fill('补充回滚分支')
  await composer.locator('button[type="submit"]').click()
  await expect(badge).toHaveText('3')
  await title(page).hover()
  await hover.click()
  await expect(composer.locator('.line-chip')).toHaveText('第 5 行')
  await composer.locator('textarea').fill('标题待调整')
  await composer.locator('button[type="submit"]').click()
  await expect(badge).toHaveText('4')
  await title(page).click()
  const popover = page.locator('.comment-popover')
  await expect(popover.locator('textarea')).toHaveValue('标题待调整')
  await expect(page.locator('.comments-panel')).toHaveCount(0)
  await popover.locator('textarea').fill('调整标题版本')
  await popover.locator('textarea').press('Control+Enter')
  await expect(popover).toHaveCount(0)
  const titlePin = page.locator('.comment-pin[aria-label*="第 5 行"]')
  await titlePin.click()
  await expect(popover.locator('textarea')).toHaveValue('调整标题版本')
  await popover.locator('textarea').fill('未保存的草稿')
  await page.keyboard.press('Escape')
  await expect(popover).toHaveCount(0)
  await titlePin.click()
  await expect(popover.locator('textarea')).toHaveValue('调整标题版本')
  await page.locator('.meta').click()
  await expect(popover).toHaveCount(0)

  await commentOnSelection('.prose p', '灰度发布', '第 9 行', '观察灰度进度', 5)
  await page.locator('.comment-pin').filter({ hasText: /^2$/ }).click()
  await expect(popover.locator('.popover-tab')).toHaveCount(2)
  await popover.locator('.popover-tab').nth(1).click()
  await expect(popover.locator('.line-chip')).toHaveText('第 9 行')
  await popover.locator('.delete-comment-btn').click()
  await expect(badge).toHaveText('4')
  await expect(popover.locator('.popover-tab')).toHaveCount(0)
  await page.keyboard.press('Escape')

  await page.locator('.comments-toggle-button').click()
  const cards = page.locator('.comment-card')
  await expect(cards.locator('.comment-line-btn')).toHaveText(['#1 第 5 行', '#2 第 8 行', '#3 第 15 行', '#4 第 20-23 行'], { useInnerText: true })
  await cards.first().getByRole('button', { name: '编辑评论' }).click()
  const edit = page.locator('.comment-edit-form')
  await edit.locator('textarea').fill('最终标题建议')
  await edit.locator('button[type="submit"]').click()
  await expect(cards.first()).toContainText('最终标题建议')
  await cards.first().getByRole('button', { name: '删除评论' }).click()
  await expect(cards).toHaveCount(3)
  await cards.last().locator('.comment-line-btn').click()
  await expect(page.locator('.mermaid-block[data-commented="1"]')).toBeInViewport()

  await page.reload()
  await expect(badge).toHaveText('3')
  await button(page, '更多').click()
  await button(page, '查看原文').click()
  await expect(page.locator('.literal-line[data-line-start="8"][data-commented="1"]')).toBeVisible()
  await expect(page.locator('.literal-line[data-line-start="15"][data-commented="1"]')).toBeVisible()
  await button(page, '返回阅读').click()
  await page.locator('.comments-summary-trigger').click()
  const exported = summary.locator('.summary-textarea')
  await expect(exported).toHaveValue(new RegExp(`文件：${md}.*第 8 行.*超时重试.*增加退避策略.*第 15 行.*const retryLimit = 3;.*第 20-23 行.*补充回滚分支`, 's'))
  expect(await page.evaluate(() => window.readerCopied.at(-1))).toBe(await exported.inputValue())
  await page.keyboard.press('Escape')

  await page.setViewportSize({ width: 320, height: 660 })
  await page.locator('.comment-pin').first().click()
  await expect(popover).toHaveClass(/mobile/)
  await expectNoHorizontalOverflow(page)
  await page.keyboard.press('Escape')
  await page.locator('.comments-toggle-button').click()
  await expect(page.locator('.comments-panel.floating')).toBeVisible()
  await expectNoHorizontalOverflow(page)
  await page.keyboard.press('Escape')
  await page.setViewportSize({ width: 1440, height: 900 })

  await page.locator('.comments-clear-trigger').click()
  await expect(badge).toHaveCount(0)
  await button(page, '撤销').click()
  await expect(badge).toHaveText('3')
  await page.reload()
  await expect(badge).toHaveText('3')
  await page.locator('.comments-clear-trigger').click()
  await expect(button(page, '撤销')).toBeVisible()
  await page.reload()
  await expect(title(page)).toHaveText('方案评审')
  await expect(badge).toHaveCount(0)

  await button(page, '检查清单.txt').click()
  await page.locator('.literal-line[data-line-start="2"]').hover()
  await hover.click()
  await expect(composer.locator('.line-chip')).toHaveText('第 2 行')
  await composer.locator('textarea').fill('确认压测指标')
  await composer.locator('button[type="submit"]').click()
  await page.locator('.comments-summary-trigger').click()
  await expect(exported).toHaveValue(/第 2 行[\s\S]*第二行性能压测[\s\S]*确认压测指标/)
  await summary.locator('.summary-clear-btn').click()
  await expect(summary).toHaveCount(0)
  await expect(badge).toHaveCount(0)
  expect(await readFile(md, 'utf8')).toBe(markdown)
  expect(await readFile(txt, 'utf8')).toBe(plain)
})

test('Markdown shares use Reader typography and controls with the outline on the left', async ({ page, browser }) => {
  await clipboardFixture(page)
  const dir = await fixture('share-appearance')
  const file = path.join(dir, '阅读样式.md')
  await writeFile(path.join(dir, '配图.png'), png)
  await writeFile(file, [
    '---', 'tag: example', '---', '', '# 阅读样式', '', '[参考链接](https://example.com)', '',
    '## 示例', '', '> 引用与 `行内代码`', '', '![配图](配图.png)', '', '```js', 'const shared = true;', '```', '',
    '## 下一节', '', '最后一段。',
  ].join('\n'))
  const styling = (page: Page) => page.locator('.article').evaluate(article =>
    ['h1', '.prose', '.prose a', 'blockquote', 'code', '.code-block'].map(selector => {
      const { color, backgroundColor, fontFamily, fontSize, lineHeight } = getComputedStyle(article.querySelector(selector)!)
      return { color, backgroundColor, fontFamily, fontSize, lineHeight }
    }),
  )

  await page.goto(pageForFile(file))
  await expect(title(page)).toHaveText('阅读样式')
  const light = await styling(page)
  await button(page, '切换深色模式').click()
  const dark = await styling(page)
  expect(dark[2].color).not.toBe(light[2].color)
  const readerOutline = page.getByRole('complementary', { name: '文章大纲' })
  expect((await readerOutline.boundingBox())!.x).toBeGreaterThan((await title(page).boundingBox())!.x)
  await button(page, '更多').click()
  const share = await copyReaderShare(page)

  const preview = await page.context().newPage()
  await preview.goto(share.href)
  await expect(title(preview)).toHaveText('阅读样式')
  expect(await styling(preview)).toEqual(dark)
  const outline = preview.getByRole('complementary', { name: '文章大纲' })
  expect((await outline.boundingBox())!.x).toBeLessThan((await title(preview).boundingBox())!.x)
  await button(preview, '切换浅色模式').click()
  expect(await styling(preview)).toEqual(light)
  await button(preview, '放大图片：配图').click()
  const image = preview.getByRole('dialog', { name: '图片预览' }).getByRole('img', { name: '配图' })
  await expect.poll(() => image.evaluate((element: HTMLImageElement) => element.naturalWidth)).toBe(1)
  await preview.keyboard.press('Escape')
  await button(preview, '更多').click()
  await button(preview, '查看原文').click()
  await expect(preview.locator('.literal')).toContainText('const shared = true;')
  await button(preview, '返回阅读').click()
  await outline.getByRole('button', { name: '回到顶部' }).click()
  await expect(preview.locator('.meta')).toContainText(/\d{4}-\d{2}-\d{2}/)
  await preview.close()

  const guest = await browser.newContext({ viewport: { width: 320, height: 660 }, reducedMotion: 'reduce' })
  try {
    const mobile = await guest.newPage()
    await mobile.goto(share.href)
    await expect(title(mobile)).toHaveText('阅读样式')
    await expect(mobile.locator('.comments-toggle-button')).toHaveCount(0)
    await expectNoHorizontalOverflow(mobile)
    await button(mobile, '文章大纲').click()
    const drawer = mobile.getByRole('complementary', { name: '文章大纲' })
    await expect(drawer).toHaveClass(/floating/)
    await expect(drawer).toHaveCSS('left', '0px')
    await drawer.getByRole('button', { name: '下一节', exact: true }).click()
    await expect(drawer).toHaveCount(0)
    await expect(mobile).toHaveURL(url => decodeURIComponent(url.hash) === '#下一节')
  } finally {
    await guest.close()
  }
})

test('Markdown preview keeps existing file comments and supports Reader selection, editing and undo', async ({ page, request, browser }) => {
  await clipboardFixture(page)
  const dir = await fixture('share-comments')
  const file = path.join(dir, '评审.md')
  await writeFile(file, '# 评审\n\n第一段说明重试策略。\n\n## 附录\n\n补充资料。')
  const endpoint = `/api/v1/file-comments?${new URLSearchParams({ path: file })}`
  const previous = await request.post(endpoint, { data: { id: randomUUID(), content: '已有全文评论' } })
  expect(previous.ok(), await previous.text()).toBe(true)

  await page.goto(`/?${new URLSearchParams({ view: 'file-preview', path: file })}`)
  await expect(page.locator('.comment-badge')).toHaveText('1')
  await selectText(page, '.prose p', '重试策略')
  await page.locator('.comment-selection-bar').click()
  const composer = page.getByRole('dialog', { name: '添加评论' })
  await expect(composer.locator('.line-chip')).toHaveText('第 3 行')
  await composer.locator('textarea').fill('补充退避参数')
  await composer.locator('textarea').press('Control+Enter')
  await expect(page.locator('.comment-badge')).toHaveText('2')
  await page.locator('.comment-pin').click()
  const popover = page.getByRole('dialog', { name: '编辑评论' })
  await popover.locator('textarea').fill('补充最大重试次数')
  await popover.locator('textarea').press('Control+Enter')
  await page.locator('.comments-toggle-button').click()
  const panel = page.getByRole('complementary', { name: '文档评论' })
  await expect(panel.locator('.comment-card')).toHaveText([/全文.*已有全文评论/s, /第 3 行.*补充最大重试次数/s])
  await panel.getByRole('button', { name: /第 3 行/ }).click()
  await expect(page.locator('.prose [data-commented="1"]')).toBeInViewport()
  await button(page, '一键汇总评论').click()
  const summary = page.getByRole('dialog', { name: '评论汇总' })
  await expect(summary.locator('textarea')).toHaveValue(/已有全文评论[\s\S]*第 3 行[\s\S]*补充最大重试次数/)
  await summary.getByRole('button', { name: '清空全部评论' }).click()
  await expect(page.locator('.comment-badge')).toHaveCount(0)
  await button(page, '撤销').click()
  await expect(page.locator('.comment-badge')).toHaveText('2')

  const response = await request.get(endpoint)
  expect((await response.json()).comments).toEqual(expect.arrayContaining([
    expect.objectContaining({ content: '已有全文评论' }),
    expect.objectContaining({ startLine: 3, endLine: 3, kind: 'selection', quote: '重试策略', content: '补充最大重试次数' }),
  ]))

  const reader = await addReaderUser(request, ['file.read'])
  const readOnly = await browser.newContext({ baseURL: e2eFrontendURL })
  try {
    await readOnly.addCookies([readerCookie(reader)])
    const preview = await readOnly.newPage()
    await preview.goto(page.url())
    await expect(preview.locator('.comment-badge')).toHaveText('2')
    await preview.locator('.comment-pin').click()
    const dialog = preview.getByRole('dialog', { name: '查看评论' })
    await expect(dialog).toContainText('补充最大重试次数')
    await expect(dialog.getByRole('button', { name: '删除评论' })).toHaveCount(0)
  } finally {
    await readOnly.close()
    await reader.dispose()
  }
})

test('Reader uses the selected environment for its library, comments and shares', async ({ page, browser, request }) => {
  test.skip(process.platform !== 'darwin' && process.platform !== 'linux', 'The Sophia daemon runs on macOS and Linux')
  test.setTimeout(60_000)
  await clipboardFixture(page)
  const dir = await fixture('environment')
  const remoteRoot = path.join(dir, '远程文库')
  const remoteSubdir = path.join(remoteRoot, '子目录')
  const remoteFile = path.join(remoteRoot, 'README.md')
  const outside = path.join(dir, '工作区之外.md')
  const localRoot = path.join(dir, '本机文库')
  await mkdir(remoteSubdir, { recursive: true })
  await mkdir(localRoot)
  await writeFile(remoteFile, '# 远程说明\n\n![配图](子目录/配图.png)\n\n[远程笔记](子目录/笔记.md)')
  await writeFile(path.join(remoteSubdir, '笔记.md'), '# 远程笔记\n\n远程全文命中')
  await writeFile(path.join(remoteSubdir, '配图.png'), png)
  await writeFile(outside, '# 未授权文档')
  await writeFile(path.join(localRoot, '本机.md'), '# 本机文档')

  const binary = path.join(dir, 'reader-daemon')
  await promisify(execFile)('go', ['build', '-o', binary, './web/e2e/fixtures/reader-daemon'], {
    cwd: new URL('../../..', import.meta.url),
  })
  const pair = await request.post('/api/v1/execution-environments/pairing-code', { data: { name: 'Reader 测试机' } })
  expect(pair.ok(), await pair.text()).toBe(true)
  const { code } = await pair.json() as { code: string }
  const restricted = await addReaderUser(request, ['file.read'])
  const daemon = spawn(binary, [e2eBackendURL, path.join(dir, 'daemon-state')], { detached, stdio: ['pipe', 'pipe', 'pipe'] })
  let daemonErrors = ''
  daemon.stderr.on('data', chunk => { daemonErrors += String(chunk) })
  let environmentId: string | undefined
  try {
    daemon.stdin.end(code)
    const id = await Promise.race([
      once(daemon.stdout, 'data').then(([data]) => String(data).split('\n')[0].trim()),
      once(daemon, 'exit').then(() => { throw new Error(daemonErrors) }),
    ])
    expect(id).toMatch(/^env-[a-f\d-]+$/)
    environmentId = id
    const environmentRoute = `/api/v1/execution-environments/${id}`
    const update = await request.patch(environmentRoute, {
      data: { roots: [remoteRoot], grants: { [restricted.userId]: ['view'] } },
    })
    expect(update.ok(), await update.text()).toBe(true)
    await expect.poll(async () => {
      const response = await request.get('/api/v1/execution-environments')
      const { environments } = await response.json() as { environments: Array<{ id: string; status: string }> }
      return environments.find(item => item.id === id)?.status
    }, { timeout: 15_000, message: daemonErrors }).toBe('online')
    expect((await request.get(readerApi('fs/file', { environmentId: id, path: outside }))).status()).toBe(403)
    expect((await request.get(readerApi('fs/file', { environmentId: id, path: remoteFile }), {
      headers: restricted.headers,
    })).status()).toBe(403)
    expect((await request.get(readerApi('opened-dirs', { environmentId: id }), { headers: restricted.headers })).status()).toBe(403)
    expect((await request.get(readerApi('search', { environmentId: id, q: '远程全文命中' }), { headers: restricted.headers })).status()).toBe(403)

    await page.goto(pageForFile(path.join(localRoot, '本机.md')))
    await expect(title(page)).toHaveText('本机文档')
    await button(page, '更多').click()
    const localShare = await copyReaderShare(page)
    const environment = page.getByLabel('环境', { exact: true })
    await environment.selectOption(id)
    await expect(title(page)).toHaveCount(0)
    await expect(tree(page)).not.toContainText('本机.md')
    await openPath(page, './README.md')
    await expect(title(page)).toHaveText('远程说明')
    await expect.poll(() => page.getByRole('img', { name: '配图' }).evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(1)
    await page.getByRole('button', { name: searchButton }).click()
    const search = page.getByRole('textbox', { name: searchTitle })
    await search.fill('远程全文命中')
    await expect(page.getByRole('dialog', { name: searchTitle }).getByRole('button', { name: /笔记\.md/ })).toContainText(/(?:第 3 行|Line 3) · 远程全文命中/)
    await search.press('Enter')
    await expect(title(page)).toHaveText('远程笔记')
    await openPath(page, './子目录')
    await expect(title(page)).toHaveText('远程笔记')
    expect((await (await request.get(readerApi('opened-dirs', { environmentId: id }))).json()).openedDirs).toEqual([remoteRoot])
    expect((await (await request.get(readerApi('opened-dirs'))).json()).openedDirs).toContain(localRoot)
    await expect(button(page, '子目录')).toHaveAttribute('aria-expanded', 'true')
    await button(page, '笔记.md').click()
    await expect(title(page)).toHaveText('远程笔记')
    await button(page, '后退').click()
    await expect(title(page)).toHaveText('远程说明')
    await addLibraryDirectory(page, remoteRoot)
    await expect(button(page, '管理目录 远程文库')).toBeVisible()
    await expect(title(page)).toHaveText('远程说明')
    expect((await (await request.get(readerApi('opened-dirs', { environmentId: id }))).json()).openedDirs).toEqual([])

    const parameters = { path: remoteFile, environmentId: id }
    const saved = await request.post(readerApi('comments', parameters), {
      data: { path: remoteFile, startLine: 1, content: '远程批注' },
    })
    expect(saved.ok(), await saved.text()).toBe(true)
    expect((await (await request.get(readerApi('comments', { path: remoteFile }))).json()).comments).toEqual([])
    expect((await (await request.get(readerApi('library'))).json()).roots).toEqual([])

    const grant = await request.patch(environmentRoute, { data: { grants: { [restricted.userId]: ['view', 'file.read'] } } })
    expect(grant.ok(), await grant.text()).toBe(true)
    const otherAccountComments = await request.get(readerApi('comments', parameters), { headers: restricted.headers })
    expect(otherAccountComments.ok(), await otherAccountComments.text()).toBe(true)
    expect((await otherAccountComments.json()).comments).toEqual([])
    expect((await (await request.get(readerApi('library', { environmentId: id }), { headers: restricted.headers })).json()).roots).toEqual([])
    const otherAccountSearch = await request.get(readerApi('search', { environmentId: id, q: '远程全文命中' }), { headers: restricted.headers })
    await expect(otherAccountSearch.json()).resolves.toMatchObject({ files: [] })

    await environment.selectOption('local')
    await expect(title(page)).toHaveText('本机文档')
    await expect(button(page, '管理目录 远程文库')).toHaveCount(0)
    await environment.selectOption(id)
    await expect(title(page)).toHaveText('远程说明')
    await expect(page.locator('.comment-badge')).toHaveText('1')
    await expect(page).toHaveURL(url => url.searchParams.get('path') === remoteFile && url.searchParams.get('environmentId') === id)
    await page.reload()
    await expect(environment).toHaveValue(id)
    await expect(title(page)).toHaveText('远程说明')
    await expect(page.locator('.comment-badge')).toHaveText('1')

    await button(page, '更多').click()
    const remoteShare = await copyReaderShare(page)
    expect(remoteShare.pathname).toBe('/')
    expect([...remoteShare.searchParams.keys()]).toEqual(['view', 'fileShareToken'])
    expect(remoteShare.searchParams.get('view')).toBe('file-preview')
    expect(remoteShare.href).not.toBe(localShare.href)
    const localLookup = await request.get(`/api/v1/file-share/get?${new URLSearchParams({ path: remoteFile })}`)
    expect(await localLookup.json()).toMatchObject({ shared: false })
    await page.keyboard.press('Escape')
    await button(page, '更多').click()
    expect((await copyReaderShare(page, /^(复制分享链接|Copy share link)$/)).href).toBe(remoteShare.href)

    const guest = await browser.newContext({ baseURL: e2eFrontendURL })
    try {
      const preview = await guest.newPage()
      await preview.goto(localShare.href)
      await expect(preview.getByRole('heading', { name: '本机文档' })).toBeVisible()
      await preview.goto(remoteShare.href)
      await expect(preview.getByRole('heading', { name: '远程说明' })).toBeVisible()
      await expect.poll(() => preview.getByRole('img', { name: '配图' }).evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(1)
      await page.getByRole('button', { name: /^(取消分享|Stop sharing)$/ }).click()
      await expect(page.getByRole('button', { name: /^(分享|Share)$/ })).toBeEnabled()
      const revoked = await guest.request.get(`/api/v1/public/file-preview/read-file?fileShareToken=${remoteShare.searchParams.get('fileShareToken')}`)
      expect(revoked.status()).toBe(403)
    } finally {
      await guest.close()
    }
    await page.keyboard.press('Escape')
    const [linkedReader] = await Promise.all([
      page.context().waitForEvent('page'),
      page.getByRole('link', { name: '远程笔记', exact: true }).click({ modifiers: ['ControlOrMeta'] }),
    ])
    try {
      await expect(linkedReader.getByLabel('环境', { exact: true })).toHaveValue(id)
      await expect(title(linkedReader)).toHaveText('远程笔记')
      await expect(title(page)).toHaveText('远程说明')
    } finally {
      await linkedReader.close()
    }

    await stopChild(daemon)
    await openPath(page, './README.md')
    await expect(page.getByRole('alert')).toContainText(/offline/i)
    await page.keyboard.press('Escape')
    await environment.selectOption('local')
    await expect(title(page)).toHaveText('本机文档')
  } finally {
    await stopChild(daemon)
    if (environmentId) await request.delete(`/api/v1/execution-environments/${environmentId}/registration`)
    await restricted.dispose()
  }
})
