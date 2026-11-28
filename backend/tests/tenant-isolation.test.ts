import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { tenantDb } from '../src/lib/prisma';
import { addMember, auth, createBatch, createTenant, createUser, enroll, makeApp, prisma } from './helpers';

/**
 * MySQL has no RLS: isolation is enforced by the tenant-scoped Prisma client (req.db).
 * These tests attack both the HTTP layer and that client directly.
 */
describe('tenant isolation', () => {
  let app: FastifyInstance;
  let A: Awaited<ReturnType<typeof createTenant>>;
  let B: Awaited<ReturnType<typeof createTenant>>;
  let batchA: { id: string }, batchB: { id: string };
  let studentB: { id: string };
  let shared: { userId: string; inA: string; inB: string };

  beforeAll(async () => {
    app = await makeApp();
    A = await createTenant();
    B = await createTenant();
    batchA = await createBatch(A.tenant.id);
    batchB = await createBatch(B.tenant.id);
    const sb = await createUser('OnlyB');
    studentB = await addMember(B.tenant.id, sb.id);
    await enroll(B.tenant.id, batchB.id, studentB.id);
    await prisma.notice.create({ data: { tenantId: B.tenant.id, title: 'B secret', body: 'x', createdBy: B.owner.id } });

    const u = await createUser('Shared');
    const mA = await addMember(A.tenant.id, u.id);
    const mB = await addMember(B.tenant.id, u.id);
    shared = { userId: u.id, inA: mA.id, inB: mB.id };
  });
  afterAll(() => app.close());

  it('lists only the current tenant’s data', async () => {
    const r = await app.inject({ method: 'GET', url: '/api/v1/admin/batches', headers: auth(A.token, A.host) });
    expect(r.statusCode).toBe(200);
    const ids = r.json().items.map((b: { id: string }) => b.id);
    expect(ids).toContain(batchA.id);
    expect(ids).not.toContain(batchB.id);

    const n = await app.inject({ method: 'GET', url: '/api/v1/admin/notices', headers: auth(A.token, A.host) });
    expect(JSON.stringify(n.json())).not.toContain('B secret');
  });

  it('cannot read tenant B records by id from tenant A', async () => {
    for (const url of [`/api/v1/admin/batches/${batchB.id}`, `/api/v1/admin/students/${studentB.id}`]) {
      const r = await app.inject({ method: 'GET', url, headers: auth(A.token, A.host) });
      expect(r.statusCode).toBe(404);
    }
  });

  it('cannot write into tenant B via ids in the body', async () => {
    const att = await app.inject({
      method: 'PUT',
      url: '/api/v1/admin/attendance',
      headers: auth(A.token, A.host),
      payload: { batchId: batchA.id, date: '2026-01-05', records: [{ membershipId: studentB.id, status: 'present' }] },
    });
    expect(att.statusCode).toBe(400);

    const add = await app.inject({
      method: 'POST',
      url: `/api/v1/admin/batches/${batchA.id}/students`,
      headers: auth(A.token, A.host),
      payload: { membershipIds: [studentB.id] },
    });
    expect(add.statusCode).toBe(400);
    expect(await prisma.batchStudent.count({ where: { membershipId: studentB.id } })).toBe(1);
  });

  it('teacher of A is not a member on B’s host', async () => {
    const r = await app.inject({ method: 'GET', url: '/api/v1/admin/dashboard', headers: auth(A.token, B.host) });
    expect(r.statusCode).toBe(403);
    expect(r.json().code).toBe('NOT_A_MEMBER');
  });

  it('ignores tenant_id sent by the client', async () => {
    const r = await app.inject({
      method: 'POST',
      url: '/api/v1/admin/notices',
      headers: auth(A.token, A.host),
      payload: { title: 'hello', body: 'world', tenantId: B.tenant.id },
    });
    // strict body parsing drops unknown keys; row lands in A
    expect(r.statusCode).toBe(201);
    const row = await prisma.notice.findUniqueOrThrow({ where: { id: r.json().notice.id } });
    expect(row.tenantId).toBe(A.tenant.id);
  });

  it('scoped client: reads, updates and creates are pinned to its tenant', async () => {
    const dbA = tenantDb(A.tenant.id);
    expect(await dbA.batch.findUnique({ where: { id: batchB.id } })).toBeNull();
    expect(await dbA.batch.findFirst({ where: { id: batchB.id } })).toBeNull();
    expect(await dbA.batch.count({ where: { id: batchB.id } })).toBe(0);
    await expect(dbA.batch.update({ where: { id: batchB.id }, data: { name: 'pwned' } })).rejects.toThrow();
    expect((await dbA.batch.updateMany({ where: { id: batchB.id }, data: { name: 'pwned' } })).count).toBe(0);

    // tenantId in data is overridden on create
    const made = await dbA.batch.create({ data: { name: 'sneaky', tenantId: B.tenant.id } as never });
    expect(made.tenantId).toBe(A.tenant.id);
    // and cannot be changed on update
    await dbA.batch.update({ where: { id: made.id }, data: { tenantId: B.tenant.id } as never });
    expect((await prisma.batch.findUniqueOrThrow({ where: { id: made.id } })).tenantId).toBe(A.tenant.id);
  });

  it('privacy: a teacher never sees a student’s other tenants', async () => {
    const r = await app.inject({ method: 'GET', url: `/api/v1/admin/students/${shared.inA}`, headers: auth(A.token, A.host) });
    expect(r.statusCode).toBe(200);
    const body = JSON.stringify(r.json());
    expect(body).not.toContain(B.tenant.id);
    expect(body).not.toContain(B.tenant.name);
    expect(body).not.toContain(shared.inB);
  });
});
