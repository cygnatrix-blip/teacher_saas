import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { auth, createTenant, createUser, makeApp, tokenFor } from './helpers';

describe('one user joining two tenants', () => {
  let app: FastifyInstance;
  let A: Awaited<ReturnType<typeof createTenant>>;
  let B: Awaited<ReturnType<typeof createTenant>>;

  beforeAll(async () => {
    app = await makeApp();
    A = await createTenant();
    B = await createTenant();
  });
  afterAll(() => app.close());

  it('joins both, idempotently, and sees both in "My teachers"', async () => {
    const user = await createUser('Student');
    const token = tokenFor(user.id);
    const join = (host: string) => app.inject({ method: 'POST', url: '/api/v1/membership/join', headers: auth(token, host), payload: {} });

    const a1 = await join(A.host);
    expect(a1.statusCode).toBe(201);
    expect(a1.json().membership).toMatchObject({ status: 'pending', role: 'student', tenantId: A.tenant.id });
    const a2 = await join(A.host);
    expect(a2.statusCode).toBe(200);
    expect(a2.json().membership.id).toBe(a1.json().membership.id);

    const b1 = await join(B.host);
    expect(b1.statusCode).toBe(201);

    // pending members are kept out of the student area
    const blocked = await app.inject({ method: 'GET', url: '/api/v1/me/dashboard', headers: auth(token, A.host) });
    expect(blocked.statusCode).toBe(403);
    expect(blocked.json().code).toBe('MEMBERSHIP_PENDING');

    // teacher A approves
    const ap = await app.inject({
      method: 'POST',
      url: `/api/v1/admin/students/${a1.json().membership.id}/approve`,
      headers: auth(A.token, A.host),
    });
    expect(ap.statusCode).toBe(200);
    expect(ap.json().membership.status).toBe('active');

    // teacher A cannot approve B's request
    const cross = await app.inject({
      method: 'POST',
      url: `/api/v1/admin/students/${b1.json().membership.id}/approve`,
      headers: auth(A.token, A.host),
    });
    expect(cross.statusCode).toBe(404);

    const me = await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: auth(token, A.host) });
    expect(me.statusCode).toBe(200);
    const body = me.json();
    expect(body.membership).toMatchObject({ tenantId: A.tenant.id, status: 'active' });
    expect(body.tenants.map((t: { tenant: { id: string } }) => t.tenant.id).sort()).toEqual([A.tenant.id, B.tenant.id].sort());

    const dash = await app.inject({ method: 'GET', url: '/api/v1/me/dashboard', headers: auth(token, A.host) });
    expect(dash.statusCode).toBe(200);
  });

  it('a blocked user cannot re-join; a left user can', async () => {
    const user = await createUser('X');
    const token = tokenFor(user.id);
    const join = () => app.inject({ method: 'POST', url: '/api/v1/membership/join', headers: auth(token, A.host), payload: {} });
    const m = (await join()).json().membership;

    await app.inject({ method: 'POST', url: `/api/v1/admin/students/${m.id}/reject`, headers: auth(A.token, A.host) });
    const rejoin = await join();
    expect(rejoin.statusCode).toBe(200);
    expect(rejoin.json().membership.status).toBe('pending');

    await app.inject({ method: 'PATCH', url: `/api/v1/admin/students/${m.id}`, headers: auth(A.token, A.host), payload: { status: 'blocked' } });
    expect((await join()).statusCode).toBe(403);
  });
});
