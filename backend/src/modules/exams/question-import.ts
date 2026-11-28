/**
 * Bulk question upload (CSV; Excel → "Save as CSV").
 *
 * One question per row. Headers are case-insensitive; spaces, dashes and
 * underscores are ignored ("Option A" = "option_a").
 *
 *   type          single | multiple | true_false | numeric | short | written   (aliases accepted)
 *   question      the question text (required)
 *   option_a…j    choice options (single/multiple)
 *   correct       single/multiple: letters "B" or "A,C" (or numbers "2" / "1,3")
 *                 true_false: true/false · numeric: the number · short: answers separated by |
 *   tolerance     numeric only: allowed ± error (default 0)
 *   case_sensitive short only: yes/no (default no)
 *   marks         default 1 (or the upload's default) · negative_marks default 0
 *   explanation, image_url, subject, chapter, difficulty (easy|medium|hard), tags (separated by |)
 *
 * Validation is all-or-nothing: if any row has a problem nothing is saved, and
 * every problem is reported with its line number so the file can be fixed in one go.
 */
import { z } from 'zod';
import { parseCsv, csvCell } from '../../lib/csv';
import { questionInput, type QuestionInput } from './exam.schemas';

export const MAX_IMPORT_ROWS = 1000;

export const bankMeta = z.object({
  subject: z.string().trim().max(120).nullable().optional(),
  chapter: z.string().trim().max(160).nullable().optional(),
  difficulty: z.enum(['easy', 'medium', 'hard']).nullable().optional(),
  tags: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
});
export type BankMeta = z.infer<typeof bankMeta>;

export interface ParsedRow {
  line: number;
  question: QuestionInput;
  meta: BankMeta;
}
export interface RowError {
  line: number;
  message: string;
}

const TYPE_ALIASES: Record<string, QuestionInput['type']> = {
  single: 'single_choice', singlechoice: 'single_choice', mcq: 'single_choice', scq: 'single_choice', choice: 'single_choice',
  multiple: 'multiple_choice', multiplechoice: 'multiple_choice', msq: 'multiple_choice', multi: 'multiple_choice', mcqmulti: 'multiple_choice',
  truefalse: 'true_false', tf: 'true_false', boolean: 'true_false',
  numeric: 'numeric', number: 'numeric', integer: 'numeric', numerical: 'numeric', nat: 'numeric',
  short: 'short_text', shorttext: 'short_text', fill: 'short_text', fillblank: 'short_text', fillintheblank: 'short_text', oneword: 'short_text',
  written: 'descriptive', descriptive: 'descriptive', long: 'descriptive', essay: 'descriptive', subjective: 'descriptive', theory: 'descriptive',
};
const norm = (h: string) => h.toLowerCase().replace(/[\s_\-/]+/g, '');
const yes = (v: string) => /^(y|yes|true|1|t)$/i.test(v.trim());
const LETTERS = 'abcdefghij';

export const TEMPLATE_HEADERS = [
  'type', 'question', 'option_a', 'option_b', 'option_c', 'option_d', 'option_e', 'correct', 'marks', 'negative_marks',
  'tolerance', 'explanation', 'subject', 'chapter', 'difficulty', 'tags', 'image_url',
];

