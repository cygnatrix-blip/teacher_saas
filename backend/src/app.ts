import Fastify, { type FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import multipart from '@fastify/multipart';
import { env, isProd } from './config/env';
import { hitLimit } from './lib/cache';
import { Errors } from './lib/errors';
import errorHandler from './plugins/error-handler';
import tenantPlugin, { isAppHost, resolveTenantByHost } from './plugins/tenant';
import authPlugin from './plugins/auth';
import { authRoutes } from './modules/auth/auth.routes';
import { publicRoutes } from './modules/public/public.routes';
import { membershipRoutes } from './modules/membership/membership.routes';
import { meRoutes } from './modules/me/me.routes';
import { adminRoutes } from './modules/admin';
import { platformRoutes } from './modules/platform/platform.routes';
import { onboardingRoutes } from './modules/onboarding/onboarding.routes';
import { razorpayWebhookRoutes } from './modules/webhooks/razorpay.routes';
import { healthRoutes, internalRoutes, wellKnownRoutes } from './modules/internal/internal.routes';
import { fileRoutes } from './modules/files/file.routes';
import { driveCallbackRoutes } from './modules/integrations/drive.routes';
import { registerFrontend } from './plugins/frontend';
import { setSpaFallback } from './plugins/error-handler';

/**
 * In production the API is same-origin (proxy serves /api on every host), so CORS
 * is only exercised in dev. Allowed: configured origins, the app host(s), and
 * serving custom domains.
 */
async function originAllowed(origin: string): Promise<boolean> {
  let host: string;
  try {
    host = new URL(origin).hostname.toLowerCase();
  } catch {
    return false;
  }
  if (env.CORS_ORIGINS.includes(origin.toLowerCase()) || isAppHost(host)) return true;
  return Boolean(await resolveTenantByHost(host)); // verified/active custom domain only
}

/** Everything that runs "inside" an institute. Mounted twice, see below. */
async function tenantScopedRoutes(app: FastifyInstance) {
  await app.register(authRoutes, { prefix: '/auth' });
  await app.register(publicRoutes, { prefix: '/public' });
  await app.register(membershipRoutes, { prefix: '/membership' });
  await app.register(meRoutes, { prefix: '/me' });
  await app.register(adminRoutes, { prefix: '/admin' });
  await app.register(fileRoutes, { prefix: '/files' });
}

export async function buildApp(opts: { logger?: boolean } = {}) {
  const app = Fastify({
    trustProxy: true,
    bodyLimit: 1_000_000,
    logger:
      opts.logger === false
        ? false
        : isProd
          ? {
              level: 'info',
              redact: ['req.headers.authorization', 'req.headers.cookie', 'req.body.otp', 'req.body.password', 'req.body.refreshToken'],
            }
          : { level: 'info', transport: { target: 'pino-pretty' } },
  });

  await app.register(helmet, { contentSecurityPolicy: false });
  await app.register(cors, {
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
    allowedHeaders: ['content-type', 'authorization', 'idempotency-key'],
    origin: (origin, cb) => {
      if (!origin) return cb(null, true);
      originAllowed(origin).then((ok) => cb(null, ok), () => cb(null, false));
    },
  });

  // Uploads: one file per request; size is also enforced while streaming to disk.
  await app.register(multipart, { limits: { files: 1, fields: 5, fileSize: env.MAX_UPLOAD_MB * 1048576 } });
  await app.register(errorHandler);
  await app.register(tenantPlugin);
  await app.register(authPlugin);

  // Runs after the auth hook, so signed-in users are limited per account, not per IP.
  // A coaching centre puts a whole classroom behind one NAT IP: an IP-only limit
  // would lock everyone out during an online exam. Anonymous traffic stays per IP.
  app.addHook('onRequest', async (req, reply) => {
    if (req.url.startsWith('/healthz') || req.url.startsWith('/internal/')) return;
    const key = req.user ? `u:${req.user.id}` : `ip:${req.ip}`;
    const { allowed, retryAfter } = await hitLimit(key, env.GLOBAL_RATE_LIMIT_PER_MIN, 60);
    if (!allowed) {
      reply.header('retry-after', retryAfter);
      throw Errors.tooMany('Too many requests', { retryAfter });
    }
  });

  await app.register(healthRoutes);
  await app.register(wellKnownRoutes);
  await app.register(internalRoutes, { prefix: '/internal' });

  await app.register(
    async (v1) => {
      // 1) Custom domain (tenant from Host):   rahulclasses.in/api/v1/admin/...
      //    Main host without a tenant:          /api/v1/auth/..., /api/v1/me/teachers
      await v1.register(tenantScopedRoutes);
      // 2) Main host (tenant from path):       classora.cygnatrix.com/api/v1/t/rahulsir/admin/...
      await v1.register(tenantScopedRoutes, { prefix: '/t/:slug' });

      // Main-host only
      await v1.register(onboardingRoutes, { prefix: '/teacher-signup' });
      await v1.register(platformRoutes, { prefix: '/platform' });
      await v1.register(driveCallbackRoutes, { prefix: '/integrations' });
      await v1.register(razorpayWebhookRoutes, { prefix: '/webhooks' });
    },
    { prefix: '/api/v1' },
  );

  // Single-server hosting: this process also serves the website.
  if (env.FRONTEND_DIR) setSpaFallback(await registerFrontend(app, env.FRONTEND_DIR));

  return app;
}
