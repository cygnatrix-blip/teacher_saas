import { describe, expect, it } from 'vitest';
import {
  gradeAnswer,
  isBlank,
  rankByScore,
  responseProblem,
  round2,
  shuffled,
  summaryStats,
  type GradableQuestion,
} from '../../src/modules/exams/exam.grading';
import { questionInput, toQuestionData } from '../../src/modules/exams/exam.schemas';

const opts = [
  { id: 'a', text: 'A' },
  { id: 'b', text: 'B' },
  { id: 'c', text: 'C' },
];
const q = (over: Partial<GradableQuestion>): GradableQuestion => ({
  type: 'single_choice',
  options: opts,
  answerKey: { correct: ['b'] },
  marks: 4,
  negativeMarks: 1,
  ...over,
});

describe('gradeAnswer', () => {
  it('single choice: right, wrong (negative), blank (never negative)', () => {
    expect(gradeAnswer(q({}), { selected: ['b'] })).toEqual({ isCorrect: true, marks: 4 });
    expect(gradeAnswer(q({}), { selected: ['a'] })).toEqual({ isCorrect: false, marks: -1 });
    expect(gradeAnswer(q({}), { selected: [] })).toEqual({ isCorrect: false, marks: 0 });
    expect(gradeAnswer(q({}), null)).toEqual({ isCorrect: false, marks: 0 });
  });

  it('multiple choice is all-or-nothing on the exact set', () => {
    const m = q({ type: 'multiple_choice', answerKey: { correct: ['a', 'c'] } });
    expect(gradeAnswer(m, { selected: ['c', 'a'] }).marks).toBe(4);
    expect(gradeAnswer(m, { selected: ['a'] }).marks).toBe(-1);
    expect(gradeAnswer(m, { selected: ['a', 'b', 'c'] }).marks).toBe(-1);
  });

  it('numeric uses the tolerance', () => {
    const n = q({ type: 'numeric', options: null, answerKey: { value: 9.81, tolerance: 0.01 }, negativeMarks: 0 });
    expect(gradeAnswer(n, { value: 9.8 }).isCorrect).toBe(true);
    expect(gradeAnswer(n, { value: 9.82 }).isCorrect).toBe(true);
    expect(gradeAnswer(n, { value: 9.7 })).toEqual({ isCorrect: false, marks: 0 });
  });

  it('short text ignores case and extra spaces unless case-sensitive', () => {
    const s = q({ type: 'short_text', options: null, answerKey: { accepted: ['New Delhi', 'Delhi'], caseSensitive: false }, negativeMarks: 0 });
    expect(gradeAnswer(s, { text: '  new   delhi ' }).isCorrect).toBe(true);
    expect(gradeAnswer(s, { text: 'Mumbai' }).isCorrect).toBe(false);
    const cs = q({ type: 'short_text', options: null, answerKey: { accepted: ['NaCl'], caseSensitive: true }, negativeMarks: 0 });
    expect(gradeAnswer(cs, { text: 'nacl' }).isCorrect).toBe(false);
    expect(gradeAnswer(cs, { text: 'NaCl' }).isCorrect).toBe(true);
  });

  it('descriptive waits for the teacher, but blank is simply 0', () => {
    const d = q({ type: 'descriptive', options: null, answerKey: null });
    expect(gradeAnswer(d, { text: 'Photosynthesis is…' })).toEqual({ isCorrect: null, marks: null });
    expect(gradeAnswer(d, { text: '   ' })).toEqual({ isCorrect: null, marks: 0 });
  });

  it('no float drift in marks', () => {
    expect(round2(0.1 + 0.2)).toBe(0.3);
    expect(gradeAnswer(q({ marks: 0.1 + 0.2 }), { selected: ['b'] }).marks).toBe(0.3);
  });
});

describe('responseProblem', () => {
  it('rejects unknown options, duplicates, and 2 picks on single choice', () => {
    expect(responseProblem(q({}), { selected: ['z'] })).toMatch(/Unknown/);
    expect(responseProblem(q({ type: 'multiple_choice' }), { selected: ['a', 'a'] })).toMatch(/Duplicate/);
    expect(responseProblem(q({}), { selected: ['a', 'b'] })).toMatch(/only one/);
    expect(responseProblem(q({ type: 'multiple_choice' }), { selected: ['a', 'b'] })).toBeNull();
  });
  it('checks the shape per type', () => {
    expect(responseProblem(q({ type: 'numeric', options: null }), { text: '5' })).toMatch(/number/);
    expect(responseProblem(q({ type: 'short_text', options: null }), { text: 'x'.repeat(501) })).toMatch(/too long/);
  });
  it('isBlank', () => {
    expect(isBlank({ selected: [] })).toBe(true);
    expect(isBlank({ text: ' ' })).toBe(true);
    expect(isBlank({ value: 0 })).toBe(false);
  });
});

describe('ranking & stats', () => {
  it('uses competition ranking (1, 2, 2, 4)', () => {
    const r = rankByScore([{ id: 'a', score: 10 }, { id: 'b', score: 20 }, { id: 'c', score: 20 }, { id: 'd', score: 30 }]);
    expect(r.map((x) => [x.id, x.rank])).toEqual([['d', 1], ['b', 2], ['c', 2], ['a', 4]]);
  });
  it('summary stats', () => {
    expect(summaryStats([])).toMatchObject({ count: 0, average: null });
    expect(summaryStats([4, 1, 3, 2])).toEqual({ count: 4, average: 2.5, highest: 4, lowest: 1, median: 2.5 });
  });
  it('shuffle is deterministic per seed and keeps every item', () => {
    const items = Array.from({ length: 20 }, (_, i) => i);
    expect(shuffled(items, 'x')).toEqual(shuffled(items, 'x'));
    expect(shuffled(items, 'x')).not.toEqual(shuffled(items, 'y'));
    expect([...shuffled(items, 'x')].sort((a, b) => a - b)).toEqual(items);
  });
});

describe('question input → stored answer key', () => {
  it('single choice needs exactly one correct option', () => {
    const bad = questionInput.safeParse({ type: 'single_choice', text: 'Q', marks: 1, options: [{ text: 'a', correct: true }, { text: 'b', correct: true }] });
    expect(bad.success).toBe(false);
  });
  it('negative marks cannot exceed marks', () => {
    expect(questionInput.safeParse({ type: 'true_false', text: 'Q', marks: 1, negativeMarks: 2, correct: true }).success).toBe(false);
  });
  it('keeps option ids so saved answers survive a typo fix', () => {
    const parsed = questionInput.parse({ type: 'multiple_choice', text: 'Q', marks: 2, options: [{ id: 'k1', text: 'x', correct: true }, { text: 'y' }] });
    const d = toQuestionData(parsed);
    expect(d.options?.[0].id).toBe('k1');
    expect(d.options?.[1].id).toMatch(/^[a-f0-9]{8}$/);
    expect(d.answerKey).toEqual({ correct: ['k1'] });
    expect(JSON.stringify(d.options)).not.toContain('correct'); // the key lives only in answerKey
  });
  it('true/false and numeric', () => {
    expect(toQuestionData(questionInput.parse({ type: 'true_false', text: 'Q', marks: 1, correct: false })).answerKey).toEqual({ correct: ['false'] });
    expect(toQuestionData(questionInput.parse({ type: 'numeric', text: 'Q', marks: 1, answer: 3.5 })).answerKey).toEqual({ value: 3.5, tolerance: 0 });
  });
});
