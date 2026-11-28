import { defineConfig } from 'vitest/config';
import { config } from 'dotenv';

import { testDatabaseUrl } from './tests/test-db-url';

// Tests run against a separate database: <your db>_test.
const base = config().parsed ?? {};
const testUrl = testDatabaseUrl();

export default defineConfig({
  test: {
    globalSetup: ['./tests/global-setup.ts'],
    testTimeout: 30_000,
    hookTimeout: 120_000,
    env: {
      ...base,
      NODE_ENV: 'test',
      DATABASE_URL: testUrl,
      REDIS_URL: '', // in-memory cache
      APP_URL: 'https://classora.cygnatrix.com',
      EXTRA_APP_HOSTS: '',
      BLOCKED_DOMAIN_SUFFIXES: 'cygnatrix.com',
      CUSTOM_DOMAIN_TARGET: 'custom.classora.cygnatrix.com',
      CUSTOM_DOMAIN_IPS: '203.0.113.10',
      CUSTOM_DOMAIN_IPV6: '',
      DOMAIN_HTTPS_PROBE: 'false',
      MAX_TENANTS_PER_USER: '1',
      GLOBAL_RATE_LIMIT_PER_MIN: '100000',
      SMS_PROVIDER: 'console',
      WHATSAPP_PROVIDER: 'mock',
      RAZORPAY_KEY_ID: '',
      RAZORPAY_KEY_SECRET: '',
      RAZORPAY_WEBHOOK_SECRET: 'test-webhook-secret',
      JWT_ACCESS_SECRET: 'test-access-secret-that-is-long-enough-123',
      OTP_SECRET: 'test-otp-secret-that-is-long-enough-12345',
      ENCRYPTION_KEY: 'test-encryption-key-that-is-long-enough-123',
      // Never send real email from tests: messages are recorded in memory.
      EMAIL_DELIVERY: 'log',
      // Uploaded files in tests go to a throwaway folder.
      STORAGE_DIR: '.test-storage',
      SMTP_HOST: 'smtp.platform.test',
      SMTP_USER: 'platform@classora.test',
      SMTP_PASS: 'x',
      SMTP_FROM: 'Classora <platform@classora.test>',
    },
  },
});
