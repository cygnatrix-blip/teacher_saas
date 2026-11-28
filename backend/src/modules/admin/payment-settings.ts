/**
 * Owner only: how this institute gets paid (Admin → Settings → Payments).
 *   GET  /admin/payment-settings        current settings (secrets never returned) + webhook URLs
 *   PUT  /admin/payment-settings        save (omit a secret to keep the saved one)
 *   POST /admin/payment-settings/test   check gateway keys without charging anything
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { TenantPaymentSettings } from '@prisma/client';
import { isProd } from '../../config/env';
import { audit, actor } from '../../lib/audit';
import { AppError } from '../../lib/errors';
import { hitLimit } from '../../lib/cache';
import { parse } from '../../lib/validate';
import { encryptSecret } from '../../lib/secret-box';
import { onlineEnabled, testGateway, webhookUrl } from '../../services/payment-gateway.service';
import { ctx, ownerGuard } from './common';

/** name@bank — letters, digits, dot, dash, underscore before @; letters after. */
export const UPI_ID_RE = /^[a-zA-Z0-9._-]{2,256}@[a-zA-Z][a-zA-Z0-9]{1,63}$/;

const secret = z.string().trim().max(200).optional();
const saveBody = z
  .object({
    provider: z.enum(['none', 'razorpay', 'cashfree', 'mock']),
    razorpayKeyId: z.string().trim().max(100).regex(/^rzp_(live|test)_[A-Za-z0-9]+$/, 'Razorpay Key ID starts with rzp_live_ or rzp_test_').nullable().optional(),
    razorpayKeySecret: secret,
    razorpayWebhookSecret: secret,
    cashfreeAppId: z.string().trim().max(100).nullable().optional(),
    cashfreeSecret: secret,
    cashfreeSandbox: z.boolean().default(false),
    upiEnabled: z.boolean().default(false),
    upiId: z.string().trim().max(100).regex(UPI_ID_RE, 'Enter a UPI ID like yourname@okaxis').nullable().optional(),
    upiName: z.string().trim().max(100).nullable().optional(),
    upiNote: z.string().trim().max(300).nullable().optional(),
  })
  .strict();

function present(s: TenantPaymentSettings | null, tenantId: string) {
  return {
    provider: s?.provider ?? 'none',
    razorpayKeyId: s?.razorpayKeyId ?? null,
    hasRazorpayKeySecret: Boolean(s?.razorpayKeySecretEnc),
    hasRazorpayWebhookSecret: Boolean(s?.razorpayWebhookSecretEnc),
    cashfreeAppId: s?.cashfreeAppId ?? null,
    hasCashfreeSecret: Boolean(s?.cashfreeSecretEnc),
    cashfreeSandbox: s?.cashfreeSandbox ?? false,
    upiEnabled: s?.upiEnabled ?? false,
    upiId: s?.upiId ?? null,
    upiName: s?.upiName ?? null,
    upiNote: s?.upiNote ?? null,
    onlineReady: onlineEnabled(s),
    webhooks: { razorpay: webhookUrl('razorpay', tenantId), cashfree: webhookUrl('cashfree', tenantId) },
    allowTestMode: !isProd,
  };
}

export async function paymentSettingsRoutes(app: FastifyInstance) {
  app.get('/payment-settings', ownerGuard, async (req: FastifyRequest) => {
    const { db, tenant } = ctx(req);
    return { settings: present(await db.tenantPaymentSettings.findFirst({}), tenant.id) };
  });

  app.put('/payment-settings', ownerGuard, async (req: FastifyRequest) => {
    const { db, tenant, userId } = ctx(req);
    const b = parse(saveBody, req.body);
    if (b.provider === 'mock' && isProd) throw new AppError(400, 'NOT_ALLOWED', 'Test mode is not available on the live site');
    const existing = await db.tenantPaymentSettings.findFirst({});
    const data = {
      provider: b.provider,
      razorpayKeyId: b.razorpayKeyId ?? existing?.razorpayKeyId ?? null,
      cashfreeAppId: b.cashfreeAppId ?? existing?.cashfreeAppId ?? null,
      cashfreeSandbox: b.cashfreeSandbox,
      upiEnabled: b.upiEnabled,
      upiId: b.upiId ?? null,
      upiName: b.upiName ?? null,
      upiNote: b.upiNote ?? null,
      updatedByUserId: userId,
      ...(b.razorpayKeySecret ? { razorpayKeySecretEnc: encryptSecret(b.razorpayKeySecret) } : {}),
      ...(b.razorpayWebhookSecret ? { razorpayWebhookSecretEnc: encryptSecret(b.razorpayWebhookSecret) } : {}),
      ...(b.cashfreeSecret ? { cashfreeSecretEnc: encryptSecret(b.cashfreeSecret) } : {}),
    };
    if (b.upiEnabled && !data.upiId) throw new AppError(400, 'UPI_ID_REQUIRED', 'Enter your UPI ID to accept UPI payments');
    const merged = { ...existing, ...data } as TenantPaymentSettings;
    if (b.provider === 'razorpay' && !onlineEnabled(merged)) {
      throw new AppError(400, 'KEYS_REQUIRED', 'Razorpay needs the Key ID, Key Secret and Webhook Secret');
    }
    if (b.provider === 'cashfree' && !onlineEnabled(merged)) throw new AppError(400, 'KEYS_REQUIRED', 'Cashfree needs the App ID and Secret Key');
    const row = existing
      ? await db.tenantPaymentSettings.update({ where: { id: existing.id }, data })
      : await db.tenantPaymentSettings.create({ data: { ...data, tenantId: tenant.id } as never });
    // Audit without any secret.
    const p = present(row, tenant.id);
    await audit({ ...actor(req), action: 'payment_settings.update', entity: 'tenant_payment_settings', entityId: row.id, after: { ...p, webhooks: undefined } });
    return { settings: p };
  });

  app.post('/payment-settings/test', ownerGuard, async (req: FastifyRequest) => {
    const { db, tenant } = ctx(req);
    const { allowed } = await hitLimit(`pay-test:${tenant.id}`, 10, 600);
    if (!allowed) throw new AppError(429, 'RATE_LIMITED', 'Too many tests. Try again in a few minutes.');
    const s = await db.tenantPaymentSettings.findFirst({});
    if (!s) throw new AppError(409, 'NOT_SET_UP', 'Save your payment settings first');
    return testGateway(s);
  });
}
