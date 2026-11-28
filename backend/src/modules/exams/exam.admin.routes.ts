/**
 * Teacher/staff exam API, mounted under /admin. Needs the `exams.manage` permission.
 *   /admin/exams …                       CRUD, publish, close, results
 *   /admin/exams/:id/questions …         question editor, from-bank picks, CSV upload
 *   /admin/exams/:id/attempts/:attemptId review + manual grading
 *
 * Batch scope: a teacher who is not on "all batches" may only target their own
 * batches, and may only open exams they created or whose batches are all theirs.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Prisma } from '@prisma/client';
import { parse } from '../../lib/validate';
import { audit, actor } from '../../lib/audit';
import { AppError, Errors } from '../../lib/errors';
import { paginated, skipTake } from '../../lib/pagination';
import { assertBatchesInScope, loadAccess, type Access } from '../../lib/permissions';
import { allow, ctx } from '../admin/common';
import { examAdmin, getExam, presentExam } from './exam.service';
import { parseQuestionCsv } from './question-import';
import { notify } from '../../services/notify.service';
import {
  attemptParams,
  createExamBody,
  examIdParam,
  examListQuery,
  fromBankBody,
  gradesBody,
  importBody,
  patchExamBody,
  questionInput,
  questionParams,
  reorderBody,
} from './exam.schemas';

const idOf = (req: FastifyRequest) => parse(examIdParam, req.params).id;
const log = (req: FastifyRequest, action: string, entityId: string, after?: unknown) =>
  audit({ ...actor(req), action, entity: 'exam', entityId, after });

type ExamWithBatches = Awaited<ReturnType<typeof getExam>>;
const canManage = (a: Access, e: ExamWithBatches) =>
  a.batchIds === null ||
  e.createdByUserId === a.userId ||
  (e.batches.length > 0 && e.batches.every((b) => a.batchIds!.includes(b.batchId)));

/** Loads the exam and checks the caller may work on it (404, not 403: don't reveal it exists). */
async function guardExam(req: FastifyRequest, id = idOf(req)) {
  const exam = await getExam(ctx(req).db, id);
  if (!canManage(await loadAccess(req), exam)) throw Errors.notFound('Exam');
  return exam;
}

