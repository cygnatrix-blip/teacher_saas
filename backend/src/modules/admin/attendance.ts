import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import { AppError } from '../../lib/errors';
import { parse } from '../../lib/validate';
import { dateOnly, toDbDate } from '../../lib/pagination';
import { todayIST } from '../../lib/time';
import { allow, ctx, ensureBatch, ensureEnrolled } from './common';
import { assertBatchesInScope, loadAccess } from '../../lib/permissions';

const getQuery = z.object({ batchId: z.string().uuid(), date: dateOnly.optional() });
const putBody = z.object({
  batchId: z.string().uuid(),
  date: dateOnly,
  records: z
    .array(z.object({ membershipId: z.string().uuid(), status: z.enum(['present', 'absent', 'late', 'leave']) }))
    .min(1)
    .max(500)
    .refine((r) => new Set(r.map((x) => x.membershipId)).size === r.length, 'Duplicate students in records'),
});

const attendance = {
  /** Roster for a batch on a date, with any already-marked statuses. */
  async get(req: FastifyRequest) {
    const { db } = ctx(req);
    const q = parse(getQuery, req.query);
    const date = q.date ?? todayIST();
    assertBatchesInScope(await loadAccess(req), [q.batchId]);
    const batch = await ensureBatch(db, q.batchId);
    const [roster, marked] = await Promise.all([
      db.batchStudent.findMany({
        where: { batchId: batch.id, leftAt: null },
        include: { membership: { select: { id: true, rollNo: true, displayName: true, user: { select: { name: true, avatarUrl: true } } } } },
        orderBy: { joinedAt: 'asc' },
      }),
      db.attendance.findMany({ where: { batchId: batch.id, date: toDbDate(date) } }),
    ]);
    const statusOf = new Map(marked.map((a) => [a.membershipId, a.status]));
    return {
      batch: { id: batch.id, name: batch.name },
      date,
      students: roster.map((r) => ({ ...r.membership, status: statusOf.get(r.membershipId) ?? null })),
      summary: { total: roster.length, marked: marked.length },
    };
  },

  /** Bulk upsert in one transaction: re-saving the same day overwrites statuses. */
  async put(req: FastifyRequest) {
    const { db } = ctx(req);
    const body = parse(putBody, req.body);
    if (body.date > todayIST()) throw new AppError(400, 'FUTURE_DATE', 'Cannot mark attendance for a future date');
    assertBatchesInScope(await loadAccess(req), [body.batchId]);
    await ensureBatch(db, body.batchId);
    await ensureEnrolled(db, body.batchId, body.records.map((r) => r.membershipId));

    const date = toDbDate(body.date);
    await db.$transaction(
      body.records.map((r) =>
        db.attendance.upsert({
          where: { batchId_membershipId_date: { batchId: body.batchId, membershipId: r.membershipId, date } },
          create: { batchId: body.batchId, membershipId: r.membershipId, date, status: r.status } as Prisma.AttendanceUncheckedCreateInput,
          update: { status: r.status },
        }),
      ),
    );
    const counts = body.records.reduce<Record<string, number>>((a, r) => ((a[r.status] = (a[r.status] ?? 0) + 1), a), {});
    return { saved: body.records.length, date: body.date, counts };
  },
};

export async function attendanceRoutes(app: FastifyInstance) {
  app.get('/attendance', allow('attendance.mark'), attendance.get);
  app.put('/attendance', allow('attendance.mark'), attendance.put);
}
