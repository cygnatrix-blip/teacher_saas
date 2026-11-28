/**
 * Question bank, mounted under /admin. Shared by the whole institute.
 *   Read (pick into exams):   questions.manage OR exams.manage
 *   Write / bulk upload:      questions.manage  (question setters, teachers, owner)
 *
 *   GET    /admin/question-bank                 search + filters, paginated
 *   GET    /admin/question-bank/facets          subjects → chapters with counts
 *   GET    /admin/question-bank/template.csv    bulk-upload template
 *   POST   /admin/question-bank                 add one
 *   POST   /admin/question-bank/import          CSV upload (dryRun = validate + preview)
 *   GET    /admin/question-bank/:id
 *   PUT    /admin/question-bank/:id             edit (exams keep their own copy)
 *   DELETE /admin/question-bank/:id             archive
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { parse } from '../../lib/validate';
import { audit, actor } from '../../lib/audit';
import { AppError, Errors } from '../../lib/errors';
import { idParam, pageQuery, paginated, skipTake } from '../../lib/pagination';
import type { TenantDb } from '../../lib/prisma';
import { allow, ctx } from '../admin/common';
import { presentQuestionForTeacher } from './exam.service';
import { csvUpload, questionInput, toQuestionData, type QuestionInput } from './exam.schemas';
import { bankMeta, parseQuestionCsv, templateCsv, type BankMeta } from './question-import';

const listQuery = pageQuery.extend({
  search: z.string().trim().max(100).optional(),
  subject: z.string().trim().max(120).optional(),
  chapter: z.string().trim().max(160).optional(),
  type: z.enum(['single_choice', 'multiple_choice', 'true_false', 'numeric', 'short_text', 'descriptive']).optional(),
  difficulty: z.enum(['easy', 'medium', 'hard']).optional(),
  /** Hide questions already in this exam (when picking). */
  notInExam: z.string().uuid().optional(),
});

/** A bank item = a question + where it lives in the syllabus. */
const itemBody = z.intersection(questionInput, bankMeta);

const json = (v: unknown) => (v == null ? Prisma.DbNull : (v as Prisma.InputJsonValue));
const clean = (s: string | null | undefined) => (s?.trim() ? s.trim() : null);

function rowData(q: QuestionInput, meta: BankMeta) {
  const d = toQuestionData(q);
  return {
    type: d.type,
    text: d.text,
    imageUrl: d.imageUrl,
    marks: d.marks,
    negativeMarks: d.negativeMarks,
    explanation: d.explanation,
    options: json(d.options),
    answerKey: json(d.answerKey),
    subject: clean(meta.subject),
    chapter: clean(meta.chapter),
    difficulty: meta.difficulty ?? null,
    tags: json(meta.tags?.length ? meta.tags : null),
  };
}

type BankRow = Prisma.QuestionBankItemGetPayload<object>;
const present = (r: BankRow, usedIn = 0) => ({
  ...presentQuestionForTeacher(r),
  subject: r.subject,
  chapter: r.chapter,
  difficulty: r.difficulty,
  tags: (r.tags as string[] | null) ?? [],
  createdByUserId: r.createdByUserId,
  createdAt: r.createdAt,
  updatedAt: r.updatedAt,
  usedInExams: usedIn,
});

async function usage(db: TenantDb, ids: string[]) {
  if (!ids.length) return new Map<string, number>();
  const rows = await db.examQuestion.groupBy({ by: ['bankItemId'], where: { bankItemId: { in: ids } }, _count: { _all: true } });
  return new Map(rows.map((r) => [r.bankItemId!, r._count._all]));
}

async function getItem(db: TenantDb, id: string) {
  const r = await db.questionBankItem.findUnique({ where: { id } });
  if (!r || r.status !== 'active') throw Errors.notFound('Question');
  return r;
}

