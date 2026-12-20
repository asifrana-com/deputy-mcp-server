// Copyright 2026 Asif Ali Rana
// SPDX-License-Identifier: Apache-2.0

/**
 * Runs the eval tasks against a Claude model with the server's real tool list
 * and instructions. Deputy is the in-process mock, so nothing leaves the machine
 * except the calls to the Anthropic API.
 *
 *   npm run evals                          # all tasks, claude-sonnet-5-5
 *   npm run evals -- --task late-now       # one task (repeatable)
 *   npm run evals -- --model claude-opus-5-5 --effort high
 *   npm run evals -- --oracle              # scripted answers, no API calls
 *
 * Credentials: ANTHROPIC_API_KEY, or a profile from `ant auth login`.
 * Results go to evals/results/ (git-ignored).
 */

import Anthropic from '@anthropic-ai/sdk';
import { mkdirSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { VERSION } from '../src/version.js';
import { extractAnswer, grade, openTask, TASKS, type Task, type ToolCallRecord } from './tasks.js';

type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';

const { values } = parseArgs({
  options: {
    task: { type: 'string', multiple: true },
    model: { type: 'string', default: process.env.EVAL_MODEL ?? 'claude-sonnet-5-5' },
    effort: { type: 'string', default: process.env.EVAL_EFFORT ?? 'medium' },
    concurrency: { type: 'string', default: '4' },
    'max-turns': { type: 'string', default: '15' },
    oracle: { type: 'boolean', default: false },
  },
});

const MODEL = values.model!;
const EFFORT = values.effort as Effort;
const MAX_TURNS = Number(values['max-turns']);
const CONTEXT =
  'You are connected to the manager\'s Deputy account through the tools provided. ' +
  'The manager runs Riverside Café and Harbour Street Kitchen. ' +
  'Today is Wednesday 16 December 2026 and the time is 10:30 in New York (America/New_York).';

interface Usage {
  input: number;
  output: number;
  cache_read: number;
  cache_write: number;
}

interface TaskResult {
  id: string;
  passed: boolean;
  failures: string[];
  answer: string | null;
  final_text: string;
  tool_calls: ToolCallRecord[];
  tool_errors: number;
  turns: number;
  usage: Usage;
  served_by: string[];
  error: string | null;
  duration_ms: number;
}

const tasks = values.task?.length ? TASKS.filter((t) => values.task!.includes(t.id)) : TASKS;
if (!tasks.length) {
  console.error(`No task matches ${values.task!.join(', ')}. Ids: ${TASKS.map((t) => t.id).join(', ')}`);
  process.exit(2);
}

class FatalError extends Error {}

async function runTask(anthropic: Anthropic | undefined, task: Task): Promise<TaskResult> {
  const started = Date.now();
  const h = await openTask(task);
  const calls: ToolCallRecord[] = [];
  const usage: Usage = { input: 0, output: 0, cache_read: 0, cache_write: 0 };
  const servedBy = new Set<string>();
  let finalText = '';
  let turns = 0;
  let error: string | null = null;
  try {
    const listed = (await h.client.listTools()).tools;
    if (!anthropic) {
      const call = async (name: string, args: Record<string, unknown> = {}) => {
        const r = await h.call(name, args);
        calls.push({ name, input: args, isError: r.isError });
        return r;
      };
      finalText = `ANSWER: ${await task.oracle({ call, toolNames: listed.map((t) => t.name) })}`;
    } else {
      const tools: Anthropic.Beta.BetaTool[] = listed.map((t) => ({
        name: t.name,
        description: t.description ?? '',
        input_schema: t.inputSchema as Anthropic.Beta.BetaTool.InputSchema,
      }));
      const system = [h.client.getInstructions(), CONTEXT].filter(Boolean).join('\n\n');
      const messages: Anthropic.Beta.BetaMessageParam[] = [{ role: 'user', content: task.prompt }];
      for (;;) {
        if (turns >= MAX_TURNS) {
          error = `stopped after ${MAX_TURNS} turns`;
          break;
        }
        turns++;
        const response = await anthropic.beta.messages.create({
          model: MODEL,
          max_tokens: 16000,
          system,
          tools,
          messages,
          output_config: { effort: EFFORT },
          cache_control: { type: 'ephemeral' },
          // If the model declines, Anthropic re-runs the turn on a fallback model; served_by records it.
          betas: ['server-side-fallback-2026-07-01'],
          fallbacks: 'default',
        });
        usage.input += response.usage.input_tokens;
        usage.output += response.usage.output_tokens;
        usage.cache_read += response.usage.cache_read_input_tokens ?? 0;
        usage.cache_write += response.usage.cache_creation_input_tokens ?? 0;
        servedBy.add(response.model);
        messages.push({ role: 'assistant', content: response.content });

        if (response.stop_reason === 'refusal') {
          error = `refused (${response.stop_details?.category ?? 'no category'})`;
          break;
        }
        if (response.stop_reason === 'max_tokens') {
          error = 'hit max_tokens';
          break;
        }
        if (response.stop_reason === 'pause_turn') continue;
        const toolUses = response.content.filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === 'tool_use');
        if (response.stop_reason !== 'tool_use' || !toolUses.length) {
          finalText = response.content
            .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === 'text')
            .map((b) => b.text)
            .join('\n');
          break;
        }
        const results: Anthropic.Beta.BetaToolResultBlockParam[] = [];
        for (const use of toolUses) {
          try {
            const res = await h.client.callTool({ name: use.name, arguments: use.input as Record<string, unknown> });
            const text = (res.content as { type: string; text?: string }[])
              .filter((c) => c.type === 'text')
              .map((c) => c.text)
              .join('\n');
            calls.push({ name: use.name, input: use.input, isError: res.isError === true });
            results.push({ type: 'tool_result', tool_use_id: use.id, content: text || '(no content)', is_error: res.isError === true });
          } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            calls.push({ name: use.name, input: use.input, isError: true });
            results.push({ type: 'tool_result', tool_use_id: use.id, content: message, is_error: true });
          }
        }
        messages.push({ role: 'user', content: results });
      }
    }
  } catch (err) {
    if (err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.PermissionDeniedError) {
      throw new FatalError(`The Anthropic API refused the credentials (${err.status}). Set ANTHROPIC_API_KEY or run \`ant auth login\`.`);
    }
    if (err instanceof Anthropic.NotFoundError) throw new FatalError(`Model ${MODEL} was not found.`);
    if (err instanceof Anthropic.APIError) error = `API error ${String(err.status)}: ${err.message}`;
    else if (err instanceof Error && /authentication|api key|apiKey/i.test(err.message)) {
      throw new FatalError('No Anthropic credentials found. Set ANTHROPIC_API_KEY or run `ant auth login`.');
    } else error = err instanceof Error ? err.message : String(err);
  }

  const answer = extractAnswer(finalText);
  const failures = error ? [error] : grade(task, answer, { world: h.mock.world, requests: h.mock.requests, calls });
  await h.close();
  return {
    id: task.id,
    passed: failures.length === 0,
    failures,
    answer: answer ?? null,
    final_text: finalText,
    tool_calls: calls,
    tool_errors: calls.filter((c) => c.isError).length,
    turns,
    usage,
    served_by: [...servedBy],
    error,
    duration_ms: Date.now() - started,
  };
}

