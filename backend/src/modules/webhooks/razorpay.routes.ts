/**
 * Payment gateways → us. Each institute has its own gateway account, so each has its
 * own webhook address, verified with that institute's own secret:
 *   POST /api/v1/webhooks/razorpay/<tenantId>   (x-razorpay-signature)
 *   POST /api/v1/webhooks/cashfree/<tenantId>   (x-webhook-signature + x-webhook-timestamp)
 *
 * The order must be OUR payment_orders row for that tenant (never trusted from the
 * payload). Safe to receive twice: the gateway payment id is unique on payments.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { PaymentMethod } from '@prisma/client';
import { prisma, tenantDb, isUniqueViolation } from '../../lib/prisma';
import { AppError } from '../../lib/errors';
import { audit } from '../../lib/audit';
import { feeService } from '../../services/fee.service';
import { paymentSettings, verifyCashfreeSignature, verifyRazorpaySignature } from '../../services/payment-gateway.service';

declare module 'fastify' {
  interface FastifyRequest {
    rawBody?: string;
  }
}

const tenantParam = z.object({ tenantId: z.string().uuid() });

/** Record money that the gateway says arrived. */
async function applyPayment(
  req: FastifyRequest,
  tenantId: string,
  gatewayOrderId: string,
  gatewayPaymentId: string,
  amount: number,
  method: PaymentMethod,
) {
  const order = await prisma.paymentOrder.findUnique({ where: { gatewayOrderId } });
  if (!order || order.tenantId !== tenantId) return { ok: true, ignored: 'unknown order' };
  const gatewayRef = `${method}:${gatewayPaymentId}`;
  if (await prisma.payment.findUnique({ where: { gatewayRef } })) return { ok: true, duplicate: true };

  const db = tenantDb(tenantId);
  try {
    // The money is already with the institute: apply what is owed (under the invoice
    // lock) and report any excess for a refund, rather than rejecting it.
    const r = await feeService.recordPayment(db, tenantId, { invoiceId: order.invoiceId, amount, method, gatewayRef, clamp: true }, { actorUserId: null });
    if (r.excess > 0) {
      await audit({
        tenantId, actorUserId: null, action: 'payment.overpaid', entity: 'payment_order', entityId: order.id,
        after: { paid: amount, applied: amount - r.excess, excess: r.excess, gatewayPaymentId },
      });
      req.log.warn({ orderId: gatewayOrderId, excess: r.excess }, 'online payment exceeded the balance; refund needed');
    }
  } catch (e) {
    if (isUniqueViolation(e)) return { ok: true, duplicate: true }; // a parallel delivery won
    throw e; // 5xx → the gateway retries
  }
  await db.paymentOrder.update({ where: { id: order.id }, data: { status: 'paid' } });
  return { ok: true };
}

export async function razorpayWebhookRoutes(app: FastifyInstance) {
  // Signatures are computed over the exact bytes received.
  app.addContentTypeParser('application/json', { parseAs: 'string', bodyLimit: 512 * 1024 }, (req, body, done) => {
    (req as FastifyRequest).rawBody = body as string;
    try {
      done(null, JSON.parse(body as string));
    } catch (e) {
      done(e as Error, undefined);
    }
  });

  app.post('/razorpay/:tenantId', async (req: FastifyRequest, reply: FastifyReply) => {
    const { tenantId } = z.object({ tenantId: z.string().uuid() }).parse(req.params);
    const s = await paymentSettings(tenantId);
    if (!s || (s.provider !== 'razorpay' && s.provider !== 'mock')) throw new AppError(404, 'NOT_FOUND', 'Not found');
    const sig = req.headers['x-razorpay-signature'];
    if (!verifyRazorpaySignature(s, req.rawBody ?? '', typeof sig === 'string' ? sig : undefined)) {
      throw new AppError(401, 'INVALID_SIGNATURE', 'Invalid webhook signature');
    }
    const evt = req.body as { event: string; payload?: { payment?: { entity: { id: string; order_id: string; amount: number } } } };
    const p = evt.payload?.payment?.entity;
    if (!['payment.captured', 'order.paid'].includes(evt.event) || !p?.order_id) return reply.send({ ok: true, ignored: evt.event });
    return applyPayment(req, tenantId, p.order_id, p.id, p.amount, 'razorpay');
  });

  app.post('/cashfree/:tenantId', async (req: FastifyRequest, reply: FastifyReply) => {
    const { tenantId } = tenantParam.parse(req.params);
    const s = await paymentSettings(tenantId);
    if (!s || s.provider !== 'cashfree') throw new AppError(404, 'NOT_FOUND', 'Not found');
    const sig = req.headers['x-webhook-signature'];
    const ts = req.headers['x-webhook-timestamp'];
    if (!verifyCashfreeSignature(s, req.rawBody ?? '', typeof sig === 'string' ? sig : undefined, typeof ts === 'string' ? ts : undefined)) {
      throw new AppError(401, 'INVALID_SIGNATURE', 'Invalid webhook signature');
    }
    const evt = req.body as {
      type?: string;
      data?: { order?: { order_id?: string }; payment?: { cf_payment_id?: string | number; payment_amount?: number; payment_status?: string } };
    };
    const order = evt.data?.order?.order_id;
    const pay = evt.data?.payment;
    if (evt.type !== 'PAYMENT_SUCCESS_WEBHOOK' || pay?.payment_status !== 'SUCCESS' || !order || pay.cf_payment_id == null || pay.payment_amount == null) {
      return reply.send({ ok: true, ignored: evt.type ?? 'unknown' });
    }
    // Cashfree sends rupees (decimal); we keep paise.
    return applyPayment(req, tenantId, order, String(pay.cf_payment_id), Math.round(pay.payment_amount * 100), 'cashfree');
  });
}
