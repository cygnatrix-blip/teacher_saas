/**
 * Background worker process:  npm run worker
 * Runs separately from the API so jobs don't compete with requests.
 */
import { Worker } from 'bullmq';
import { prisma } from '../lib/prisma';
import { todayIST } from '../lib/time';
import { QUEUE, createQueues, redisConnection, registerSchedules, type SchedulerJob, type TenantJob } from './queues';
import { activeTenantIds, cleanupExpired, finalizeExpiredAttempts, generateInvoicesForTenant, pollDomains, processEmailOutbox, remindTenant, syncDrive } from './tasks';

async function main() {
  const connection = redisConnection();
  const queues = createQueues(connection);
  await registerSchedules(queues.scheduler);

  const scheduler = new Worker<unknown, unknown, SchedulerJob>(
    QUEUE.scheduler,
    async (job) => {
      switch (job.name) {
        case 'invoices:fanout':
        case 'reminders:fanout': {
          const name: TenantJob = job.name === 'invoices:fanout' ? 'invoices:generate' : 'reminders:send';
          const month = todayIST().slice(0, 7);
          const ids = await activeTenantIds();
          // jobId dedupes a re-fired tick for the same tenant/day.
          await queues.tenant.addBulk(
            ids.map((tenantId) => ({ name, data: { tenantId, month }, opts: { jobId: `${name}:${tenantId}:${todayIST()}` } })),
          );
          return { enqueued: ids.length };
        }
        case 'domains:poll':
          return pollDomains();
        case 'cleanup':
          return cleanupExpired();
        case 'exams:finalize':
          return finalizeExpiredAttempts();
        case 'emails:send':
          return processEmailOutbox();
        case 'drive:sync':
          return syncDrive();
      }
    },
    { connection, concurrency: 1 },
  );

  const tenantWorker = new Worker<{ tenantId: string; month?: string }, unknown, TenantJob>(
    QUEUE.tenant,
    async (job) =>
      job.name === 'invoices:generate'
        ? generateInvoicesForTenant(job.data.tenantId, job.data.month)
        : remindTenant(job.data.tenantId),
    { connection, concurrency: 5 },
  );

  for (const w of [scheduler, tenantWorker]) {
    w.on('completed', (job, r) => console.log(`[job] ${job.name} ${job.id} done`, JSON.stringify(r)));
    w.on('failed', (job, err) => console.error(`[job] ${job?.name} ${job?.id} failed: ${err.message}`));
  }
  console.log('Worker started');

  const shutdown = async () => {
    await Promise.allSettled([scheduler.close(), tenantWorker.close(), queues.scheduler.close(), queues.tenant.close()]);
    await prisma.$disconnect();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
