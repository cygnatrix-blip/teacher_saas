import type { InvoiceStatus } from '@prisma/client';
import { randomBytes } from 'node:crypto';

/** Status after applying payments (waived invoices never change). */
export function invoiceStatusFor(amount: number, amountPaid: number, current: InvoiceStatus): InvoiceStatus {
  if (current === 'waived') return 'waived';
  if (amountPaid >= amount) return 'paid';
  if (amountPaid > 0) return 'partial';
  return 'due';
}

/** e.g. RCPT-202611-K3F9QX. Unique per tenant (DB constraint); random suffix avoids a counter row. */
export const newReceiptNo = (prefix = 'RCPT', at = new Date()) =>
  `${prefix}-${at.toISOString().slice(0, 7).replace('-', '')}-${randomBytes(4).toString('hex').toUpperCase()}`;

export const formatINR = (paise: number) =>
  new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 }).format(paise / 100);
