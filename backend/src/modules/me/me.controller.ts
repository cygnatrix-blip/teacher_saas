import type { FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { parse } from '../../lib/validate';
import { monthOnly } from '../../lib/pagination';
import { todayIST } from '../../lib/time';
import { authService } from '../auth/auth.service';
import { meService, resolveStudent } from './me.service';
import { submitUpiClaim } from '../../services/upi-claim.service';

const studentQuery = z.object({ studentId: z.string().uuid().optional() });
const attendanceQuery = studentQuery.extend({ month: monthOnly.optional() });
const profileBody = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    email: z.string().trim().toLowerCase().email().max(191).nullable().optional(),
    avatarUrl: z.string().url().max(500).nullable().optional(),
    displayName: z.string().trim().min(1).max(120).optional(),
  })
  .strict();
const payParams = z.object({ invoiceId: z.string().uuid() });
const upiClaimBody = z.object({
  amount: z.number().int().positive().max(100_000_000), // paise
  utr: z.string().trim().transform((v) => v.replace(/\s+/g, '')),
});

const student = (req: FastifyRequest) =>
  resolveStudent(req.db!, req.membership!, parse(studentQuery.passthrough(), req.query).studentId);

export const meController = {
  dashboard: async (req: FastifyRequest) => meService.dashboard(req.db!, await student(req)),
  attendance: async (req: FastifyRequest) => {
    const q = parse(attendanceQuery, req.query);
    return meService.attendance(req.db!, await student(req), q.month ?? todayIST().slice(0, 7));
  },
  fees: async (req: FastifyRequest) => meService.fees(req.db!, await student(req), req.tenant!),
  upiClaim: async (req: FastifyRequest, reply: FastifyReply) => {
    const { invoiceId } = parse(payParams, req.params);
    const b = parse(upiClaimBody, req.body);
    const s = await student(req);
    const claim = await submitUpiClaim(req.db!, req.tenant!.id, { invoiceId, membershipId: s.id, userId: req.user!.id, amount: b.amount, utr: b.utr });
    return reply.status(201).send({ claim });
  },
  tests: async (req: FastifyRequest) => ({ items: await meService.tests(req.db!, await student(req)) }),
  materials: async (req: FastifyRequest) => ({ items: await meService.materials(req.db!, await student(req)) }),
  notices: async (req: FastifyRequest) => ({ items: await meService.notices(req.db!, await student(req)) }),

  profile: async (req: FastifyRequest) => {
    const body = parse(profileBody, req.body);
    let membership = null;
    if (req.db && req.tenant) {
      membership = await req.db.membership.findUnique({
        where: { tenantId_userId: { tenantId: req.tenant.id, userId: req.user!.id } },
      });
    }
    return meService.updateProfile(req.db, req.user!.id, membership, body);
  },

  children: async (req: FastifyRequest) => ({ items: await meService.children(req.db, req.user!.id) }),

  /** Same data as /auth/me "tenants": the caller's own teachers only. */
  teachers: async (req: FastifyRequest) => ({ items: (await authService.me(req.user!.id, null, null)).tenants }),

  pay: async (req: FastifyRequest) => {
    const { invoiceId } = parse(payParams, req.params);
    const s = await student(req);
    const body = await meService.createPaymentOrder(req.tenant!, req.db!, s, invoiceId, req.user!.id);
    return { status: 201, body };
  },
};
