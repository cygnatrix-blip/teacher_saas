/**
 * Run a job once without Redis/BullMQ (dev, cron fallback, debugging):
 *   npm run job -- invoices [YYYY-MM]
 *   npm run job -- reminders
 *   npm run job -- domains
 *   npm run job -- cleanup
 *   npm run job -- exams        (auto-submit expired exam attempts)
 *   npm run job -- emails       (retry queued/failed emails)
 *   npm run job -- drive        (copy files to Google Drive, apply server-copy decisions)
 */
import { prisma } from '../lib/prisma';
import { activeTenantIds, cleanupExpired, finalizeExpiredAttempts, generateInvoicesForTenant, pollDomains, processEmailOutbox, remindTenant, syncDrive } from './tasks';

async function main() {
  const [name, arg] = process.argv.slice(2);
  let result: unknown;
  switch (name) {
    case 'invoices':
      result = await Promise.all((await activeTenantIds()).map((id) => generateInvoicesForTenant(id, arg)));
      break;
    case 'reminders':
      result = await Promise.all((await activeTenantIds()).map((id) => remindTenant(id)));
      break;
    case 'domains':
      result = await pollDomains();
      break;
    case 'cleanup':
      result = await cleanupExpired();
      break;
    case 'exams':
      result = await finalizeExpiredAttempts();
      break;
    case 'emails':
      result = await processEmailOutbox();
      break;
    case 'drive':
      result = await syncDrive();
      break;
    default:
      throw new Error('Usage: job <invoices [YYYY-MM] | reminders | domains | cleanup | exams | emails | drive>');
  }
  console.log(JSON.stringify(result, null, 2));
}

main()
  .catch((e) => {
    console.error(e.message);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
