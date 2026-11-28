import type { MembershipRole } from '@prisma/client';
import { AppError } from '../../lib/errors';
import { isUniqueViolation, type TenantDb } from '../../lib/prisma';
import type { ResolvedTenant } from '../../plugins/tenant';
import { membershipRepository } from '../../repositories/membership.repository';
import { audit } from '../../lib/audit';
import { getTenantSettings, planLimits } from '../../lib/tenant-settings';
import { setEnrollment } from '../../services/enrollment.service';

export const membershipService = {
  /**
   * Idempotent join request.
   *  - none      → create pending (201)
   *  - pending / active → return as-is (200)
   *  - left      → re-open as pending (200)
   *  - blocked   → 403
   */
  async join(
    tenant: ResolvedTenant,
    db: TenantDb,
    userId: string,
    input: { role: MembershipRole; displayName?: string; batchId?: string; note?: string; contactPhone?: string },
  ) {
    // The preferred batch must be one this teacher actually offers (active + public).
    if (input.batchId) {
      const b = await db.batch.findFirst({ where: { id: input.batchId, status: 'active', isPublic: true } });
      if (!b) throw new AppError(400, 'INVALID_BATCH', 'That batch is not available');
    }
    const pref = {
      requestedBatchId: input.role === 'student' ? (input.batchId ?? null) : null,
      joinNote: input.note?.trim() || null,
      ...(input.contactPhone ? { contactPhone: input.contactPhone } : {}),
    };
    const existing = await membershipRepository.findForUser(db, tenant.id, userId);

    if (existing) {
      if (existing.status === 'blocked') {
        throw new AppError(403, 'MEMBERSHIP_BLOCKED', 'You cannot join this institute');
      }
      if (existing.status === 'left') {
        const m = await membershipRepository.update(db, existing.id, {
          status: 'pending',
          role: input.role,
          displayName: input.displayName ?? existing.displayName,
          ...pref,
        });
        return { membership: m, created: false };
      }
      // Still pending: let the student update their preference / note.
      if (existing.status === 'pending' && (input.batchId || input.note)) {
        return { membership: await membershipRepository.update(db, existing.id, pref), created: false };
      }
      return { membership: existing, created: false };
    }

    try {
      let m = await membershipRepository.createPending(db, userId, input.role, input.displayName, pref);
      await audit({ tenantId: tenant.id, actorUserId: userId, action: 'membership.request', entity: 'membership', entityId: m.id, after: m });
      // Optional teacher setting: approve self-joins automatically (within plan limits).
      if ((await getTenantSettings(tenant.id)).autoApproveJoins) {
        const { maxStudents } = await planLimits(tenant.plan);
        const active = await db.membership.count({ where: { role: 'student', status: 'active' } });
        if (input.role === 'parent' || maxStudents == null || active < maxStudents) {
          m = await membershipRepository.update(db, m.id, { status: 'active', joinedAt: new Date() });
          // Auto-approved: put them in the batch they asked for (if it still has seats).
          if (pref.requestedBatchId) await setEnrollment(db, m.id, [pref.requestedBatchId]).catch(() => undefined);
          await audit({ tenantId: tenant.id, actorUserId: null, action: 'membership.auto_approve', entity: 'membership', entityId: m.id, after: m });
        }
      }
      return { membership: m, created: true };
    } catch (e) {
      // Concurrent double-submit: the other request won, return its row.
      if (isUniqueViolation(e)) {
        const m = await membershipRepository.findForUser(db, tenant.id, userId);
        if (m) return { membership: m, created: false };
      }
      throw e;
    }
  },
};
