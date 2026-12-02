import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { addMember, auth, createBatch, createTenant, createUser, enroll, makeApp, prisma, tokenFor } from './helpers';
import { encryptSecret } from '../src/lib/secret-box';

const APP = 'classora.cygnatrix.com';

describe('super admin permanently deletes an institute', () => {
  let app: FastifyInstance;
  let adminToken: string;
  beforeAll(async () => {
    app = await makeApp();
    adminToken = tokenFor((await createUser('Super admin')).id, true);
  });
  afterAll(() => app.close());

  const del = (id: string, confirmSlug: string, token = adminToken) =>
    app.inject({ method: 'POST', url: `/api/v1/platform/tenants/${id}/delete`, headers: auth(token, APP), payload: { confirmSlug } });

  /** An institute with something in every area. */
  async function fullTenant() {
    const T = await createTenant('pro');
    const id = T.tenant.id;
    const batch = await createBatch(id);
    const onlyHere = await createUser('Only here');
    const m = await addMember(id, onlyHere.id);
    await enroll(id, batch.id, m.id);
    await prisma.enquiry.create({ data: { tenantId: id, name: 'Lead', phone: '+919000000000' } });
    await prisma.refreshToken.create({ data: { userId: onlyHere.id, tokenHash: `h${Date.now()}${Math.random()}`.slice(0, 64).padEnd(64, '0'), expiresAt: new Date(Date.now() + 86400_000) } });
    await prisma.attendance.create({ data: { tenantId: id, batchId: batch.id, membershipId: m.id, date: new Date('2026-11-01'), status: 'present' } });
    const inv = await prisma.feeInvoice.create({ data: { tenantId: id, membershipId: m.id, batchId: batch.id, amount: 1000, amountPaid: 1000, dueDate: new Date('2026-11-05'), period: '2026-11', status: 'paid' } });
    await prisma.payment.create({ data: { tenantId: id, invoiceId: inv.id, amount: 1000, method: 'cash', paidAt: new Date(), receiptNo: `R-${Date.now()}` } });
    const exam = await prisma.exam.create({
      data: { tenantId: id, title: 'E', durationMinutes: 10, startsAt: new Date(), endsAt: new Date(Date.now() + 3600_000), createdByUserId: T.owner.id, status: 'published', batches: { create: { tenantId: id, batchId: batch.id } } },
    });
    const q = await prisma.examQuestion.create({ data: { tenantId: id, examId: exam.id, position: 1, type: 'true_false', text: 'x', marks: 1, options: [{ id: 'true', text: 'True' }], answerKey: { correct: ['true'] } } });
    const at = await prisma.examAttempt.create({ data: { tenantId: id, examId: exam.id, membershipId: m.id, attemptNo: 1, startedAt: new Date(), deadlineAt: new Date(Date.now() + 600_000), questionOrder: [q.id] } });
    await prisma.examAnswer.create({ data: { tenantId: id, attemptId: at.id, questionId: q.id, response: { selected: ['true'] } } });
    await prisma.questionBankItem.create({ data: { tenantId: id, type: 'true_false', text: 'b', marks: 1, createdByUserId: T.owner.id } });
    await prisma.notice.create({ data: { tenantId: id, title: 'n', body: 'b', createdBy: T.owner.id } });
    await prisma.tenantEmailSettings.create({ data: { tenantId: id, host: 'smtp.zoho.in', port: 465, secure: true, username: 'a@b.in', passwordEnc: encryptSecret('x'), fromName: 'X', fromEmail: 'a@b.in' } });
    await prisma.emailOutbox.create({ data: { tenantId: id, transport: 'tenant', toEmail: 'z@z.in', subject: 's', html: 'h', text: 't', template: 't' } });
    await prisma.auditLog.create({ data: { tenantId: id, action: 'x.y', entity: 'x', entityId: id } });
    return { T, onlyHere, batch };
  }

  it('only the super admin, and only after typing the exact link name', async () => {
    const { T } = await fullTenant();
    expect((await del(T.tenant.id, T.slug, T.token)).statusCode).toBe(403); // the owner is not a super admin
    expect((await del(T.tenant.id, 'wrong-name')).json().code).toBe('CONFIRMATION_MISMATCH');
    expect(await prisma.tenant.count({ where: { id: T.tenant.id } })).toBe(1);
  });

  it('removes every row, every person who belonged only there, and stops the site', async () => {
    const { T, onlyHere } = await fullTenant();
    const other = await createTenant('pro'); // a different institute
    const shared = await createUser('Shared'); // in both institutes
    await addMember(T.tenant.id, shared.id);
    const sharedOther = await addMember(other.tenant.id, shared.id);
    const otherBatch = await createBatch(other.tenant.id);

    // The site works before.
    expect((await app.inject({ method: 'GET', url: `/api/v1/t/${T.slug}/public/site`, headers: { host: APP } })).statusCode).toBe(200);

    const r = await del(T.tenant.id, T.slug.toUpperCase()); // case-insensitive confirmation
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json()).toMatchObject({ tenant: { slug: T.slug }, usersKept: 1 });
    expect(r.json().deleted).toMatchObject({ exams: 1, examAnswers: 1, payments: 1, memberships: 3, questionBankItems: 1, emailSettings: 1, enquiries: 1 });

    // Nothing left with this tenant id, in any table.
    const where = { tenantId: T.tenant.id };
    const left = await Promise.all([
      prisma.membership.count({ where }), prisma.batch.count({ where }), prisma.attendance.count({ where }), prisma.feeInvoice.count({ where }),
      prisma.payment.count({ where }), prisma.exam.count({ where }), prisma.examAttempt.count({ where }), prisma.examAnswer.count({ where }),
      prisma.questionBankItem.count({ where }), prisma.notice.count({ where }), prisma.tenantDomain.count({ where }), prisma.tenantEmailSettings.count({ where }),
      prisma.emailOutbox.count({ where }), prisma.auditLog.count({ where }), prisma.enquiry.count({ where }), prisma.tenant.count({ where: { id: T.tenant.id } }),
    ]);
    expect(left.every((n) => n === 0)).toBe(true);

    // People only in this institute are gone (with their sessions); the owner too.
    expect(await prisma.user.count({ where: { id: { in: [onlyHere.id, T.owner.id] } } })).toBe(0);
    expect(await prisma.refreshToken.count({ where: { userId: onlyHere.id } })).toBe(0);
    // The shared student keeps their account and their other institute.
    expect(await prisma.user.count({ where: { id: shared.id } })).toBe(1);
    expect(await prisma.membership.findUnique({ where: { id: sharedOther.id } })).not.toBeNull();
    expect(await prisma.batch.count({ where: { id: otherBatch.id } })).toBe(1);

    // The site and its custom domain stop working at once (cache cleared).
    expect((await app.inject({ method: 'GET', url: `/api/v1/t/${T.slug}/public/site`, headers: { host: APP } })).statusCode).toBe(404);
    // The custom domain no longer maps to any institute.
    expect((await app.inject({ method: 'GET', url: '/api/v1/public/site', headers: { host: T.host } })).json().code).toBe('TENANT_REQUIRED');

    // One record of the deletion remains, without personal data.
    const log = await prisma.auditLog.findFirst({ where: { action: 'tenant.delete', entityId: T.tenant.id } });
    expect(log).toMatchObject({ tenantId: null, before: { slug: T.slug } });
    expect((await del(T.tenant.id, T.slug)).statusCode).toBe(404);
  });

  it('also clears old parent links (kept from before parents were removed)', async () => {
    // Production databases still have this table; fresh test databases may not.
    await prisma.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS guardianships (
      id CHAR(36) NOT NULL PRIMARY KEY, parent_user_id CHAR(36) NOT NULL, student_user_id CHAR(36) NOT NULL,
      created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3), updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      CONSTRAINT guardianships_parent_user_id_fkey FOREIGN KEY (parent_user_id) REFERENCES users(id),
      CONSTRAINT guardianships_student_user_id_fkey FOREIGN KEY (student_user_id) REFERENCES users(id))`);
    const T = await createTenant('pro');
    const kid = await createUser('Kid');
    const parent = await createUser('Old parent');
    await addMember(T.tenant.id, kid.id);
    await prisma.$executeRawUnsafe('INSERT INTO guardianships (id, parent_user_id, student_user_id) VALUES (UUID(), ?, ?)', parent.id, kid.id);
    const r = await del(T.tenant.id, T.slug);
    expect(r.statusCode, r.body).toBe(200);
    const left = await prisma.$queryRawUnsafe<{ n: bigint }[]>('SELECT COUNT(*) AS n FROM guardianships WHERE student_user_id = ?', kid.id);
    expect(Number(left[0].n)).toBe(0);
    expect(await prisma.user.count({ where: { id: kid.id } })).toBe(0);
  });
});
