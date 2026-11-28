import { prisma } from '../lib/prisma';

/** Housekeeping: OTP rows, dead refresh tokens, expired idempotency keys. */
export async function cleanupExpired() {
  const now = new Date();
  const dayAgo = new Date(now.getTime() - 24 * 3600_000);
  const weekAgo = new Date(now.getTime() - 7 * 24 * 3600_000);
  const [otps, tokens, keys] = await prisma.$transaction([
    prisma.otpRequest.deleteMany({ where: { expiresAt: { lt: dayAgo } } }),
    prisma.refreshToken.deleteMany({
      where: { OR: [{ expiresAt: { lt: now } }, { revokedAt: { lt: weekAgo } }] },
    }),
    prisma.idempotencyKey.deleteMany({ where: { expiresAt: { lt: now } } }),
  ]);
  return { otps: otps.count, refreshTokens: tokens.count, idempotencyKeys: keys.count };
}
