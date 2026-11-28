import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import { AppError, Errors } from '../../lib/errors';
import { parse } from '../../lib/validate';
import { idParam, pageQuery, paginated, skipTake } from '../../lib/pagination';
import { allow, ctx, ensureBatch } from './common';

/**
 * A material is either an uploaded file (fileId → stored on our server / Google Drive,
 * opened only through permission-checked links) or an external https link.
 */
const materialBody = z
  .object({
    batchId: z.string().uuid().nullable().optional(), // null = all students
    title: z.string().trim().min(1).max(200),
    type: z.enum(['pdf', 'doc', 'ppt', 'image', 'video', 'audio', 'sheet', 'link']),
    fileId: z.string().uuid().optional(),
    fileUrl: z.string().url().max(1000).optional(),
  })
  .refine((b) => (b.type === 'link' ? Boolean(b.fileUrl) : Boolean(b.fileId)), { message: 'Upload a file, or give a link', path: ['fileId'] });
const noticeBody = z.object({
  batchId: z.string().uuid().nullable().optional(),
  title: z.string().trim().min(1).max(200),
  body: z.string().trim().min(1).max(10_000),
});
const listQuery = pageQuery.extend({ batchId: z.string().uuid().optional(), status: z.enum(['active', 'archived']).default('active') });

/** Checks the file or link and returns the columns to store. */
async function resolveSource(db: ReturnType<typeof ctx>['db'], b: { type: string; fileId?: string; fileUrl?: string }) {
  if (b.type === 'link') {
    if (!b.fileUrl?.startsWith('https://')) throw Errors.badRequest('Links must start with https://');
    return { fileId: null, fileUrl: b.fileUrl, sizeBytes: null };
  }
  const file = await db.storedFile.findUnique({ where: { id: b.fileId! } });
  if (!file || file.deletedAt || file.purpose !== 'material') throw new AppError(400, 'INVALID_FILE', 'Upload the file first');
  return { fileId: file.id, fileUrl: null, sizeBytes: file.sizeBytes };
}

const withFile = { batch: { select: { name: true } }, file: { select: { id: true, originalName: true, mimeType: true, sizeBytes: true } } } as const;

const materials = {
  async list(req: FastifyRequest) {
    const { db } = ctx(req);
    const q = parse(listQuery, req.query);
    const where: Prisma.MaterialWhereInput = { status: q.status, ...(q.batchId ? { batchId: q.batchId } : {}) };
    const [items, total] = await Promise.all([
      db.material.findMany({ where, ...skipTake(q), orderBy: { createdAt: 'desc' }, include: withFile }),
      db.material.count({ where }),
    ]);
    return paginated(items, total, q);
  },
  async create(req: FastifyRequest, reply: FastifyReply) {
    const { db } = ctx(req);
    const b = parse(materialBody, req.body);
    if (b.batchId) await ensureBatch(db, b.batchId);
    const src = await resolveSource(db, b);
    const material = await db.material.create({
      data: { batchId: b.batchId ?? null, title: b.title, type: b.type, ...src } as Prisma.MaterialUncheckedCreateInput,
      include: withFile,
    });
    return reply.status(201).send({ material });
  },
  async get(req: FastifyRequest) {
    const { id } = parse(idParam, req.params);
    const material = await req.db!.material.findUnique({ where: { id }, include: withFile });
    if (!material) throw Errors.notFound('Material');
    return { material };
  },
  async patch(req: FastifyRequest) {
    const { db } = ctx(req);
    const { id } = parse(idParam, req.params);
    const b = parse(
      z.object({ batchId: z.string().uuid().nullable().optional(), title: z.string().trim().min(1).max(200).optional() }).strict(),
      req.body,
    );
    const m = await db.material.findUnique({ where: { id } });
    if (!m) throw Errors.notFound('Material');
    if (b.batchId) await ensureBatch(db, b.batchId);
    return { material: await db.material.update({ where: { id }, data: b, include: withFile }) };
  },
  async archive(req: FastifyRequest) {
    const { id } = parse(idParam, req.params);
    const m = await req.db!.material.findUnique({ where: { id } });
    if (!m) throw Errors.notFound('Material');
    return { material: await req.db!.material.update({ where: { id }, data: { status: 'archived' } }) };
  },
};

const notices = {
  async list(req: FastifyRequest) {
    const { db } = ctx(req);
    const q = parse(listQuery, req.query);
    const where: Prisma.NoticeWhereInput = { status: q.status, ...(q.batchId ? { batchId: q.batchId } : {}) };
    const [items, total] = await Promise.all([
      db.notice.findMany({ where, ...skipTake(q), orderBy: { createdAt: 'desc' }, include: { batch: { select: { name: true } }, creator: { select: { name: true } } } }),
      db.notice.count({ where }),
    ]);
    return paginated(items, total, q);
  },
  async create(req: FastifyRequest, reply: FastifyReply) {
    const { db, userId } = ctx(req);
    const b = parse(noticeBody, req.body);
    if (b.batchId) await ensureBatch(db, b.batchId);
    const notice = await db.notice.create({ data: { ...b, createdBy: userId } as Prisma.NoticeUncheckedCreateInput });
    return reply.status(201).send({ notice });
  },
  async get(req: FastifyRequest) {
    const { id } = parse(idParam, req.params);
    const notice = await req.db!.notice.findUnique({ where: { id } });
    if (!notice) throw Errors.notFound('Notice');
    return { notice };
  },
  async patch(req: FastifyRequest) {
    const { db } = ctx(req);
    const { id } = parse(idParam, req.params);
    const b = parse(noticeBody.partial(), req.body);
    if (!(await db.notice.findUnique({ where: { id } }))) throw Errors.notFound('Notice');
    if (b.batchId) await ensureBatch(db, b.batchId);
    return { notice: await db.notice.update({ where: { id }, data: b }) };
  },
  async archive(req: FastifyRequest) {
    const { id } = parse(idParam, req.params);
    if (!(await req.db!.notice.findUnique({ where: { id } }))) throw Errors.notFound('Notice');
    return { notice: await req.db!.notice.update({ where: { id }, data: { status: 'archived' } }) };
  },
};

export async function contentRoutes(app: FastifyInstance) {
  app.get('/materials', allow('materials.manage'), materials.list);
  app.post('/materials', allow('materials.manage'), materials.create);
  app.get('/materials/:id', allow('materials.manage'), materials.get);
  app.patch('/materials/:id', allow('materials.manage'), materials.patch);
  app.delete('/materials/:id', allow('materials.manage'), materials.archive);

  app.get('/notices', allow('notices.manage'), notices.list);
  app.post('/notices', allow('notices.manage'), notices.create);
  app.get('/notices/:id', allow('notices.manage'), notices.get);
  app.patch('/notices/:id', allow('notices.manage'), notices.patch);
  app.delete('/notices/:id', allow('notices.manage'), notices.archive);
}

