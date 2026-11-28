/**
 * Each institute's OWN payment gateway. Money goes straight from the student to the
 * institute's Razorpay / Cashfree account; Classora never holds it.
 *
 *   razorpay  orders API + Checkout.js; webhook signed with the institute's webhook secret
 *   cashfree  PG orders API (2023-08-01) + Cashfree JS checkout; webhook signed with the app secret
 *   mock      development/tests only (refused in production)
 *
 * Webhooks: POST /api/v1/webhooks/{razorpay|cashfree}/<tenantId>, shown to the owner in
 * Settings → Payments to paste into their gateway dashboard.
 */
import crypto from 'node:crypto';
import type { TenantPaymentSettings } from '@prisma/client';
import { env, isProd } from '../config/env';
import { AppError } from '../lib/errors';
import { prisma } from '../lib/prisma';
import { decryptSecret } from '../lib/secret-box';

let pfetch: typeof fetch = (...a) => fetch(...a);
/** Tests only. */
export const setPaymentFetch = (f: typeof fetch) => {
  pfetch = f;
};

export const webhookUrl = (provider: 'razorpay' | 'cashfree', tenantId: string) => `${env.APP_URL}/api/v1/webhooks/${provider}/${tenantId}`;

const CASHFREE_VERSION = '2023-08-01';
const cashfreeBase = (sandbox: boolean) => (sandbox ? 'https://sandbox.cashfree.com/pg' : 'https://api.cashfree.com/pg');

export interface Checkout {
  provider: 'razorpay' | 'cashfree' | 'mock';
  orderId: string;
  amount: number; // paise
  /** razorpay */
  keyId?: string;
  /** cashfree */
  paymentSessionId?: string;
  mode?: 'sandbox' | 'production';
}

export async function paymentSettings(tenantId: string) {
  return prisma.tenantPaymentSettings.findUnique({ where: { tenantId } });
}

export const onlineEnabled = (s: TenantPaymentSettings | null) =>
  Boolean(
    s &&
      ((s.provider === 'razorpay' && s.razorpayKeyId && s.razorpayKeySecretEnc && s.razorpayWebhookSecretEnc) ||
        (s.provider === 'cashfree' && s.cashfreeAppId && s.cashfreeSecretEnc) ||
        (s.provider === 'mock' && !isProd)),
  );

const timeoutSignal = () => AbortSignal.timeout(20_000);

/** Create an order for `amount` paise on the institute's gateway. */
export async function createGatewayOrder(
  s: TenantPaymentSettings,
  o: { amount: number; invoiceId: string; customer: { id: string; name: string; email: string | null; phone: string | null }; returnUrl: string; notifyUrl: string },
): Promise<Checkout> {
  if (s.provider === 'mock') {
    if (isProd) throw new AppError(409, 'ONLINE_PAYMENTS_DISABLED', 'Online payment is not set up');
    return { provider: 'mock', orderId: `order_mock_${crypto.randomBytes(8).toString('hex')}`, amount: o.amount };
  }
  if (s.provider === 'razorpay') {
    const auth = Buffer.from(`${s.razorpayKeyId}:${decryptSecret(s.razorpayKeySecretEnc!)}`).toString('base64');
    const res = await pfetch('https://api.razorpay.com/v1/orders', {
      method: 'POST',
      headers: { authorization: `Basic ${auth}`, 'content-type': 'application/json' },
      body: JSON.stringify({ amount: o.amount, currency: 'INR', receipt: o.invoiceId.slice(0, 40), notes: { invoiceId: o.invoiceId } }),
      signal: timeoutSignal(),
    });
    const body = (await res.json().catch(() => ({}))) as { id?: string; error?: { description?: string } };
    if (!res.ok || !body.id) throw new AppError(502, 'GATEWAY_ERROR', body.error?.description ?? 'Razorpay could not start the payment. Try again.');
    return { provider: 'razorpay', orderId: body.id, amount: o.amount, keyId: s.razorpayKeyId! };
  }
  if (s.provider === 'cashfree') {
    const orderId = `cls_${crypto.randomUUID().replace(/-/g, '')}`.slice(0, 45);
    const res = await pfetch(`${cashfreeBase(s.cashfreeSandbox)}/orders`, {
      method: 'POST',
      headers: {
        'x-client-id': s.cashfreeAppId!,
        'x-client-secret': decryptSecret(s.cashfreeSecretEnc!),
        'x-api-version': CASHFREE_VERSION,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        order_id: orderId,
        order_amount: Number((o.amount / 100).toFixed(2)),
        order_currency: 'INR',
        customer_details: {
          customer_id: o.customer.id.replace(/-/g, '').slice(0, 50),
          customer_name: o.customer.name.slice(0, 100) || 'Student',
          ...(o.customer.email ? { customer_email: o.customer.email } : {}),
          // Cashfree requires a phone; the institute's contact number is used when the student has none.
          customer_phone: (o.customer.phone ?? '').replace(/^\+91/, '') || '9999999999',
        },
        order_meta: { return_url: o.returnUrl, notify_url: o.notifyUrl },
        order_tags: { invoiceId: o.invoiceId },
      }),
      signal: timeoutSignal(),
    });
    const body = (await res.json().catch(() => ({}))) as { order_id?: string; payment_session_id?: string; message?: string };
    if (!res.ok || !body.payment_session_id) throw new AppError(502, 'GATEWAY_ERROR', body.message ?? 'Cashfree could not start the payment. Try again.');
    return { provider: 'cashfree', orderId: body.order_id ?? orderId, amount: o.amount, paymentSessionId: body.payment_session_id, mode: s.cashfreeSandbox ? 'sandbox' : 'production' };
  }
  throw new AppError(409, 'ONLINE_PAYMENTS_DISABLED', 'This institute does not accept online payments. Pay by UPI or at the institute.');
}

