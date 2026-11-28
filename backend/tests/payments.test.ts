import { createHmac, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { addMember, auth, createBatch, createTenant, createUser, enableTestPayments, makeApp, prisma, tokenFor } from './helpers';

const SECRET = 'test-webhook-secret';
const sign = (body: string) => createHmac('sha256', SECRET).update(body).digest('hex');

describe('payments', () => {
  let app: FastifyInstance;
  let T: Awaited<ReturnType<typeof createTenant>>;
  let studentToken: string;
  let membershipId: string;
  let batchId: string;

  beforeAll(async () => {
    app = await makeApp();
    T = await createTenant('pro');
    await enableTestPayments(T.tenant.id, SECRET);
    const u = await createUser('Payer');
    studentToken = tokenFor(u.id);
    membershipId = (await addMember(T.tenant.id, u.id)).id;
    batchId = (await createBatch(T.tenant.id)).id;
  });
  afterAll(() => app.close());

  const newInvoice = (amount = 150000) =>
    prisma.feeInvoice.create({
      data: { tenantId: T.tenant.id, membershipId, batchId, amount, dueDate: new Date('2026-12-05'), period: randomUUID().slice(0, 8) },
    });

  const webhook = (orderId: string, paymentId: string, amount: number, signature?: string) => {
    const body = JSON.stringify({ event: 'payment.captured', payload: { payment: { entity: { id: paymentId, order_id: orderId, amount, status: 'captured' } } } });
    return app.inject({
      method: 'POST',
      url: `/api/v1/webhooks/razorpay/${T.tenant.id}`,
      headers: { 'content-type': 'application/json', 'x-razorpay-signature': signature ?? sign(body), host: 'classora.cygnatrix.com' },
      payload: body,
    });
  };

  it('student pays online: order → signed webhook → invoice paid, exactly once', async () => {
    const inv = await newInvoice();
    const key = `pay-${randomUUID()}`;
    const pay = () =>
      app.inject({ method: 'POST', url: `/api/v1/me/fees/${inv.id}/pay`, headers: auth(studentToken, T.host, { 'idempotency-key': key }) });

    const o1 = await pay();
    expect(o1.statusCode).toBe(201);
    const o2 = await pay(); // retried click → same order
    expect(o2.json().orderId).toBe(o1.json().orderId);
    expect(o2.headers['idempotent-replayed']).toBe('true');
    expect(await prisma.paymentOrder.count({ where: { invoiceId: inv.id } })).toBe(1);

    const orderId = o1.json().orderId;
    const payId = `pay_${randomUUID().slice(0, 12)}`;
    expect((await webhook(orderId, payId, 150000, 'deadbeef')).statusCode).toBe(401);

    const ok = await webhook(orderId, payId, 150000);
    expect(ok.statusCode).toBe(200);
    const dup = await webhook(orderId, payId, 150000); // Razorpay retry
    expect(dup.json().duplicate).toBe(true);

    const after = await prisma.feeInvoice.findUniqueOrThrow({ where: { id: inv.id }, include: { payments: true } });
    expect(after.status).toBe('paid');
    expect(after.amountPaid).toBe(150000);
    expect(after.payments).toHaveLength(1);
    expect(after.payments[0].method).toBe('razorpay');
    expect(await prisma.auditLog.count({ where: { entity: 'payment', entityId: after.payments[0].id } })).toBe(1);
  });

  it('teacher records cash with an idempotency key; partial then paid', async () => {
    const inv = await newInvoice(100000);
    const record = (key: string, amount: number) =>
      app.inject({
        method: 'POST',
        url: '/api/v1/admin/payments',
        headers: auth(T.token, T.host, { 'idempotency-key': key }),
        payload: { invoiceId: inv.id, amount, method: 'cash' },
      });

    expect((await app.inject({ method: 'POST', url: '/api/v1/admin/payments', headers: auth(T.token, T.host), payload: { invoiceId: inv.id, amount: 1, method: 'cash' } })).statusCode).toBe(400);

    const k = `cash-${randomUUID()}`;
    const p1 = await record(k, 40000);
    expect(p1.statusCode).toBe(201);
    expect(p1.json().invoice.status).toBe('partial');
    expect((await record(k, 40000)).json().payment.id).toBe(p1.json().payment.id); // replay, not double
    expect((await record(k, 50000)).statusCode).toBe(422); // same key, different body

    expect((await record(`cash-${randomUUID()}`, 70000)).json().code).toBe('AMOUNT_EXCEEDS_DUE');
    const p2 = await record(`cash-${randomUUID()}`, 60000);
    expect(p2.json().invoice.status).toBe('paid');
    expect(await prisma.payment.count({ where: { invoiceId: inv.id } })).toBe(2);
  });

  it('a student cannot pay another student’s invoice', async () => {
    const other = await createUser('Other');
    await addMember(T.tenant.id, other.id);
    const inv = await newInvoice();
    const r = await app.inject({
      method: 'POST',
      url: `/api/v1/me/fees/${inv.id}/pay`,
      headers: auth(tokenFor(other.id), T.host, { 'idempotency-key': `x-${randomUUID()}` }),
    });
    expect(r.statusCode).toBe(404);
  });
});
