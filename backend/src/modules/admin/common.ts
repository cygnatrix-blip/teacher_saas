import type { FastifyRequest } from 'fastify';
import { type TenantDb } from '../../lib/prisma';
import { AppError, Errors } from '../../lib/errors';
import { planLimits, planRequired } from '../../lib/tenant-settings';
import { loadAccess, requireOwner, requirePermission, type Permission } from '../../lib/permissions';

/** Any active teacher/staff member of this institute (fine-grained checks happen per route). */
export const staffGuard = { preHandler: [async (req: FastifyRequest) => void (await loadAccess(req))] };
/** The institute owner only: staff, website, domains, settings. */
export const ownerGuard = { preHandler: [requireOwner] };
/** Any one of the listed permissions (the owner has all). */
export const allow = (...anyOf: Permission[]) => ({ preHandler: [requirePermission(...anyOf)] });

export const ctx = (req: FastifyRequest) => ({ db: req.db!, tenant: req.tenant!, userId: req.user!.id });

export async function ensureBatch(db: TenantDb, id: string) {
  const b = await db.batch.findUnique({ where: { id } });
  if (!b) throw Errors.notFound('Batch');
  return b;
}

/** All ids must be student memberships of THIS tenant (scoped client guarantees tenant). */
export async function ensureStudents(db: TenantDb, membershipIds: string[], statuses = ['active'] as const) {
  const unique = [...new Set(membershipIds)];
  const found = await db.membership.findMany({
    where: { id: { in: unique }, role: 'student', status: { in: [...statuses] } },
    select: { id: true },
  });
  if (found.length !== unique.length) {
    const ok = new Set(found.map((f) => f.id));
    throw new AppError(400, 'INVALID_STUDENTS', 'Some students are not active members of this institute', {
      invalid: unique.filter((id) => !ok.has(id)),
    });
  }
  return unique;
}

/** Ids enrolled (not left) in a batch. */
export async function ensureEnrolled(db: TenantDb, batchId: string, membershipIds: string[]) {
  const rows = await db.batchStudent.findMany({
    where: { batchId, membershipId: { in: membershipIds }, leftAt: null },
    select: { membershipId: true },
  });
  const ok = new Set(rows.map((r) => r.membershipId));
  const invalid = [...new Set(membershipIds)].filter((id) => !ok.has(id));
  if (invalid.length) throw new AppError(400, 'NOT_ENROLLED', 'Some students are not in this batch', { invalid });
}

export async function assertStudentCapacity(db: TenantDb, plan: Parameters<typeof planLimits>[0], adding = 1) {
  const { maxStudents } = await planLimits(plan);
  if (maxStudents == null) return;
  const active = await db.membership.count({ where: { role: 'student', status: 'active' } });
  if (active + adding > maxStudents) throw planRequired(`more than ${maxStudents} students`);
}

export { refreshTenantCache } from '../../lib/tenant-url';

export const optionalUuid = (v: unknown) => (v === '' ? undefined : v);