const bank = {
  async list(req: FastifyRequest) {
    const { db } = ctx(req);
    const q = parse(listQuery, req.query);
    const where: Prisma.QuestionBankItemWhereInput = {
      status: 'active',
      ...(q.subject ? { subject: q.subject } : {}),
      ...(q.chapter ? { chapter: q.chapter } : {}),
      ...(q.type ? { type: q.type } : {}),
      ...(q.difficulty ? { difficulty: q.difficulty } : {}),
      ...(q.search ? { text: { contains: q.search } } : {}),
      ...(q.notInExam ? { examQuestions: { none: { examId: q.notInExam } } } : {}),
    };
    const [rows, total] = await Promise.all([
      db.questionBankItem.findMany({ where, ...skipTake(q), orderBy: [{ subject: 'asc' }, { chapter: 'asc' }, { createdAt: 'desc' }] }),
      db.questionBankItem.count({ where }),
    ]);
    const used = await usage(db, rows.map((r) => r.id));
    return paginated(rows.map((r) => present(r, used.get(r.id) ?? 0)), total, q);
  },

  async facets(req: FastifyRequest) {
    const { db } = ctx(req);
    const rows = await db.questionBankItem.groupBy({ by: ['subject', 'chapter'], where: { status: 'active' }, _count: { _all: true } });
    const subjects = new Map<string, { subject: string | null; count: number; chapters: { chapter: string | null; count: number }[] }>();
    for (const r of rows) {
      const key = r.subject ?? '';
      const s = subjects.get(key) ?? { subject: r.subject, count: 0, chapters: [] };
      s.count += r._count._all;
      s.chapters.push({ chapter: r.chapter, count: r._count._all });
      subjects.set(key, s);
    }
    const items = [...subjects.values()].sort((a, b) => (a.subject ?? '~').localeCompare(b.subject ?? '~'));
    items.forEach((s) => s.chapters.sort((a, b) => (a.chapter ?? '~').localeCompare(b.chapter ?? '~')));
    return { items, total: rows.reduce((n, r) => n + r._count._all, 0) };
  },

  async template(_req: FastifyRequest, reply: FastifyReply) {
    reply.header('content-type', 'text/csv; charset=utf-8').header('content-disposition', 'attachment; filename="question-upload-template.csv"');
    return reply.send('﻿' + templateCsv()); // BOM: Excel opens UTF-8 (₹, ², Hindi) correctly
  },

  async create(req: FastifyRequest, reply: FastifyReply) {
    const { db, userId } = ctx(req);
    const b = parse(itemBody, req.body);
    const row = await db.questionBankItem.create({ data: { ...rowData(b, b), createdByUserId: userId } as Prisma.QuestionBankItemUncheckedCreateInput });
    await audit({ ...actor(req), action: 'question_bank.create', entity: 'question_bank_item', entityId: row.id });
    return reply.status(201).send({ question: present(row) });
  },

  async get(req: FastifyRequest) {
    const { db } = ctx(req);
    const r = await getItem(db, parse(idParam, req.params).id);
    return { question: present(r, (await usage(db, [r.id])).get(r.id) ?? 0) };
  },

  async update(req: FastifyRequest) {
    const { db } = ctx(req);
    const { id } = parse(idParam, req.params);
    const before = await getItem(db, id);
    const b = parse(itemBody, req.body);
    // Keep option ids, so the "same" option stays the same option.
    const row = await db.questionBankItem.update({ where: { id }, data: rowData(b, b) });
    await audit({ ...actor(req), action: 'question_bank.update', entity: 'question_bank_item', entityId: id, before: { text: before.text }, after: { text: row.text } });
    return { question: present(row, (await usage(db, [id])).get(id) ?? 0) };
  },

  async archive(req: FastifyRequest, reply: FastifyReply) {
    const { db } = ctx(req);
    const { id } = parse(idParam, req.params);
    await getItem(db, id);
    await db.questionBankItem.update({ where: { id }, data: { status: 'archived' } });
    await audit({ ...actor(req), action: 'question_bank.archive', entity: 'question_bank_item', entityId: id });
    return reply.status(204).send();
  },

  /** All-or-nothing CSV upload. dryRun validates and previews without saving. */
  async importCsv(req: FastifyRequest) {
    const { db, userId, tenant } = ctx(req);
    const body = parse(csvUpload, req.body);
    const parsed = parseQuestionCsv(body.csv, body.defaults);
    if (parsed.errors.length) {
      throw new AppError(422, 'IMPORT_INVALID', `${parsed.errors.length} row(s) need fixing. Nothing was saved.`, {
        errors: parsed.errors.slice(0, 200),
        total: parsed.total,
      });
    }
    if (body.dryRun) {
      return { dryRun: true, valid: parsed.rows.length, preview: parsed.rows.slice(0, 20).map((r) => ({ line: r.line, ...r.question, ...r.meta })) };
    }
    const data = parsed.rows.map((r) => ({ ...rowData(r.question, r.meta), createdByUserId: userId }));
    // Chunked inside one transaction: a big file is still all-or-nothing.
    await db.$transaction(async (tx) => {
      for (let i = 0; i < data.length; i += 200) {
        await tx.questionBankItem.createMany({ data: data.slice(i, i + 200) as Prisma.QuestionBankItemCreateManyInput[] });
      }
    });
    await audit({ ...actor(req), action: 'question_bank.import', entity: 'tenant', entityId: tenant.id, after: { imported: data.length } });
    return { imported: data.length };
  },
};

export async function questionBankRoutes(app: FastifyInstance) {
  const read = allow('questions.manage', 'exams.manage');
  const write = allow('questions.manage');
  app.get('/question-bank', read, bank.list);
  app.get('/question-bank/facets', read, bank.facets);
  app.get('/question-bank/template.csv', read, bank.template);
  app.post('/question-bank', write, bank.create);
  app.post('/question-bank/import', { ...write, bodyLimit: 3_000_000 }, bank.importCsv);
  app.get('/question-bank/:id', read, bank.get);
  app.put('/question-bank/:id', write, bank.update);
  app.delete('/question-bank/:id', write, bank.archive);
}
