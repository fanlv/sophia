import { expect, test } from '../fixtures/test'

test.use({ viewport: { width: 393, height: 852 }, isMobile: true, hasTouch: true })

test('opens the live machine resources sheet from each composer ring', async ({ page }) => {
  const gib = 1024 ** 3
  const disk = { path: '/', usagePercent: 81, usedBytes: 415 * gib, totalBytes: 512 * gib, availableBytes: 97 * gib }
  let cpuUsage = 18
  await page.route('**/api/v1/stats/system', route => route.fulfill({
    json: {
      hostname: 'Development Mac',
      cpu: { model: 'Apple Silicon', logicalCores: 10, usagePercent: cpuUsage },
      memory: { usagePercent: 54, usedBytes: 17 * gib, totalBytes: 32 * gib, availableBytes: 15 * gib },
      disk,
      disks: [disk, { path: '/Volumes/SSK', name: 'SSK', usageUnavailable: true, totalBytes: 1024 * gib }],
      errors: [],
    },
  }))
  await page.addInitScript(() => localStorage.setItem('quartet-language', 'en'))
  await page.goto('/')

  const trigger = page.getByTestId('chat-input-footer').getByRole('button', { name: 'Machine resources' })
  const panel = page.getByRole('dialog', { name: 'Machine resources' })
  const cpu = panel.getByRole('meter', { name: 'CPU' })
  const rings = trigger.locator('.usage-ring')
  await expect(rings).toHaveCount(3)
  for (let index = 0; index < 3; index += 1) {
    await rings.nth(index).tap()
    await expect(panel).toBeVisible()
    await expect(page.getByRole('tooltip')).toHaveCount(0)
    await expect(cpu).toHaveAttribute('value', '18')
    await expect(panel.getByRole('meter', { name: 'Memory' })).toHaveAttribute('value', '54')
    await expect(panel.getByRole('meter', { name: 'Disk · /', exact: true })).toHaveAttribute('value', '81')
    await expect(panel.getByRole('heading', { name: 'SSK · /Volumes/SSK' })).toBeVisible()
    await expect(panel.getByRole('meter', { name: /SSK/ })).toHaveCount(0)
    await panel.getByRole('button', { name: 'Close', exact: true }).tap()
    await expect(trigger).toBeFocused()
  }

  await trigger.tap()
  await expect(panel).toContainText('Development Mac · Updates every 5 seconds')
  await expect.poll(async () => {
    const bounds = await panel.boundingBox()
    return bounds ? Math.round(bounds.y + bounds.height) : 0
  }).toBe(page.viewportSize()!.height)

  cpuUsage = 27
  await panel.getByRole('button', { name: 'Refresh machine resources' }).tap()
  await expect(cpu).toHaveAttribute('value', '27')

  cpuUsage = 31
  await expect(cpu).toHaveAttribute('value', '31', { timeout: 8_000 })
  await page.keyboard.press('Escape')
  await expect(panel).toHaveCount(0)
})
