import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { parse } from '../../lib/validate';
import { requireTenant } from '../../plugins/tenant';
import { publicService } from './public.service';

const idParams = z.object({ id: z.string().uuid() });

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
  app.get('/batches/:id', publicController.batch);
}
