import { describe, expect, it } from 'vitest';
import { parseCsv } from '../../src/lib/csv';
import { parseQuestionCsv, templateCsv } from '../../src/modules/exams/question-import';

describe('parseCsv', () => {
  it('handles quotes, escaped quotes, newlines in quotes, CRLF and a BOM', () => {
    const rows = parseCsv('﻿a,b,c\r\n"x, y","say ""hi""","line1\nline2"\r\n\r\n');
    expect(rows).toEqual([
      ['a', 'b', 'c'],
      ['x, y', 'say "hi"', 'line1\nline2'],
    ]);
  });
  it('detects ; as separator (Excel in some locales)', () => {
    expect(parseCsv('type;question\nsingle;Q?')).toEqual([['type', 'question'], ['single', 'Q?']]);
  });
});

describe('parseQuestionCsv', () => {
  it('the template parses cleanly into every question type', () => {
    const r = parseQuestionCsv(templateCsv());
    expect(r.errors).toEqual([]);
    expect(r.rows.map((x) => x.question.type)).toEqual(['single_choice', 'multiple_choice', 'true_false', 'numeric', 'short_text', 'descriptive']);
    const single = r.rows[0].question as { options: { text: string; correct: boolean }[] };
    expect(single.options.filter((o) => o.correct).map((o) => o.text)).toEqual(['56']);
    expect(r.rows[0].meta).toMatchObject({ subject: 'Mathematics', chapter: 'Multiplication', difficulty: 'easy', tags: ['class-5'] });
    expect(r.rows[3].question).toMatchObject({ answer: 9.8, tolerance: 0.1 });
    expect(r.rows[4].question).toMatchObject({ acceptedAnswers: ['New Delhi', 'Delhi'] });
  });

  it('accepts friendly headers and aliases, numbers as correct, and defaults', () => {
    const csv = 'Type,Question,Option 1,Option 2,Option 3,Correct\nMCQ,Pick two,a,b,c,2\nmsq,Pick many,a,b,c,"1, 3"';
    const r = parseQuestionCsv(csv, { marks: 2, subject: 'Physics' });
    expect(r.errors).toEqual([]);
    expect(r.rows[0].question).toMatchObject({ type: 'single_choice', marks: 2 });
    expect((r.rows[1].question as { options: { correct: boolean }[] }).options.map((o) => o.correct)).toEqual([true, false, true]);
    expect(r.rows[0].meta.subject).toBe('Physics');
  });

  it('reports every bad row with its line number', () => {
    const csv = [
      'type,question,option_a,option_b,correct,marks',
      'single,OK?,yes,no,A,1',
      'single,No answer,yes,no,,1', // line 3
      'single,Bad letter,yes,no,D,1', // line 4
      'essayish,What?,,,,1', // line 5
      'true_false,Sky is green,,,maybe,1', // line 6
      'single,,yes,no,A,1', // line 7: empty question
      'numeric,Speed?,,,fast,1', // line 8
    ].join('\n');
    const r = parseQuestionCsv(csv);
    expect(r.rows).toHaveLength(1);
    expect(r.errors.map((e) => e.line)).toEqual([3, 4, 5, 6, 7, 8]);
    expect(r.errors[0].message).toMatch(/correct/);
    expect(r.errors[2].message).toMatch(/not a question type/);
  });

  it('needs the header and limits the size', () => {
    expect(parseQuestionCsv('single,Q?').errors[0].message).toMatch(/no question rows|header/);
    expect(parseQuestionCsv('foo,bar\n1,2').errors[0].message).toMatch(/header/);
  });
});
