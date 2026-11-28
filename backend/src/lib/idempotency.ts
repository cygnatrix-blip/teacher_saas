import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Prisma } from '@prisma/client';
import { prisma, isUniqueViolation } from './prisma';
import { sha256 } from './crypto';
import { AppError, Errors } from './errors';

const TTL_MS = 24 * 3600_000;

/**
 * Wrap a payment handler so retries with the same `Idempotency-Key` header return
 * the original response instead of charging/recording twice.
 *  - same key + same body  → replay stored response
 *  - same key + other body → 422
 *  - same key still running → 409
 */
export function idempotent(
  handler: (req: FastifyRequest, reply: FastifyReply) => Promise<{ status: number; body: unknown }>,
) {
  return async (req: FastifyRequest, reply: FastifyReply) => {
    const key = req.headers['idempotency-key'];
    if (typeof key !== 'string' || !/^[A-Za-z0-9_-]{8,100}$/.test(key)) {
      throw Errors.badRequest('Idempotency-Key header (8–100 chars) is required');
    }
    const scope = `${req.tenant?.id ?? '-'}:${req.user?.id ?? '-'}`;
    const route = `${req.method} ${req.routeOptions.url ?? req.url}`.slice(0, 120);
    const requestHash = sha256(JSON.stringify({ route, params: req.params, body: req.body ?? null }));

    let row;
    try {
      row = await prisma.idempotencyKey.create({
        data: { scope, key, route, requestHash, expiresAt: new Date(Date.now() + TTL_MS) },
      });
    } catch (e) {
      if (!isUniqueViolation(e)) throw e;
      const prev = await prisma.idempotencyKey.findUnique({ where: { scope_key: { scope, key } } });
      if (!prev) throw e;
      if (prev.requestHash !== requestHash) {
        throw new AppError(422, 'IDEMPOTENCY_KEY_REUSED', 'Idempotency-Key was used with a different request');
      }
      if (prev.responseStatus == null) {
        throw new AppError(409, 'IDEMPOTENCY_IN_PROGRESS', 'The original request is still being processed');
      }
      reply.header('idempotent-replayed', 'true');
      return reply.status(prev.responseStatus).send(prev.responseBody);
    }

    try {
      const { status, body } = await handler(req, reply);
      await prisma.idempotencyKey.update({
        where: { id: row.id },
        data: {
          responseStatus: status,
          responseBody: JSON.parse(JSON.stringify(body ?? null)) as Prisma.InputJsonValue,
        },
      });
      return reply.status(status).send(body);
    } catch (e) {
      // Failed requests may be retried with the same key.
      await prisma.idempotencyKey.delete({ where: { id: row.id } }).catch(() => undefined);
      throw e;
    }
  };
}
