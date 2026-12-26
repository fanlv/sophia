import { randomUUID } from 'node:crypto'
import { defineConfig, devices } from '@playwright/test'

const frontendPort = Number(process.env.VITE_E2E_PORT || 5174)
const workers = process.env.QUARTET_E2E_REAL_PROVIDERS === '1' ? 1 : Number(process.env.QUARTET_E2E_WORKERS || 1)
const runToken = process.env.QUARTET_E2E_RUN_TOKEN ??= randomUUID()

if (!Number.isInteger(workers) || workers < 1) {
  throw new Error(`Invalid QUARTET_E2E_WORKERS: ${process.env.QUARTET_E2E_WORKERS}`)
}

export default defineConfig({
  testDir: './tests',
  globalSetup: './fixtures/e2e-environment.ts',
  timeout: 30_000,
  expect: {
    timeout: 5_000,
  },
  fullyParallel: true,
  workers,
  reporter: [['list'], ['html', { open: 'never', outputFolder: 'test-results/html' }]],
  outputDir: 'test-results/artifacts',
  use: {
    baseURL: `http://127.0.0.1:${frontendPort}`,
    launchOptions: { args: ['--sophia-e2e-run=' + runToken] },
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: process.env.QUARTET_E2E_VIDEO === '1' ? 'retain-on-failure' : 'off',
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'], channel: process.env.QUARTET_E2E_CHROMIUM_CHANNEL },
    },
  ],
})
