/**
 * Background jobs inside the API process, for single-server hosting without Redis
 * (RUN_JOBS_IN_PROCESS=true). Same tasks and schedule as the BullMQ worker.
 *
 * Safe with one API process (Hostinger runs one). Every task is idempotent anyway:
 * invoices are unique per period, reminders and emails are de-duplicated, exam
 * finalising and Drive sync claim rows before working on them.
 */
import { todayIST } from '../lib/time';
import { activeTenantIds, cleanupExpired, finalizeExpiredAttempts, generateInvoicesForTenant, pollDomains, processEmailOutbox, remindTenant, syncDrive } from './tasks';

type Log = { info: (o: object, m: string) => void; error: (o: object, m: string) => void };

const running = new Set<string>();
async function once(name: string, log: Log, fn: () => Promise<unknown>) {
  if (running.has(name)) return; // never overlap with itself
  running.add(name);
  try {
    const r = await fn();
    log.info({ job: name, result: r }, 'job done');
  } catch (e) {
    log.error({ job: name, err: e }, 'job failed');
  } finally {
    running.delete(name);
  }
}

/** Hour of the day in India (0–23). */
const istHour = () => Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: 'numeric', hourCycle: 'h23' }).format(new Date()));

export function startInProcessJobs(log: Log) {
  const timers: NodeJS.Timeout[] = [];
  const every = (ms: number, name: string, fn: () => Promise<unknown>) => timers.push(setInterval(() => void once(name, log, fn), ms));
  const daily: Record<string, string> = {}; // job → IST date it last ran (in this process)
  const dailyAt = (hour: number, name: string, fn: () => Promise<unknown>, onlyDay?: number) =>
    every(5 * 60_000, name, async () => {
      const today = todayIST();
      if (daily[name] === today || istHour() < hour) return { skipped: true };
      if (onlyDay && Number(today.slice(8, 10)) !== onlyDay) return { skipped: true };
      daily[name] = today;
      return fn();
    });

  every(60_000, 'exams:finalize', () => finalizeExpiredAttempts());
  every(60_000, 'emails:send', () => processEmailOutbox());
  every(5 * 60_000, 'drive:sync', () => syncDrive());
  every(10 * 60_000, 'domains:poll', () => pollDomains());
  dailyAt(3, 'cleanup', () => cleanupExpired());
  dailyAt(9, 'reminders', async () => Promise.all((await activeTenantIds()).map((id) => remindTenant(id))));
  // Monthly invoices on the 1st (safe to repeat: unique per student, batch and period).
  dailyAt(0, 'invoices', async () => Promise.all((await activeTenantIds()).map((id) => generateInvoicesForTenant(id, todayIST().slice(0, 7)))), 1);

  log.info({}, 'in-process background jobs started');
  return () => timers.forEach(clearInterval);
}
