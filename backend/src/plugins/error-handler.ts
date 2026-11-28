import type { FastifyError, FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import fp from 'fastify-plugin';
import { Prisma } from '@prisma/client';
import { ZodError } from 'zod';
import { AppError } from '../lib/errors';
import { isProd } from '../config/env';

type SpaFallback = (req: FastifyRequest, reply: FastifyReply) => boolean;
let spaFallback: SpaFallback | null = null;
/** When the server also serves the website, unknown page URLs get the app's index.html. */
export const setSpaFallback = (fn: SpaFallback | null) => {
  spaFallback = fn;
};

/** Every error leaves the API as { code, message, details }. */
export default fp(async (app: FastifyInstance) => {
  app.setNotFoundHandler((req, reply) => {
    if (spaFallback?.(req, reply)) return;
    reply.status(404).send({ code: 'NOT_FOUND', message: `Route ${req.method} ${req.url} not found` });
  });

  app.setErrorHandler((err: FastifyError | Error, req, reply) => {
    if (err instanceof AppError) {
      const loc = (err.details as { location?: unknown } | undefined)?.location;
      if (err.statusCode >= 300 && err.statusCode < 400 && typeof loc === 'string') reply.header('location', loc);
      return reply
        .status(err.statusCode)
        .send({ code: err.code, message: err.message, details: err.details ?? null });
    }
    if (err instanceof ZodError) {
      return reply
        .status(400)
        .send({ code: 'VALIDATION_ERROR', message: 'Request validation failed', details: err.flatten() });
    }
    if (err instanceof Prisma.PrismaClientKnownRequestError) {
      if (err.code === 'P2002') {
        return reply
          .status(409)
          .send({ code: 'CONFLICT', message: 'Duplicate value', details: err.meta ?? null });
      }
      if (err.code === 'P2025') {
        return reply.status(404).send({ code: 'NOT_FOUND', message: 'Record not found', details: null });
      }
    }
    const fe = err as FastifyError;
    if (fe.validation) {
      return reply
        .status(400)
        .send({ code: 'VALIDATION_ERROR', message: fe.message, details: fe.validation });
    }
    if (fe.statusCode && fe.statusCode < 500) {
      return reply
        .status(fe.statusCode)
        .send({ code: fe.code ?? 'BAD_REQUEST', message: fe.message, details: null });
    }

    req.log.error({ err }, 'Unhandled error');
    return reply.status(500).send({
      code: 'INTERNAL_ERROR',
      message: 'Something went wrong',
      details: isProd ? null : { message: err.message },
    });
  });
});
