import { Prisma, PrismaClient } from '@prisma/client';
import { isProd } from '../config/env';

/**
 * Base client. Use ONLY for global tables (users, tenants, refresh_tokens,
 * otp_requests, guardianships) and for tenant resolution.
 */
export const prisma = new PrismaClient({
  // Errors are handled/logged by the app's error handler; don't double-log expected ones.
  log: process.env.NODE_ENV === 'test' ? [] : isProd ? ['error'] : ['warn'],
});

/**
 * Models that carry tenant_id. Any query through `tenantDb()` on these models is
 * forced to `tenant_id = <current tenant>`.
 *
 * Why: the spec asks for PostgreSQL RLS, but the chosen database is MySQL, which
 * has no row-level security. This extension is the equivalent guard-rail at the
 * application layer: repositories receive a tenant-bound client, never the raw one,
 * so a forgotten `where` cannot leak another tenant's rows.
 */
const TENANT_MODELS = new Set<string>([
  'TenantDomain',
  'Enquiry',
  'Membership',
  'Batch',
  'BatchStudent',
  'Attendance',
  'FeePlan',
  'FeeInvoice',
  'Payment',
  'PaymentOrder',
  'Test',
  'TestMark',
  'Material',
  'Notice',
  'NotificationLog',
  'Exam',
  'ExamBatch',
  'ExamQuestion',
  'ExamAttempt',
  'ExamAnswer',
  'BatchStaff',
  'QuestionBankItem',
  'TenantEmailSettings',
  'StoredFile',
  'FileAccessLog',
  'DriveAccount',
  'TenantStorageSettings',
  'TenantPaymentSettings',
  'UpiPaymentClaim',
]);

const WHERE_OPS = new Set([
  'findUnique',
  'findUniqueOrThrow',
  'findFirst',
  'findFirstOrThrow',
  'findMany',
  'count',
  'aggregate',
  'groupBy',
  'update',
  'updateMany',
  'delete',
  'deleteMany',
]);

function scoped(tenantId: string) {
  return prisma.$extends({
    name: 'tenant-scope',
    query: {
      $allModels: {
        async $allOperations({ model, operation, args, query }) {
          if (!TENANT_MODELS.has(model)) return query(args);
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const a: any = args ?? {};

          if (WHERE_OPS.has(operation)) {
            a.where = { ...(a.where ?? {}), tenantId };
          }
          if (operation === 'update' || operation === 'updateMany') {
            if (a.data) delete a.data.tenantId; // tenant_id is immutable
          }
          if (operation === 'create') {
            a.data = { ...a.data, tenantId };
          }
          if (operation === 'createMany') {
            const rows = Array.isArray(a.data) ? a.data : [a.data];
            a.data = rows.map((r: Record<string, unknown>) => ({ ...r, tenantId }));
          }
          if (operation === 'upsert') {
            a.where = { ...a.where, tenantId };
            a.create = { ...a.create, tenantId };
            if (a.update) delete a.update.tenantId;
          }
          return query(a);
        },
      },
    },
  });
}

export type TenantDb = ReturnType<typeof scoped>;

const cacheByTenant = new Map<string, TenantDb>();

/** Tenant-bound client. Always build it from `req.tenant.id`, never from client input. */
export function tenantDb(tenantId: string): TenantDb {
  let c = cacheByTenant.get(tenantId);
  if (!c) {
    c = scoped(tenantId);
    if (cacheByTenant.size > 5000) cacheByTenant.clear();
    cacheByTenant.set(tenantId, c);
  }
  return c;
}

export const isUniqueViolation = (e: unknown) =>
  e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002';
