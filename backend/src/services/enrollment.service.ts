import type { Prisma } from '@prisma/client';
import { AppError } from '../lib/errors';
import type { TenantDb } from '../lib/prisma';

/**
 * Make a student's active batches exactly `batchIds`.
 * Batches no longer listed are left (left_at set, history kept); new ones are joined.
 * All batches must be active batches of this tenant; capacity is enforced on joins.
 */
export async function setEnrollment(db: TenantDb, membershipId: string, batchIds: string[]) {
  const ids = [...new Set(batchIds)];
  const batches = ids.length ? await db.batch.findMany({ where: { id: { in: ids }, status: 'active' } }) : [];
  if (batches.length !== ids.length) {
    throw new AppError(400, 'INVALID_BATCH', 'Some batches don’t exist or are archived');
  }

  const current = await db.batchStudent.findMany({ where: { membershipId, leftAt: null }, select: { batchId: true } });
  const have = new Set(current.map((c) => c.batchId));
  const toAdd = ids.filter((id) => !have.has(id));
  const toRemove = [...have].filter((id) => !ids.includes(id));

  for (const b of batches.filter((x) => toAdd.includes(x.id) && x.capacity != null)) {
    const n = await db.batchStudent.count({ where: { batchId: b.id, leftAt: null } });
    if (n >= b.capacity!) throw new AppError(409, 'BATCH_FULL', `${b.name} is full (${b.capacity} seats)`);
  }

  await db.$transaction([
    ...(toRemove.length
      ? [db.batchStudent.updateMany({ where: { membershipId, batchId: { in: toRemove }, leftAt: null }, data: { leftAt: new Date() } })]
      : []),
    ...toAdd.map((batchId) =>
      db.batchStudent.upsert({
        where: { batchId_membershipId: { batchId, membershipId } },
        create: { batchId, membershipId } as Prisma.BatchStudentUncheckedCreateInput,
        update: { leftAt: null, joinedAt: new Date() },
      }),
    ),
  ]);
  return { added: toAdd, removed: toRemove };
}
