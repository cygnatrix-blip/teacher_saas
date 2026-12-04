/**
 * Files, mounted under /files in the tenant scope (path /api/v1/t/<slug>/files or a custom domain).
 *   POST /files?purpose=material|document|branding|question   upload (multipart, one file)
 *   POST /files/:id/link                               permission check → signed URL (30 min)
 *   GET  /files/:id/content?u&e&s[&dl=1]               the bytes (Range supported, logged)
 *   GET  /files/:id/public                             branding images only, no login
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { parse } from '../../lib/validate';
import { AppError, Errors } from '../../lib/errors';
import { audit, actor } from '../../lib/audit';
import { authenticate } from '../../plugins/auth';
import { requireTenant } from '../../plugins/tenant';
import { can, loadAccess } from '../../lib/permissions';
import { canOpen, openFile, presentFile, saveUpload, signedPath, verifySignature } from './file.service';

const idParam = z.object({ id: z.string().uuid() });
const uploadQuery = z.object({ purpose: z.enum(['material', 'document', 'branding', 'question']).default('material') });
/** Images anyone may load by their (unguessable) id: website images and question images. */
const PUBLIC_PURPOSES = new Set(['branding', 'question']);
const linkBody = z.object({ download: z.boolean().default(false) }).default({});
const contentQuery = z.object({ u: z.string().optional(), e: z.string().optional(), s: z.string().optional(), dl: z.string().optional() });

/** API base for this request: path-based (/api/v1/t/<slug>) or custom domain (/api/v1). */
const apiBase = (req: FastifyRequest) => (req.tenant!.via === 'path' ? `/api/v1/t/${req.tenant!.slug}` : '/api/v1');

function parseRange(header: string | undefined, size: number) {
  const m = header?.match(/^bytes=(\d*)-(\d*)$/);
  if (!m || (m[1] === '' && m[2] === '')) return null;
  let start = m[1] === '' ? size - Number(m[2]) : Number(m[1]);
  let end = m[1] === '' || m[2] === '' ? size - 1 : Number(m[2]);
  start = Math.max(0, start);
  end = Math.min(end, size - 1);
  return start <= end ? { start, end } : 'invalid';
}

async function sendFile(req: FastifyRequest, reply: FastifyReply, file: Parameters<typeof openFile>[0], download: boolean) {
  const range = parseRange(req.headers.range, file.sizeBytes);
  if (range === 'invalid') return reply.status(416).header('content-range', `bytes */${file.sizeBytes}`).send();
  const name = encodeURIComponent(file.originalName);
  reply
    .header('content-type', file.mimeType)
    .header('content-disposition', `${download ? 'attachment' : 'inline'}; filename*=UTF-8''${name}`)
    .header('x-content-type-options', 'nosniff')
    .header('cache-control', PUBLIC_PURPOSES.has(file.purpose) ? 'public, max-age=86400' : 'private, max-age=300')
    .header('accept-ranges', 'bytes');
  if (range) {
    reply.status(206).header('content-range', `bytes ${range.start}-${range.end}/${file.sizeBytes}`).header('content-length', range.end - range.start + 1);
    return reply.send(await openFile(file, range));
  }
  reply.header('content-length', file.sizeBytes);
  return reply.send(await openFile(file));
}

export async function fileRoutes(app: FastifyInstance) {
  app.post('/', { preHandler: [authenticate, requireTenant] }, async (req, reply) => {
    const { purpose } = parse(uploadQuery, req.query);
    const access = await loadAccess(req);
    const allowed =
      purpose === 'branding' ? access.isOwner : purpose === 'question' ? can(access, 'questions.manage') || can(access, 'exams.manage') : can(access, 'materials.manage');
    if (!allowed) {
      throw Errors.forbidden(purpose === 'branding' ? 'Only the institute owner can change the website images' : 'You don’t have permission to upload files', 'PERMISSION_DENIED');
    }
    const file = await saveUpload(req, purpose);
    await audit({ ...actor(req), action: 'file.upload', entity: 'stored_file', entityId: file.id, after: { name: file.originalName, size: file.sizeBytes, purpose } });
    return reply.status(201).send({
      file: presentFile(file),
      ...(PUBLIC_PURPOSES.has(purpose) ? { publicUrl: `${apiBase(req)}/files/${file.id}/public` } : {}),
    });
  });

  app.post('/:id/link', { preHandler: [authenticate, requireTenant] }, async (req) => {
    const { id } = parse(idParam, req.params);
    const { download } = parse(linkBody, req.body ?? {});
    const file = await req.db!.storedFile.findUnique({ where: { id } });
    if (!file || !(await canOpen(req.db!, req.tenant!.id, req.user!.id, file))) throw Errors.notFound('File');
    return { ...signedPath(apiBase(req), id, req.user!.id, download), file: presentFile(file) };
  });

  app.get('/:id/content', { preHandler: [requireTenant] }, async (req, reply) => {
    const { id } = parse(idParam, req.params);
    const q = parse(contentQuery, req.query);
    const userId = verifySignature(id, q);
    if (!userId) throw new AppError(403, 'LINK_EXPIRED', 'This link has expired. Open the file again from the app.');
    const file = await req.db!.storedFile.findUnique({ where: { id } });
    // Re-checked here too: access removed after the link was made → refused.
    if (!file || !(await canOpen(req.db!, req.tenant!.id, userId, file))) throw Errors.notFound('File');
    // One log per open (video seeks send more range requests: not logged again).
    const r = req.headers.range;
    if (!r || /^bytes=0-/.test(r)) {
      await req.db!.fileAccessLog.create({ data: { fileId: id, userId, ip: req.ip } as never }).catch(() => undefined);
    }
    return sendFile(req, reply, file, q.dl === '1');
  });

  app.get('/:id/public', { preHandler: [requireTenant] }, async (req, reply) => {
    const { id } = parse(idParam, req.params);
    const file = await req.db!.storedFile.findUnique({ where: { id } });
    if (!file || !PUBLIC_PURPOSES.has(file.purpose) || file.deletedAt) throw Errors.notFound('File');
    return sendFile(req, reply, file, false);
  });
}
