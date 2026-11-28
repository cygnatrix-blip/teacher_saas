import { prisma, type TenantDb } from '../lib/prisma';
import { primaryDomainSelect } from '../lib/tenant-url';

const publicBatchSelect = {
  id: true,
  name: true,
  subject: true,
  board: true,
  description: true,
  scheduleJson: true,
  feeAmount: true,
  feeCycle: true,
  capacity: true,
  color: true,
} as const;

export const siteRepository = {
  tenantProfile: (tenantId: string) =>
    prisma.tenant.findUnique({
      where: { id: tenantId },
      select: {
        id: true,
        name: true,
        slug: true,
        logoUrl: true,
        brandColor: true,
        tagline: true,
        bio: true,
        subject: true,
        contactPhone: true,
        contactEmail: true,
        address: true,
        siteJson: true,
        owner: { select: { name: true, avatarUrl: true } },
        domains: primaryDomainSelect,
      },
    }),

  publicBatches: (db: TenantDb) =>
    db.batch.findMany({
      where: { status: 'active', isPublic: true },
      orderBy: { createdAt: 'asc' },
      select: publicBatchSelect,
    }),

  publicBatch: (db: TenantDb, id: string) =>
    db.batch.findFirst({
      where: { id, status: 'active', isPublic: true },
      select: publicBatchSelect,
    }),

  /** Active enrolment counts per batch (for "seats left"). */
  async activeCounts(db: TenantDb, batchIds: string[]): Promise<Map<string, number>> {
    if (!batchIds.length) return new Map();
    const rows = await db.batchStudent.groupBy({
      by: ['batchId'],
      where: { batchId: { in: batchIds }, leftAt: null },
      _count: { _all: true },
    });
    return new Map(rows.map((r) => [r.batchId, r._count._all]));
  },
};
