/**
 * Direct UPI without a gateway.
 *  1. The student scans the institute's UPI QR (or taps "Pay with UPI app"), pays, and
 *     enters the 12-digit UPI transaction ID (UTR) → a pending claim.
 *  2. Staff check their bank/UPI app and press Received (→ a real payment + receipt)
 *     or Not received (with a reason the student sees).
 * A UTR can be used only once per institute. Pending claims can't add up to more than
 * what is owed. Money never passes through Classora.
 */
import type { Prisma, UpiPaymentClaim } from '@prisma/client';
import { AppError, Errors } from '../lib/errors';
import { audit } from '../lib/audit';
import { isUniqueViolation, type TenantDb } from '../lib/prisma';
import { feeService } from './fee.service';

export const UTR_RE = /^\d{12}$/;

export async function submitUpiClaim(db: TenantDb, tenantId: string, input: { invoiceId: string; membershipId: string; userId: string; amount: number; utr: string }) {
  const s = await db.tenantPaymentSettings.findFirst({});
  if (!s?.upiEnabled || !s.upiId) throw new AppError(409, 'UPI_NOT_ENABLED', 'This institute does not accept UPI payments here');
  if (!UTR_RE.test(input.utr)) throw new AppError(400, 'INVALID_UTR', 'Enter the 12-digit UPI transaction ID (UTR) from your payment app');
  const inv = await db.feeInvoice.findFirst({ where: { id: input.invoiceId, membershipId: input.membershipId } });
  if (!inv) throw Errors.notFound('Invoice');
  if (inv.status !== 'due' && inv.status !== 'partial') throw new AppError(409, 'INVOICE_NOT_PAYABLE', `This invoice is ${inv.status}`);
  // Same transaction ID twice is the clearer problem: say that first.
  if (await db.upiPaymentClaim.findFirst({ where: { utr: input.utr }, select: { id: true } })) {
    throw new AppError(409, 'UTR_ALREADY_USED', 'This transaction ID was already used. Check the number in your UPI app.');
  }
  const pending = await db.upiPaymentClaim.aggregate({ where: { invoiceId: inv.id, status: 'pending' }, _sum: { amount: true } });
  const owed = inv.amount - inv.amountPaid - (pending._sum.amount ?? 0);
  if (input.amount > owed) {
    throw new AppError(400, 'AMOUNT_EXCEEDS_DUE', owed > 0 ? `You can claim at most ₹${(owed / 100).toFixed(0)} (other payments are waiting for confirmation)` : 'Earlier payments are already waiting for confirmation', { owedPaise: owed });
  }
  try {
    const claim = await db.upiPaymentClaim.create({
      data: { invoiceId: inv.id, membershipId: input.membershipId, amount: input.amount, utr: input.utr, submittedByUserId: input.userId } as Prisma.UpiPaymentClaimUncheckedCreateInput,
    });
    await audit({ tenantId, actorUserId: input.userId, action: 'upi.claim', entity: 'upi_payment_claim', entityId: claim.id, after: { amount: claim.amount, utr: claim.utr } });
    return claim;
  } catch (e) {
    if (isUniqueViolation(e)) throw new AppError(409, 'UTR_ALREADY_USED', 'This transaction ID was already used. Check the number in your UPI app.');
    throw e;
  }
}

export async function reviewUpiClaim(
  db: TenantDb,
  tenantId: string,
  claimId: string,
  decision: { confirm: true } | { confirm: false; reason: string },
  actor: { userId: string; ip?: string },
): Promise<UpiPaymentClaim> {
  // Only one reviewer wins: flip pending → (in review) atomically.
  const claim = await db.upiPaymentClaim.findUnique({ where: { id: claimId } });
  if (!claim) throw Errors.notFound('UPI payment');
  if (claim.status !== 'pending') throw new AppError(409, 'ALREADY_REVIEWED', `Already marked ${claim.status === 'confirmed' ? 'received' : 'not received'}`);

  if (!decision.confirm) {
    const r = await db.upiPaymentClaim.updateMany({
      where: { id: claimId, status: 'pending' },
      data: { status: 'rejected', rejectReason: decision.reason, reviewedByUserId: actor.userId, reviewedAt: new Date() },
    });
    if (r.count !== 1) throw new AppError(409, 'ALREADY_REVIEWED', 'Someone else just reviewed this');
    await audit({ tenantId, actorUserId: actor.userId, ip: actor.ip, action: 'upi.reject', entity: 'upi_payment_claim', entityId: claimId, after: { reason: decision.reason } });
    return db.upiPaymentClaim.findUniqueOrThrow({ where: { id: claimId } });
  }

  // Received: record the payment (invoice row lock inside), then close the claim.
  const r = await db.upiPaymentClaim.updateMany({ where: { id: claimId, status: 'pending' }, data: { status: 'confirmed', reviewedByUserId: actor.userId, reviewedAt: new Date() } });
  if (r.count !== 1) throw new AppError(409, 'ALREADY_REVIEWED', 'Someone else just reviewed this');
  try {
    const { payment } = await feeService.recordPayment(
      db,
      tenantId,
      { invoiceId: claim.invoiceId, amount: claim.amount, method: 'upi', gatewayRef: `upi:${tenantId.slice(0, 8)}:${claim.utr}` },
      { actorUserId: actor.userId, ip: actor.ip },
    );
    return db.upiPaymentClaim.update({ where: { id: claimId }, data: { paymentId: payment?.id ?? null } });
  } catch (e) {
    // Couldn't record (e.g. the invoice was paid in cash meanwhile): put it back for a decision.
    await db.upiPaymentClaim.update({ where: { id: claimId }, data: { status: 'pending', reviewedByUserId: null, reviewedAt: null } });
    throw e;
  }
}
