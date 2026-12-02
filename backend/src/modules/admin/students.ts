import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Membership, MembershipStatus, Prisma } from '@prisma/client';
import { z } from 'zod';
import { prisma, isUniqueViolation, type TenantDb } from '../../lib/prisma';
import { AppError, Errors } from '../../lib/errors';
import { audit, actor } from '../../lib/audit';
import { parse } from '../../lib/validate';
import { phoneSchema } from '../../lib/phone';
import { membershipIdParam, pageQuery, paginated, skipTake } from '../../lib/pagination';
import { setEnrollment } from '../../services/enrollment.service';
import { allow, assertStudentCapacity, ctx, ensureBatch } from './common';
import { notify } from '../../services/notify.service';

// ── Schemas ──
const listQuery = pageQuery.extend({
  search: z.string().trim().max(100).optional(),
  status: z.enum(['pending', 'active', 'blocked', 'left']).optional(),
  batchId: z.string().uuid().optional(),
});
const emailSchema = z.string().trim().toLowerCase().email('Enter a valid email address').max(191);
const addBody = z.object({
  /** Sign-in identity: the student gets a code at this address. */
  email: emailSchema,
  name: z.string().trim().min(1).max(120),
  /** Contact number only (not verified, never used to sign in). */
  phone: phoneSchema.optional(),
  rollNo: z.string().trim().max(32).optional(),
  batchIds: z.array(z.string().uuid()).max(20).default([]),
});
const batchesBody = z.object({ batchIds: z.array(z.string().uuid()).max(20) });
const approveBody = z.object({ batchIds: z.array(z.string().uuid()).max(20).optional() }).optional();
const patchBody = z
  .object({
    rollNo: z.string().trim().max(32).nullable().optional(),
    displayName: z.string().trim().min(1).max(120).optional(),
    status: z.enum(['active', 'blocked']).optional(),
  })
  .strict();

// What a teacher may see about a user: never other tenants' memberships.
const userPublic = { select: { id: true, name: true, phone: true, email: true, avatarUrl: true } } as const;

// ── Service ──
async function getMember(db: TenantDb, id: string) {
  const m = await db.membership.findUnique({ where: { id } });
  // Team members (teacher/staff) are managed only through /admin/staff (owner-only).
  if (!m || m.role !== 'student') throw Errors.notFound('Student');
  return m;
}

async function upsertMember(db: TenantDb, userId: string, role: 'student', extra: Partial<Pick<Membership, 'displayName' | 'rollNo' | 'contactPhone'>>) {
  try {
    return await db.membership.create({
      data: { userId, role, status: 'active', joinedAt: new Date(), ...extra } as Prisma.MembershipUncheckedCreateInput,
    });
  } catch (e) {
    if (!isUniqueViolation(e)) throw e;
    const existing = await db.membership.findFirst({ where: { userId } });
    if (!existing) throw e;
    if (existing.status === 'active') throw Errors.conflict('Already a member of this institute', { membershipId: existing.id });
    if (existing.status === 'blocked') throw Errors.conflict('This user is blocked. Unblock them instead.', { membershipId: existing.id });
    // pending or left → activate
    return db.membership.update({ where: { id: existing.id }, data: { status: 'active', role, joinedAt: new Date(), ...extra } });
  }
}

/**
 * The person's global account, matched by EMAIL (their sign-in identity).
 * A new account is created without a phone: numbers typed by an institute are not
 * verified, so they are stored only as the membership's contact number.
 */
export const findOrCreateUserByEmail = async (email: string, name: string) =>
  (await prisma.user.findUnique({ where: { email } })) ??
  prisma.user.create({ data: { email, name } }).catch(async (e) => {
    if (isUniqueViolation(e)) return prisma.user.findUniqueOrThrow({ where: { email } });
    throw e;
  });

