import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import { AppError, Errors } from '../../lib/errors';
import { parse } from '../../lib/validate';
import { dateOnly, idParam, pageQuery, paginated, skipTake, toDbDate } from '../../lib/pagination';
import type { TenantDb } from '../../lib/prisma';
import { allow, ctx, ensureBatch, ensureEnrolled } from './common';
import { assertBatchesInScope, loadAccess } from '../../lib/permissions';

const testBody = z.object({
  batchId: z.string().uuid(),
  title: z.string().trim().min(1).max(200),
  maxMarks: z.number().int().min(1).max(1000),
  date: dateOnly,
});
const listQuery = pageQuery.extend({ batchId: z.string().uuid().optional(), status: z.enum(['active', 'archived']).default('active') });
const marksBody = z.object({
  marks: z
    .array(z.object({ membershipId: z.string().uuid(), marks: z.number().min(0), remark: z.string().trim().max(300).nullable().optional() }))
    .min(1)
    .max(500),
});

/** The test, if it exists and belongs to one of the caller's batches. */
async function ensureTest(req: FastifyRequest, db: TenantDb, id: string) {
  const t = await db.test.findUnique({ where: { id } });
  if (!t) throw Errors.notFound('Test');
  assertBatchesInScope(await loadAccess(req), [t.batchId]);
  return t;
}

const tests = {
  async list(req: FastifyRequest) {
    const { db } = ctx(req);
    const q = parse(listQuery, req.query);
    const a = await loadAccess(req);
    const where: Prisma.TestWhereInput = {
      status: q.status,
      ...(q.batchId ? { batchId: q.batchId } : {}),
      ...(a.batchIds !== null ? { batchId: { in: q.batchId ? a.batchIds.filter((b) => b === q.batchId) : a.batchIds } } : {}),
    };
    const [items, total] = await Promise.all([
      db.test.findMany({ where, ...skipTake(q), orderBy: { date: 'desc' }, include: { batch: { select: { name: true } }, _count: { select: { marks: true } } } }),
      db.test.count({ where }),
    ]);
    return paginated(items, total, q);
  },

  async create(req: FastifyRequest, reply: FastifyReply) {
    const { db } = ctx(req);
    const b = parse(testBody, req.body);
    assertBatchesInScope(await loadAccess(req), [b.batchId]);
    await ensureBatch(db, b.batchId);
    const test = await db.test.create({ data: { ...b, date: toDbDate(b.date) } as Prisma.TestUncheckedCreateInput });
    return reply.status(201).send({ test });
  },

  async get(req: FastifyRequest) {
    const { db } = ctx(req);
    const { id } = parse(idParam, req.params);
    const test = await ensureTest(req, db, id);
    const [roster, marks] = await Promise.all([
      db.batchStudent.findMany({
        where: { batchId: test.batchId, leftAt: null },
        include: { membership: { select: { id: true, rollNo: true, displayName: true, user: { select: { name: true } } } } },
      }),
      db.testMark.findMany({ where: { testId: id } }),
    ]);
    const byMember = new Map(marks.map((m) => [m.membershipId, m]));
    return {
      test,
      students: roster.map((r) => ({ ...r.membership, marks: byMember.get(r.membershipId)?.marks ?? null, remark: byMember.get(r.membershipId)?.remark ?? null })),
    };
  },

  async patch(req: FastifyRequest) {
    const { db } = ctx(req);
    const { id } = parse(idParam, req.params);
    const b = parse(testBody.omit({ batchId: true }).partial(), req.body);
    const t = await ensureTest(req, db, id);
    if (b.maxMarks != null) {
      const top = await db.testMark.aggregate({ where: { testId: id }, _max: { marks: true } });
      if (top._max.marks && Number(top._max.marks) > b.maxMarks) {
        throw new AppError(409, 'MAX_MARKS_TOO_LOW', 'Some students already scored above the new maximum');
      }
    }
    return { test: await db.test.update({ where: { id: t.id }, data: { ...b, ...(b.date ? { date: toDbDate(b.date) } : {}) } }) };
  },

  async archive(req: FastifyRequest) {
    const { db } = ctx(req);
    const { id } = parse(idParam, req.params);
    await ensureTest(req, db, id);
    return { test: await db.test.update({ where: { id }, data: { status: 'archived' } }) };
  },

  /** Bulk upsert marks for a test. */
  async putMarks(req: FastifyRequest) {
    const { db } = ctx(req);
    const { id } = parse(idParam, req.params);
    const { marks } = parse(marksBody, req.body);
    const test = await ensureTest(req, db, id);
    const over = marks.filter((m) => m.marks > test.maxMarks);
    if (over.length) throw new AppError(400, 'MARKS_EXCEED_MAX', `Marks cannot exceed ${test.maxMarks}`, { membershipIds: over.map((o) => o.membershipId) });
    await ensureEnrolled(db, test.batchId, marks.map((m) => m.membershipId));
    await db.$transaction(
      marks.map((m) =>
        db.testMark.upsert({
          where: { testId_membershipId: { testId: id, membershipId: m.membershipId } },
          create: { testId: id, membershipId: m.membershipId, marks: m.marks, remark: m.remark ?? null } as Prisma.TestMarkUncheckedCreateInput,
          update: { marks: m.marks, remark: m.remark ?? null },
        }),
      ),
    );
    return { saved: marks.length };
  },
};

export async function testRoutes(app: FastifyInstance) {
  app.get('/tests', allow('tests.manage'), tests.list);
  app.post('/tests', allow('tests.manage'), tests.create);
  app.get('/tests/:id', allow('tests.manage'), tests.get);
  app.patch('/tests/:id', allow('tests.manage'), tests.patch);
  app.delete('/tests/:id', allow('tests.manage'), tests.archive);
  app.put('/tests/:id/marks', allow('tests.manage'), tests.putMarks);
}
