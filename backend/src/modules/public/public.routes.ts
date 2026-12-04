import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { parse } from '../../lib/validate';
import { requireTenant } from '../../plugins/tenant';
import { hitLimit } from '../../lib/cache';
import { AppError } from '../../lib/errors';
import { notify } from '../../services/notify.service';
import { appManifestRoutes } from './app-manifest';
import { publicService } from './public.service';

const idParams = z.object({ id: z.string().uuid() });
const opt = (max: number) => z.string().trim().max(max).optional().transform((v) => v || null);
const enquiryBody = z.object({
  name: z.string().trim().min(2, 'Enter your name').max(120),
  phone: z.string().trim().regex(/^\+?[0-9 ()-]{8,20}$/, 'Enter a valid mobile number'),
  email: z.string().trim().toLowerCase().email().max(191).optional().or(z.literal('')).transform((v) => v || null),
  studentClass: opt(60),
  interest: opt(120),
  message: opt(1000),
  source: opt(120),
  /** Honeypot: people never fill this hidden field, bots do. */
  website: z.string().max(200).optional(),
});

const publicController = {
  site: (req: FastifyRequest) => publicService.site(req.tenant!, req.db!),
  batch: (req: FastifyRequest) => publicService.batch(req.db!, parse(idParams, req.params).id),
};

export async function publicRoutes(app: FastifyInstance) {
  app.addHook('preHandler', requireTenant);
  app.addHook('onSend', async (_req, reply) => {
    // Revalidate every time so a teacher's "Publish changes" shows up immediately.
    reply.header('cache-control', 'no-cache');
  });
  app.get('/site', publicController.site);
  await app.register(appManifestRoutes);
  app.get('/batches/:id', publicController.batch);

  /** Website enquiry form ("Book a free counselling session"). No account needed. */
  app.post('/enquiries', async (req, reply) => {
    const b = parse(enquiryBody, req.body);
    const tenantId = req.tenant!.id;
    const { allowed, retryAfter } = await hitLimit(`enquiry:${tenantId}:${req.ip}`, 5, 600);
    if (!allowed) throw new AppError(429, 'TOO_MANY_ENQUIRIES', `You already sent a few. Try again in ${Math.ceil(retryAfter / 60)} min.`);
    const { website: trap, ...data } = b;
    // The hidden "website" field is a bot trap. Browser autofill can fill it too, so never
    // throw an enquiry away: keep it as a closed, flagged enquiry the team can still see,
    // and only skip the email.
    const suspected = Boolean(trap);
    const e = await req.db!.enquiry.create({
      data: { ...data, ...(suspected ? { status: 'closed', note: 'Flagged as possible spam (hidden field was filled). Reopen it if it is real.' } : {}) } as never,
    });
    if (suspected) req.log.warn({ enquiryId: e.id, tenantId }, 'enquiry flagged as possible spam');
    else void notify.newEnquiry(tenantId, e.id);
    return reply.status(201).send({ ok: true });
  });
}
