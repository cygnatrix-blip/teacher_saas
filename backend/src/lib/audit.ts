import type { FastifyRequest } from 'fastify';
import type { Prisma } from '@prisma/client';
import { prisma } from './prisma';

export interface AuditEntry {
  tenantId: string | null;
  actorUserId: string | null;
  action: string;
  entity: string;
  entityId: string;
  before?: unknown;
  after?: unknown;
  ip?: string;
}

// JSON-safe snapshot (Dates → ISO, Decimals → string).
const snap = (v: unknown) =>
  v === undefined ? undefined : (JSON.parse(JSON.stringify(v)) as Prisma.InputJsonValue);

/** Pass a transaction client to make the audit row atomic with the change. */
export async function audit(e: AuditEntry, client: Pick<typeof prisma, 'auditLog'> = prisma) {
  await client.auditLog.create({
    data: {
      tenantId: e.tenantId,
      actorUserId: e.actorUserId,
      action: e.action,
      entity: e.entity,
      entityId: e.entityId,
      before: snap(e.before),
      after: snap(e.after),
      ip: e.ip,
    },
  });
}

/** Actor fields from the request. */
export const actor = (req: FastifyRequest) => ({
  tenantId: req.tenant?.id ?? null,
  actorUserId: req.user?.id ?? null,
  ip: req.ip,
});
