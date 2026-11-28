/**
 * Email outbox: every email is written to email_outbox first, then delivered.
 *  - Requests never wait for SMTP: delivery starts right after the row is written.
 *  - Failures are retried with backoff (1, 2, 4, 8 min) by the `emails:send` job.
 *  - `dedupeKey` makes the same notification idempotent (a double click sends once).
 *  - Institute emails go ONLY through that institute's own SMTP. If it isn't set up
 *    (or is turned off) they are not sent at all: students never get mail from Classora.
 *
 * Cross-tenant reads here are deliberate (the job scans the whole outbox); tenant
 * settings are always loaded for the row's own tenantId.
 */
import type { EmailOutbox, TenantEmailSettings } from '@prisma/client';
import { prisma, isUniqueViolation } from '../lib/prisma';
import { decryptSecret } from '../lib/secret-box';
import { assertSafeSmtpHost, friendlySmtpError, platformSender, tenantSender, type Sender } from '../lib/email/mailer';
import type { RenderedEmail } from '../lib/email/templates';

export const MAX_EMAIL_ATTEMPTS = 5;
const STUCK_AFTER_MS = 10 * 60_000;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export interface EnqueueInput {
  tenantId: string | null;
  transport: 'platform' | 'tenant';
  to: string | null | undefined;
  toName?: string | null;
  template: string;
  email: RenderedEmail;
  dedupeKey?: string;
}

/** Institute email is set up and switched on. */
export async function tenantEmailEnabled(tenantId: string) {
  const s = await prisma.tenantEmailSettings.findUnique({ where: { tenantId }, select: { enabled: true } });
  return Boolean(s?.enabled);
}

/**
 * Queue one email and start delivering it in the background.
 * Returns null when there is nothing to do (no address, no sender, duplicate).
 */
export async function enqueueEmail(input: EnqueueInput): Promise<EmailOutbox | null> {
  const to = input.to?.trim().toLowerCase();
  if (!to || !EMAIL_RE.test(to)) return null;
  if (input.transport === 'platform' && !platformSender()) return null;
  if (input.transport === 'tenant' && (!input.tenantId || !(await tenantEmailEnabled(input.tenantId)))) return null;
  try {
    const row = await prisma.emailOutbox.create({
      data: {
        tenantId: input.tenantId,
        transport: input.transport,
        toEmail: to,
        toName: input.toName?.slice(0, 120) ?? null,
        subject: input.email.subject.slice(0, 200),
        html: input.email.html,
        text: input.email.text,
        template: input.template,
        dedupeKey: input.dedupeKey?.slice(0, 191) ?? null,
      },
    });
    setImmediate(() => void deliverEmail(row.id).catch(() => undefined));
    return row;
  } catch (e) {
    if (isUniqueViolation(e)) return null; // already queued/sent
    throw e;
  }
}

/** Queue many (e.g. every student of an exam). Never throws for one bad address. */
export async function enqueueEmails(items: EnqueueInput[]) {
  let queued = 0;
  for (const i of items) if (await enqueueEmail(i).catch(() => null)) queued++;
  return queued;
}

export function smtpConfigFrom(s: TenantEmailSettings) {
  return {
    host: s.host,
    port: s.port,
    secure: s.secure,
    username: s.username,
    password: decryptSecret(s.passwordEnc),
    fromName: s.fromName,
    fromEmail: s.fromEmail,
    replyTo: s.replyTo,
  };
}

async function senderFor(row: EmailOutbox): Promise<Sender | { skip: string }> {
  if (row.transport === 'platform') return platformSender() ?? { skip: 'Platform email is not configured' };
  if (!row.tenantId) return { skip: 'No institute' };
  const s = await prisma.tenantEmailSettings.findUnique({ where: { tenantId: row.tenantId } });
  if (!s || !s.enabled) return { skip: 'Institute email is not set up or is turned off' };
  await assertSafeSmtpHost(s.host, s.port); // re-checked at send time (DNS can change)
  return tenantSender(smtpConfigFrom(s));
}

/** Deliver one row. Safe to call concurrently: only one caller can claim it. */
export async function deliverEmail(id: string) {
  const claimed = await prisma.emailOutbox.updateMany({
    where: { id, status: { in: ['queued', 'failed'] }, attempts: { lt: MAX_EMAIL_ATTEMPTS } },
    data: { status: 'sending', attempts: { increment: 1 } },
  });
  if (claimed.count !== 1) return;
  const row = await prisma.emailOutbox.findUniqueOrThrow({ where: { id } });
  try {
    const sender = await senderFor(row);
    if ('skip' in sender) {
      await prisma.emailOutbox.update({ where: { id }, data: { status: 'skipped', lastError: sender.skip } });
      return;
    }
    const r = await sender.send({ to: row.toEmail, toName: row.toName, subject: row.subject, html: row.html, text: row.text });
    await prisma.emailOutbox.update({ where: { id }, data: { status: 'sent', sentAt: new Date(), providerRef: r.messageId.slice(0, 191), lastError: null } });
  } catch (e) {
    const backoffMin = 2 ** (row.attempts - 1); // 1, 2, 4, 8 …
    await prisma.emailOutbox.update({
      where: { id },
      data: { status: 'failed', lastError: friendlySmtpError(e).slice(0, 500), nextAttemptAt: new Date(Date.now() + backoffMin * 60_000) },
    });
  }
}

/** Job: retry failed/queued emails that are due, and rescue rows stuck in "sending". */
export async function processEmailOutbox(limit = 100) {
  await prisma.emailOutbox.updateMany({
    where: { status: 'sending', updatedAt: { lt: new Date(Date.now() - STUCK_AFTER_MS) } },
    data: { status: 'failed', lastError: 'Interrupted while sending' },
  });
  const due = await prisma.emailOutbox.findMany({
    where: { status: { in: ['queued', 'failed'] }, attempts: { lt: MAX_EMAIL_ATTEMPTS }, nextAttemptAt: { lte: new Date() } },
    orderBy: { nextAttemptAt: 'asc' },
    take: limit,
    select: { id: true },
  });
  for (const r of due) await deliverEmail(r.id);
  return { processed: due.length };
}
