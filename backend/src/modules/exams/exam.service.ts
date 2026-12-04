/**
 * Online exams: lifecycle, attempts, grading and results.
 *
 * Integrity rules (all enforced here, never in the browser):
 *  - An attempt's deadline is fixed on the server when it starts:
 *      deadline = min(startedAt + duration, exam.endsAt)
 *    Answers are accepted until deadline + SUBMIT_GRACE_MS (network slack), then
 *    the attempt is auto-submitted (lazily on the next read, and by the
 *    `exams:finalize` job).
 *  - Answer keys and explanations are never sent to students before results are visible.
 *  - Questions are frozen once anyone has started the exam, so every student
 *    answers the same paper.
 *  - Every state change goes through a row lock or a guarded update, so a double
 *    click or two tabs can't create two attempts or grade twice.
 */
import { randomUUID } from 'node:crypto';
import { Prisma, type Exam, type ExamAttempt, type ExamEndReason, type ExamQuestion, type Membership } from '@prisma/client';
import { prisma, tenantDb, isUniqueViolation, type TenantDb } from '../../lib/prisma';
import { AppError, Errors } from '../../lib/errors';
import { audit } from '../../lib/audit';
import {
  gradeAnswer,
  isBlank,
  rankByScore,
  responseProblem,
  round2,
  shuffled,
  summaryStats,
  type AnswerKey,
  type ExamOption,
  type ExamResponse,
  type GradableQuestion,
} from './exam.grading';
import { LIMITS, toQuestionData, type QuestionInput } from './exam.schemas';

export const SUBMIT_GRACE_MS = 30_000;
/** Network slack when measuring how long a student was away from the exam screen. */
export const AWAY_TOLERANCE_MS = 1_500;

type Actor = { tenantId: string; actorUserId: string | null; ip?: string };
type QuestionRow = ExamQuestion;

const num = (d: Prisma.Decimal | number | null | undefined) => (d == null ? null : Number(d));
const jsonValue = (v: unknown) => (v == null ? Prisma.DbNull : (v as Prisma.InputJsonValue));
const optionsOf = (q: Pick<QuestionRow, 'options'>) => (q.options as ExamOption[] | null) ?? null;
const keyOf = (q: Pick<QuestionRow, 'answerKey'>) => (q.answerKey as AnswerKey) ?? null;

export const gradable = (q: QuestionRow): GradableQuestion => ({
  type: q.type,
  options: optionsOf(q),
  answerKey: keyOf(q),
  marks: Number(q.marks),
  negativeMarks: Number(q.negativeMarks),
});

// ── Phases & visibility ─────────────────────────────────────────────────

export type ExamPhase = 'draft' | 'scheduled' | 'live' | 'ended' | 'archived';

export function examPhase(e: Pick<Exam, 'status' | 'startsAt' | 'endsAt'>, now = new Date()): ExamPhase {
  if (e.status === 'archived') return 'archived';
  if (e.status === 'draft') return 'draft';
  if (e.status === 'closed' || now >= e.endsAt) return 'ended';
  return now < e.startsAt ? 'scheduled' : 'live';
}

/** May a student see their score for this exam now? */
export function resultsVisible(e: Pick<Exam, 'status' | 'startsAt' | 'endsAt' | 'resultVisibility' | 'resultsReleasedAt'>, now = new Date()) {
  if (e.resultsReleasedAt) return true;
  if (e.resultVisibility === 'immediate') return true;
  if (e.resultVisibility === 'after_close') return examPhase(e, now) === 'ended';
  return false;
}

// ── Presenters ──────────────────────────────────────────────────────────

export const presentExam = (e: Exam & { batches?: { batchId: string; batch?: { id: string; name: string } }[] }) => ({
  ...e,
  totalMarks: Number(e.totalMarks),
  phase: examPhase(e),
  batches: e.batches?.map((b) => b.batch ?? { id: b.batchId, name: '' }),
});

/** Teacher view: answer key folded back into the same shape the editor sends. */
type TeacherQuestionRow = Pick<QuestionRow, 'id' | 'type' | 'text' | 'imageUrl' | 'marks' | 'negativeMarks' | 'explanation' | 'options' | 'answerKey'> & {
  position?: number;
  bankItemId?: string | null;
};

export function presentQuestionForTeacher(q: TeacherQuestionRow) {
  const key = keyOf(q);
  const base = {
    id: q.id,
    position: q.position,
    bankItemId: q.bankItemId ?? null,
    type: q.type,
    text: q.text,
    imageUrl: q.imageUrl,
    marks: Number(q.marks),
    negativeMarks: Number(q.negativeMarks),
    explanation: q.explanation,
  };
  const correct = new Set(key && 'correct' in key ? key.correct : []);
  switch (q.type) {
    case 'single_choice':
    case 'multiple_choice':
      return {
        ...base,
        options: (optionsOf(q) ?? []).map((o) => ({ ...o, correct: correct.has(o.id) })),
        ...(q.type === 'multiple_choice' ? { partialMarking: Boolean(key && 'correct' in key && key.partial) } : {}),
      };
    case 'true_false':
      return { ...base, correct: correct.has('true') };
    case 'numeric':
      return { ...base, answer: key && 'value' in key ? key.value : null, tolerance: key && 'value' in key ? key.tolerance : 0 };
    case 'short_text':
      return {
        ...base,
        acceptedAnswers: key && 'accepted' in key ? key.accepted : [],
        caseSensitive: key && 'accepted' in key ? key.caseSensitive : false,
      };
    default:
      return base;
  }
}

/** Student view: no answer key, no explanation, options in this attempt's order. */
function presentQuestionForStudent(q: QuestionRow, optionOrder?: string[]) {
  const opts = optionsOf(q);
  const ordered = opts && optionOrder ? optionOrder.map((id) => opts.find((o) => o.id === id)).filter((o): o is ExamOption => Boolean(o)) : opts;
  return {
    id: q.id,
    type: q.type,
    text: q.text,
    imageUrl: q.imageUrl,
    marks: Number(q.marks),
    negativeMarks: Number(q.negativeMarks),
    options: ordered,
  };
}

/** The correct answer in a form a student can read. */
function correctAnswerText(q: QuestionRow) {
  const key = keyOf(q);
  if (!key) return null;
  if ('correct' in key) return { selected: key.correct };
  if ('value' in key) return { value: key.value, tolerance: key.tolerance };
  return { accepted: key.accepted };
}

// ── Loading & guards ────────────────────────────────────────────────────

export async function getExam(db: TenantDb, id: string) {
  const e = await db.exam.findUnique({ where: { id }, include: { batches: { include: { batch: { select: { id: true, name: true } } } } } });
  if (!e || e.status === 'archived') throw Errors.notFound('Exam');
  return e;
}