async function main() {
  const anthropic = values.oracle ? undefined : new Anthropic();
  const results: TaskResult[] = [];
  const queue = [...tasks];
  const worker = async () => {
    for (let task = queue.shift(); task; task = queue.shift()) {
      const r = await runTask(anthropic, task);
      results.push(r);
      const mark = r.passed ? 'PASS' : 'FAIL';
      console.log(`${mark}  ${r.id.padEnd(24)} ${String(r.tool_calls.length).padStart(2)} calls  ${r.failures.join('; ')}`);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Number(values.concurrency)) }, worker));
  results.sort((a, b) => tasks.findIndex((t) => t.id === a.id) - tasks.findIndex((t) => t.id === b.id));

  const total = results.reduce<Usage>(
    (acc, r) => ({
      input: acc.input + r.usage.input,
      output: acc.output + r.usage.output,
      cache_read: acc.cache_read + r.usage.cache_read,
      cache_write: acc.cache_write + r.usage.cache_write,
    }),
    { input: 0, output: 0, cache_read: 0, cache_write: 0 },
  );
  const passed = results.filter((r) => r.passed).length;
  const summary = {
    model: values.oracle ? 'oracle' : MODEL,
    effort: values.oracle ? null : EFFORT,
    server_version: VERSION,
    run_at: new Date().toISOString(),
    passed,
    total: results.length,
    tool_calls: results.reduce((n, r) => n + r.tool_calls.length, 0),
    tool_errors: results.reduce((n, r) => n + r.tool_errors, 0),
    tokens: total,
    fallbacks: results.filter((r) => r.served_by.some((m) => m !== MODEL)).map((r) => r.id),
  };
  console.log(
    `\n${passed}/${results.length} passed · ${summary.tool_calls} tool calls (${summary.tool_errors} returned errors)` +
      (values.oracle ? '' : ` · tokens in ${total.input}, cache read ${total.cache_read}, cache write ${total.cache_write}, out ${total.output}`),
  );
  if (summary.fallbacks.length) console.log(`Answered by a fallback model: ${summary.fallbacks.join(', ')}`);

  if (!values.oracle) {
    const dir = new URL('./results/', import.meta.url);
    mkdirSync(dir, { recursive: true });
    const file = new URL(`${summary.run_at.replace(/[:.]/g, '-')}-${MODEL}.json`, dir);
    writeFileSync(file, JSON.stringify({ summary, results }, null, 2) + '\n');
    console.log(`Results: ${file.pathname}`);
  }
  process.exitCode = passed === results.length ? 0 : 1;
}

main().catch((err: unknown) => {
  console.error(err instanceof FatalError ? err.message : err);
  process.exit(2);
});
