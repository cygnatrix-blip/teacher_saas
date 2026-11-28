import { z } from 'zod';
import type { Plan } from '@prisma/client';
import { prisma } from './prisma';
import { AppError } from './errors';

export const tenantSettingsSchema = z.object({
  feeDueDay: z.number().int().min(1).max(28).default(5),
  reminderDaysBefore: z.number().int().min(0).max(15).default(3),
  remindOnDueDate: z.boolean().default(true),
  reminderChannel: z.enum(['whatsapp', 'sms']).default('whatsapp'),
  autoApproveJoins: z.boolean().default(false),
  receiptPrefix: z.string().trim().max(10).regex(/^[A-Z0-9-]*$/).default('RCPT'),
  upiId: z.string().trim().max(100).optional(),
  timezone: z.literal('Asia/Kolkata').default('Asia/Kolkata'),
});
export type TenantSettings = z.infer<typeof tenantSettingsSchema>;

/** Stored JSON may be partial/old: always read through defaults. */
export function readSettings(json: unknown): TenantSettings {
  const r = tenantSettingsSchema.safeParse(json ?? {});
  return r.success ? r.data : tenantSettingsSchema.parse({});
}

export async function getTenantSettings(tenantId: string) {
  const t = await prisma.tenant.findUnique({ where: { id: tenantId }, select: { settingsJson: true } });
  return readSettings(t?.settingsJson);
}

const DEFAULT_LIMITS: Record<Plan, { maxStudents: number | null; maxBatches: number | null; customDomain: boolean; whatsappReminders: boolean; onlinePayments: boolean }> = {
  free: { maxStudents: 30, maxBatches: 3, customDomain: false, whatsappReminders: false, onlinePayments: false },
  pro: { maxStudents: 300, maxBatches: 20, customDomain: true, whatsappReminders: true, onlinePayments: true },
  premium: { maxStudents: null, maxBatches: null, customDomain: true, whatsappReminders: true, onlinePayments: true },
};

/** Plan limits come from platform_plans (editable), falling back to defaults. */
export async function planLimits(plan: Plan) {
  const p = await prisma.platformPlan.findUnique({ where: { code: plan } });
  return p
    ? { maxStudents: p.maxStudents, maxBatches: p.maxBatches, customDomain: p.customDomain, whatsappReminders: p.whatsappReminders, onlinePayments: p.onlinePayments }
    : DEFAULT_LIMITS[plan];
}

export const planDefaults = DEFAULT_LIMITS;

export function planRequired(feature: string) {
  return new AppError(402, 'PLAN_UPGRADE_REQUIRED', `Your plan does not include ${feature}. Please upgrade.`);
}
