import { expect, test } from '../fixtures/test'

test('applies system appearance outside settings and preserves a manual choice across reloads', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.goto('/')

  const root = page.locator('html')
  const openSettings = page.getByTestId('settings-open-button')
  const settings = page.getByTestId('settings-modal')
  const uiTab = settings.locator('[data-settings-tab="ui"]')
  const appearance = settings.locator('#settings-appearance')

  await expect(root).toHaveAttribute('data-theme', 'dark')
  await page.emulateMedia({ colorScheme: 'light' })
  await expect(root).toHaveAttribute('data-theme', 'light')

  await openSettings.click()
  await uiTab.click()
  await expect(appearance).toHaveValue('system')
  await appearance.selectOption('dark')
  await expect(root).toHaveAttribute('data-theme', 'dark')
  await page.reload()
  await expect(root).toHaveAttribute('data-theme', 'dark')

  await openSettings.click()
  await uiTab.click()
  await expect(appearance).toHaveValue('dark')
  await appearance.selectOption('system')
  await expect(root).toHaveAttribute('data-theme', 'light')
  await settings.getByTestId('settings-close-button').click()

  await page.emulateMedia({ colorScheme: 'dark' })
  await expect(root).toHaveAttribute('data-theme', 'dark')
  await page.emulateMedia({ colorScheme: 'light' })
  await expect(root).toHaveAttribute('data-theme', 'light')
  await page.reload()
  await expect(root).toHaveAttribute('data-theme', 'light')
})

test('applies the selected interface font and restores it after reload', async ({ page }) => {
  await page.goto('/')

  const body = page.locator('body')
  const openSettings = page.getByTestId('settings-open-button')
  const settings = page.getByTestId('settings-modal')
  const uiTab = settings.locator('[data-settings-tab="ui"]')
  const font = settings.locator('#settings-ui-font')

  await openSettings.click()
  await uiTab.click()
  await expect(font).toHaveValue('default')
  expect(await font.locator('option').count()).toBeGreaterThanOrEqual(21)

  await font.selectOption('inter')
  await expect(body).toHaveCSS('font-family', /^"Inter Variable"/)
  await expect.poll(async () => page.evaluate(async () => {
    const faces = await document.fonts.load('16px "Inter Variable"', 'Sophia')
    return faces.length
  })).toBeGreaterThan(0)

  await font.selectOption('noto-serif-sc')
  await expect(body).toHaveCSS('font-family', /^"Noto Serif SC Variable"/)
  await expect.poll(async () => page.evaluate(async () => {
    const faces = await document.fonts.load('16px "Noto Serif SC Variable"', '把想法变成作品')
    return faces.length
  })).toBeGreaterThan(0)

  await page.reload()
  await expect(body).toHaveCSS('font-family', /^"Noto Serif SC Variable"/)
  await openSettings.click()
  await uiTab.click()
  await expect(font).toHaveValue('noto-serif-sc')

  await font.selectOption('default')
  await expect(body).toHaveCSS('font-family', /^"Avenir Next"/)
  await page.reload()
  await expect(body).toHaveCSS('font-family', /^"Avenir Next"/)
})
