import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import { AppError } from '../../lib/errors';
import { parse } from '../../lib/validate';
import { idParam, pageQuery, paginated, skipTake } from '../../lib/pagination';
import { planLimits, planRequired } from '../../lib/tenant-settings';
import { siteRepository } from '../../repositories/site.repository';
import { allow, ctx, ensureBatch, ensureStudents, staffGuard } from './common';
import { batchWhere, loadAccess } from '../../lib/permissions';

const slot = z.object({
  day: z.enum(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']),
  start: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  end: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
});
const batchBody = z.object({
  name: z.string().trim().min(1).max(160),
  subject: z.string().trim().max(120).nullable().optional(),
  board: z.string().trim().max(120).nullable().optional(),
  description: z.string().trim().max(5000).nullable().optional(),
  schedule: z.array(slot).max(14).optional(),
  feeAmount: z.number().int().min(0).max(100_000_000), // paise
  feeCycle: z.enum(['monthly', 'quarterly', 'yearly', 'one_time']).default('monthly'),
  capacity: z.number().int().min(1).max(10_000).nullable().optional(),
  isPublic: z.boolean().default(true),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).nullable().optional(),
});
const listQuery = pageQuery.extend({
  status: z.enum(['active', 'archived']).default('active'),
  search: z.string().trim().max(100).optional(),
  /** mine = only batches assigned to the caller (for pickers in attendance, tests, exams) */
  scope: z.enum(['all', 'mine']).default('all'),
});
const membersBody = z.object({ membershipIds: z.array(z.string().uuid()).min(1).max(500) });

const toData = ({ schedule, ...b }: Partial<z.infer<typeof batchBody>>) => ({
  ...b,
  ...(schedule !== undefined ? { scheduleJson: schedule } : {}),
});

const batches = {
  async list(req: FastifyRequest) {
    const { db } = ctx(req);
    const q = parse(listQuery, req.query);
    const where: Prisma.BatchWhereInput = {
      status: q.status,
      ...(q.search ? { name: { contains: q.search } } : {}),
      ...(q.scope === 'mine' ? batchWhere(await loadAccess(req)) : {}),
    };
    const [items, total] = await Promise.all([
      db.batch.findMany({ where, ...skipTake(q), orderBy: { createdAt: 'asc' } }),
      db.batch.count({ where }),
    ]);
    const counts = await siteRepository.activeCounts(db, items.map((b) => b.id));
    return paginated(items.map((b) => ({ ...b, studentCount: counts.get(b.id) ?? 0 })), total, q);
  },

  async create(req: FastifyRequest, reply: FastifyReply) {
    const { db, tenant } = ctx(req);
    const body = parse(batchBody, req.body);
    const { maxBatches } = await planLimits(tenant.plan);
    if (maxBatches != null && (await db.batch.count({ where: { status: 'active' } })) >= maxBatches) {
      throw planRequired(`more than ${maxBatches} batches`);
    }
    const batch = await db.batch.create({ data: toData(body) as Prisma.BatchUncheckedCreateInput });
    return reply.status(201).send({ batch });
  },

  async get(req: FastifyRequest) {
    const { db } = ctx(req);
    const { id } = parse(idParam, req.params);
    const batch = await ensureBatch(db, id);
    const students = await db.batchStudent.findMany({
      where: { batchId: id, leftAt: null },
      orderBy: { joinedAt: 'asc' },
      include: { membership: { select: { id: true, rollNo: true, displayName: true, status: true, contactPhone: true, user: { select: { name: true, phone: true, email: true, avatarUrl: true } } } } },
    });
    return { batch, students: students.map((s) => ({ ...s.membership, joinedAt: s.joinedAt })) };
  },

  async patch(req: FastifyRequest) {
    const { db } = ctx(req);
    const { id } = parse(idParam, req.params);
    const body = parse(batchBody.partial().extend({ status: z.enum(['active', 'archived']).optional() }), req.body);
    const current = await ensureBatch(db, id);
    if (body.status === 'active' && current.status !== 'active') {
      // Un-archiving must respect the plan, same as creating.
      const { maxBatches } = await planLimits(ctx(req).tenant.plan);
      if (maxBatches != null && (await db.batch.count({ where: { status: 'active' } })) >= maxBatches) {
        throw planRequired(`more than ${maxBatches} batches`);
      }
    }
    return { batch: await db.batch.update({ where: { id }, data: toData(body) }) };
  },

  /** Soft delete. */
  async archive(req: FastifyRequest) {
    const { db } = ctx(req);
    const { id } = parse(idParam, req.params);
    await ensureBatch(db, id);
    return { batch: await db.batch.update({ where: { id }, data: { status: 'archived' } }) };
  },

  async addStudents(req: FastifyRequest) {
    const { db } = ctx(req);
    const { id } = parse(idParam, req.params);
    const { membershipIds } = parse(membersBody, req.body);
    const batch = await ensureBatch(db, id);
    if (batch.status !== 'active') throw new AppError(409, 'BATCH_ARCHIVED', 'Batch is archived');
    const ids = await ensureStudents(db, membershipIds);

    if (batch.capacity != null) {
      const current = await db.batchStudent.count({ where: { batchId: id, leftAt: null } });
      const already = await db.batchStudent.count({ where: { batchId: id, leftAt: null, membershipId: { in: ids } } });
      if (current + ids.length - already > batch.capacity) {
        throw new AppError(409, 'BATCH_FULL', 'Batch capacity exceeded', { capacity: batch.capacity, current });
      }
    }
    await db.$transaction(
      ids.map((membershipId) =>
        db.batchStudent.upsert({
          where: { batchId_membershipId: { batchId: id, membershipId } },
          create: { batchId: id, membershipId } as Prisma.BatchStudentUncheckedCreateInput,
          update: { leftAt: null },
        }),
      ),
    );
    return { added: ids.length };
  },

  async removeStudents(req: FastifyRequest) {
    const { db } = ctx(req);
    const { id } = parse(idParam, req.params);
    const { membershipIds } = parse(membersBody, req.body);
    await ensureBatch(db, id);
    const r = await db.batchStudent.updateMany({
      where: { batchId: id, membershipId: { in: membershipIds }, leftAt: null },
      data: { leftAt: new Date() },
    });
    return { removed: r.count };
  },
};

export async function batchRoutes(app: FastifyInstance) {
  app.get('/batches', staffGuard, batches.list);
  app.post('/batches', allow('batches.manage'), batches.create);
  app.get('/batches/:id', allow('students.view', 'students.manage', 'batches.manage', 'attendance.mark'), batches.get);
  app.patch('/batches/:id', allow('batches.manage'), batches.patch);
  app.delete('/batches/:id', allow('batches.manage'), batches.archive);
  app.post('/batches/:id/students', allow('batches.manage'), batches.addStudents);
  app.delete('/batches/:id/students', allow('batches.manage'), batches.removeStudents);
}
