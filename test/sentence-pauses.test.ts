import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadConfig, runSettingsFrom } from '../src/config/config.ts';
import {
  assembleFinal,
  audioLevelsDb,
  findSilences,
  makeBlankVideo,
  makeTestTone,
  makeTestVideo,
  runFfmpeg,
} from '../src/media/index.ts';
import { findSentenceBreaks } from '../src/text/sentence-breaks.ts';
import { buildCues } from '../src/text/subtitle-timing.ts';
import { startRun } from '../src/workflow/runs.ts';
import type { Runtime } from '../src/workflow/runtime.ts';
import type { Assembled, VerifiedTake } from '../src/workflow/schemas.ts';
import { finalChecks } from '../src/workflow/steps/assemble.ts';
import { addPauses, planTimeline } from '../src/workflow/steps/shots.ts';
import { cleanup, IDEA_QUOTED, mockRuntime, NO_REVIEW_OPTS, tempDir } from './helpers.ts';

const stt = (spec: [string, number, number][]) => spec.map(([text, start, end]) => ({ text, start, end }));
const settings = runSettingsFrom(loadConfig({}), NO_REVIEW_OPTS, 'mock');
const LINE = 'One two. Three four.';
const WORDS = stt([
  ['One', 0.1, 0.4],
  ['two', 0.5, 0.92],
  ['Three', 1.45, 1.7],
  ['four', 1.8, 2.2],
]);

let dir: string;
let rt: Runtime | undefined;
beforeEach(async () => {
  dir = await tempDir('hw-pauses-');
});
afterEach(async () => {
  await rt?.close();
  rt = undefined;
  await cleanup(dir);
});

describe('findSentenceBreaks', () => {
  it('cuts in the middle of the measured silence, not of the STT gap', () => {
    const found = findSentenceBreaks(LINE, WORDS, [{ startS: 0.86, endS: 1.4 }]);
    expect(found).toEqual([{ afterWord: 1, atS: 1.13 }]);
  });

  it('takes the longest silence at a sentence end and ignores one elsewhere', () => {
    const found = findSentenceBreaks(LINE, WORDS, [
      { startS: 0, endS: 0.1 },
      { startS: 0.95, endS: 1.08 },
      { startS: 1.1, endS: 1.4 },
      { startS: 1.9, endS: 2.9 },
    ]);
    expect(found).toEqual([{ afterWord: 1, atS: 1.25 }]);
  });

  it('finds no break without silence there, in one sentence, or after an abbreviation', () => {
    const silence = [{ startS: 0.9, endS: 1.4 }];
    expect(findSentenceBreaks(LINE, WORDS, [])).toEqual([]);
    expect(findSentenceBreaks('One two, three four.', WORDS, silence)).toEqual([]);
    expect(
      findSentenceBreaks(
        'Call Dr. Three four',
        stt([
          ['Call', 0.1, 0.4],
          ['Dr', 0.5, 0.92],
          ['Three', 1.45, 1.7],
          ['four', 1.8, 2.2],
        ]),
        silence,
      ),
    ).toEqual([]);
  });

  it('finds no break next to a word the transcript does not have (human-verified take)', () => {
    const heard = WORDS.filter((w) => w.text !== 'two');
    expect(findSentenceBreaks(LINE, heard, [{ startS: 0.9, endS: 1.4 }])).toEqual([]);
  });

  it('uses one silence once', () => {
    const words = stt([
      ['Go', 0.1, 0.4],
      ['No', 0.5, 0.55],
      ['Yes', 0.6, 1],
    ]);
    expect(findSentenceBreaks('Go. No. Yes.', words, [{ startS: 0.4, endS: 0.6 }])).toHaveLength(1);
  });
});

describe('addPauses', () => {
  const timing = { ...settings.timing, minVideoS: 20 };
  it('splits the extra time equally and keeps the length, the lead-in and the tail', () => {
    const plain = planTimeline(16, timing);
    const t = addPauses(plain, timing, [
      { afterWord: 1, atS: 5 },
      { afterWord: 4, atS: 10 },
    ]);
    expect(t).toMatchObject({ totalS: 20, leadInS: 0.5, shotCount: 2 });
    expect(t.pauses!.map((p) => p.durationS)).toEqual([1.5, 1.5]);
  });
  it('changes nothing without extra time or without breaks', () => {
    const long = planTimeline(25, timing);
    expect(addPauses(long, timing, [{ afterWord: 1, atS: 5 }])).toEqual(long);
    const short = planTimeline(16, timing);
    expect(addPauses(short, timing, [])).toEqual(short);
  });
});

it('subtitles after a pause move by it, and the ones before it stay', () => {
  const plain = buildCues(LINE, WORDS);
  const moved = buildCues(LINE, WORDS, { pauses: [{ afterWord: 1, durationS: 3 }] });
  expect(moved[0]!.startS).toBeCloseTo(plain[0]!.startS);
  expect(moved[0]!.endS).toBeLessThan(2);
  expect(moved[1]!.startS).toBeCloseTo(plain[1]!.startS + 3);
  expect(moved.map((c) => c.text)).toEqual(['One two.', 'Three four.']);
});

/** Samples of a file louder than a voice edge, mono 48 kHz. */
async function loudSeconds(file: string): Promise<number> {
  const { stdout } = await runFfmpeg(
    ['-i', file, '-map', '0:a:0', '-ac', '1', '-ar', '48000', '-f', 's16le', 'pipe:1'],
    { timeoutMs: 60_000 },
  );
  let loud = 0;
  for (let i = 0; i + 479 < stdout.length / 2; i += 480) {
    let peak = 0;
    for (let k = 0; k < 480; k++) peak = Math.max(peak, Math.abs(stdout.readInt16LE((i + k) * 2)));
    if (peak > 1000) loud++;
  }
  return loud / 100;
}

