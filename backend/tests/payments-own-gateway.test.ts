import { createHmac, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { addMember, auth, createBatch, createTenant, createUser, makeApp, prisma, tokenFor } from './helpers';
import { setPaymentFetch } from '../src/services/payment-gateway.service';

describe('each institute is paid into its OWN gateway or UPI', () => {
  let app: FastifyInstance;
  let T: Awaited<ReturnType<typeof createTenant>>;
  let student: { token: string; membershipId: string };
  let batchId: string;
  const gatewayCalls: { url: string; headers: Record<string, string>; body?: string }[] = [];

  beforeAll(async () => {
    // Fake Razorpay + Cashfree APIs: record calls, answer like the real ones.
    setPaymentFetch((async (input: string | URL, init: RequestInit = {}) => {
      const url = String(input);
      gatewayCalls.push({ url, headers: init.headers as Record<string, string>, body: init.body as string });
      const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });
      if (url === 'https://api.razorpay.com/v1/orders') return json({ id: `order_${randomUUID().slice(0, 12)}` });
      if (url.startsWith('https://api.razorpay.com/v1/orders?count=1')) {
        const ok = (init.headers as Record<string, string>).authorization === `Basic ${Buffer.from('rzp_test_abc:right-secret').toString('base64')}`;
        return json({}, ok ? 200 : 401);
      }
      if (url === 'https://sandbox.cashfree.com/pg/orders') {
        const b = JSON.parse(String(init.body));
        return json({ order_id: b.order_id, payment_session_id: 'session_123' });
      }
      return json({ message: 'not found' }, 404);
    }) as typeof fetch);
    app = await makeApp();
    T = await createTenant('pro');
    batchId = (await createBatch(T.tenant.id)).id;
    const u = await createUser('Student');
    const m = await addMember(T.tenant.id, u.id);
    student = { token: tokenFor(u.id), membershipId: m.id };
  });
  afterAll(() => app.close());

  const owner = (method: 'GET' | 'PUT' | 'POST', url: string, payload?: unknown) =>
    app.inject({ method, url: `/api/v1${url}`, headers: auth(T.token, T.host), ...(payload !== undefined ? { payload: payload as never } : {}) });
  const asStudent = (method: 'GET' | 'POST', url: string, payload?: unknown, extra: Record<string, string> = {}) =>
    app.inject({ method, url: `/api/v1${url}`, headers: auth(student.token, T.host, extra), ...(payload !== undefined ? { payload: payload as never } : {}) });
  const invoice = (amount = 150000) =>
    prisma.feeInvoice.create({ data: { tenantId: T.tenant.id, membershipId: student.membershipId, batchId, amount, dueDate: new Date('2026-12-05'), period: randomUUID().slice(0, 8) } });

  it('owner sets Razorpay keys; secrets are write-only; keys can be tested; webhook address shown', async () => {
    expect((await owner('PUT', '/admin/payment-settings', { provider: 'razorpay', razorpayKeyId: 'rzp_test_abc' })).json().code).toBe('KEYS_REQUIRED');
    const saved = await owner('PUT', '/admin/payment-settings', {
      provider: 'razorpay', razorpayKeyId: 'rzp_test_abc', razorpayKeySecret: 'right-secret', razorpayWebhookSecret: 'whsec-1',
      upiEnabled: true, upiId: 'sharma.classes@okaxis', upiName: 'Sharma Classes',
    });
    expect(saved.statusCode, saved.body).toBe(200);
    expect(saved.json().settings).toMatchObject({ provider: 'razorpay', hasRazorpayKeySecret: true, onlineReady: true, upiEnabled: true });
    expect(saved.json().settings.webhooks.razorpay).toBe(`https://classora.cygnatrix.com/api/v1/webhooks/razorpay/${T.tenant.id}`);
    expect(JSON.stringify(saved.json())).not.toMatch(/right-secret|whsec-1/);
    expect((await owner('POST', '/admin/payment-settings/test')).json()).toMatchObject({ ok: true });
    expect((await owner('PUT', '/admin/payment-settings', { provider: 'none', upiEnabled: true, upiId: 'not a upi' })).statusCode).toBe(400);
    // Students and teachers can't read or change it
    expect((await asStudent('GET', '/admin/payment-settings')).statusCode).toBe(403);
  });

  it('student pays online with the institute’s Razorpay; webhook verified with the institute’s secret', async () => {
    const inv = await invoice();
    const fees = (await asStudent('GET', '/me/fees')).json();
    expect(fees.paymentOptions).toMatchObject({ online: { provider: 'razorpay' }, upi: { id: 'sharma.classes@okaxis', name: 'Sharma Classes' } });
    const order = await asStudent('POST', `/me/fees/${inv.id}/pay`, undefined, { 'idempotency-key': `k-${randomUUID()}` });
    expect(order.statusCode, order.body).toBe(201);
    expect(order.json()).toMatchObject({ provider: 'razorpay', keyId: 'rzp_test_abc', amount: 150000 });
    // The order was created with the INSTITUTE's credentials
    const call = gatewayCalls.find((c) => c.url === 'https://api.razorpay.com/v1/orders')!;
    expect(call.headers.authorization).toBe(`Basic ${Buffer.from('rzp_test_abc:right-secret').toString('base64')}`);

    const payId = `pay_${randomUUID().slice(0, 14)}`; // gateway payment ids are unique
    const body = JSON.stringify({ event: 'payment.captured', payload: { payment: { entity: { id: payId, order_id: order.json().orderId, amount: 150000 } } } });
    const hook = (sig: string, tenantId = T.tenant.id) =>
      app.inject({ method: 'POST', url: `/api/v1/webhooks/razorpay/${tenantId}`, headers: { host: 'classora.cygnatrix.com', 'content-type': 'application/json', 'x-razorpay-signature': sig }, payload: body });
    expect((await hook(createHmac('sha256', 'wrong').update(body).digest('hex'))).statusCode).toBe(401);
    // Another institute's webhook address can't be used for this order
    const U = await createTenant('pro');
    expect((await hook(createHmac('sha256', 'whsec-1').update(body).digest('hex'), U.tenant.id)).statusCode).toBe(404);
    expect((await hook(createHmac('sha256', 'whsec-1').update(body).digest('hex'))).json()).toEqual({ ok: true });
    expect((await hook(createHmac('sha256', 'whsec-1').update(body).digest('hex'))).json().duplicate).toBe(true);
    expect((await prisma.feeInvoice.findUniqueOrThrow({ where: { id: inv.id } })).status).toBe('paid');
  });

  it('Cashfree: order with session id; signed, time-limited webhook in rupees', async () => {
    await owner('PUT', '/admin/payment-settings', { provider: 'cashfree', cashfreeAppId: 'CF123', cashfreeSecret: 'cf-secret', cashfreeSandbox: true, upiEnabled: true, upiId: 'sharma.classes@okaxis', upiName: 'Sharma Classes' });
    const inv = await invoice(99900);
    const order = (await asStudent('POST', `/me/fees/${inv.id}/pay`, undefined, { 'idempotency-key': `k-${randomUUID()}` })).json();
    expect(order).toMatchObject({ provider: 'cashfree', paymentSessionId: 'session_123', mode: 'sandbox', amount: 99900 });
    const sent = JSON.parse(gatewayCalls.filter((c) => c.url.includes('cashfree')).pop()!.body!);
    expect(sent.order_amount).toBe(999); // rupees
    expect(sent.order_meta.notify_url).toBe(`https://classora.cygnatrix.com/api/v1/webhooks/cashfree/${T.tenant.id}`);

    const body = JSON.stringify({ type: 'PAYMENT_SUCCESS_WEBHOOK', data: { order: { order_id: order.orderId }, payment: { cf_payment_id: Date.now(), payment_amount: 999, payment_status: 'SUCCESS' } } });
    const send = (ts: string, secret = 'cf-secret') =>
      app.inject({
        method: 'POST', url: `/api/v1/webhooks/cashfree/${T.tenant.id}`,
        headers: { host: 'classora.cygnatrix.com', 'content-type': 'application/json', 'x-webhook-timestamp': ts, 'x-webhook-signature': createHmac('sha256', secret).update(ts + body).digest('base64') },
        payload: body,
      });
    expect((await send(String(Date.now()), 'wrong')).statusCode).toBe(401);
    expect((await send(String(Date.now() - 3600_000))).statusCode).toBe(401); // replay of an old message
    expect((await send(String(Date.now()))).json()).toEqual({ ok: true });
    const paid = await prisma.feeInvoice.findUniqueOrThrow({ where: { id: inv.id }, include: { payments: true } });
    expect(paid).toMatchObject({ status: 'paid', amountPaid: 99900 });
    expect(paid.payments[0]).toMatchObject({ method: 'cashfree', amount: 99900 });
  });

  it('UPI: student sends the transaction id; staff confirm or reject; an id works only once', async () => {
    const inv = await invoice(100000);
    const claim = (utr: string, amount = 100000) => asStudent('POST', `/me/fees/${inv.id}/upi-claim`, { amount, utr });
    expect((await claim('12345')).json().code).toBe('INVALID_UTR');
    expect((await claim('123456789012', 200000)).json().code).toBe('AMOUNT_EXCEEDS_DUE');
    const c1 = await claim('4123 5678 9012', 60000); // spaces are fine
    expect(c1.statusCode, c1.body).toBe(201);
    expect((await claim('412356789012', 50000)).json().code).toBe('UTR_ALREADY_USED');
    expect((await claim('999999999999', 50000)).json().code).toBe('AMOUNT_EXCEEDS_DUE'); // 60k pending + 50k > 1L
    const c2 = await claim('999999999999', 40000);
    expect(c2.statusCode).toBe(201);

    // Staff see pending claims, oldest first
    const list = (await owner('GET', '/admin/upi-claims')).json();
    expect(list.items.map((i: { utr: string }) => i.utr)).toEqual(expect.arrayContaining(['412356789012', '999999999999']));
    // A student can't confirm their own claim
    expect((await asStudent('POST', `/admin/upi-claims/${c1.json().claim.id}/confirm`)).statusCode).toBe(403);

    const ok = await owner('POST', `/admin/upi-claims/${c1.json().claim.id}/confirm`);
    expect(ok.json().claim).toMatchObject({ status: 'confirmed' });
    expect((await owner('POST', `/admin/upi-claims/${c1.json().claim.id}/confirm`)).json().code).toBe('ALREADY_REVIEWED');
    expect((await owner('POST', `/admin/upi-claims/${c2.json().claim.id}/reject`, { reason: 'Not in our bank statement' })).json().claim.status).toBe('rejected');

    const after = await prisma.feeInvoice.findUniqueOrThrow({ where: { id: inv.id }, include: { payments: true } });
    expect(after).toMatchObject({ status: 'partial', amountPaid: 60000 });
    expect(after.payments[0]).toMatchObject({ method: 'upi', amount: 60000 });
    // The student sees both outcomes, with the reason
    const mine = (await asStudent('GET', '/me/fees')).json().invoices.find((i: { id: string }) => i.id === inv.id);
    expect(mine.upiClaims.map((c: { status: string }) => c.status).sort()).toEqual(['confirmed', 'rejected']);
    expect(mine.upiClaims.find((c: { status: string }) => c.status === 'rejected').rejectReason).toBe('Not in our bank statement');
  });
});
