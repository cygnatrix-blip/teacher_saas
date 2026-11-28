import 'fastify';
import type { Membership } from '@prisma/client';
import type { TenantDb } from '../lib/prisma';
import type { ResolvedTenant } from '../plugins/tenant';

export interface AuthUser {
  id: string;
  isPlatformAdmin: boolean;
}

declare module 'fastify' {
  interface FastifyRequest {
    /** Resolved from the Host header. null on reserved/platform hosts. */
    tenant: ResolvedTenant | null;
    /** Tenant-scoped Prisma client; null when there is no tenant. */
    db: TenantDb | null;
    user: AuthUser | null;
    /** Set by requireMembership / requireRole. */
    membership: Membership | null;
  }
}