it('assemble inserts the pauses and loses nothing of the take', async () => {
  const take = path.join(dir, 'take.mp3');
  const shot = path.join(dir, 'shot.mp4');
  await makeTestTone(take, {
    durationS: 6,
    mute: [
      { startS: 1.8, endS: 2.2 },
      { startS: 3.8, endS: 4.2 },
    ],
  });
  await makeBlankVideo(shot, { durationS: 12, width: 90, height: 160 });
  const silences = await findSilences(take);
  expect(silences).toHaveLength(2);
  expect(silences[0]!.startS).toBeCloseTo(1.8, 1);
  expect(silences[0]!.endS).toBeCloseTo(2.2, 1);
  const make = async (name: string, pauses?: { atS: number; durationS: number }[]) => {
    const out = path.join(dir, name);
    await assembleFinal({
      shots: [{ path: shot, durationS: 12, useSound: false }],
      voicePath: take,
      voiceDurationS: 6,
      levels: settings.audio,
      leadInS: 0.5,
      pauses,
      totalS: 12,
      width: 90,
      height: 160,
      fps: 30,
      out,
    });
    return out;
  };
  const plain = await make('plain.mp4');
  const paused = await make('paused.mp4', [
    { atS: 2, durationS: 2 },
    { atS: 4, durationS: 2 },
  ]);
  expect(Math.abs((await loudSeconds(paused)) - (await loudSeconds(plain)))).toBeLessThan(0.06);
  // Pieces at 0.5-2.3, 4.7-6.3 and 8.7-10.5 s, silence between them.
  for (const at of [1, 5, 9.5]) expect((await audioLevelsDb(paused, at, 0.8)).meanDb).toBeGreaterThan(-35);
  for (const at of [2.7, 6.7, 10.9]) expect((await audioLevelsDb(paused, at, 0.9)).maxDb).toBeLessThan(-60);
}, 60_000);

it('with ducking on, the background comes back up during a pause', async () => {
  const take = path.join(dir, 'duck.mp3');
  const shot = path.join(dir, 'duck.mp4');
  const out = path.join(dir, 'duck-final.mp4');
  await makeTestTone(take, { durationS: 6, mute: [{ startS: 2.8, endS: 3.2 }] });
  await makeTestVideo(shot, { durationS: 12, width: 90, height: 160, toneHz: 1000 });
  await assembleFinal({
    shots: [{ path: shot, durationS: 12, useSound: true }],
    voicePath: take,
    voiceDurationS: 6,
    levels: { ...settings.audio, backgroundDuckDb: 14 },
    leadInS: 0.5,
    pauses: [{ atS: 3, durationS: 3 }],
    totalS: 12,
    width: 90,
    height: 160,
    fps: 30,
    out,
  });
  // The voice speaks at 0.5-3.5 and 6.5-9.5 s.
  const bg = async (at: number) => (await audioLevelsDb(out, at, 1.5, 1000)).meanDb;
  const inPause = await bg(4.3);
  for (const at of [1.2, 7.2]) expect(Math.abs(inPause - (await bg(at)) - 14)).toBeLessThan(1);
}, 60_000);

describe('the whole pipeline (mock providers)', () => {
  const run = async (env: Record<string, string>, idea = IDEA_QUOTED) => {
    rt = await mockRuntime(dir, { env });
    const out = await startRun(rt, idea, NO_REVIEW_OPTS);
    if (out.status !== 'done') throw new Error(JSON.stringify(out));
    const state = await rt.workflow.getWorkflowRunById(out.runId);
    const steps = state?.steps as unknown as Record<string, { output: unknown }>;
    return {
      out: out.output,
      assembled: steps.assemble!.output as Assembled,
      verified: steps.voiceover_result!.output as VerifiedTake,
    };
  };

  it('SENTENCE_PAUSES puts the extra time between the sentences', async () => {
    const { out, assembled } = await run({ SENTENCE_PAUSES: 'true' });
    const { timeline, take, finalPath } = assembled;
    expect(timeline.pauses).toHaveLength(1);
    const pause = timeline.pauses![0]!;
    expect(out.durationS).toBeCloseTo(8, 1);
    expect(timeline.leadInS + take.durationS + pause.durationS).toBeCloseTo(7.5, 2);
    const at = timeline.leadInS + pause.atS;
    const voice = async (s: number, d: number) => (await audioLevelsDb(finalPath, s, d, 440)).meanDb;
    expect(await voice(at + 0.3, pause.durationS - 0.6)).toBeLessThan(-50);
    expect(await voice(at + pause.durationS + 0.3, 0.8)).toBeGreaterThan(-35);
  }, 60_000);

  it('is off by default', async () => {
    const { assembled } = await run({});
    expect(assembled.timeline.pauses).toBeUndefined();
  }, 60_000);

  it('a one-sentence line keeps the silent tail', async () => {
    const { assembled } = await run({ SENTENCE_PAUSES: 'true' }, 'A man says "I never left this town."');
    expect(assembled.timeline.pauses).toBeUndefined();
  }, 60_000);

  it('qc_final counts the pauses as part of the take', async () => {
    const { assembled } = await run({ SENTENCE_PAUSES: 'true' });
    const pause = { ...assembled.timeline.pauses![0]!, durationS: 6 };
    const checks = await finalChecks({ ...assembled, timeline: { ...assembled.timeline, pauses: [pause] } });
    expect(checks.filter((c) => !c.ok).map((c) => c.name)).toEqual([
      'audio covers the take',
      'video covers the take',
    ]);
  }, 60_000);
});
