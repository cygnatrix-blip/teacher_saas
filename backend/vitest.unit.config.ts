import { defineConfig } from 'vitest/config';

/** Pure unit tests: no database, no global setup. `npm run test:unit` */
export default defineConfig({
  test: {
    include: ['tests/unit/**/*.test.ts'],
    env: {
      NODE_ENV: 'test',
      DATABASE_URL: 'mysql://unused:unused@localhost:3306/unused',
      JWT_ACCESS_SECRET: 'test-access-secret-that-is-long-enough-123',
      OTP_SECRET: 'test-otp-secret-that-is-long-enough-12345',
      ENCRYPTION_KEY: 'test-encryption-key-that-is-long-enough-123',
      EMAIL_DELIVERY: 'log',
    },
  },
});
