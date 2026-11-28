import { execSync } from 'node:child_process';
import { testDatabaseUrl } from './test-db-url';

/**
 * Bring the test database (never the dev DB) up to the latest migration.
 * Non-destructive: tests create their own random tenants, so no reset is needed.
 * For a clean slate, drop the <db>_test database yourself.
 */
export default function setup() {
  const url = testDatabaseUrl();
  if (!/_test(\?|$)/.test(url.split('/').pop() ?? '')) {
    throw new Error(`Refusing to touch a non-test database: ${url.replace(/:[^:@/]+@/, ':***@')}`);
  }
  execSync('npx prisma migrate deploy', { stdio: 'inherit', env: { ...process.env, DATABASE_URL: url } });
}
