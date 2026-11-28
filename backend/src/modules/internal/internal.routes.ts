import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { prisma } from '../../lib/prisma';
import { cache } from '../../lib/cache';
import { isAppHost, normalizeHost, resolveTenantByHost } from '../../plugins/tenant';
import { pingToken } from '../../services/domain.service';

const q = z.object({ domain: z.string().trim().toLowerCase().max(253) });

/**
 * Called by Caddy before issuing an on-demand TLS certificate.
 * 200 only for our app host(s) and custom domains in status verified/active of
 * active tenants. Anything else is 404, so attackers can't make us mint certs
 * for arbitrary hostnames (and burn Let's Encrypt rate limits).
 * MUST NOT be reachable from the internet (see README: proxy blocks /internal/*).
 */
export async function internalRoutes(app: FastifyInstance) {
  app.get('/domain-check', async (req, reply) => {
    const r = q.safeParse(req.query);
    if (!r.success) return reply.status(400).send({ ok: false });
    const domain = normalizeHost(r.data.domain);
    if (isAppHost(domain)) return reply.status(200).send({ ok: true });
    const tenant = await resolveTenantByHost(domain);
    return reply.status(tenant ? 200 : 404).send({ ok: Boolean(tenant) });
  });
}

/** Public, host-agnostic endpoints. */
export async function wellKnownRoutes(app: FastifyInstance) {
  /** HTTPS probe target: proves a custom domain reaches us with a valid certificate. */
  app.get('/.well-known/classora/ping', async (req, reply) => {
    reply.header('cache-control', 'no-store');
    return { ok: true, token: pingToken(normalizeHost(req.hostname)) };
  });
}

/** Liveness + dependency check. */
export async function healthRoutes(app: FastifyInstance) {
  app.get('/healthz', async (_req, reply) => {
    const checks: Record<string, string> = {};
    try {
      await prisma.$queryRaw`SELECT 1`;
      checks.db = 'ok';
    } catch {
      checks.db = 'down';
    }
    try {
      await cache.set('healthz', '1', 5);
      checks.cache = 'ok';
    } catch {
      checks.cache = 'down';
    }
    const ok = Object.values(checks).every((v) => v === 'ok');
    return reply.status(ok ? 200 : 503).send({ ok, checks });
  });
}
