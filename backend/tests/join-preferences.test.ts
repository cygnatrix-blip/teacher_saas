import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { APP_HOST, createBatch, createTenant, createUser, makeApp, prisma, tokenFor } from './helpers';

describe('student batch preference, teacher batch control, live website edits', () => {
  let app: FastifyInstance;
  let T: Awaited<ReturnType<typeof createTenant>>;

  beforeAll(async () => {
    app = await makeApp();
    T = await createTenant('pro');
  });
  afterAll(() => app.close());

  const req = (token: string | null, method: 'GET' | 'POST' | 'PUT' | 'PATCH', url: string, payload?: object) =>
    app.inject({
      method,
      url: `${T.path}${url}`,
      headers: { host: APP_HOST, ...(token ? { authorization: `Bearer ${token}` } : {}) },
      payload,
    });

  it('student picks a batch + note → teacher approves into it → teacher moves them later', async () => {
    const morning = await createBatch(T.tenant.id);
    const evening = await createBatch(T.tenant.id);
    const hidden = await prisma.batch.create({ data: { tenantId: T.tenant.id, name: 'Private', isPublic: false } });

    // The landing page lists public batches (used for the dropdown)
    const site = (await req(null, 'GET', '/public/site')).json();
    expect(site.batches.map((b: { id: string }) => b.id)).toEqual(expect.arrayContaining([morning.id, evening.id]));

    const u = await createUser('Riya');
    const student = tokenFor(u.id);
    // Can't request a private batch
    expect((await req(student, 'POST', '/membership/join', { role: 'student', batchId: hidden.id })).json().code).toBe('INVALID_BATCH');

    const join = await req(student, 'POST', '/membership/join', { role: 'student', batchId: morning.id, note: 'Class 10 CBSE, weak in algebra' });
    expect(join.statusCode).toBe(201);

    // Teacher sees preference + note on the pending request
    const pending = (await req(T.token, 'GET', '/admin/students?status=pending')).json().items;
    const mine = pending.find((m: { user: { id: string } }) => m.user.id === u.id);
    expect(mine).toMatchObject({ requestedBatch: { id: morning.id }, joinNote: 'Class 10 CBSE, weak in algebra' });

    // Approve with no body → enrolled in the requested batch
    expect((await req(T.token, 'POST', `/admin/students/${mine.id}/approve`)).statusCode).toBe(200);
    let active = await prisma.batchStudent.findMany({ where: { membershipId: mine.id, leftAt: null } });
    expect(active.map((a) => a.batchId)).toEqual([morning.id]);

    // Teacher moves them to the evening batch any time later
    const moved = await req(T.token, 'PUT', `/admin/students/${mine.id}/batches`, { batchIds: [evening.id] });
    expect(moved.json()).toMatchObject({ added: [evening.id], removed: [morning.id] });
    active = await prisma.batchStudent.findMany({ where: { membershipId: mine.id, leftAt: null } });
    expect(active.map((a) => a.batchId)).toEqual([evening.id]);
    // history kept
    expect(await prisma.batchStudent.count({ where: { membershipId: mine.id } })).toBe(2);

    // Student sees the new batch
    expect((await req(student, 'GET', '/me/dashboard')).json().batches.map((b: { id: string }) => b.id)).toEqual([evening.id]);
  });

  it('approving can override the preference; capacity is enforced', async () => {
    const a = await createBatch(T.tenant.id);
    const small = await prisma.batch.create({ data: { tenantId: T.tenant.id, name: 'Tiny', capacity: 1 } });
    const u1 = await createUser('One');
    const u2 = await createUser('Two');
    await req(tokenFor(u1.id), 'POST', '/membership/join', { role: 'student', batchId: a.id });
    await req(tokenFor(u2.id), 'POST', '/membership/join', { role: 'student' });
    const list = (await req(T.token, 'GET', '/admin/students?status=pending&limit=100')).json().items;
    const m1 = list.find((m: { user: { id: string } }) => m.user.id === u1.id);
    const m2 = list.find((m: { user: { id: string } }) => m.user.id === u2.id);

    await req(T.token, 'POST', `/admin/students/${m1.id}/approve`, { batchIds: [small.id] }); // override
    expect((await prisma.batchStudent.findFirstOrThrow({ where: { membershipId: m1.id } })).batchId).toBe(small.id);

    // Second student into the full batch: approved, but with a warning instead of over-filling
    const r = await req(T.token, 'POST', `/admin/students/${m2.id}/approve`, { batchIds: [small.id] });
    expect(r.json().membership.status).toBe('active');
    expect(r.json().warning).toContain('full');
    expect((await req(T.token, 'PUT', `/admin/students/${m2.id}/batches`, { batchIds: [small.id] })).json().code).toBe('BATCH_FULL');
  });

  it('website edits are visible on the public site immediately', async () => {
    const content = {
      tagline: 'Physics made simple',
      brandColor: '#0f8b6d',
      siteJson: {
        hero: { badge: 'Admissions open', headline: 'Learn physics\nthe fun way' },
        about: { heading: 'Why my classes', intro: 'Small batches.', highlights: [{ title: 'Labs', text: 'Hands-on' }] },
        results: { stats: [{ value: '98%', label: 'Board topper' }], testimonials: [{ quote: 'Best teacher', name: 'Asha' }] },
        contact: { heading: 'Call me', whatsapp: '9876543210' },
      },
    };
    expect((await req(T.token, 'PATCH', '/admin/website', content)).statusCode).toBe(200);
    const pub = await req(null, 'GET', '/public/site');
    expect(pub.headers['cache-control']).toBe('no-cache');
    expect(pub.json()).toMatchObject({ tagline: 'Physics made simple', branding: { brandColor: '#0f8b6d' }, site: content.siteJson });
  });
});
