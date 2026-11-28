import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { addMember, auth, createBatch, createTenant, createUser, enroll, makeApp, prisma } from './helpers';

describe('bulk attendance', () => {
  let app: FastifyInstance;
  let T: Awaited<ReturnType<typeof createTenant>>;
  let batchId: string;
  let ids: string[];

  beforeAll(async () => {
    app = await makeApp();
    T = await createTenant();
    batchId = (await createBatch(T.tenant.id)).id;
    ids = [];
    for (let i = 0; i < 25; i++) {
      const m = await addMember(T.tenant.id, (await createUser('S')).id);
      await enroll(T.tenant.id, batchId, m.id);
      ids.push(m.id);
    }
  });
  afterAll(() => app.close());

  const put = (date: string, records: { membershipId: string; status: string }[]) =>
    app.inject({ method: 'PUT', url: '/api/v1/admin/attendance', headers: auth(T.token, T.host), payload: { batchId, date, records } });

  it('marks a whole batch in one call and overwrites on re-save', async () => {
    const date = '2026-01-10';
    const first = await put(date, ids.map((membershipId, i) => ({ membershipId, status: i % 5 === 0 ? 'absent' : 'present' })));
    expect(first.statusCode).toBe(200);
    expect(first.json()).toMatchObject({ saved: 25, counts: { present: 20, absent: 5 } });

    const second = await put(date, [{ membershipId: ids[0], status: 'late' }]);
    expect(second.statusCode).toBe(200);

    const rows = await prisma.attendance.findMany({ where: { batchId } });
    expect(rows).toHaveLength(25); // upsert, no duplicates
    expect(rows.find((r) => r.membershipId === ids[0])?.status).toBe('late');

    const roster = await app.inject({ method: 'GET', url: `/api/v1/admin/attendance?batchId=${batchId}&date=${date}`, headers: auth(T.token, T.host) });
    expect(roster.statusCode).toBe(200);
    expect(roster.json().summary).toEqual({ total: 25, marked: 25 });
  });

  it('rejects future dates, duplicates and non-enrolled students', async () => {
    expect((await put('2999-01-01', [{ membershipId: ids[0], status: 'present' }])).json().code).toBe('FUTURE_DATE');
    expect((await put('2026-01-11', [{ membershipId: ids[0], status: 'present' }, { membershipId: ids[0], status: 'absent' }])).statusCode).toBe(400);
    const outsider = await addMember(T.tenant.id, (await createUser('O')).id);
    const r = await put('2026-01-11', [{ membershipId: outsider.id, status: 'present' }]);
    expect(r.json().code).toBe('NOT_ENROLLED');
  });

  it('students cannot mark attendance', async () => {
    const u = await createUser('S2');
    await addMember(T.tenant.id, u.id);
    const { tokenFor } = await import('./helpers');
    const r = await app.inject({
      method: 'PUT',
      url: '/api/v1/admin/attendance',
      headers: auth(tokenFor(u.id), T.host),
      payload: { batchId, date: '2026-01-10', records: [{ membershipId: ids[0], status: 'absent' }] },
    });
    expect(r.statusCode).toBe(403);
  });
});