/** "Test connection" in Settings → Payments: checks the keys without charging anything. */
export async function testGateway(s: TenantPaymentSettings): Promise<{ ok: boolean; message: string }> {
  try {
    if (s.provider === 'razorpay') {
      const auth = Buffer.from(`${s.razorpayKeyId}:${decryptSecret(s.razorpayKeySecretEnc!)}`).toString('base64');
      const res = await pfetch('https://api.razorpay.com/v1/orders?count=1', { headers: { authorization: `Basic ${auth}` }, signal: timeoutSignal() });
      return res.ok ? { ok: true, message: 'Razorpay accepted your keys.' } : { ok: false, message: res.status === 401 ? 'Razorpay rejected the Key ID or Key Secret.' : `Razorpay answered ${res.status}.` };
    }
    if (s.provider === 'cashfree') {
      const res = await pfetch(`${cashfreeBase(s.cashfreeSandbox)}/orders/classora_connection_test`, {
        headers: { 'x-client-id': s.cashfreeAppId!, 'x-client-secret': decryptSecret(s.cashfreeSecretEnc!), 'x-api-version': CASHFREE_VERSION },
        signal: timeoutSignal(),
      });
      // 404 = keys accepted (the test order just doesn't exist); 401 = wrong keys
      if (res.status === 401 || res.status === 403) return { ok: false, message: 'Cashfree rejected the App ID or Secret Key. Check also Test vs Live mode.' };
      return { ok: true, message: 'Cashfree accepted your keys.' };
    }
    if (s.provider === 'mock') return { ok: true, message: 'Test mode (no real money).' };
    return { ok: false, message: 'Choose Razorpay or Cashfree first.' };
  } catch {
    return { ok: false, message: 'Could not reach the payment gateway. Try again.' };
  }
}

// ── Webhook signatures ──────────────────────────────────────────────────
const safeEq = (a: string, b: string) => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

export function verifyRazorpaySignature(s: TenantPaymentSettings, rawBody: string, signature: string | undefined) {
  if (!signature || !s.razorpayWebhookSecretEnc) return false;
  const expected = crypto.createHmac('sha256', decryptSecret(s.razorpayWebhookSecretEnc)).update(rawBody).digest('hex');
  return safeEq(expected, signature);
}

/** Cashfree: base64(HMAC-SHA256(timestamp + rawBody, secretKey)); timestamps older than 10 min refused (replay). */
export function verifyCashfreeSignature(s: TenantPaymentSettings, rawBody: string, signature: string | undefined, timestamp: string | undefined) {
  if (!signature || !timestamp || !s.cashfreeSecretEnc) return false;
  const ts = Number(timestamp);
  const ms = ts > 1e12 ? ts : ts * 1000;
  if (!Number.isFinite(ms) || Math.abs(Date.now() - ms) > 10 * 60_000) return false;
  const expected = crypto.createHmac('sha256', decryptSecret(s.cashfreeSecretEnc)).update(timestamp + rawBody).digest('base64');
  return safeEq(expected, signature);
}
