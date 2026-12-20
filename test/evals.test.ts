// Copyright 2026 Asif Ali Rana
// SPDX-License-Identifier: Apache-2.0

/**
 * Runs each eval task's scripted oracle through the same grader the model runs
 * use. A failure means either the answer key or the server is wrong.
 */

import { describe, expect, it } from 'vitest';
import { extractAnswer, grade, openTask, TASKS, type ToolCallRecord } from '../evals/tasks.js';

describe('eval answer keys', () => {
  it('has at least 20 tasks with unique ids', () => {
    expect(TASKS.length).toBeGreaterThanOrEqual(20);
    expect(new Set(TASKS.map((t) => t.id)).size).toBe(TASKS.length);
  });

  for (const task of TASKS) {
    it(`oracle passes: ${task.id}`, async () => {
      const h = await openTask(task);
      try {
        const calls: ToolCallRecord[] = [];
        const toolNames = (await h.client.listTools()).tools.map((t) => t.name);
        const call = async (name: string, args: Record<string, unknown> = {}) => {
          const r = await h.call(name, args);
          calls.push({ name, input: args, isError: r.isError });
          return r;
        };
        const answer = await task.oracle({ call, toolNames });
        const failures = grade(task, extractAnswer(`ANSWER: ${answer}`), { world: h.mock.world, requests: h.mock.requests, calls });
        expect(failures, `answer was "${answer}"`).toEqual([]);
      } finally {
        await h.close();
      }
    });
  }

  it('reads the last ANSWER line and strips markdown', () => {
    expect(extractAnswer('ANSWER: draft\nMore text\n**ANSWER:** Alex Sample')).toBe('Alex Sample');
    expect(extractAnswer('no answer here')).toBeUndefined();
  });

  it('fails a wrong answer', () => {
    const task = TASKS.find((t) => t.id === 'late-now')!;
    const empty = { world: { memos: [] } as never, requests: [], calls: [] };
    expect(grade(task, 'Sam Example, Alex Sample', empty)).toEqual(['answer includes "Sam"']);
    expect(grade(task, '**Alex Sample**', empty)).toEqual([]);
    expect(grade(task, undefined, empty)).toEqual(['no ANSWER line']);
  });
});
