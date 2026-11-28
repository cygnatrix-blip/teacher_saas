/**
 * Owner-only: the institute's team.
 *   GET    /admin/staff/meta                 permission catalogue + role presets
 *   GET    /admin/staff                      owner, teachers and staff
 *   POST   /admin/staff                      add a teacher (coaching centres) or staff member
 *   PATCH  /admin/staff/:membershipId        title, permissions, batches, block/unblock
 *   POST   /admin/staff/:membershipId/remove remove from the institute
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Membership, Prisma } from '@prisma/client';
import { z } from 'zod';
import { AppError, Errors } from '../../lib/errors';
import { audit, actor } from '../../lib/audit';
import { parse } from '../../lib/validate';
import { phoneSchema } from '../../lib/phone';
import { membershipIdParam } from '../../lib/pagination';
import type { TenantDb } from '../../lib/prisma';
import { ALL_PERMISSIONS, PERMISSIONS, ROLE_PRESETS, defaultPermissions, isPermission } from '../../lib/permissions';
import { ctx, ownerGuard } from './common';
import { findOrCreateUserByEmail } from './students';
import { prisma } from '../../lib/prisma';
import { notify } from '../../services/notify.service';

const permissionList = z.array(z.enum(ALL_PERMISSIONS as [string, ...string[]])).max(ALL_PERMISSIONS.length);
const addBody = z
  .object({
    /** Sign-in identity: they sign in at /platform/login with this email. */
    email: z.string().trim().toLowerCase().email('Enter a valid email address').max(191),
    name: z.string().trim().min(1).max(120),
    /** Contact number only (not verified, never used to sign in). */
    phone: phoneSchema.optional(),
    role: z.enum(['teacher', 'staff']),
    title: z.string().trim().max(60).nullable().optional(),
    /** Omit to use the role's defaults (a preset's list, from /staff/meta). */
    permissions: permissionList.optional(),
    allBatches: z.boolean().default(false),
    batchIds: z.array(z.string().uuid()).max(100).default([]),
  })
  .strict();
const patchBody = z
  .object({
    title: z.string().trim().max(60).nullable(),
    /** null = back to the role's defaults */
    permissions: permissionList.nullable(),
    allBatches: z.boolean(),
    batchIds: z.array(z.string().uuid()).max(100),
    status: z.enum(['active', 'blocked']),
  })
  .partial()
  .strict();

const userSelect = { select: { id: true, name: true, phone: true, email: true, avatarUrl: true } } as const;

type Row = Membership & { user: { id: string; name: string; phone: string | null; email: string | null; avatarUrl: string | null }; batchStaff: { batch: { id: string; name: string } }[] };

function present(m: Row, ownerUserId: string) {
  const isOwner = m.userId === ownerUserId;
  const stored = Array.isArray(m.permissions) ? (m.permissions as unknown[]).filter(isPermission) : null;
  return {
    membershipId: m.id,
    user: { ...m.user, phone: m.contactPhone ?? m.user.phone },
    role: m.role,
    title: isOwner ? 'Owner' : m.title,
    status: m.status,
    isOwner,
    permissions: isOwner ? ALL_PERMISSIONS : (stored ?? defaultPermissions(m.role)),
    customPermissions: !isOwner && stored !== null,
    allBatches: isOwner || m.allBatches,
    batches: m.batchStaff.map((b) => b.batch),
    joinedAt: m.joinedAt,
  };
}

async function assertBatches(db: TenantDb, ids: string[]) {
  const unique = [...new Set(ids)];
  if (!unique.length) return unique;
  const n = await db.batch.count({ where: { id: { in: unique }, status: 'active' } });
  if (n !== unique.length) throw new AppError(400, 'INVALID_BATCH', 'Some batches don’t exist or are archived');
  return unique;
}

async function loadRow(db: TenantDb, id: string) {
  return db.membership.findUnique({
    where: { id },
    include: { user: userSelect, batchStaff: { include: { batch: { select: { id: true, name: true } } } } },
  }) as Promise<Row | null>;
}

async function setBatches(tx: TenantDb, membershipId: string, batchIds: string[]) {
  await tx.batchStaff.deleteMany({ where: { membershipId, batchId: { notIn: batchIds } } });
  if (batchIds.length) {
    await tx.batchStaff.createMany({
      data: batchIds.map((batchId) => ({ membershipId, batchId })) as Prisma.BatchStaffCreateManyInput[],
      skipDuplicates: true,
    });
  }
}

