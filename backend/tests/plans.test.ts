import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { PlatformPlan } from '@prisma/client';
import { APP_HOST, auth, createTenant, makeApp, prisma, tokenFor } from './helpers';

let app: FastifyInstance;
let adminToken: string;
let saved: PlatformPlan[] = [];

beforeAll(async () => {
  app = await makeApp();
  const admin = await prisma.user.create({ data: { email: `plans-admin-${Date.now()}@mail.test`, name: 'Admin', isPlatformAdmin: true } });
  adminToken = tokenFor(admin.id, true);
  saved = await prisma.platformPlan.findMany(); // plans are global: put them back afterwards
});
afterAll(async () => {
  await prisma.platformPlan.deleteMany();
  if (saved.length) await prisma.platformPlan.createMany({ data: saved });
  await app.close();
});

describe('super admin edits plans', () => {
  it('saves names, prices and limits; institutes on the plan get the new limits at once', async () => {
    const list = (await app.inject({ method: 'GET', url: '/api/v1/platform/plans', headers: auth(adminToken, APP_HOST) })).json().items;
    expect(list.map((p: { code: string }) => p.code)).toEqual(['free', 'pro', 'premium']);

    const plans = list.map((p: Record<string, unknown>) =>
      p.code === 'free' ? { ...p, name: 'Starter', pricePaise: 39900, maxBatches: 1 } : p,
    );
    const put = await app.inject({ method: 'PUT', url: '/api/v1/platform/plans', headers: auth(adminToken, APP_HOST), payload: { plans: plans.map(({ code, name, pricePaise, maxStudents, maxBatches, customDomain, whatsappReminders, onlinePayments, isActive }: Record<string, unknown>) => ({ code, name, pricePaise, maxStudents, maxBatches, customDomain, whatsappReminders, onlinePayments, isActive })) } });
    expect(put.statusCode, put.body).toBe(200);
    expect(put.json().items[0]).toMatchObject({ code: 'free', name: 'Starter', pricePaise: 39900, maxBatches: 1 });

    const T = await createTenant('free');
    const batch = (name: string) =>
      app.inject({ method: 'POST', url: '/api/v1/admin/batches', headers: auth(T.token, T.host), payload: { name, feeAmount: 100000 } });
    expect((await batch('First')).statusCode).toBe(201);
    const second = await batch('Second');
    expect(second.statusCode).toBe(402);
    expect(second.json().code).toBe('PLAN_UPGRADE_REQUIRED');
  });

  it('only super admins can change plans, and bad values are refused', async () => {
    const T = await createTenant();
    const body = { plans: [{ code: 'pro', name: 'Pro', pricePaise: 99900, maxStudents: 300, maxBatches: 20, customDomain: true, whatsappReminders: true, onlinePayments: true }] };
    expect((await app.inject({ method: 'PUT', url: '/api/v1/platform/plans', headers: auth(T.token, APP_HOST), payload: body })).statusCode).toBe(403);
    const bad = { plans: [{ ...body.plans[0], pricePaise: -1 }] };
    expect((await app.inject({ method: 'PUT', url: '/api/v1/platform/plans', headers: auth(adminToken, APP_HOST), payload: bad })).statusCode).toBe(400);
  });
});
