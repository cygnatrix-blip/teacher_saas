import { Queue, type ConnectionOptions } from 'bullmq';
import { env } from '../config/env';

export const QUEUE = {
  scheduler: 'scheduler', // cron ticks that fan out
  tenant: 'tenant-tasks', // per-tenant work (isolated failures/retries)
} as const;

export type SchedulerJob = 'invoices:fanout' | 'reminders:fanout' | 'domains:poll' | 'cleanup' | 'exams:finalize' | 'emails:send' | 'drive:sync';
export type TenantJob = 'invoices:generate' | 'reminders:send';

export function redisConnection(): ConnectionOptions {
  if (!env.REDIS_URL) throw new Error('REDIS_URL is required for background jobs');
  const u = new URL(env.REDIS_URL);
  return {
    host: u.hostname,
    port: Number(u.port || 6379),
    username: u.username || undefined,
    password: u.password || undefined,
    tls: u.protocol === 'rediss:' ? {} : undefined,
    maxRetriesPerRequest: null, // required by BullMQ workers
  };
}

const defaultJobOptions = {
  attempts: 5,
  backoff: { type: 'exponential', delay: 30_000 },
  removeOnComplete: { count: 1000 },
  removeOnFail: { count: 5000 },
};

export function createQueues(connection = redisConnection()) {
  return {
    scheduler: new Queue<Record<string, never>, unknown, SchedulerJob>(QUEUE.scheduler, { connection, defaultJobOptions }),
    tenant: new Queue<{ tenantId: string; month?: string }, unknown, TenantJob>(QUEUE.tenant, { connection, defaultJobOptions }),
  };
}

const TZ = 'Asia/Kolkata';

/** Idempotent: safe to call on every worker boot. */
export async function registerSchedules(scheduler: ReturnType<typeof createQueues>['scheduler']) {
  await scheduler.upsertJobScheduler('invoices:fanout', { pattern: '30 0 1 * *', tz: TZ }, { name: 'invoices:fanout' });
  await scheduler.upsertJobScheduler('reminders:fanout', { pattern: '0 9 * * *', tz: TZ }, { name: 'reminders:fanout' });
  await scheduler.upsertJobScheduler('domains:poll', { every: 10 * 60_000 }, { name: 'domains:poll' });
  await scheduler.upsertJobScheduler('cleanup', { pattern: '0 3 * * *', tz: TZ }, { name: 'cleanup' });
  // Auto-submit exam attempts whose time ran out while the student was offline.
  await scheduler.upsertJobScheduler('exams:finalize', { every: 60_000 }, { name: 'exams:finalize' });
  // Retry emails that failed (backoff is per email; see services/email.service.ts).
  await scheduler.upsertJobScheduler('emails:send', { every: 60_000 }, { name: 'emails:send' });
  // Copy new files to institutes' Google Drives; apply server-copy decisions.
  await scheduler.upsertJobScheduler('drive:sync', { every: 5 * 60_000 }, { name: 'drive:sync' });
}
