import type { MembershipRole, Prisma } from '@prisma/client';
import { prisma, type TenantDb } from '../lib/prisma';
import { primaryDomainSelect } from '../lib/tenant-url';

/** Tenant-scoped operations: always take the request's tenant-bound client. */
export const membershipRepository = {
  findForUser: (db: TenantDb, tenantId: string, userId: string) =>
    db.membership.findUnique({ where: { tenantId_userId: { tenantId, userId } } }),

  createPending: (
    db: TenantDb,
    userId: string,
    role: MembershipRole,
    displayName?: string,
    pref: { requestedBatchId?: string | null; joinNote?: string | null } = {},
  ) =>
    db.membership.create({
      // tenantId is injected by the tenant-scoped client
      data: { userId, role, status: 'pending', displayName, ...pref } as Prisma.MembershipUncheckedCreateInput,
    }),

  update: (db: TenantDb, id: string, data: Prisma.MembershipUncheckedUpdateInput) =>
    db.membership.update({ where: { id }, data }),
};

/**
 * Cross-tenant read — ONLY for the authenticated user's own "My teachers" list.
 * Never expose this for another user (a teacher must not see a student's other tenants).
 */
export const ownMembershipsRepository = {
  listTenantsForUser: (userId: string) =>
    prisma.membership.findMany({
      where: { userId, status: { in: ['pending', 'active'] }, tenant: { status: 'active' } },
      orderBy: { createdAt: 'asc' },
      select: {
        id: true,
        role: true,
        status: true,
        displayName: true,
        joinedAt: true,
        tenant: {
          select: {
            id: true,
            name: true,
            slug: true,
            logoUrl: true,
            brandColor: true,
            subject: true,
            domains: primaryDomainSelect,
          },
        },
      },
    }),
};