async function assertBatches(db: TenantDb, batchIds: string[]) {
  const ids = [...new Set(batchIds)];
  const n = await db.batch.count({ where: { id: { in: ids }, status: 'active' } });
  if (n !== ids.length) throw new AppError(400, 'INVALID_BATCH', 'Some batches don’t exist or are archived');
  return ids;
}

async function attemptCount(db: TenantDb, examId: string) {
  return db.examAttempt.count({ where: { examId } });
}

/** Once anyone has started, the paper is frozen. */
async function assertQuestionsEditable(db: TenantDb, exam: Exam) {
  if (exam.status === 'closed') throw new AppError(409, 'EXAM_CLOSED', 'This exam is closed');
  if ((await attemptCount(db, exam.id)) > 0) {
    throw new AppError(409, 'EXAM_HAS_ATTEMPTS', 'Students have already started this exam, so its questions can’t change. Duplicate it to make a new version.');
  }
}

async function recomputeTotals(db: TenantDb, examId: string) {
  const agg = await db.examQuestion.aggregate({ where: { examId }, _sum: { marks: true }, _count: { _all: true } });
  await db.exam.update({ where: { id: examId }, data: { totalMarks: agg._sum.marks ?? 0, questionCount: agg._count._all } });
}

async function nextPosition(db: TenantDb, examId: string) {
  const agg = await db.examQuestion.aggregate({ where: { examId }, _max: { position: true }, _count: { _all: true } });
  if (agg._count._all >= LIMITS.MAX_QUESTIONS) throw new AppError(409, 'TOO_MANY_QUESTIONS', `An exam can have at most ${LIMITS.MAX_QUESTIONS} questions`);
  return (agg._max.position ?? 0) + 1;
}

const questionCreateData = (examId: string, position: number, q: QuestionInput) => {
  const d = toQuestionData(q);
  return {
    examId,
    position,
    type: d.type,
    text: d.text,
    imageUrl: d.imageUrl,
    marks: d.marks,
    negativeMarks: d.negativeMarks,
    explanation: d.explanation,
    options: jsonValue(d.options),
    answerKey: jsonValue(d.answerKey),
  } as Prisma.ExamQuestionUncheckedCreateInput;
};

// ── Teacher: exams ──────────────────────────────────────────────────────

export interface ExamFields {
  title: string;
  instructions?: string | null;
  durationMinutes: number;
  startsAt: Date;
  endsAt: Date;
  batchIds: string[];
  shuffleQuestions: boolean;
  shuffleOptions: boolean;
  maxAttempts: number;
  resultVisibility: Exam['resultVisibility'];
  showAnswers: boolean;
  passPercent?: number | null;
  blockCopy: boolean;
  requireFullscreen: boolean;
  maxAwaySeconds?: number | null;
}

