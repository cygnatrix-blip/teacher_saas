import { prisma } from '../lib/prisma';

/** Where a one-time code was sent: a phone (SMS) or an email address. */
export type OtpTarget = { phone: string } | { email: string };
const where = (t: OtpTarget) => ('phone' in t ? { phone: t.phone } : { email: t.email });

export const otpRepository = {
  /** Invalidate any outstanding codes so only the newest one works. */
  invalidateActive: (t: OtpTarget) =>
    prisma.otpRequest.updateMany({
      where: { ...where(t), consumedAt: null, expiresAt: { gt: new Date() } },
      data: { consumedAt: new Date() },
    }),

  create: (t: OtpTarget, codeHash: string, expiresAt: Date, ip?: string) =>
    prisma.otpRequest.create({ data: { ...where(t), codeHash, expiresAt, ip } }),

  latestActive: (t: OtpTarget) =>
    prisma.otpRequest.findFirst({
      where: { ...where(t), consumedAt: null, expiresAt: { gt: new Date() } },
      orderBy: { createdAt: 'desc' },
    }),

  /** Atomically reserve one attempt. Returns false when the attempt budget is spent. */
  async takeAttempt(id: string, maxAttempts: number): Promise<boolean> {
    const r = await prisma.otpRequest.updateMany({
      where: { id, consumedAt: null, attempts: { lt: maxAttempts } },
      data: { attempts: { increment: 1 } },
    });
    return r.count === 1;
  },

  /** Single-use: only one concurrent verify can consume a code. */
  async consume(id: string): Promise<boolean> {
    const r = await prisma.otpRequest.updateMany({
      where: { id, consumedAt: null },
      data: { consumedAt: new Date() },
    });
    return r.count === 1;
  },
};
