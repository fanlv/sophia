import { expect, test } from '../fixtures/test'

test('applies system appearance outside settings and preserves a manual choice across reloads', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.goto('/')

  const root = page.locator('html')
  const openSettings = page.getByTestId('settings-open-button')
  const settings = page.getByTestId('settings-modal')
  const uiTab = settings.locator('[data-settings-tab="ui"]')
  const appearance = settings.getByTestId('settings-content').getByRole('combobox')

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
