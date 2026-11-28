import { prisma } from '../lib/prisma';

export const refreshTokenRepository = {
  create: (userId: string, tokenHash: string, expiresAt: Date, device?: string) =>
    prisma.refreshToken.create({ data: { userId, tokenHash, expiresAt, device } }),

  findByHash: (tokenHash: string) => prisma.refreshToken.findUnique({ where: { tokenHash } }),

  /** Returns false if the token was already revoked (i.e. a replay). */
  async revoke(id: string): Promise<boolean> {
    const r = await prisma.refreshToken.updateMany({
      where: { id, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    return r.count === 1;
  },

  revokeAllForUser: (userId: string) =>
    prisma.refreshToken.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: new Date() },
    }),
};
