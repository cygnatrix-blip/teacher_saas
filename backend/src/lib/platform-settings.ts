/**
 * Platform-wide settings the super admin edits in the browser (Integrations page).
 * Secrets are stored encrypted and are never sent back to the browser.
 */
import { prisma } from './prisma';
import { decryptSecret, encryptSecret } from './secret-box';

export const SETTING_KEYS = {
  googleClientId: 'google.client_id',
  googleClientSecret: 'google.client_secret', // secret
} as const;

const cache = new Map<string, { v: string | null; at: number }>();
const TTL_MS = 30_000;

export async function getSetting(key: string): Promise<string | null> {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.v;
  const row = await prisma.platformSetting.findUnique({ where: { key } });
  const v = row ? (row.valueEnc ? decryptSecret(row.valueEnc) : row.value) : null;
  cache.set(key, { v, at: Date.now() });
  return v;
}

export async function setSetting(key: string, value: string | null, opts: { secret?: boolean; userId?: string } = {}) {
  cache.delete(key);
  if (value === null || value === '') {
    await prisma.platformSetting.deleteMany({ where: { key } });
    return;
  }
  const data = opts.secret ? { value: null, valueEnc: encryptSecret(value) } : { value, valueEnc: null };
  await prisma.platformSetting.upsert({
    where: { key },
    create: { key, ...data, updatedByUserId: opts.userId ?? null },
    update: { ...data, updatedByUserId: opts.userId ?? null },
  });
}

/** Is a value saved? (for secrets: without revealing it) */
export async function hasSetting(key: string) {
  return (await prisma.platformSetting.count({ where: { key } })) > 0;
}
