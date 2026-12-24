import { defineConfig, devices } from '@playwright/test';

// Headed and slowed down so a person can watch. HEADLESS=1 turns that off.
const headless = Boolean(process.env.HEADLESS);

export default defineConfig({
  testDir: './e2e',
  workers: 1, // One browser at a time: this laptop has little memory.
  use: {
    ...devices['Desktop Chrome'],
    baseURL: 'http://localhost:4173',
    headless,
    launchOptions: { slowMo: headless ? 0 : 600 },
  },
  webServer: {
    command: 'npm run demo',
    url: 'http://localhost:4173',
    reuseExistingServer: true,
  },
});