const exams = {
  async list(req: FastifyRequest) {
    const { db } = ctx(req);
    const a = await loadAccess(req);
    const q = parse(examListQuery, req.query);
    const where: Prisma.ExamWhereInput = {
      status: q.status ?? { not: 'archived' },
      ...(q.batchId ? { batches: { some: { batchId: q.batchId } } } : {}),
      ...(q.search ? { title: { contains: q.search } } : {}),
      // Scoped staff: exams they created, or that only target their batches.
      ...(a.batchIds !== null
        ? { OR: [{ createdByUserId: a.userId }, { AND: [{ batches: { some: {} } }, { batches: { every: { batchId: { in: a.batchIds } } } }] }] }
        : {}),
    };
    const [items, total] = await Promise.all([
      db.exam.findMany({
        where,
        ...skipTake(q),
        orderBy: { startsAt: 'desc' },
        include: { batches: { include: { batch: { select: { id: true, name: true } } } }, _count: { select: { attempts: true } } },
      }),
      db.exam.count({ where }),
    ]);
    return paginated(items.map(({ _count, ...e }) => ({ ...presentExam(e), attemptCount: _count.attempts })), total, q);
  },

  async create(req: FastifyRequest, reply: FastifyReply) {
    const { db, userId } = ctx(req);
    const body = parse(createExamBody, req.body);
    assertBatchesInScope(await loadAccess(req), body.batchIds);
    const exam = await examAdmin.create(db, userId, body);
    await log(req, 'exam.create', exam.id, { title: exam.title });
    return reply.status(201).send({ exam: presentExam(exam) });
  },

  async get(req: FastifyRequest) {
    const { db } = ctx(req);
    const exam = await guardExam(req);
    const [questions, attemptCount] = await Promise.all([examAdmin.questions(db, exam.id), db.examAttempt.count({ where: { examId: exam.id } })]);
    return { exam: presentExam(exam), questions, attemptCount };
  },

  async patch(req: FastifyRequest) {
    const { db } = ctx(req);
    const exam = await guardExam(req);
    const body = parse(patchExamBody, req.body);
    if (body.batchIds) assertBatchesInScope(await loadAccess(req), body.batchIds);
    const updated = await examAdmin.update(db, exam.id, body);
    await log(req, 'exam.update', exam.id, body);
    return { exam: presentExam(updated) };
  },

  async archive(req: FastifyRequest, reply: FastifyReply) {
    const exam = await guardExam(req);
    await examAdmin.archive(ctx(req).db, exam.id);
    await log(req, 'exam.archive', exam.id);
    return reply.status(204).send();
  },

  async duplicate(req: FastifyRequest, reply: FastifyReply) {
    const { db, userId } = ctx(req);
    const src = await guardExam(req);
    const exam = await examAdmin.duplicate(db, src.id, userId);
    await log(req, 'exam.duplicate', exam.id, { from: src.id });
    return reply.status(201).send({ exam: presentExam(exam) });
  },

  async publish(req: FastifyRequest) {
    const e = await guardExam(req);
    const exam = await examAdmin.publish(ctx(req).db, e.id);
    await log(req, 'exam.publish', e.id);
    void notify.examPublished(ctx(req).tenant.id, e.id);
    return { exam: presentExam(exam) };
  },
  async unpublish(req: FastifyRequest) {
    const e = await guardExam(req);
    const exam = await examAdmin.unpublish(ctx(req).db, e.id);
    await log(req, 'exam.unpublish', e.id);
    return { exam: presentExam(exam) };
  },
  async close(req: FastifyRequest) {
    const e = await guardExam(req);
    const r = await examAdmin.close(ctx(req).db, e.id);
    await log(req, 'exam.close', e.id, { autoSubmitted: r.autoSubmitted });
    return r;
  },
  async release(req: FastifyRequest) {
    const e = await guardExam(req);
    const exam = await examAdmin.releaseResults(ctx(req).db, e.id);
    await log(req, 'exam.release_results', e.id);
    void notify.resultsReleased(ctx(req).tenant.id, e.id);
    return { exam: presentExam(exam) };
  },

  // ── Questions ──
  async addQuestion(req: FastifyRequest, reply: FastifyReply) {
    const e = await guardExam(req);
    const q = await examAdmin.addQuestion(ctx(req).db, e.id, parse(questionInput, req.body));
    return reply.status(201).send({ question: q });
  },
  async updateQuestion(req: FastifyRequest) {
    const { id, questionId } = parse(questionParams, req.params);
    await guardExam(req, id);
    return { question: await examAdmin.updateQuestion(ctx(req).db, id, questionId, parse(questionInput, req.body)) };
  },
  async deleteQuestion(req: FastifyRequest, reply: FastifyReply) {
    const { id, questionId } = parse(questionParams, req.params);
    await guardExam(req, id);
    await examAdmin.deleteQuestion(ctx(req).db, id, questionId);
    return reply.status(204).send();
  },
  async reorder(req: FastifyRequest) {
    const e = await guardExam(req);
    const { questionIds } = parse(reorderBody, req.body);
    return { questions: await examAdmin.reorder(ctx(req).db, e.id, questionIds) };
  },
  /** Copy from another exam, a JSON list, or a CSV upload (dryRun = preview only). */
  async importQuestions(req: FastifyRequest) {
    const e = await guardExam(req);
    const body = parse(importBody, req.body);
    if ('fromExamId' in body) await guardExam(req, body.fromExamId);
    if ('csv' in body) {
      const parsed = parseQuestionCsv(body.csv, body.defaults);
      if (parsed.errors.length) {
        throw new AppError(422, 'IMPORT_INVALID', `${parsed.errors.length} row(s) need fixing. Nothing was saved.`, { errors: parsed.errors.slice(0, 200), total: parsed.total });
      }
      if (body.dryRun) return { dryRun: true, valid: parsed.rows.length, preview: parsed.rows.slice(0, 20).map((r) => ({ line: r.line, ...r.question })) };
      const r = await examAdmin.importQuestions(ctx(req).db, e.id, { questions: parsed.rows.map((x) => x.question) });
      await log(req, 'exam.import_csv', e.id, { imported: r.imported });
      return r;
    }
    const r = await examAdmin.importQuestions(ctx(req).db, e.id, body);
    await log(req, 'exam.import_questions', e.id, { imported: r.imported });
    return r;
  },
  async fromBank(req: FastifyRequest) {
    const e = await guardExam(req);
    const { bankItemIds } = parse(fromBankBody, req.body);
    const r = await examAdmin.addFromBank(ctx(req).db, e.id, bankItemIds);
    await log(req, 'exam.add_from_bank', e.id, { added: r.added, skipped: r.skipped });
    return r;
  },

  // ── Results & grading ──
  async results(req: FastifyRequest) {
    const e = await guardExam(req);
    return examAdmin.results(ctx(req).db, e.id);
  },
  async attempt(req: FastifyRequest) {
    const { id, attemptId } = parse(attemptParams, req.params);
    await guardExam(req, id);
    return examAdmin.attemptDetail(ctx(req).db, id, attemptId);
  },
  async grade(req: FastifyRequest) {
    const { id, attemptId } = parse(attemptParams, req.params);
    await guardExam(req, id);
    const { grades } = parse(gradesBody, req.body);
    const { tenant, userId } = ctx(req);
    return examAdmin.grade(ctx(req).db, id, attemptId, grades, { tenantId: tenant.id, actorUserId: userId, ip: req.ip });
  },
};

export async function examAdminRoutes(app: FastifyInstance) {
  const g = allow('exams.manage');
  app.get('/exams', g, exams.list);
  app.post('/exams', g, exams.create);
  app.get('/exams/:id', g, exams.get);
  app.patch('/exams/:id', g, exams.patch);
  app.delete('/exams/:id', g, exams.archive);
  app.post('/exams/:id/duplicate', g, exams.duplicate);
  app.post('/exams/:id/publish', g, exams.publish);
  app.post('/exams/:id/unpublish', g, exams.unpublish);
  app.post('/exams/:id/close', g, exams.close);
  app.post('/exams/:id/release-results', g, exams.release);

  app.post('/exams/:id/questions', g, exams.addQuestion);
  app.put('/exams/:id/questions/order', g, exams.reorder);
  app.post('/exams/:id/questions/import', { ...g, bodyLimit: 3_000_000 }, exams.importQuestions);
  app.post('/exams/:id/questions/from-bank', g, exams.fromBank);
  app.put('/exams/:id/questions/:questionId', g, exams.updateQuestion);
  app.delete('/exams/:id/questions/:questionId', g, exams.deleteQuestion);

  app.get('/exams/:id/results', g, exams.results);
  app.get('/exams/:id/attempts/:attemptId', g, exams.attempt);
  app.put('/exams/:id/attempts/:attemptId/grades', g, exams.grade);
}
