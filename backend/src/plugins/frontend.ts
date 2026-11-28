/**
 * Serves the built website (frontend/dist) from the API server, for hosts without a
 * separate web server (Hostinger Node.js). Same origin as the API, so no CORS.
 *   /assets/*  → long-cached (file names contain a content hash)
 *   any other non-API GET that isn't a file → index.html (the React router handles it)
 */
import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import fastifyStatic from '@fastify/static';

const API_PREFIXES = ['/api/', '/internal/', '/healthz', '/.well-known/'];

export async function registerFrontend(app: FastifyInstance, dir: string) {
  const root = path.resolve(dir);
  const index = path.join(root, 'index.html');
  if (!fs.existsSync(index)) {
    app.log.warn({ root }, 'FRONTEND_DIR has no index.html; the website is not served');
    return null;
  }
  await app.register(fastifyStatic, {
    root,
    prefix: '/',
    wildcard: true,
    index: false,
    cacheControl: false, // headers set below
    setHeaders(res, filePath) {
      if (filePath.includes(`${path.sep}assets${path.sep}`)) res.setHeader('cache-control', 'public, max-age=31536000, immutable');
      else res.setHeader('cache-control', 'no-cache');
    },
  });
  const sendIndex = (reply: FastifyReply) => reply.header('cache-control', 'no-cache').type('text/html; charset=utf-8').send(fs.createReadStream(index));
  // The static handler refuses the root folder itself, so "/" is its own route.
  app.get('/', (_req, reply) => sendIndex(reply));
  // Used by the not-found handler: SPA routes like /rahulsir/admin get index.html.
  return (req: FastifyRequest, reply: FastifyReply) => {
    const url = req.url.split('?')[0];
    if (req.method !== 'GET' || API_PREFIXES.some((p) => url.startsWith(p)) || path.extname(url)) return false;
    sendIndex(reply);
    return true;
  };
}
