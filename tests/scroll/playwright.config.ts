import { defineConfig, devices } from '@playwright/test'

const desktop = { viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2 }
const phone = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true }

export default defineConfig({
  testDir: '.',
  outputDir: '.out/results',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  timeout: 90_000,
  reporter: process.env.CI ? [['github'], ['html', { outputFolder: '.out/report', open: 'never' }]] : 'list',
  use: { locale: 'en-US', timezoneId: 'Asia/Seoul', colorScheme: 'light', screenshot: 'only-on-failure' },
  projects: [
    { name: 'chromium-desktop', use: { browserName: 'chromium', ...desktop } },
    { name: 'chromium-phone', use: { browserName: 'chromium', ...phone, userAgent: devices['Pixel 7'].userAgent } },
    { name: 'webkit-desktop', use: { browserName: 'webkit', ...desktop } },
    { name: 'webkit-phone', use: { browserName: 'webkit', ...phone, userAgent: devices['iPhone 13'].userAgent } },
  ],
})
