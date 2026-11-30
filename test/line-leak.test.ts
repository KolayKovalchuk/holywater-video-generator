import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createMockLlm, mockScriptResponder } from '../src/providers/llm/mock-llm.ts';
import { containsLine } from '../src/text/leak.ts';
import { LINE_PLACEHOLDER, maskLeaks, parseLine } from '../src/text/line.ts';
import { startRun } from '../src/workflow/runs.ts';
import type { Runtime } from '../src/workflow/runtime.ts';
import { cleanup, mockRuntime, NO_REVIEW_OPTS, tempDir } from './helpers.ts';

/** No quoted part of the line reaches the LLM or a video prompt (D5). Ideas without quotes: pipeline.test.ts. */

const CASES: { idea: string; masked: string; parts: string[] }[] = [
  {
    idea: 'She says "Stop now!" You must stop, now.',
    masked: 'She says [LINE] You must [LINE].',
    parts: ['Stop now!'],
  },
  {
    idea: 'A man says "Run now!" and "Hide here." He thinks run, now please.',
    masked: 'A man says [LINE] and [LINE] He thinks [LINE] please.',
    parts: ['Run now!', 'Hide here.'],
  },
  {
    idea: 'He says "I am leaving." Later she hears I am leaving again.',
    masked: 'He says [LINE] Later she hears [LINE] again.',
    parts: ['I am leaving.'],
  },
  {
    idea: 'She mutters "We\'re here." A sign: were here, it reads.',
    masked: 'She mutters [LINE] A sign: [LINE], it reads.',
    parts: ["We're here."],
  },
  {
    idea: 'She mutters "We’re here." He repeats: we\'re here, twice.',
    masked: 'She mutters [LINE] He repeats: [LINE], twice.',
    parts: ['We’re here.'],
  },
  {
    idea: 'He whispers "Twenty-five men." The 25 men wait.',
    masked: 'He whispers [LINE] The [LINE] wait.',
    parts: ['Twenty-five men.'],
  },
  {
    idea: 'He shouts "(Never) again!" and she writes NEVER AGAIN on the wall.',
    masked: 'He shouts [LINE] and she writes [LINE] on the wall.',
    parts: ['(Never) again!'],
  },
  {
    idea: 'She whispers "Run." and the dog starts to run home.',
    masked: 'She whispers [LINE] and the dog starts to [LINE] home.',
    parts: ['Run.'],
  },
];

describe('no quoted part of the line reaches the LLM or a video prompt (D5)', () => {
  it.each(CASES)('masks $idea', ({ idea, masked, parts }) => {
    const p = parseLine(idea);
    expect(p.maskedIdea).toBe(masked);
    expect(p.parts).toEqual(parts);
  });

  it('the guard before the LLM call recognises a mask that missed a part', () => {
    expect(maskLeaks('He says [LINE] and hides. Hide here!', ['Run now!', 'Hide here.'])).toBe(true);
    expect(maskLeaks('He says [LINE] and hides.', ['Run now!', 'Hide here.'])).toBe(false);
  });

  it('a word that only contains the line is not masked', () => {
    expect(parseLine('He says "Run." The runner is running.').maskedIdea).toBe(
      `He says ${LINE_PLACEHOLDER} The runner is running.`,
    );
  });

  let dir: string;
  let rt: Runtime | undefined;
  beforeEach(async () => {
    dir = await tempDir('hw-leak-');
  });
  afterEach(async () => {
    await rt?.close();
    rt = undefined;
    await cleanup(dir);
  });

  it.each(CASES)('end to end: $idea', async ({ idea, parts }) => {
    const llm = createMockLlm((req) => mockScriptResponder(req));
    rt = await mockRuntime(dir, { llm });
    const out = await startRun(rt, idea, NO_REVIEW_OPTS);
    expect(out.status).toBe('done');
    const prompt = /<idea>([\s\S]*)<\/idea>/.exec(llm.calls[0]!.prompt)![1]!;
    const video = (await rt.jobs.listByRun(out.runId)).filter((r) => r.stage === 'video');
    expect(video.length).toBeGreaterThan(0);
    for (const part of parts) {
      for (const segment of prompt.split(LINE_PLACEHOLDER)) expect(containsLine(segment, part)).toBe(false);
      for (const row of video)
        expect(containsLine(String(JSON.parse(row.input_json!).prompt), part)).toBe(false);
    }
  });

  it('an output that contains one part of a two-part line is rejected', async () => {
    const llm = createMockLlm((req, call) => {
      const good = mockScriptResponder(req) as { characterAndSetting: string; shots: { prompt: string }[] };
      return call === 1
        ? { ...good, shots: [{ prompt: 'He turns around and mouths: hide here, quickly.' }, good.shots[1]] }
        : good;
    });
    rt = await mockRuntime(dir, { llm });
    const out = await startRun(rt, 'A man says "Run now!" and "Hide here."', NO_REVIEW_OPTS);
    expect(out.status).toBe('done');
    expect(llm.calls).toHaveLength(2);
    expect(llm.calls[1]!.prompt).toMatch(/contains the words of the spoken line/);
  });

  it('a line that is a word of our own fixed prompt text does not fail the run', async () => {
    rt = await mockRuntime(dir);
    expect((await startRun(rt, 'She shakes her head and says "No."', NO_REVIEW_OPTS)).status).toBe('done');
  });
});
