import { execFileSync } from 'node:child_process';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import { buildApp } from './app';
import { env } from './config/env';
import { cache } from './lib/cache';
import { prisma } from './lib/prisma';
import { startInProcessJobs } from './jobs/inprocess';

/** Apply pending migrations (MIGRATE_ON_START): hosts without a shell can't run them by hand. */
function migrate() {
  const backendDir = path.resolve(__dirname, '..');
  const prismaBin = path.join(backendDir, 'node_modules', 'prisma', 'build', 'index.js');
  execFileSync(process.execPath, [prismaBin, 'migrate', 'deploy', '--schema', path.join(backendDir, 'prisma', 'schema.prisma')], {
    stdio: 'inherit',
    env: process.env,
  });
}

/** Create the first super admin from BOOTSTRAP_ADMIN_* if no such admin exists yet. Never changes an existing password. */
async function bootstrapAdmin(log: { info: (o: object, m: string) => void; warn: (o: object, m: string) => void }) {
  const email = env.BOOTSTRAP_ADMIN_EMAIL.trim().toLowerCase();
  const password = env.BOOTSTRAP_ADMIN_PASSWORD;
  if (!email || !password) return;
  if (password.length < 12 || !/[A-Za-z]/.test(password) || !/\d/.test(password)) {
    log.warn({}, 'BOOTSTRAP_ADMIN_PASSWORD is too weak (12+ characters with letters and digits); no admin created');
    return;
  }
  const existing = await prisma.user.findUnique({ where: { email } });
  if (existing?.isPlatformAdmin) return;
  if (existing) {
    await prisma.user.update({ where: { id: existing.id }, data: { isPlatformAdmin: true } });
    log.info({ email }, 'existing user promoted to super admin');
    return;
  }
  await prisma.user.create({
    data: { email, name: 'Platform Admin', isPlatformAdmin: true, emailVerifiedAt: new Date(), passwordHash: await bcrypt.hash(password, 12) },
  });
  log.info({ email }, 'super admin created; remove BOOTSTRAP_ADMIN_* from the environment');
}

async function main() {
  if (env.MIGRATE_ON_START) migrate();
  const app = await buildApp();
  await bootstrapAdmin(app.log);
  const stopJobs = env.RUN_JOBS_IN_PROCESS ? startInProcessJobs(app.log) : () => undefined;

  const shutdown = async (signal: string) => {
    app.log.info(`${signal} received, shutting down`);
    stopJobs();
    await app.close();
    await Promise.allSettled([prisma.$disconnect(), cache.close()]);
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('unhandledRejection', (e) => app.log.error({ err: e }, 'unhandled promise rejection'));

  await app.listen({ port: env.PORT, host: '0.0.0.0' });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