export const examAdmin = {
  async create(db: TenantDb, userId: string, b: ExamFields) {
    const batchIds = await assertBatches(db, b.batchIds);
    const { batchIds: _ignored, ...fields } = b;
    const exam = await db.$transaction(async (tx) => {
      const e = await tx.exam.create({ data: { ...fields, createdByUserId: userId, status: 'draft' } as Prisma.ExamUncheckedCreateInput });
      await tx.examBatch.createMany({ data: batchIds.map((batchId) => ({ examId: e.id, batchId })) as Prisma.ExamBatchCreateManyInput[] });
      return e;
    });
    return getExam(db, exam.id);
  },

  async update(db: TenantDb, id: string, b: Partial<ExamFields>) {
    const exam = await getExam(db, id);
    const startedCount = await attemptCount(db, id);
    if (startedCount > 0) {
      // Changing the rules mid-exam would treat students differently.
      const frozen = (['durationMinutes', 'startsAt', 'shuffleQuestions', 'shuffleOptions'] as const).filter((k) => b[k] !== undefined);
      if (frozen.length) throw new AppError(409, 'EXAM_HAS_ATTEMPTS', `Can’t change ${frozen.join(', ')} after students have started`, { fields: frozen });
      if (b.maxAttempts !== undefined && b.maxAttempts < exam.maxAttempts) throw new AppError(409, 'EXAM_HAS_ATTEMPTS', 'Attempts can only be increased after students have started');
    }
    const startsAt = b.startsAt ?? exam.startsAt;
    const endsAt = b.endsAt ?? exam.endsAt;
    if (endsAt <= startsAt) throw new AppError(400, 'INVALID_WINDOW', 'End time must be after the start time');
    if (exam.status === 'closed' && b.endsAt) throw new AppError(409, 'EXAM_CLOSED', 'This exam is closed');

    const { batchIds, ...fields } = b;
    await db.$transaction(async (tx) => {
      if (batchIds) {
        const ids = await assertBatches(tx as unknown as TenantDb, batchIds);
        await tx.examBatch.deleteMany({ where: { examId: id, batchId: { notIn: ids } } });
        await tx.examBatch.createMany({ data: ids.map((batchId) => ({ examId: id, batchId })) as Prisma.ExamBatchCreateManyInput[], skipDuplicates: true });
      }
      if (Object.keys(fields).length) await tx.exam.update({ where: { id }, data: fields });
    });
    return getExam(db, id);
  },

  async publish(db: TenantDb, id: string) {
    const exam = await getExam(db, id);
    if (exam.status !== 'draft') throw new AppError(409, 'NOT_DRAFT', `Exam is already ${exam.status}`);
    if (exam.questionCount === 0) throw new AppError(409, 'NO_QUESTIONS', 'Add at least one question before publishing');
    if (exam.endsAt <= new Date()) throw new AppError(409, 'WINDOW_PASSED', 'The end time has already passed. Change it first.');
    if (!exam.batches.length) throw new AppError(409, 'NO_BATCHES', 'Choose at least one batch');
    const r = await db.exam.updateMany({ where: { id, status: 'draft' }, data: { status: 'published', publishedAt: new Date() } });
    if (r.count !== 1) throw new AppError(409, 'NOT_DRAFT', 'Exam was changed by someone else. Reload.');
    return getExam(db, id);
  },

  /** Back to draft: only while nobody has started. */
  async unpublish(db: TenantDb, id: string) {
    const exam = await getExam(db, id);
    if (exam.status !== 'published') throw new AppError(409, 'NOT_PUBLISHED', `Exam is ${exam.status}`);
    if ((await attemptCount(db, id)) > 0) throw new AppError(409, 'EXAM_HAS_ATTEMPTS', 'Students have already started this exam. Close it instead.');
    await db.exam.update({ where: { id }, data: { status: 'draft', publishedAt: null } });
    return getExam(db, id);
  },

  /** End now: no new starts, running attempts are submitted. */
  async close(db: TenantDb, id: string) {
    const exam = await getExam(db, id);
    if (exam.status !== 'published') throw new AppError(409, 'NOT_PUBLISHED', `Exam is ${exam.status}`);
    const now = new Date();
    await db.exam.update({ where: { id }, data: { status: 'closed', closedAt: now, endsAt: exam.endsAt < now ? exam.endsAt : now } });
    const running = await db.examAttempt.findMany({ where: { examId: id, status: 'in_progress' }, select: { id: true } });
    for (const a of running) await submitAttempt(db, a.id, { auto: true, reason: 'closed' });
    return { exam: presentExam(await getExam(db, id)), autoSubmitted: running.length };
  },

  async releaseResults(db: TenantDb, id: string) {
    const exam = await getExam(db, id);
    if (exam.status === 'draft') throw new AppError(409, 'NOT_PUBLISHED', 'Publish the exam first');
    await db.exam.update({ where: { id }, data: { resultsReleasedAt: exam.resultsReleasedAt ?? new Date() } });
    return getExam(db, id);
  },

  async archive(db: TenantDb, id: string) {
    const exam = await getExam(db, id);
    if (exam.status === 'published' && examPhase(exam) === 'live' && (await attemptCount(db, id)) > 0) {
      throw new AppError(409, 'EXAM_LIVE', 'Students are taking this exam. Close it first.');
    }
    await db.exam.update({ where: { id }, data: { status: 'archived' } });
  },

  async duplicate(db: TenantDb, id: string, userId: string) {
    const src = await getExam(db, id);
    const questions = await db.examQuestion.findMany({ where: { examId: id }, orderBy: { position: 'asc' } });
    const copy = await db.$transaction(async (tx) => {
      const e = await tx.exam.create({
        data: {
          title: `${src.title} (copy)`.slice(0, 200),
          instructions: src.instructions,
          durationMinutes: src.durationMinutes,
          startsAt: src.startsAt,
          endsAt: src.endsAt,
          shuffleQuestions: src.shuffleQuestions,
          shuffleOptions: src.shuffleOptions,
          maxAttempts: src.maxAttempts,
          resultVisibility: src.resultVisibility,
          showAnswers: src.showAnswers,
          passPercent: src.passPercent,
          blockCopy: src.blockCopy,
          requireFullscreen: src.requireFullscreen,
          maxAwaySeconds: src.maxAwaySeconds,
          totalMarks: src.totalMarks,
          questionCount: src.questionCount,
          createdByUserId: userId,
        } as Prisma.ExamUncheckedCreateInput,
      });
      if (src.batches.length) {
        await tx.examBatch.createMany({ data: src.batches.map((b) => ({ examId: e.id, batchId: b.batchId })) as Prisma.ExamBatchCreateManyInput[] });
      }
      if (questions.length) {
        await tx.examQuestion.createMany({
          data: questions.map((q) => ({
            examId: e.id, position: q.position, type: q.type, text: q.text, imageUrl: q.imageUrl, marks: q.marks,
            negativeMarks: q.negativeMarks, explanation: q.explanation, options: jsonValue(q.options), answerKey: jsonValue(q.answerKey),
            bankItemId: q.bankItemId,
          })) as Prisma.ExamQuestionCreateManyInput[],
        });
      }
      return e;
    });
    return getExam(db, copy.id);
  },

  // ── Questions ──
  async questions(db: TenantDb, examId: string) {
    const rows = await db.examQuestion.findMany({ where: { examId }, orderBy: { position: 'asc' } });
    return rows.map(presentQuestionForTeacher);
  },

  async addQuestion(db: TenantDb, examId: string, q: QuestionInput) {
    const exam = await getExam(db, examId);
    await assertQuestionsEditable(db, exam);
    const row = await db.examQuestion.create({ data: questionCreateData(examId, await nextPosition(db, examId), q) });
    await recomputeTotals(db, examId);
    return presentQuestionForTeacher(row);
  },

  async updateQuestion(db: TenantDb, examId: string, questionId: string, q: QuestionInput) {
    const exam = await getExam(db, examId);
    await assertQuestionsEditable(db, exam);
    const existing = await db.examQuestion.findFirst({ where: { id: questionId, examId } });
    if (!existing) throw Errors.notFound('Question');
    const { examId: _e, position: _p, ...data } = questionCreateData(examId, existing.position, q);
    const row = await db.examQuestion.update({ where: { id: questionId }, data });
    await recomputeTotals(db, examId);
    return presentQuestionForTeacher(row);
  },

  async deleteQuestion(db: TenantDb, examId: string, questionId: string) {
    const exam = await getExam(db, examId);
    await assertQuestionsEditable(db, exam);
    const r = await db.examQuestion.deleteMany({ where: { id: questionId, examId } });
    if (!r.count) throw Errors.notFound('Question');
    await recomputeTotals(db, examId);
  },

  async reorder(db: TenantDb, examId: string, questionIds: string[]) {
    const exam = await getExam(db, examId);
    await assertQuestionsEditable(db, exam);
    const rows = await db.examQuestion.findMany({ where: { examId }, select: { id: true } });
    const have = new Set(rows.map((r) => r.id));
    if (rows.length !== questionIds.length || new Set(questionIds).size !== questionIds.length || questionIds.some((id) => !have.has(id))) {
      throw new AppError(400, 'INVALID_ORDER', 'Send every question of this exam exactly once');
    }
    await db.$transaction(questionIds.map((id, i) => db.examQuestion.update({ where: { id }, data: { position: i + 1 } })));
    return examAdmin.questions(db, examId);
  },

  /** Append questions from another exam of this institute, or a list (bulk paste / import). */
  async importQuestions(db: TenantDb, examId: string, src: { fromExamId: string } | { questions: QuestionInput[] }) {
    const exam = await getExam(db, examId);
    await assertQuestionsEditable(db, exam);
    let start = await nextPosition(db, examId);
    let data: Prisma.ExamQuestionCreateManyInput[];
    if ('fromExamId' in src) {
      if (src.fromExamId === examId) throw Errors.badRequest('Pick a different exam');
      await getExam(db, src.fromExamId); // tenant-scoped: another institute's exam is "not found"
      const rows = await db.examQuestion.findMany({ where: { examId: src.fromExamId }, orderBy: { position: 'asc' } });
      data = rows.map((q) => ({
        examId, position: start++, type: q.type, text: q.text, imageUrl: q.imageUrl, marks: q.marks, negativeMarks: q.negativeMarks,
        explanation: q.explanation, options: jsonValue(q.options), answerKey: jsonValue(q.answerKey), bankItemId: q.bankItemId,
      })) as Prisma.ExamQuestionCreateManyInput[];
    } else {
      data = src.questions.map((q) => questionCreateData(examId, start++, q) as Prisma.ExamQuestionCreateManyInput);
    }
    if (exam.questionCount + data.length > LIMITS.MAX_QUESTIONS) {
      throw new AppError(409, 'TOO_MANY_QUESTIONS', `An exam can have at most ${LIMITS.MAX_QUESTIONS} questions`);
    }
    if (data.length) await db.examQuestion.createMany({ data });
    await recomputeTotals(db, examId);
    return { imported: data.length, questions: await examAdmin.questions(db, examId) };
  },

  /**
   * Pick questions from the question bank. Each one is COPIED (a snapshot), so
   * later edits in the bank never change an exam students may already be taking.
   * Questions already in the exam are skipped.
   */
  async addFromBank(db: TenantDb, examId: string, bankItemIds: string[]) {
    const exam = await getExam(db, examId);
    await assertQuestionsEditable(db, exam);
    const ids = [...new Set(bankItemIds)];
    const items = await db.questionBankItem.findMany({ where: { id: { in: ids }, status: 'active' } });
    if (items.length !== ids.length) throw new AppError(400, 'INVALID_BANK_ITEM', 'Some questions are not in your question bank (or were archived)');
    const already = new Set(
      (await db.examQuestion.findMany({ where: { examId, bankItemId: { in: ids } }, select: { bankItemId: true } })).map((q) => q.bankItemId),
    );
    const byId = new Map(items.map((i) => [i.id, i]));
    const fresh = ids.filter((id) => !already.has(id)).map((id) => byId.get(id)!);
    if (exam.questionCount + fresh.length > LIMITS.MAX_QUESTIONS) {
      throw new AppError(409, 'TOO_MANY_QUESTIONS', `An exam can have at most ${LIMITS.MAX_QUESTIONS} questions`);
    }
    let start = await nextPosition(db, examId);
    if (fresh.length) {
      await db.examQuestion.createMany({
        data: fresh.map((q) => ({
          examId, position: start++, type: q.type, text: q.text, imageUrl: q.imageUrl, marks: q.marks, negativeMarks: q.negativeMarks,
          explanation: q.explanation, options: jsonValue(q.options), answerKey: jsonValue(q.answerKey), bankItemId: q.id,
        })) as Prisma.ExamQuestionCreateManyInput[],
      });
    }
    await recomputeTotals(db, examId);
    return { added: fresh.length, skipped: ids.length - fresh.length, questions: await examAdmin.questions(db, examId) };
  },

  // ── Results ──
  async results(db: TenantDb, examId: string) {
    const exam = await getExam(db, examId);
    await finalizeExpiredForExam(db, examId);
    const batchIds = exam.batches.map((b) => b.batchId);
    const [roster, attempts, questions] = await Promise.all([
      db.batchStudent.findMany({
        where: { batchId: { in: batchIds }, leftAt: null, membership: { status: 'active', role: 'student' } },
        select: { membership: { select: { id: true, rollNo: true, displayName: true, user: { select: { name: true } } } } },
      }),
      db.examAttempt.findMany({
        where: { examId },
        orderBy: [{ attemptNo: 'asc' }],
        include: { membership: { select: { id: true, rollNo: true, displayName: true, user: { select: { name: true } } } } },
      }),
      db.examQuestion.findMany({ where: { examId }, orderBy: { position: 'asc' } }),
    ]);

    const students = new Map<string, { id: string; rollNo: string | null; name: string }>();
    for (const r of [...roster.map((x) => x.membership), ...attempts.map((a) => a.membership)]) {
      students.set(r.id, { id: r.id, rollNo: r.rollNo, name: r.displayName || r.user.name });
    }
    const finished = attempts.filter((a) => a.status !== 'in_progress');
    const best = bestAttempts(finished);
    const total = Number(exam.totalMarks);
    const ranked = rankByScore([...best.values()].map((a) => ({ attempt: a, score: Number(a.score ?? 0) })));
    const rankOf = new Map(ranked.map((r) => [r.attempt.membershipId, r.rank]));

    const rows = [...students.values()].map((s) => {
      const mine = attempts.filter((a) => a.membershipId === s.id);
      const b = best.get(s.id);
      const score = b ? Number(b.score ?? 0) : null;
      return {
        student: s,
        attempts: mine.length,
        inProgress: mine.some((a) => a.status === 'in_progress'),
        bestAttemptId: b?.id ?? null,
        score,
        percent: score != null && total > 0 ? round2((score / total) * 100) : null,
        passed: score != null && exam.passPercent != null && total > 0 ? (score / total) * 100 >= exam.passPercent : null,
        rank: rankOf.get(s.id) ?? null,
        needsGrading: b?.needsGrading ?? false,
        submittedAt: b?.submittedAt ?? null,
        timeTakenSeconds: b?.submittedAt ? Math.round((b.submittedAt.getTime() - b.startedAt.getTime()) / 1000) : null,
        autoSubmitted: b?.autoSubmitted ?? false,
        endReason: b?.endReason ?? null,
        focusLossCount: b?.focusLossCount ?? 0,
        totalAwaySeconds: b?.totalAwaySeconds ?? 0,
      };
    });
    rows.sort((a, b) => (a.rank ?? 1e9) - (b.rank ?? 1e9) || a.student.name.localeCompare(b.student.name));

    // Per-question analytics over each student's best attempt.
    const bestIds = [...best.values()].map((a) => a.id);
    const answerStats = bestIds.length
      ? await db.examAnswer.groupBy({ by: ['questionId', 'isCorrect'], where: { attemptId: { in: bestIds } }, _count: { _all: true } })
      : [];
    const answeredRows = bestIds.length
      ? await db.examAnswer.findMany({ where: { attemptId: { in: bestIds } }, select: { questionId: true, response: true } })
      : [];
    const answered = new Map<string, number>();
    for (const a of answeredRows) if (!isBlank(a.response as ExamResponse | null)) answered.set(a.questionId, (answered.get(a.questionId) ?? 0) + 1);
    const correctCount = new Map<string, number>();
    for (const s of answerStats) if (s.isCorrect) correctCount.set(s.questionId, s._count._all);

    const scores = [...best.values()].map((a) => Number(a.score ?? 0));
    return {
      exam: presentExam(exam),
      summary: {
        eligible: students.size,
        attempted: best.size,
        notAttempted: rows.filter((r) => r.attempts === 0).length,
        inProgress: rows.filter((r) => r.inProgress).length,
        needsGrading: finished.filter((a) => a.needsGrading).length,
        passed: exam.passPercent != null ? rows.filter((r) => r.passed).length : null,
        ...summaryStats(scores),
      },
      students: rows,
      questions: questions.map((q) => ({
        id: q.id,
        position: q.position,
        type: q.type,
        text: q.text.slice(0, 200),
        marks: Number(q.marks),
        answered: answered.get(q.id) ?? 0,
        correct: correctCount.get(q.id) ?? 0,
        correctPercent: best.size ? round2(((correctCount.get(q.id) ?? 0) / best.size) * 100) : null,
      })),
    };
  },

  async attemptDetail(db: TenantDb, examId: string, attemptId: string) {
    await getExam(db, examId);
    let attempt = await db.examAttempt.findFirst({
      where: { id: attemptId, examId },
      include: { membership: { select: { id: true, rollNo: true, displayName: true, user: { select: { name: true } } } } },
    });
    if (!attempt) throw Errors.notFound('Attempt');
    if (await finalizeIfExpired(db, attempt)) attempt = { ...attempt, ...(await db.examAttempt.findUniqueOrThrow({ where: { id: attemptId } })) };
    const [questions, answers] = await Promise.all([
      db.examQuestion.findMany({ where: { examId }, orderBy: { position: 'asc' } }),
      db.examAnswer.findMany({ where: { attemptId } }),
    ]);
    const byQ = new Map(answers.map((a) => [a.questionId, a]));
    return {
      attempt: { ...attempt, score: num(attempt.score), questionOrder: undefined, optionOrder: undefined },
      answers: questions.map((q) => {
        const a = byQ.get(q.id);
        return {
          question: presentQuestionForTeacher(q),
          response: (a?.response as ExamResponse | null) ?? null,
          isCorrect: a?.isCorrect ?? null,
          marksAwarded: num(a?.marksAwarded),
          feedback: a?.feedback ?? null,
          needsGrading: q.type === 'descriptive' && a != null && !isBlank(a.response as ExamResponse | null) && a.marksAwarded == null,
        };
      }),
    };
  },

  /** Teacher marks descriptive answers (or overrides an auto grade). */
  async grade(db: TenantDb, examId: string, attemptId: string, grades: { questionId: string; marks: number; feedback?: string | null }[], actor: Actor) {
    await getExam(db, examId);
    const result = await db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM exam_attempts WHERE id = ${attemptId} AND tenant_id = ${actor.tenantId} FOR UPDATE`;
      const attempt = await tx.examAttempt.findFirst({ where: { id: attemptId, examId } });
      if (!attempt) throw Errors.notFound('Attempt');
      if (attempt.status === 'in_progress') throw new AppError(409, 'ATTEMPT_IN_PROGRESS', 'The student hasn’t submitted yet');
      const questions = await tx.examQuestion.findMany({ where: { examId, id: { in: grades.map((g) => g.questionId) } } });
      const qOf = new Map(questions.map((q) => [q.id, q]));
      for (const g of grades) {
        const q = qOf.get(g.questionId);
        if (!q) throw new AppError(400, 'INVALID_QUESTION', 'Question is not part of this exam', { questionId: g.questionId });
        if (g.marks > Number(q.marks) || g.marks < -Number(q.negativeMarks)) {
          throw new AppError(400, 'MARKS_OUT_OF_RANGE', `Marks must be between ${-Number(q.negativeMarks)} and ${Number(q.marks)}`, { questionId: q.id });
        }
        const data = { marksAwarded: g.marks, isCorrect: g.marks >= Number(q.marks), feedback: g.feedback ?? null, gradedByUserId: actor.actorUserId, gradedAt: new Date() };
        await tx.examAnswer.upsert({
          where: { attemptId_questionId: { attemptId, questionId: q.id } },
          create: { attemptId, questionId: q.id, response: Prisma.DbNull, ...data } as Prisma.ExamAnswerUncheckedCreateInput,
          update: data,
        });
      }
      return recomputeAttemptScore(tx as unknown as TenantDb, attemptId, examId);
    });
    await audit({ ...actor, action: 'exam.grade', entity: 'exam_attempt', entityId: attemptId, after: { grades, score: result.score } });
    return result;
  },
};

/** Best finished attempt per student (highest score; earliest wins a tie). */
function bestAttempts(finished: ExamAttempt[]) {
  const best = new Map<string, ExamAttempt>();
  for (const a of finished) {
    const cur = best.get(a.membershipId);
    if (!cur || Number(a.score ?? 0) > Number(cur.score ?? 0)) best.set(a.membershipId, a);
  }
  return best;
}

async function recomputeAttemptScore(db: TenantDb, attemptId: string, examId: string) {
  const [questions, answers] = await Promise.all([
    db.examQuestion.findMany({ where: { examId }, select: { id: true, type: true } }),
    db.examAnswer.findMany({ where: { attemptId } }),
  ]);
  const typeOf = new Map(questions.map((q) => [q.id, q.type]));
  const score = round2(answers.reduce((s, a) => s + Number(a.marksAwarded ?? 0), 0));
  const needsGrading = answers.some(
    (a) => typeOf.get(a.questionId) === 'descriptive' && a.marksAwarded == null && !isBlank(a.response as ExamResponse | null),
  );
  const u = await db.examAttempt.update({ where: { id: attemptId }, data: { score, needsGrading, status: needsGrading ? 'submitted' : 'graded' } });
  return { score, needsGrading, status: u.status };
}

// ── Submitting & finalising ─────────────────────────────────────────────

/**
 * Grades and closes an attempt. Idempotent: a second call (double click,
 * the job racing the student) returns the already-submitted attempt.
 */
export async function submitAttempt(db: TenantDb, attemptId: string, opts: { auto: boolean; reason?: ExamEndReason }) {
  return db.$transaction(async (tx) => {
    const locked = await tx.examAttempt.findUnique({ where: { id: attemptId }, select: { tenantId: true } });
    if (!locked) throw Errors.notFound('Attempt');
    await tx.$queryRaw`SELECT id FROM exam_attempts WHERE id = ${attemptId} AND tenant_id = ${locked.tenantId} FOR UPDATE`;
    const attempt = await tx.examAttempt.findUniqueOrThrow({ where: { id: attemptId } });
    if (attempt.status !== 'in_progress') return attempt;

    const [questions, answers] = await Promise.all([
      tx.examQuestion.findMany({ where: { examId: attempt.examId } }),
      tx.examAnswer.findMany({ where: { attemptId } }),
    ]);
    const byQ = new Map(answers.map((a) => [a.questionId, a]));
    let score = 0;
    let needsGrading = false;
    for (const q of questions) {
      const a = byQ.get(q.id);
      const response = (a?.response as ExamResponse | null) ?? null;
      const g = gradeAnswer(gradable(q), response);
      if (g.marks === null) needsGrading = true;
      else score += g.marks;
      const data = { isCorrect: g.isCorrect, marksAwarded: g.marks };
      if (a) await tx.examAnswer.update({ where: { id: a.id }, data });
      else await tx.examAnswer.create({ data: { attemptId, questionId: q.id, response: Prisma.DbNull, ...data } as Prisma.ExamAnswerUncheckedCreateInput });
    }
    const now = new Date();
    return tx.examAttempt.update({
      where: { id: attemptId },
      data: {
        status: needsGrading ? 'submitted' : 'graded',
        submittedAt: opts.auto && attempt.deadlineAt < now ? attempt.deadlineAt : now,
        autoSubmitted: opts.auto,
        endReason: opts.reason ?? (opts.auto ? 'time_up' : 'submitted'),
        awaySince: null,
        score: round2(score),
        needsGrading,
      },
    });
  });
}

export const isExpired = (a: Pick<ExamAttempt, 'status' | 'deadlineAt'>, now = Date.now()) =>
  a.status === 'in_progress' && now > a.deadlineAt.getTime() + SUBMIT_GRACE_MS;

/** Returns true when it had to auto-submit. */
export async function finalizeIfExpired(db: TenantDb, a: Pick<ExamAttempt, 'id' | 'status' | 'deadlineAt'>) {
  if (!isExpired(a)) return false;
  await submitAttempt(db, a.id, { auto: true });
  return true;
}

async function finalizeExpiredForExam(db: TenantDb, examId: string) {
  const stale = await db.examAttempt.findMany({
    where: { examId, status: 'in_progress', deadlineAt: { lt: new Date(Date.now() - SUBMIT_GRACE_MS) } },
    select: { id: true },
  });
  for (const a of stale) await submitAttempt(db, a.id, { auto: true });
}

/**
 * Background job: auto-submit every expired attempt on the platform.
 * DELIBERATE cross-tenant read (base client) to find work; each attempt is then
 * graded through its own tenant's scoped client.
 */
export async function finalizeExpiredAttempts(limit = 500) {
  const stale = await prisma.examAttempt.findMany({
    where: { status: 'in_progress', deadlineAt: { lt: new Date(Date.now() - SUBMIT_GRACE_MS) } },
    select: { id: true, tenantId: true },
    take: limit,
  });
  let done = 0;
  for (const a of stale) {
    try {
      await submitAttempt(tenantDb(a.tenantId), a.id, { auto: true });
      done++;
    } catch (e) {
      console.error(`[exams] could not finalize attempt ${a.id}: ${(e as Error).message}`);
    }
  }
  return { found: stale.length, finalized: done };
}

// ── Proctoring: leaving the exam screen ─────────────────────────────────
//
// The page reports `hidden` when the exam tab/app goes to the background and
// `visible` when it comes back. The SERVER measures the gap with its own clock
// (the client may also report its own measurement; we take the larger, since a
// student can only hurt themself by over-reporting). If the gap is longer than
// exam.maxAwaySeconds, the attempt is submitted with endReason = left_screen.
// Autosave calls never count as "came back" (they also fire while hidden).
// A browser can't truly be locked down: this deters casual switching; it can't
// stop a second device.

const awayLimitMs = (exam: Pick<Exam, 'maxAwaySeconds'>) => (exam.maxAwaySeconds == null ? null : exam.maxAwaySeconds * 1000 + AWAY_TOLERANCE_MS);

const LEFT_SCREEN = () =>
  new AppError(409, 'ATTEMPT_CLOSED', 'You left the exam screen for too long, so your exam was submitted.', { reason: 'left_screen' });

/** Ends the attempt if the student is still away past the limit. Returns true when it ended it. */
async function enforceAway(db: TenantDb, exam: Exam, a: ExamAttempt) {
  const limit = awayLimitMs(exam);
  if (a.status !== 'in_progress' || limit === null || !a.awaySince) return false;
  if (Date.now() - a.awaySince.getTime() <= limit) return false;
  await submitAttempt(db, a.id, { auto: true, reason: 'left_screen' });
  return true;
}

/** The student is back on the exam screen (visible event, page load). */
async function markReturned(db: TenantDb, exam: Exam, a: ExamAttempt, clientAwayMs = 0) {
  if (a.status !== 'in_progress') return { terminated: a.endReason === 'left_screen', awaySeconds: 0 };
  const now = Date.now();
  const serverAway = a.awaySince ? now - a.awaySince.getTime() : 0;
  // The page's own measurement can't be longer than the attempt has been running.
  const away = Math.max(serverAway, Math.min(clientAwayMs, now - a.startedAt.getTime()));
  if (away <= 0) return { terminated: false, awaySeconds: 0 };
  const limit = awayLimitMs(exam);
  if (limit !== null && away > limit) {
    await db.examAttempt.update({ where: { id: a.id }, data: { totalAwaySeconds: { increment: Math.round(away / 1000) } } });
    await submitAttempt(db, a.id, { auto: true, reason: 'left_screen' });
    return { terminated: true, awaySeconds: Math.round(away / 1000) };
  }
  await db.examAttempt.updateMany({
    where: { id: a.id, status: 'in_progress' },
    data: {
      awaySince: null,
      totalAwaySeconds: { increment: Math.round(away / 1000) },
      // The hidden event never arrived (offline at that moment): still count it.
      ...(a.awaySince ? {} : { focusLossCount: { increment: 1 } }),
    },
  });
  return { terminated: false, awaySeconds: Math.round(away / 1000) };
}

// ── Student side ────────────────────────────────────────────────────────

async function studentBatchIds(db: TenantDb, membershipId: string) {
  const rows = await db.batchStudent.findMany({ where: { membershipId, leftAt: null }, select: { batchId: true } });
  return rows.map((r) => r.batchId);
}

/** The exam, if this student may see it at all (published/closed, one of their batches). */
async function examForStudent(db: TenantDb, examId: string, student: Membership) {
  const batchIds = await studentBatchIds(db, student.id);
  const exam = await db.exam.findFirst({
    where: { id: examId, status: { in: ['published', 'closed'] }, batches: { some: { batchId: { in: batchIds } } } },
  });
  if (!exam) throw Errors.notFound('Exam');
  return exam;
}

async function myAttempts(db: TenantDb, examId: string, membershipId: string) {
  const rows = await db.examAttempt.findMany({ where: { examId, membershipId }, orderBy: { attemptNo: 'asc' } });
  let changed = false;
  for (const a of rows) changed = (await finalizeIfExpired(db, a)) || changed;
  return changed ? db.examAttempt.findMany({ where: { examId, membershipId }, orderBy: { attemptNo: 'asc' } }) : rows;
}

function attemptSummary(a: ExamAttempt, visible: boolean) {
  return {
    endReason: a.endReason,
    id: a.id,
    attemptNo: a.attemptNo,
    status: a.status,
    startedAt: a.startedAt,
    deadlineAt: a.deadlineAt,
    submittedAt: a.submittedAt,
    autoSubmitted: a.autoSubmitted,
    score: visible ? num(a.score) : null,
    needsGrading: visible ? a.needsGrading : null,
  };
}

const studentExamCard = (e: Exam) => ({
  id: e.id,
  title: e.title,
  instructions: e.instructions,
  durationMinutes: e.durationMinutes,
  startsAt: e.startsAt,
  endsAt: e.endsAt,
  totalMarks: Number(e.totalMarks),
  questionCount: e.questionCount,
  maxAttempts: e.maxAttempts,
  passPercent: e.passPercent,
  resultVisibility: e.resultVisibility,
  blockCopy: e.blockCopy,
  requireFullscreen: e.requireFullscreen,
  maxAwaySeconds: e.maxAwaySeconds,
  phase: examPhase(e),
  resultsVisible: resultsVisible(e),
});

export const examStudent = {
  async list(db: TenantDb, student: Membership) {
    const batchIds = await studentBatchIds(db, student.id);
    if (!batchIds.length) return [];
    const exams = await db.exam.findMany({
      where: { status: { in: ['published', 'closed'] }, batches: { some: { batchId: { in: batchIds } } } },
      orderBy: { startsAt: 'desc' },
      take: 200,
    });
    const attempts = await db.examAttempt.findMany({ where: { membershipId: student.id, examId: { in: exams.map((e) => e.id) } } });
    for (const a of attempts) {
      if (await finalizeIfExpired(db, a)) Object.assign(a, await db.examAttempt.findUniqueOrThrow({ where: { id: a.id } }));
    }
    return exams.map((e) => {
      const mine = attempts.filter((a) => a.examId === e.id);
      const visible = resultsVisible(e);
      const best = bestAttempts(mine.filter((a) => a.status !== 'in_progress')).get(student.id);
      return {
        ...studentExamCard(e),
        attemptsUsed: mine.length,
        inProgressAttemptId: mine.find((a) => a.status === 'in_progress')?.id ?? null,
        bestScore: visible && best ? num(best.score) : null,
        pendingGrading: visible && best ? best.needsGrading : false,
        canStart: examPhase(e) === 'live' && mine.length < e.maxAttempts && !mine.some((a) => a.status === 'in_progress'),
      };
    });
  },

  async detail(db: TenantDb, examId: string, student: Membership) {
    const exam = await examForStudent(db, examId, student);
    const attempts = await myAttempts(db, examId, student.id);
    const visible = resultsVisible(exam);
    return {
      exam: studentExamCard(exam),
      attempts: attempts.map((a) => attemptSummary(a, visible)),
      canStart: examPhase(exam) === 'live' && attempts.length < exam.maxAttempts && !attempts.some((a) => a.status === 'in_progress'),
      serverTime: new Date(),
    };
  },

  /** Start (or resume) an attempt. Safe to call twice. */
  async start(db: TenantDb, examId: string, student: Membership, meta: { ip?: string; userAgent?: string }) {
    if (student.role !== 'student') throw Errors.forbidden('Only students can take exams');
    const exam = await examForStudent(db, examId, student);
    const attempts = await myAttempts(db, examId, student.id);
    const running = attempts.find((a) => a.status === 'in_progress');
    if (running) {
      // Coming back (reload, another device) counts as returning to the screen.
      if ((await markReturned(db, exam, running)).terminated) throw LEFT_SCREEN();
      return examStudent.view(db, exam, running);
    }

    const phase = examPhase(exam);
    if (phase === 'scheduled') throw new AppError(409, 'EXAM_NOT_STARTED', 'This exam hasn’t started yet', { startsAt: exam.startsAt });
    if (phase !== 'live') throw new AppError(409, 'EXAM_ENDED', 'This exam has ended');
    if (attempts.length >= exam.maxAttempts) throw new AppError(409, 'NO_ATTEMPTS_LEFT', 'You have used all your attempts');

    const questions = await db.examQuestion.findMany({ where: { examId }, orderBy: { position: 'asc' } });
    if (!questions.length) throw new AppError(409, 'NO_QUESTIONS', 'This exam has no questions');
    const id = randomUUID();
    const order = exam.shuffleQuestions ? shuffled(questions.map((q) => q.id), `${id}:q`) : questions.map((q) => q.id);
    const optionOrder = exam.shuffleOptions
      ? Object.fromEntries(
          questions
            .filter((q) => q.type === 'single_choice' || q.type === 'multiple_choice')
            .map((q) => [q.id, shuffled((optionsOf(q) ?? []).map((o) => o.id), `${id}:${q.id}`)]),
        )
      : null;
    const now = new Date();
    const byDuration = new Date(now.getTime() + exam.durationMinutes * 60_000);
    try {
      const attempt = await db.examAttempt.create({
        data: {
          id,
          examId,
          membershipId: student.id,
          attemptNo: attempts.length + 1,
          status: 'in_progress',
          startedAt: now,
          deadlineAt: byDuration < exam.endsAt ? byDuration : exam.endsAt,
          questionOrder: order,
          optionOrder: jsonValue(optionOrder),
          ip: meta.ip?.slice(0, 64),
          userAgent: meta.userAgent?.slice(0, 255),
        } as unknown as Prisma.ExamAttemptUncheckedCreateInput,
      });
      return examStudent.view(db, exam, attempt, questions);
    } catch (e) {
      // Two tabs pressed Start together: the other one won; resume it.
      if (!isUniqueViolation(e)) throw e;
      const other = await db.examAttempt.findFirst({ where: { examId, membershipId: student.id, status: 'in_progress' } });
      if (!other) throw new AppError(409, 'NO_ATTEMPTS_LEFT', 'You have used all your attempts');
      return examStudent.view(db, exam, other, questions);
    }
  },

  /** Everything the exam screen needs. Never includes answer keys. */
  async view(db: TenantDb, exam: Exam, attempt: ExamAttempt, preloaded?: QuestionRow[]) {
    const questions = preloaded ?? (await db.examQuestion.findMany({ where: { examId: exam.id } }));
    const byId = new Map(questions.map((q) => [q.id, q]));
    const order = attempt.questionOrder as string[];
    const optionOrder = (attempt.optionOrder as Record<string, string[]> | null) ?? {};
    const answers = await db.examAnswer.findMany({ where: { attemptId: attempt.id }, select: { questionId: true, response: true } });
    const now = Date.now();
    return {
      exam: studentExamCard(exam),
      attempt: {
        id: attempt.id,
        attemptNo: attempt.attemptNo,
        status: attempt.status,
        startedAt: attempt.startedAt,
        deadlineAt: attempt.deadlineAt,
        remainingSeconds: Math.max(0, Math.floor((attempt.deadlineAt.getTime() - now) / 1000)),
      },
      serverTime: new Date(now),
      questions: order.map((id) => byId.get(id)).filter((q): q is QuestionRow => Boolean(q)).map((q) => presentQuestionForStudent(q, optionOrder[q.id])),
      responses: Object.fromEntries(answers.map((a) => [a.questionId, a.response])),
    };
  },

  async resume(db: TenantDb, examId: string, attemptId: string, student: Membership) {
    const exam = await examForStudent(db, examId, student);
    const attempt = await ownAttempt(db, examId, attemptId, student);
    if (await finalizeIfExpired(db, attempt)) throw new AppError(409, 'ATTEMPT_CLOSED', 'Time is up. Your answers were submitted.');
    if (attempt.status !== 'in_progress') throw closedError(attempt);
    if ((await markReturned(db, exam, attempt)).terminated) throw LEFT_SCREEN();
    return examStudent.view(db, exam, await db.examAttempt.findUniqueOrThrow({ where: { id: attempt.id } }));
  },

  /** Autosave. Accepts a batch so a flaky connection can catch up in one call. */
  async saveAnswers(db: TenantDb, examId: string, attemptId: string, student: Membership, answers: { questionId: string; response: ExamResponse | null }[]) {
    const exam = await examForStudent(db, examId, student);
    const attempt = await ownAttempt(db, examId, attemptId, student);
    if (await finalizeIfExpired(db, attempt)) throw new AppError(409, 'ATTEMPT_CLOSED', 'Time is up. Your answers were submitted.');
    if (attempt.status !== 'in_progress') throw closedError(attempt);
    if (exam.status === 'closed') throw new AppError(409, 'ATTEMPT_CLOSED', 'The teacher closed this exam', { reason: 'closed' });
    if (await enforceAway(db, exam, attempt)) throw LEFT_SCREEN();

    const allowed = new Set(attempt.questionOrder as string[]);
    const questions = await db.examQuestion.findMany({ where: { examId, id: { in: answers.map((a) => a.questionId) } } });
    const qOf = new Map(questions.map((q) => [q.id, q]));
    for (const a of answers) {
      const q = qOf.get(a.questionId);
      if (!q || !allowed.has(a.questionId)) throw new AppError(400, 'INVALID_QUESTION', 'Question is not part of this exam', { questionId: a.questionId });
      if (a.response && !isBlank(a.response)) {
        const problem = responseProblem({ type: q.type, options: optionsOf(q) }, a.response);
        if (problem) throw new AppError(400, 'INVALID_RESPONSE', problem, { questionId: a.questionId });
      }
    }
    await db.$transaction(
      answers.map((a) =>
        db.examAnswer.upsert({
          where: { attemptId_questionId: { attemptId, questionId: a.questionId } },
          create: { attemptId, questionId: a.questionId, response: jsonValue(a.response) } as Prisma.ExamAnswerUncheckedCreateInput,
          update: { response: jsonValue(a.response) },
        }),
      ),
    );
    return { saved: answers.length, remainingSeconds: Math.max(0, Math.floor((attempt.deadlineAt.getTime() - Date.now()) / 1000)) };
  },

  async submit(db: TenantDb, examId: string, attemptId: string, student: Membership) {
    const exam = await examForStudent(db, examId, student);
    const attempt = await ownAttempt(db, examId, attemptId, student);
    // Away too long → that is why it ends. After the grace window → time_up.
    const done = (await enforceAway(db, exam, attempt))
      ? await db.examAttempt.findUniqueOrThrow({ where: { id: attempt.id } })
      : await submitAttempt(db, attempt.id, { auto: isExpired(attempt) });
    const visible = resultsVisible(exam);
    return { attempt: attemptSummary(done, visible), resultsVisible: visible };
  },

  /** Screen events from the exam page: hidden (left) / visible (came back). */
  async screenEvent(db: TenantDb, examId: string, attemptId: string, student: Membership, ev: { type: 'hidden' | 'visible'; awayMs?: number }) {
    const exam = await examForStudent(db, examId, student);
    const attempt = await ownAttempt(db, examId, attemptId, student);
    if (attempt.status !== 'in_progress') return { terminated: attempt.endReason === 'left_screen', endReason: attempt.endReason };
    if (ev.type === 'hidden') {
      await db.examAttempt.updateMany({
        where: { id: attemptId, status: 'in_progress', awaySince: null },
        data: { awaySince: new Date(), focusLossCount: { increment: 1 } },
      });
      return { terminated: false, maxAwaySeconds: exam.maxAwaySeconds };
    }
    const r = await markReturned(db, exam, attempt, ev.awayMs ?? 0);
    return { ...r, endReason: r.terminated ? 'left_screen' : null, maxAwaySeconds: exam.maxAwaySeconds };
  },

  /** Score, rank and review. Students. */
  async result(db: TenantDb, examId: string, student: Membership) {
    const exam = await examForStudent(db, examId, student);
    const attempts = await myAttempts(db, examId, student.id);
    const finished = attempts.filter((a) => a.status !== 'in_progress');
    if (!finished.length) throw new AppError(404, 'NO_RESULT', 'No submitted attempt yet');
    if (!resultsVisible(exam)) {
      throw new AppError(409, 'RESULTS_NOT_RELEASED', exam.resultVisibility === 'manual' ? 'Your teacher will release results soon' : 'Results will be shown when the exam ends', { endsAt: exam.endsAt });
    }
    const best = bestAttempts(finished).get(student.id)!;
    const total = Number(exam.totalMarks);
    const score = Number(best.score ?? 0);

    // Rank and class stats only once everyone has finished (the window is over).
    let rank: number | null = null;
    let classStats: ReturnType<typeof summaryStats> | null = null;
    if (examPhase(exam) === 'ended') {
      await finalizeExpiredForExam(db, examId);
      const all = await db.examAttempt.findMany({ where: { examId, status: { not: 'in_progress' } } });
      const bests = [...bestAttempts(all).values()].map((a) => ({ id: a.membershipId, score: Number(a.score ?? 0) }));
      rank = rankByScore(bests).find((r) => r.id === student.id)?.rank ?? null;
      classStats = summaryStats(bests.map((b) => b.score)); // aggregates only: no other student is named
    }

    const [questions, answers] = await Promise.all([
      db.examQuestion.findMany({ where: { examId } }),
      db.examAnswer.findMany({ where: { attemptId: best.id } }),
    ]);
    const byId = new Map(questions.map((q) => [q.id, q]));
    const byQ = new Map(answers.map((a) => [a.questionId, a]));
    const order = best.questionOrder as string[];
    return {
      exam: studentExamCard(exam),
      attempt: attemptSummary(best, true),
      score,
      totalMarks: total,
      percent: total > 0 ? round2((score / total) * 100) : null,
      passed: exam.passPercent != null && total > 0 ? (score / total) * 100 >= exam.passPercent : null,
      rank,
      classStats,
      review: order
        .map((id) => byId.get(id))
        .filter((q): q is QuestionRow => Boolean(q))
        .map((q) => {
          const a = byQ.get(q.id);
          return {
            question: presentQuestionForStudent(q),
            response: (a?.response as ExamResponse | null) ?? null,
            isCorrect: a?.isCorrect ?? null,
            marksAwarded: num(a?.marksAwarded),
            feedback: a?.feedback ?? null,
            correctAnswer: exam.showAnswers ? correctAnswerText(q) : null,
            explanation: exam.showAnswers ? q.explanation : null,
          };
        }),
    };
  },
};

function closedError(a: ExamAttempt) {
  return a.endReason === 'left_screen'
    ? LEFT_SCREEN()
    : new AppError(409, 'ATTEMPT_CLOSED', 'This attempt was already submitted', { reason: a.endReason });
}

async function ownAttempt(db: TenantDb, examId: string, attemptId: string, student: Membership) {
  const a = await db.examAttempt.findFirst({ where: { id: attemptId, examId, membershipId: student.id } });
  if (!a) throw Errors.notFound('Attempt');
  return a;
}