const staff = {
  meta: (req: FastifyRequest) => ({
    permissions: ALL_PERMISSIONS.map((key) => ({ key, label: PERMISSIONS[key] })),
    presets: ROLE_PRESETS,
    institute: { kind: req.tenant!.kind },
    canAddTeachers: req.tenant!.kind === 'coaching_center',
  }),

  async list(req: FastifyRequest) {
    const { db, tenant } = ctx(req);
    const rows = (await db.membership.findMany({
      where: { role: { in: ['teacher', 'staff'] }, status: { in: ['active', 'blocked'] } },
      orderBy: [{ role: 'asc' }, { createdAt: 'asc' }],
      include: { user: userSelect, batchStaff: { include: { batch: { select: { id: true, name: true } } } } },
    })) as Row[];
    const items = rows.map((r) => present(r, tenant.ownerUserId));
    items.sort((a, b) => Number(b.isOwner) - Number(a.isOwner));
    return { items, canAddTeachers: tenant.kind === 'coaching_center' };
  },

  async add(req: FastifyRequest, reply: FastifyReply) {
    const { db, tenant } = ctx(req);
    const b = parse(addBody, req.body);
    if (b.role === 'teacher' && tenant.kind !== 'coaching_center') {
      throw new AppError(409, 'TEACHERS_NEED_CENTRE', 'Only coaching centres can add more teachers. You can still add staff such as a question setter.');
    }
    const batchIds = await assertBatches(db, b.batchIds);
    const user = await findOrCreateUserByEmail(b.email, b.name);
    if (user.id === tenant.ownerUserId) throw Errors.conflict('That is your own email');

    const existing = await db.membership.findFirst({ where: { userId: user.id } });
    if (existing && existing.status !== 'left' && existing.status !== 'pending') {
      const what = existing.role === 'student' || existing.role === 'parent' ? `already a ${existing.role} here` : 'already on your team';
      throw new AppError(409, 'ALREADY_MEMBER', `This number is ${what}`, { membershipId: existing.id });
    }
    const data = {
      role: b.role,
      status: 'active' as const,
      displayName: b.name,
      title: b.title ?? null,
      permissions: b.permissions ?? (defaultPermissions(b.role) as string[]),
      allBatches: b.allBatches,
      joinedAt: new Date(),
      rollNo: null,
      requestedBatchId: null,
      joinNote: null,
      contactPhone: b.phone ?? null,
    };
    const id = await db.$transaction(async (tx) => {
      const m = existing
        ? await tx.membership.update({ where: { id: existing.id }, data })
        : await tx.membership.create({ data: { userId: user.id, ...data } as unknown as Prisma.MembershipUncheckedCreateInput });
      await setBatches(tx as unknown as TenantDb, m.id, b.allBatches ? [] : batchIds);
      return m.id;
    });
    const row = (await loadRow(db, id))!;
    await audit({ ...actor(req), action: 'staff.add', entity: 'membership', entityId: id, after: present(row, tenant.ownerUserId) });
    void notify.staffAdded(tenant.id, id); // via the institute's own email, if set up
    return reply.status(201).send({ member: present(row, tenant.ownerUserId) });
  },

  async patch(req: FastifyRequest) {
    const { db, tenant } = ctx(req);
    const { membershipId } = parse(membershipIdParam, req.params);
    const b = parse(patchBody, req.body);
    const before = await loadRow(db, membershipId);
    if (!before || (before.role !== 'teacher' && before.role !== 'staff') || before.status === 'left') throw Errors.notFound('Team member');
    if (before.userId === tenant.ownerUserId) throw new AppError(409, 'OWNER_FIXED', 'The owner always has full access');
    const batchIds = b.batchIds ? await assertBatches(db, b.batchIds) : undefined;

    await db.$transaction(async (tx) => {
      const data: Prisma.MembershipUncheckedUpdateInput = {};
      if (b.title !== undefined) data.title = b.title;
      if (b.permissions !== undefined) data.permissions = b.permissions === null ? (defaultPermissions(before.role) as string[]) : b.permissions;
      if (b.allBatches !== undefined) data.allBatches = b.allBatches;
      if (b.status !== undefined) data.status = b.status;
      if (Object.keys(data).length) await tx.membership.update({ where: { id: membershipId }, data });
      if (batchIds) await setBatches(tx as unknown as TenantDb, membershipId, batchIds);
    });
    const after = (await loadRow(db, membershipId))!;
    await audit({
      ...actor(req), action: 'staff.update', entity: 'membership', entityId: membershipId,
      before: present(before, tenant.ownerUserId), after: present(after, tenant.ownerUserId),
    });
    return { member: present(after, tenant.ownerUserId) };
  },

  async remove(req: FastifyRequest) {
    const { db, tenant } = ctx(req);
    const { membershipId } = parse(membershipIdParam, req.params);
    const m = await db.membership.findUnique({ where: { id: membershipId } });
    if (!m || (m.role !== 'teacher' && m.role !== 'staff') || m.status === 'left') throw Errors.notFound('Team member');
    if (m.userId === tenant.ownerUserId) throw new AppError(409, 'OWNER_FIXED', 'The owner cannot be removed');
    await db.$transaction(async (tx) => {
      await tx.membership.update({ where: { id: m.id }, data: { status: 'left', permissions: [], allBatches: false } });
      await tx.batchStaff.deleteMany({ where: { membershipId: m.id } });
    });
    await audit({ ...actor(req), action: 'staff.remove', entity: 'membership', entityId: m.id, before: { role: m.role, title: m.title } });
    return { ok: true };
  },
};

export async function staffRoutes(app: FastifyInstance) {
  app.get('/staff/meta', ownerGuard, staff.meta);
  app.get('/staff', ownerGuard, staff.list);
  app.post('/staff', ownerGuard, staff.add);
  app.patch('/staff/:membershipId', ownerGuard, staff.patch);
  app.post('/staff/:membershipId/remove', ownerGuard, staff.remove);
}
