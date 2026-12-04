import { z } from 'zod';
import type { ExamQuestionType } from '@prisma/client';
import { pageQuery } from '../../lib/pagination';
import { TRUE_FALSE_OPTIONS, newOptionId, round2, type AnswerKey, type ExamOption } from './exam.grading';

const MAX_QUESTIONS = 300;
export const LIMITS = { MAX_QUESTIONS };

const marks = z.number().min(0.25).max(100).transform(round2);
const negative = z.number().min(0).max(100).default(0).transform(round2);
/** An https:// image, or one uploaded to Classora (/api/v1/[t/<slug>/]files/<id>/public). */
const imageUrl = z
  .string()
  .trim()
  .max(1000)
  .refine((u) => /^https:\/\/[^\s"'<>]+$/.test(u) || /^\/api\/v1\/(t\/[a-z0-9-]+\/)?files\/[0-9a-f-]{36}\/public$/.test(u), 'Upload the image, or use an https:// link');

const common = {
  text: z.string().trim().min(1).max(5000),
  imageUrl: imageUrl.nullable().optional(),
  marks,
  negativeMarks: negative,
  explanation: z.string().trim().max(5000).nullable().optional(),
};

const optionInput = z
  .object({
    id: z.string().regex(/^[a-z0-9]{1,16}$/).optional(),
    /** May be empty when the option is an image. */
    text: z.string().trim().max(1000).default(''),
    imageUrl: imageUrl.nullable().optional(),
    correct: z.boolean().default(false),
  })
  .refine((o) => o.text || o.imageUrl, { message: 'Each option needs text or an image', path: ['text'] });
const options = z.array(optionInput).min(2).max(10);

/**
 * What teachers send. Answer keys are written in the friendliest form
 * (options marked `correct`, a number, a list of accepted answers) and stored
 * normalised as {options, answerKey}.
 */
export const questionInput = z
  .discriminatedUnion('type', [
    z.object({ type: z.literal('single_choice'), ...common, options }),
    z.object({
      type: z.literal('multiple_choice'),
      ...common,
      options,
      /** JEE Advanced style: credit for some correct options when no wrong one is picked. */
      partialMarking: z.boolean().default(false),
    }),
    z.object({ type: z.literal('true_false'), ...common, correct: z.boolean() }),
    z.object({ type: z.literal('numeric'), ...common, answer: z.number().finite(), tolerance: z.number().min(0).default(0) }),
    z.object({
      type: z.literal('short_text'),
      ...common,
      acceptedAnswers: z.array(z.string().trim().min(1).max(500)).min(1).max(20),
      caseSensitive: z.boolean().default(false),
    }),
    z.object({ type: z.literal('descriptive'), ...common }),
  ])
  .superRefine((q, ctx) => {
    if (q.negativeMarks > q.marks) ctx.addIssue({ code: 'custom', path: ['negativeMarks'], message: 'Negative marks cannot be more than the marks' });
    if (q.type === 'single_choice' || q.type === 'multiple_choice') {
      const n = q.options.filter((o) => o.correct).length;
      if (q.type === 'single_choice' && n !== 1) ctx.addIssue({ code: 'custom', path: ['options'], message: 'Mark exactly one correct option' });
      if (q.type === 'multiple_choice' && n < 1) ctx.addIssue({ code: 'custom', path: ['options'], message: 'Mark at least one correct option' });
      const keys = q.options.map((o) => `${o.text.toLowerCase()}|${o.imageUrl ?? ''}`);
      if (new Set(keys).size !== keys.length) ctx.addIssue({ code: 'custom', path: ['options'], message: 'Options must be different' });
    }
  });
export type QuestionInput = z.infer<typeof questionInput>;

/** Input → columns. Keeps existing option ids (so saved answers stay valid when a teacher fixes a typo). */
export function toQuestionData(q: QuestionInput): {
  type: ExamQuestionType;
  text: string;
  imageUrl: string | null;
  marks: number;
  negativeMarks: number;
  explanation: string | null;
  options: ExamOption[] | null;
  answerKey: AnswerKey;
} {
  const base = {
    type: q.type,
    text: q.text,
    imageUrl: q.imageUrl ?? null,
    marks: q.marks,
    negativeMarks: q.negativeMarks,
    explanation: q.explanation ?? null,
  };
  switch (q.type) {
    case 'single_choice':
    case 'multiple_choice': {
      const used = new Set<string>();
      const opts = q.options.map((o) => {
        let id = o.id && !used.has(o.id) ? o.id : newOptionId();
        while (used.has(id)) id = newOptionId();
        used.add(id);
        return { id, text: o.text, imageUrl: o.imageUrl ?? null, correct: o.correct };
      });
      const partial = q.type === 'multiple_choice' && q.partialMarking;
      return {
        ...base,
        options: opts.map(({ id, text, imageUrl: img }) => (img ? { id, text, imageUrl: img } : { id, text })),
        answerKey: { correct: opts.filter((o) => o.correct).map((o) => o.id), ...(partial ? { partial: true } : {}) },
      };
    }
    case 'true_false':
      return { ...base, options: TRUE_FALSE_OPTIONS, answerKey: { correct: [q.correct ? 'true' : 'false'] } };
    case 'numeric':
      return { ...base, options: null, answerKey: { value: q.answer, tolerance: q.tolerance } };
    case 'short_text':
      return { ...base, options: null, answerKey: { accepted: q.acceptedAnswers, caseSensitive: q.caseSensitive } };
    case 'descriptive':
      return { ...base, options: null, answerKey: null };
  }
}

// ── Exams ──
const isoDate = z.coerce.date();
const examFields = {
  title: z.string().trim().min(1).max(200),
  instructions: z.string().trim().max(10_000).nullable().optional(),
  durationMinutes: z.number().int().min(1).max(600),
  startsAt: isoDate,
  endsAt: isoDate,
  batchIds: z.array(z.string().uuid()).min(1).max(50),
  shuffleQuestions: z.boolean().default(false),
  shuffleOptions: z.boolean().default(false),
  maxAttempts: z.number().int().min(1).max(10).default(1),
  resultVisibility: z.enum(['immediate', 'after_close', 'manual']).default('after_close'),
  showAnswers: z.boolean().default(true),
  passPercent: z.number().int().min(1).max(100).nullable().optional(),
  blockCopy: z.boolean().default(true),
  /** Run the exam full screen; leaving full screen counts as leaving the exam. */
  requireFullscreen: z.boolean().default(true),
  /** Leaving the exam screen longer than this ends the attempt. null = only record it. */
  maxAwaySeconds: z.number().int().min(3).max(600).nullable().default(5),
};

const windowOk = (b: { startsAt?: Date; endsAt?: Date }) => !b.startsAt || !b.endsAt || b.endsAt > b.startsAt;
const windowMsg = { message: 'End time must be after the start time', path: ['endsAt'] };

export const createExamBody = z.object(examFields).refine(windowOk, windowMsg);
export const patchExamBody = z
  .object({
    title: examFields.title,
    instructions: examFields.instructions,
    durationMinutes: examFields.durationMinutes,
    startsAt: isoDate,
    endsAt: isoDate,
    batchIds: examFields.batchIds,
    shuffleQuestions: z.boolean(),
    shuffleOptions: z.boolean(),
    maxAttempts: examFields.maxAttempts,
    resultVisibility: examFields.resultVisibility,
    showAnswers: z.boolean(),
    passPercent: examFields.passPercent,
    blockCopy: z.boolean(),
    requireFullscreen: z.boolean(),
    maxAwaySeconds: z.number().int().min(3).max(600).nullable(),
  })
  .partial()
  .strict()
  .refine(windowOk, windowMsg);

export const examListQuery = pageQuery.extend({
  status: z.enum(['draft', 'published', 'closed', 'archived']).optional(),
  batchId: z.string().uuid().optional(),
  search: z.string().trim().max(100).optional(),
});

export const examIdParam = z.object({ id: z.string().uuid() });
export const questionParams = z.object({ id: z.string().uuid(), questionId: z.string().uuid() });
export const attemptParams = z.object({ id: z.string().uuid(), attemptId: z.string().uuid() });

export const reorderBody = z.object({ questionIds: z.array(z.string().uuid()).min(1).max(MAX_QUESTIONS) });
export const csvUpload = z.object({
  csv: z.string().min(1).max(2_000_000),
  /** true = validate and preview only, save nothing */
  dryRun: z.boolean().default(false),
  defaults: z
    .object({
      marks: z.number().min(0.25).max(100).optional(),
      negativeMarks: z.number().min(0).max(100).optional(),
      subject: z.string().trim().max(120).optional(),
      chapter: z.string().trim().max(160).optional(),
      difficulty: z.enum(['easy', 'medium', 'hard']).optional(),
    })
    .default({}),
});
export const importBody = z.union([
  z.object({ fromExamId: z.string().uuid() }).strict(),
  z.object({ questions: z.array(questionInput).min(1).max(MAX_QUESTIONS) }).strict(),
  csvUpload.strict(),
]);
export const fromBankBody = z.object({ bankItemIds: z.array(z.string().uuid()).min(1).max(MAX_QUESTIONS) });
export const gradesBody = z.object({
  grades: z
    .array(
      z.object({
        questionId: z.string().uuid(),
        marks: z.number().min(-100).max(100).transform(round2),
        feedback: z.string().trim().max(1000).nullable().optional(),
      }),
    )
    .min(1)
    .max(MAX_QUESTIONS),
});

// ── Student ──
export const responseSchema = z.union([
  z.object({ selected: z.array(z.string().max(16)).max(10) }).strict(),
  z.object({ value: z.number().finite() }).strict(),
  z.object({ text: z.string().max(20_000) }).strict(),
]);
export const saveAnswersBody = z.object({
  answers: z
    .array(z.object({ questionId: z.string().uuid(), response: responseSchema.nullable() }))
    .min(1)
    .max(MAX_QUESTIONS)
    .refine((a) => new Set(a.map((x) => x.questionId)).size === a.length, 'Duplicate questions in answers'),
});
export const eventBody = z.object({
  /** focus_lost = old name for hidden */
  type: z.enum(['hidden', 'visible', 'focus_lost']),
  /** On visible: how long the page measured it was away (ms). */
  awayMs: z.number().int().min(0).max(86_400_000).optional(),
});
