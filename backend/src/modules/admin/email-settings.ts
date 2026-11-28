/**
 * Owner only: the institute's own SMTP account (Admin → Settings → Email).
 * Used for emails to this institute's students and staff. Classora's platform
 * account is never used for them.
 *
 *   GET    /admin/email-settings          current settings (password never returned)
 *   PUT    /admin/email-settings          save (omit password to keep the saved one)
 *   POST   /admin/email-settings/test     connect + send a test email now
 *   DELETE /admin/email-settings          remove
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { AppError, Errors } from '../../lib/errors';
import { audit, actor } from '../../lib/audit';
import { hitLimit } from '../../lib/cache';
import { parse } from '../../lib/validate';
import { encryptSecret } from '../../lib/secret-box';
import { prisma } from '../../lib/prisma';
import { assertSafeSmtpHost, friendlySmtpError, tenantSender } from '../../lib/email/mailer';
import { tenantEmails } from '../../lib/email/templates';
import { smtpConfigFrom } from '../../services/email.service';
import { ctx, ownerGuard } from './common';

/** Common providers, so most teachers only type their email and app password. */
export const SMTP_PRESETS = [
  { key: 'gmail', label: 'Gmail / Google Workspace', host: 'smtp.gmail.com', port: 465, secure: true, help: 'Turn on 2-step verification, then create an App Password (Google account → Security → App passwords).' },
  { key: 'outlook', label: 'Outlook / Microsoft 365', host: 'smtp.office365.com', port: 587, secure: false, help: 'Your admin may need to allow “Authenticated SMTP” for the mailbox.' },
  { key: 'zoho', label: 'Zoho Mail (India)', host: 'smtp.zoho.in', port: 465, secure: true, help: 'Use an app-specific password if 2-factor is on.' },
  { key: 'hostinger', label: 'Hostinger email', host: 'smtp.hostinger.com', port: 465, secure: true, help: 'Use the mailbox address and its password.' },
  { key: 'custom', label: 'Other (custom)', host: '', port: 587, secure: false, help: 'Ask your email provider for the SMTP server, port and security.' },
];

const email = z.string().trim().toLowerCase().email().max(191);
const saveBody = z
  .object({
    enabled: z.boolean().default(true),
    host: z.string().trim().min(3).max(253).regex(/^[a-zA-Z0-9.-]+$/, 'Server name looks wrong'),
    port: z.number().int(),
    secure: z.boolean(),
    username: z.string().trim().min(1).max(191),
    /** Omit (or send empty) to keep the saved password. */
    password: z.string().max(500).optional(),
    fromName: z.string().trim().min(1).max(120),
    fromEmail: email,
    replyTo: email.nullable().optional(),
  })
  .strict();
const testBody = z.object({ to: email });

type Row = NonNullable<Awaited<ReturnType<typeof prisma.tenantEmailSettings.findUnique>>>;
const present = (s: Row | null) =>
  s
    ? {
        configured: true,
        enabled: s.enabled,
        host: s.host,
        port: s.port,
        secure: s.secure,
        username: s.username,
        hasPassword: Boolean(s.passwordEnc),
        fromName: s.fromName,
        fromEmail: s.fromEmail,
        replyTo: s.replyTo,
        lastTestAt: s.lastTestAt,
        lastTestOk: s.lastTestOk,
        lastError: s.lastError,
        updatedAt: s.updatedAt,
      }
    : { configured: false };

const settings = {
  async get(req: FastifyRequest) {
    const { db } = ctx(req);
    const row = await db.tenantEmailSettings.findFirst({});
    return { settings: present(row), presets: SMTP_PRESETS };
  },

  async save(req: FastifyRequest) {
    const { db, tenant, userId } = ctx(req);
    const b = parse(saveBody, req.body);
    await assertSafeSmtpHost(b.host, b.port);
    const existing = await db.tenantEmailSettings.findFirst({});
    // Gmail shows app passwords as "abcd efgh ijkl mnop": spaces are not part of it.
    // Other providers' passwords are kept exactly as typed.
    const isGmail = /(^|\.)gmail\.com$|(^|\.)googlemail\.com$/.test(b.host.toLowerCase());
    const password = b.password?.trim() ? (isGmail ? b.password.replace(/\s+/g, '') : b.password) : null;
    if (!password && !existing) throw new AppError(400, 'PASSWORD_REQUIRED', 'Enter the email password (or app password)');
    const data = {
      enabled: b.enabled,
      host: b.host.toLowerCase(),
      port: b.port,
      secure: b.secure,
      username: b.username,
      fromName: b.fromName,
      fromEmail: b.fromEmail,
      replyTo: b.replyTo ?? null,
      updatedByUserId: userId,
      // Changed connection details → the old test result no longer applies.
      lastTestOk: null,
      lastTestAt: null,
      lastError: null,
      ...(password ? { passwordEnc: encryptSecret(password) } : {}),
    };
    const row = existing
      ? await db.tenantEmailSettings.update({ where: { id: existing.id }, data })
      : await db.tenantEmailSettings.create({ data: { ...data, passwordEnc: data.passwordEnc!, tenantId: tenant.id } });
    // Audit without the secret.
    await audit({ ...actor(req), action: existing ? 'email_settings.update' : 'email_settings.create', entity: 'tenant_email_settings', entityId: row.id, after: { ...present(row), passwordChanged: Boolean(password) } });
    return { settings: present(row) };
  },

  /** Sends right away (not via the outbox) so the owner sees the real result. */
  async test(req: FastifyRequest) {
    const { db, tenant } = ctx(req);
    const { to } = parse(testBody, req.body);
    const { allowed, retryAfter } = await hitLimit(`smtp-test:${tenant.id}`, 5, 600);
    if (!allowed) throw Errors.tooMany('Too many test emails. Try again in a few minutes.', { retryAfter });
    const row = await db.tenantEmailSettings.findFirst({});
    if (!row) throw new AppError(409, 'EMAIL_NOT_SET_UP', 'Save your email settings first');
    await assertSafeSmtpHost(row.host, row.port);
    const sender = tenantSender(smtpConfigFrom(row));
    try {
      await sender.verify();
      await sender.send({ to, ...tenantEmails.test({ institute: tenant.name }) });
      await db.tenantEmailSettings.update({ where: { id: row.id }, data: { lastTestAt: new Date(), lastTestOk: true, lastError: null } });
      return { ok: true, sentTo: to, from: sender.from };
    } catch (e) {
      const message = friendlySmtpError(e);
      await db.tenantEmailSettings.update({ where: { id: row.id }, data: { lastTestAt: new Date(), lastTestOk: false, lastError: message.slice(0, 500) } });
      throw new AppError(502, 'SMTP_TEST_FAILED', message);
    }
  },

  async remove(req: FastifyRequest, reply: FastifyReply) {
    const { db } = ctx(req);
    const row = await db.tenantEmailSettings.findFirst({});
    if (row) {
      await db.tenantEmailSettings.deleteMany({});
      await audit({ ...actor(req), action: 'email_settings.delete', entity: 'tenant_email_settings', entityId: row.id });
    }
    return reply.status(204).send();
  },
};

export async function emailSettingsRoutes(app: FastifyInstance) {
  app.get('/email-settings', ownerGuard, settings.get);
  app.put('/email-settings', ownerGuard, settings.save);
  app.post('/email-settings/test', ownerGuard, settings.test);
  app.delete('/email-settings', ownerGuard, settings.remove);
}