export function templateCsv() {
  const rows = [
    TEMPLATE_HEADERS,
    ['single', 'What is 7 × 8?', '54', '56', '64', '48', '', 'B', '4', '1', '', '7 × 8 = 56', 'Mathematics', 'Multiplication', 'easy', 'class-5', ''],
    ['multiple', 'Which are prime numbers?', '2', '9', '13', '21', '', 'A,C', '4', '1', '', '', 'Mathematics', 'Primes', 'medium', '', ''],
    ['true_false', 'The sum of angles in a triangle is 180°.', '', '', '', '', '', 'true', '2', '0', '', '', 'Mathematics', 'Triangles', 'easy', '', ''],
    ['numeric', 'g on Earth in m/s² (one decimal)?', '', '', '', '', '', '9.8', '2', '0', '0.1', '', 'Physics', 'Gravitation', 'medium', '', ''],
    ['short', 'Capital of India?', '', '', '', '', '', 'New Delhi|Delhi', '1', '0', '', '', 'GK', 'Capitals', 'easy', '', ''],
    ['written', 'Explain photosynthesis in 5 lines.', '', '', '', '', '', '', '5', '0', '', '', 'Biology', 'Plants', 'hard', '', ''],
  ];
  return rows.map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

/** First readable message from a zod error, e.g. "options: Mark exactly one correct option". */
function zodMessage(e: z.ZodError) {
  const i = e.issues[0];
  const path = i.path.filter((p) => typeof p === 'string').join('.');
  return path ? `${path}: ${i.message}` : i.message;
}

export function parseQuestionCsv(
  text: string,
  defaults: { marks?: number; negativeMarks?: number } & BankMeta = {},
): { rows: ParsedRow[]; errors: RowError[]; total: number } {
  const table = parseCsv(text);
  if (table.length < 2) return { rows: [], errors: [{ line: 1, message: 'The file has no question rows. Start from the template.' }], total: 0 };
  const header = table[0].map(norm);
  const col = (name: string) => header.indexOf(norm(name));
  if (col('question') < 0 || col('type') < 0) {
    return { rows: [], errors: [{ line: 1, message: 'The first row must be the header, with at least "type" and "question" columns.' }], total: 0 };
  }
  const body = table.slice(1);
  if (body.length > MAX_IMPORT_ROWS) {
    return { rows: [], errors: [{ line: 1, message: `At most ${MAX_IMPORT_ROWS} questions per upload. Split the file.` }], total: body.length };
  }
  const optionCols = [...LETTERS].map((l, i) => {
    const byLetter = col(`option_${l}`);
    return byLetter >= 0 ? byLetter : col(`option${i + 1}`);
  });

  const rows: ParsedRow[] = [];
  const errors: RowError[] = [];
  body.forEach((cells, i) => {
    const line = i + 2; // 1-based, plus the header
    const get = (name: string) => {
      const c = col(name);
      return c >= 0 ? (cells[c] ?? '').trim() : '';
    };
    try {
      const type = TYPE_ALIASES[norm(get('type'))];
      if (!type) throw new Error(`type: "${get('type')}" is not a question type. Use single, multiple, true_false, numeric, short or written`);
      const num = (name: string, fallback?: number) => {
        const v = get(name);
        if (v === '') return fallback;
        const n = Number(v.replace(',', '.'));
        if (!Number.isFinite(n)) throw new Error(`${name} must be a number`);
        return n;
      };
      const base = {
        type,
        text: get('question'),
        marks: num('marks', defaults.marks ?? 1),
        negativeMarks: num('negativemarks', defaults.negativeMarks ?? 0),
        explanation: get('explanation') || null,
        imageUrl: get('imageurl') || null,
      };
      const correct = get('correct');
      let raw: Record<string, unknown>;
      if (type === 'single_choice' || type === 'multiple_choice') {
        const opts = optionCols.map((c) => (c >= 0 ? (cells[c] ?? '').trim() : '')).map((text, k) => ({ text, k })).filter((o) => o.text);
        const picks = correct
          .split(/[,;|\s]+/)
          .filter(Boolean)
          .map((p) => (/^\d+$/.test(p) ? Number(p) - 1 : LETTERS.indexOf(p.toLowerCase())));
        if (!picks.length) throw new Error('correct: say which option is right, e.g. B or A,C');
        if (picks.some((p) => p < 0 || !opts.some((o) => o.k === p))) throw new Error(`correct: "${correct}" points to an empty or unknown option`);
        raw = { ...base, options: opts.map((o) => ({ text: o.text, correct: picks.includes(o.k) })) };
      } else if (type === 'true_false') {
        if (!/^(true|false|t|f|yes|no|y|n)$/i.test(correct)) throw new Error('correct: use true or false');
        raw = { ...base, correct: yes(correct) };
      } else if (type === 'numeric') {
        raw = { ...base, answer: num('correct'), tolerance: num('tolerance', 0) };
        if (raw.answer === undefined) throw new Error('correct: the right number is required');
      } else if (type === 'short_text') {
        raw = { ...base, acceptedAnswers: correct.split('|').map((s) => s.trim()).filter(Boolean), caseSensitive: yes(get('casesensitive')) };
      } else {
        raw = base;
      }
      const q = questionInput.safeParse(raw);
      if (!q.success) throw new Error(zodMessage(q.error));
      const tags = get('tags') ? get('tags').split('|').map((t) => t.trim()).filter(Boolean) : (defaults.tags ?? []);
      const meta = bankMeta.safeParse({
        subject: get('subject') || defaults.subject || null,
        chapter: get('chapter') || defaults.chapter || null,
        difficulty: (get('difficulty').toLowerCase() || defaults.difficulty) ?? null,
        tags,
      });
      if (!meta.success) throw new Error(zodMessage(meta.error));
      rows.push({ line, question: q.data, meta: meta.data });
    } catch (e) {
      errors.push({ line, message: (e as Error).message });
    }
  });
  return { rows, errors, total: body.length };
}
