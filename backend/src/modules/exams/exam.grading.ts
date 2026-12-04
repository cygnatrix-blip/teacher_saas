/**
 * Pure exam logic: answer keys, response validation, grading, shuffling, ranking.
 * No database access here, so every rule is unit-tested in tests/exam-grading.test.ts.
 */
import { createHash, randomBytes } from 'node:crypto';
import type { ExamQuestionType } from '@prisma/client';

export interface ExamOption {
  id: string;
  /** May be empty when the option is an image. May contain $…$ maths. */
  text: string;
  imageUrl?: string | null;
}

export type AnswerKey =
  | { correct: string[]; partial?: boolean } // single_choice, multiple_choice (partial marking), true_false
  | { value: number; tolerance: number } // numeric
  | { accepted: string[]; caseSensitive: boolean } // short_text
  | null; // descriptive

export type ExamResponse = { selected: string[] } | { value: number } | { text: string };

export interface GradableQuestion {
  type: ExamQuestionType;
  options: ExamOption[] | null;
  answerKey: AnswerKey;
  marks: number;
  negativeMarks: number;
}

export const TRUE_FALSE_OPTIONS: ExamOption[] = [
  { id: 'true', text: 'True' },
  { id: 'false', text: 'False' },
];

export const isChoice = (t: ExamQuestionType) => t === 'single_choice' || t === 'multiple_choice' || t === 'true_false';

/** Two-decimal rounding that avoids float drift (0.1 + 0.2). */
export const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

export const newOptionId = () => randomBytes(4).toString('hex');

/** Collapse whitespace so " New  Delhi " matches "new delhi". */
const normText = (s: string, caseSensitive: boolean) => {
  const t = s.normalize('NFKC').trim().replace(/\s+/g, ' ');
  return caseSensitive ? t : t.toLowerCase();
};

/** True when the student left the question blank (blank answers never get negative marks). */
export function isBlank(r: ExamResponse | null | undefined): boolean {
  if (!r) return true;
  if ('selected' in r) return r.selected.length === 0;
  if ('value' in r) return r.value === null || r.value === undefined || Number.isNaN(r.value);
  return r.text.trim() === '';
}

/**
 * Validates a student's response against the question. Returns an error message,
 * or null when the response is acceptable. Blank responses are always acceptable.
 */
export function responseProblem(q: Pick<GradableQuestion, 'type' | 'options'>, r: ExamResponse): string | null {
  switch (q.type) {
    case 'single_choice':
    case 'true_false':
    case 'multiple_choice': {
      if (!('selected' in r) || !Array.isArray(r.selected)) return 'Pick one of the options';
      const ids = new Set((q.options ?? []).map((o) => o.id));
      if (r.selected.some((s) => !ids.has(s))) return 'Unknown option';
      if (new Set(r.selected).size !== r.selected.length) return 'Duplicate option';
      if (q.type !== 'multiple_choice' && r.selected.length > 1) return 'Pick only one option';
      return null;
    }
    case 'numeric':
      if (!('value' in r) || typeof r.value !== 'number' || !Number.isFinite(r.value)) return 'Enter a number';
      return null;
    case 'short_text':
    case 'descriptive':
      if (!('text' in r) || typeof r.text !== 'string') return 'Enter your answer as text';
      if (r.text.length > (q.type === 'short_text' ? 500 : 20_000)) return 'Answer is too long';
      return null;
  }
}

export interface GradeResult {
  /** null = cannot be auto-graded (descriptive) */
  isCorrect: boolean | null;
  /** null = waiting for the teacher */
  marks: number | null;
}

/**
 * Auto-grades one answer.
 *  - blank → 0, never negative
 *  - multiple_choice is all-or-nothing (the exact set of correct options), unless the
 *    question uses partial marking (JEE Advanced style): only correct options picked,
 *    but not all of them → marks × picked/correct; any wrong option → −negativeMarks
 *  - wrong → −negativeMarks
 *  - descriptive → needs manual grading (marks null), unless blank (0)
 */
export function gradeAnswer(q: GradableQuestion, r: ExamResponse | null | undefined): GradeResult {
  if (isBlank(r)) return { isCorrect: q.type === 'descriptive' ? null : false, marks: 0 };
  if (q.type === 'descriptive') return { isCorrect: null, marks: null };

  let correct = false;
  const key = q.answerKey;
  if (isChoice(q.type) && key && 'correct' in key && r && 'selected' in r) {
    const want = new Set(key.correct);
    correct = r.selected.length === want.size && r.selected.every((s) => want.has(s));
    if (!correct && q.type === 'multiple_choice' && key.partial && r.selected.every((s) => want.has(s))) {
      // Some, not all, of the correct options and nothing wrong: proportional credit.
      return { isCorrect: false, marks: round2((q.marks * r.selected.length) / want.size) };
    }
  } else if (q.type === 'numeric' && key && 'value' in key && r && 'value' in r) {
    correct = Math.abs(r.value - key.value) <= key.tolerance + 1e-9;
  } else if (q.type === 'short_text' && key && 'accepted' in key && r && 'text' in r) {
    const given = normText(r.text, key.caseSensitive);
    correct = key.accepted.some((a) => normText(a, key.caseSensitive) === given);
  }
  return { isCorrect: correct, marks: correct ? round2(q.marks) : round2(-q.negativeMarks) };
}

// ── Shuffling ───────────────────────────────────────────────────────────

/** Deterministic PRNG (mulberry32) seeded from a string, so orders are reproducible in tests. */
function rng(seed: string) {
  let a = createHash('sha256').update(seed).digest().readUInt32LE(0);
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function shuffled<T>(items: readonly T[], seed: string): T[] {
  const out = [...items];
  const next = rng(seed);
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(next() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

// ── Ranking ─────────────────────────────────────────────────────────────

/**
 * Standard competition ranking ("1224"): equal scores share a rank.
 * Ties are broken by nothing else on purpose: same marks, same rank.
 */
export function rankByScore<T extends { score: number }>(rows: T[]): (T & { rank: number })[] {
  const sorted = [...rows].sort((a, b) => b.score - a.score);
  let rank = 0;
  let prev: number | null = null;
  return sorted.map((r, i) => {
    if (prev === null || r.score !== prev) rank = i + 1;
    prev = r.score;
    return { ...r, rank };
  });
}

export function summaryStats(scores: number[]) {
  if (!scores.length) return { count: 0, average: null, highest: null, lowest: null, median: null };
  const s = [...scores].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return {
    count: s.length,
    average: round2(s.reduce((a, b) => a + b, 0) / s.length),
    highest: s[s.length - 1],
    lowest: s[0],
    median: s.length % 2 ? s[mid] : round2((s[mid - 1] + s[mid]) / 2),
  };
}