async function setStatus(
  req: FastifyRequest,
  from: MembershipStatus[],
  to: MembershipStatus,
  action: string,
) {
  const { db, tenant } = ctx(req);
  const { membershipId } = parse(membershipIdParam, req.params);
  const m = await getMember(db, membershipId);
  if (!from.includes(m.status)) throw new AppError(409, 'INVALID_STATUS', `Cannot ${action.split('.')[1]} a ${m.status} member`);
  if (to === 'active' && m.role === 'student') await assertStudentCapacity(db, tenant.plan);

  const updated = await db.$transaction(async (tx) => {
    const u = await tx.membership.update({
      where: { id: m.id },
      data: { status: to, ...(to === 'active' && !m.joinedAt ? { joinedAt: new Date() } : {}) },
    });
    if (to === 'left') {
      await tx.batchStudent.updateMany({ where: { membershipId: m.id, leftAt: null }, data: { leftAt: new Date() } });
      await tx.feePlan.updateMany({ where: { membershipId: m.id, status: 'active' }, data: { status: 'archived' } });
    }
    await audit({ ...actor(req), action, entity: 'membership', entityId: m.id, before: m, after: u }, tx as unknown as typeof prisma);
    return u;
  });
  return { membership: updated };
}

// ── Controllers ──
const students = {
  async list(req: FastifyRequest) {
    const { db } = ctx(req);
    const q = parse(listQuery, req.query);
    const where: Prisma.MembershipWhereInput = {
      role: 'student',
      ...(q.status ? { status: q.status } : { status: { not: 'left' } }),
      ...(q.batchId ? { batchStudents: { some: { batchId: q.batchId, leftAt: null } } } : {}),
      ...(q.search
        ? {
            OR: [
              { displayName: { contains: q.search } },
              { rollNo: { contains: q.search } },
              { user: { name: { contains: q.search } } },
              { user: { phone: { contains: q.search.replace(/\s/g, '') } } },
              { user: { email: { contains: q.search.toLowerCase() } } },
              { contactPhone: { contains: q.search.replace(/\s/g, '') } },
            ],
          }
        : {}),
    };
    const [items, total] = await Promise.all([
      db.membership.findMany({
        where,
        ...skipTake(q),
        orderBy: [{ status: 'asc' }, { createdAt: 'desc' }],
        include: {
          user: userPublic,
          requestedBatch: { select: { id: true, name: true } },
          batchStudents: { where: { leftAt: null }, select: { batch: { select: { id: true, name: true } } } },
        },
      }),
      db.membership.count({ where }),
    ]);
    return paginated(
      items.map(({ batchStudents, ...m }) => ({ ...m, batches: batchStudents.map((b) => b.batch) })),
      total,
      q,
    );
  },

  async add(req: FastifyRequest, reply: FastifyReply) {
    const { db, tenant } = ctx(req);
    const body = parse(addBody, req.body);
    await assertStudentCapacity(db, tenant.plan);
    for (const id of body.batchIds) await ensureBatch(db, id);

    // Global user is matched by email; we never overwrite an existing user's name.
    const user = await findOrCreateUserByEmail(body.email, body.name);
    const membership = await upsertMember(db, user.id, 'student', { displayName: body.name, rollNo: body.rollNo ?? null, contactPhone: body.phone ?? null });

    for (const batchId of body.batchIds) {
      await db.batchStudent.upsert({
        where: { batchId_membershipId: { batchId, membershipId: membership.id } },
        create: { batchId, membershipId: membership.id } as Prisma.BatchStudentUncheckedCreateInput,
        update: { leftAt: null, joinedAt: new Date() },
      });
    }

    await audit({ ...actor(req), action: 'membership.add', entity: 'membership', entityId: membership.id, after: membership });
    return reply.status(201).send({ membership });
  },

  async get(req: FastifyRequest) {
    const { db } = ctx(req);
    const { membershipId } = parse(membershipIdParam, req.params);
    const m = await getMember(db, membershipId);
    const since = new Date(Date.now() - 30 * 86400_000);
    const [user, batches, attendance, invoices, marks] = await Promise.all([
      prisma.user.findUnique({ where: { id: m.userId }, ...userPublic }),
      db.batchStudent.findMany({ where: { membershipId: m.id }, include: { batch: { select: { id: true, name: true, subject: true } } } }),
      db.attendance.groupBy({ by: ['status'], where: { membershipId: m.id, date: { gte: since } }, _count: { _all: true } }),
      db.feeInvoice.findMany({ where: { membershipId: m.id }, orderBy: { dueDate: 'desc' }, take: 24, include: { payments: true } }),
      db.testMark.findMany({ where: { membershipId: m.id }, include: { test: { select: { title: true, maxMarks: true, date: true } } }, orderBy: { createdAt: 'desc' }, take: 20 }),
    ]);
    return {
      membership: m,
      user,
      batches,
      attendanceLast30Days: Object.fromEntries(attendance.map((a) => [a.status, a._count._all])),
      invoices,
      marks,
    };
  },

  async patch(req: FastifyRequest) {
    const { db, tenant } = ctx(req);
    const { membershipId } = parse(membershipIdParam, req.params);
    const body = parse(patchBody, req.body);
    const m = await getMember(db, membershipId);
    if (body.status === 'active' && m.status !== 'active' && m.role === 'student') await assertStudentCapacity(db, tenant.plan);
    const u = await db.membership.update({ where: { id: m.id }, data: body });
    await audit({ ...actor(req), action: 'membership.update', entity: 'membership', entityId: m.id, before: m, after: u });
    return { membership: u };
  },

  /** Approve, optionally choosing batches (default: the batch the student asked for). */
  async approve(req: FastifyRequest) {
    const body = parse(approveBody, req.body ?? undefined);
    const r = await setStatus(req, ['pending'], 'active', 'membership.approve');
    const m = r.membership;
    if (m.role === 'student') void notify.studentApproved(ctx(req).tenant.id, m.id);
    const batchIds = body?.batchIds ?? (m.requestedBatchId ? [m.requestedBatchId] : []);
    if (m.role === 'student' && batchIds.length) {
      try {
        await setEnrollment(ctx(req).db, m.id, batchIds);
      } catch (e) {
        // Approved anyway; the teacher can fix the batch from the profile.
        return { ...r, warning: e instanceof AppError ? e.message : 'Could not add to batch' };
      }
    }
    return r;
  },

  /** Change a student's batches any time. */
  async setBatches(req: FastifyRequest) {
    const { db } = ctx(req);
    const { membershipId } = parse(membershipIdParam, req.params);
    const { batchIds } = parse(batchesBody, req.body);
    const m = await getMember(db, membershipId);
    if (m.role !== 'student') throw Errors.badRequest('Only students can be put in batches');
    if (m.status !== 'active') throw new AppError(409, 'NOT_ACTIVE', 'Approve the student first');
    const r = await setEnrollment(db, m.id, batchIds);
    await audit({ ...actor(req), action: 'membership.batches', entity: 'membership', entityId: m.id, after: { batchIds, ...r } });
    return r;
  },
  reject: (req: FastifyRequest) => setStatus(req, ['pending'], 'left', 'membership.reject'),
  remove: (req: FastifyRequest) => setStatus(req, ['active', 'pending', 'blocked'], 'left', 'membership.remove'),
};

export async function studentRoutes(app: FastifyInstance) {
  const view = allow('students.view', 'students.manage');
  const manage = allow('students.manage');
  app.get('/students', view, students.list);
  app.post('/students', manage, students.add);
  app.get('/students/:membershipId', view, students.get);
  app.patch('/students/:membershipId', manage, students.patch);
  app.post('/students/:membershipId/approve', manage, students.approve);
  app.post('/students/:membershipId/reject', manage, students.reject);
  app.post('/students/:membershipId/remove', manage, students.remove);
  app.put('/students/:membershipId/batches', manage, students.setBatches);
}
