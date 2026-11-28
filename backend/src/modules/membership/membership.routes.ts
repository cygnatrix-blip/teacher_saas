import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { parse } from '../../lib/validate';
import { authenticate } from '../../plugins/auth';
import { requireTenant } from '../../plugins/tenant';
import { membershipService } from './membership.service';
import { phoneSchema } from '../../lib/phone';

// Self-service joins may only request student/parent. Staff/teacher are granted by the owner.
const joinSchema = z.object({
  role: z.enum(['student', 'parent']).default('student'),
  displayName: z.string().trim().min(1).max(120).optional(),
  /** Preferred batch (students). Must be an active public batch of this teacher. */
  batchId: z.string().uuid().optional(),
  note: z.string().trim().max(500).optional(),
  /** Contact number (not verified, never used to sign in). */
  contactPhone: phoneSchema.optional(),
});

const membershipController = {
  async join(req: FastifyRequest, reply: FastifyReply) {
    const input = parse(joinSchema, req.body);
    const { membership, created } = await membershipService.join(req.tenant!, req.db!, req.user!.id, input);
    return reply.status(created ? 201 : 200).send({ membership });
  },
};

export async function membershipRoutes(app: FastifyInstance) {
  app.post('/join', { preHandler: [authenticate, requireTenant] }, membershipController.join);
}
