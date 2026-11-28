import { config } from 'dotenv';

/** <dev database>_test, or TEST_DATABASE_URL if set. */
export function testDatabaseUrl(): string {
  const base = config().parsed ?? {};
  if (process.env.TEST_DATABASE_URL) return process.env.TEST_DATABASE_URL;
  const devUrl = base.DATABASE_URL ?? process.env.DATABASE_URL ?? '';
  return devUrl.replace(/\/([^/?]+)(\?|$)/, (_m, db: string, q: string) => `/${db}_test${q}`);
}
