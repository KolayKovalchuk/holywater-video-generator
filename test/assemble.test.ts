import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { assembleFinal } from '../src/media/assemble.ts';
import { runFfmpeg } from '../src/media/ffmpeg.ts';
import { makeBlankVideo, makeTestTone } from '../src/media/test-media.ts';

const RATE = 48_000;
let dir: string;

beforeAll(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'hw-assemble-'));
});
afterAll(() => rm(dir, { recursive: true, force: true }));

/** Raw samples in order, with the file's timestamps ignored. */
async function decodeSamples(file: string): Promise<Int16Array> {
  const { stdout } = await runFfmpeg(
    ['-i', file, '-map', '0:a:0', '-ac', '1', '-ar', String(RATE), '-f', 's16le', 'pipe:1'],
    { timeoutMs: 60_000 },
  );
  return Int16Array.from({ length: stdout.length / 2 }, (_, i) => stdout.readInt16LE(i * 2));
}

// loudnorm buffers and re-chunks the take, so takes of different lengths are tried.
it.each([
  { takeS: 2.171, leadInS: 0.5, totalS: 8 },
  { takeS: 6, leadInS: 0.5, totalS: 8 },
  { takeS: 7.8, leadInS: 0.2, totalS: 8 },
])(
  'the lead-in is real silence, not a timestamp gap: %o',
  async ({ takeS, leadInS, totalS }) => {
    const shot = path.join(dir, `shot-${takeS}.mp4`);
    const voice = path.join(dir, `take-${takeS}.mp3`);
    const out = path.join(dir, `final-${takeS}.mp4`);
    await makeBlankVideo(shot, { durationS: totalS, width: 90, height: 160 });
    await makeTestTone(voice, { durationS: takeS });
    await assembleFinal({
      shots: [{ path: shot, durationS: totalS }],
      voicePath: voice,
      leadInS,
      totalS,
      width: 90,
      height: 160,
      fps: 30,
      out,
    });

    const samples = await decodeSamples(out);
    const loud = (v: number) => Math.abs(v) > 1000;
    // One AAC frame is 21 ms; mp3 and AAC edges add a little.
    expect(Math.abs(samples.length / RATE - totalS)).toBeLessThan(0.05);
    expect(Math.abs(samples.findIndex(loud) / RATE - leadInS)).toBeLessThan(0.06);
    // The end of the take is neither cut off nor stretched.
    expect(Math.abs(samples.findLastIndex(loud) / RATE - (leadInS + takeS))).toBeLessThan(0.1);
  },
  60_000,
);
