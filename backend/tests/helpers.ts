import { randomBytes, randomInt } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { MembershipRole, Plan } from '@prisma/client';
import { buildApp } from '../src/app';
import { prisma } from '../src/lib/prisma';
import { signAccessToken } from '../src/lib/jwt';

export { prisma };

export async function makeApp(): Promise<FastifyInstance> {
  const app = await buildApp({ logger: false });
  await app.ready();
  return app;
}

const uid = () => randomBytes(4).toString('hex');
export const randomPhone = () => `+919${String(randomInt(0, 1e9)).padStart(9, '0')}`;
export const randomIp = () => `10.${randomInt(0, 255)}.${randomInt(0, 255)}.${randomInt(1, 254)}`;

export async function createUser(name = 'User') {
  return prisma.user.create({ data: { phone: randomPhone(), name: `${name} ${uid()}` } });
}

export const APP_HOST = 'classora.cygnatrix.com';

/**
 * Active tenant + owner (active teacher membership), reachable two ways:
 *  - host:  an ACTIVE custom domain → call /api/v1/...            (Host-resolved)
 *  - path:  `/api/v1/t/<slug>` on APP_HOST                        (path-resolved)
 */
export async function createTenant(plan: Plan = 'pro') {
  const owner = await createUser('Teacher');
  const slug = `t-${uid()}`;
  const host = `${slug}-school.in`;
  const tenant = await prisma.tenant.create({
    data: {
      ownerUserId: owner.id, name: `Tenant ${slug}`, slug, plan, status: 'active', approvedAt: new Date(),
      domains: {
        create: {
          domain: host, status: 'active', isPrimary: true, verifiedAt: new Date(), activatedAt: new Date(),
          verificationToken: uid(), verificationName: `_classora-challenge.${host}`,
        },
      },
    },
  });
  await prisma.membership.create({
    data: { tenantId: tenant.id, userId: owner.id, role: 'teacher', status: 'active', joinedAt: new Date() },
  });
  return { tenant, owner, slug, host, path: `/api/v1/t/${slug}`, token: tokenFor(owner.id) };
}

export async function addMember(tenantId: string, userId: string, role: MembershipRole = 'student', status: 'active' | 'pending' = 'active') {
  return prisma.membership.create({ data: { tenantId, userId, role, status, displayName: 'Member' } });
}

export async function createBatch(tenantId: string, feeAmount = 150000) {
  return prisma.batch.create({ data: { tenantId, name: `Batch ${uid()}`, feeAmount } });
}

export async function enroll(tenantId: string, batchId: string, membershipId: string) {
  return prisma.batchStudent.create({ data: { tenantId, batchId, membershipId } });
}

export const tokenFor = (userId: string, platformAdmin = false) => signAccessToken({ sub: userId, pa: platformAdmin });

export const auth = (token: string, host: string, extra: Record<string, string> = {}) => ({
  authorization: `Bearer ${token}`,
  host,
  ...extra,
});

/** Give an institute test-mode online payments (its own webhook secret), like a real Razorpay setup. */
export async function enableTestPayments(tenantId: string, webhookSecret = 'test-webhook-secret') {
  const { encryptSecret } = await import('../src/lib/secret-box');
  return prisma.tenantPaymentSettings.upsert({
    where: { tenantId },
    create: { tenantId, provider: 'mock', razorpayWebhookSecretEnc: encryptSecret(webhookSecret) },
    update: { provider: 'mock', razorpayWebhookSecretEnc: encryptSecret(webhookSecret) },
  });
}
