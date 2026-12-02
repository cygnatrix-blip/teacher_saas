/**
 * Browser tests against the real production build (root server.js serving the API and
 * frontend/dist) on a separate database, re-seeded before every run.
 *
 *   npm run build              (repo root: builds frontend/dist and backend/dist)
 *   cd frontend && npm run test:e2e
 *
 * Needs MySQL with a user that can create the e2e database (E2E_DATABASE_URL).
 * Uses the installed Microsoft Edge (or set E2E_BROWSER_CHANNEL=chromium after
 * `npx playwright install chromium`).
 */
import { defineConfig, devices } from "@playwright/test"

const PORT = Number(process.env.E2E_PORT ?? 4300)
export const E2E_DATABASE_URL = process.env.E2E_DATABASE_URL ?? "mysql://root:root@127.0.0.1:3306/classora_e2e"
const channel = process.env.E2E_BROWSER_CHANNEL ?? "msedge"

export default defineConfig({
  testDir: "e2e",
  testMatch: /.*\.spec\.ts/,
  globalSetup: "./e2e/global-setup.ts",
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: [["list"]],
  use: {
    baseURL: `http://localhost:${PORT}`,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"], channel, viewport: { width: 1366, height: 900 } } },
    { name: "phone", use: { ...devices["Pixel 7"], channel }, testMatch: /(public|student|responsive)\.spec\.ts/ },
  ],
  webServer: {
    command: "node ../server.js",
    url: `http://localhost:${PORT}/healthz`,
    reuseExistingServer: !process.env.CI,
    timeout: 60_000,
    env: {
      NODE_ENV: "production",
      PORT: String(PORT),
      DATABASE_URL: E2E_DATABASE_URL,
      APP_URL: "https://classora.cygnatrix.com",
      EXTRA_APP_HOSTS: "localhost,127.0.0.1",
      JWT_ACCESS_SECRET: "e2e-access-secret-0123456789abcdef0123456789",
      OTP_SECRET: "e2e-otp-secret-0123456789abcdef0123456789abc",
      ENCRYPTION_KEY: "e2e-encryption-key-0123456789abcdef01234567",
      EMAIL_DELIVERY: "log",
      REDIS_URL: "",
      STORAGE_DIR: "../.e2e-storage",
      DOMAIN_HTTPS_PROBE: "false",
      RUN_JOBS_IN_PROCESS: "false",
      MIGRATE_ON_START: "true",
      GLOBAL_RATE_LIMIT_PER_MIN: "5000",
      LOGIN_MAX_ATTEMPTS: "100",
    },
  },
})
