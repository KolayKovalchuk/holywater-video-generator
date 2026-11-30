import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig, runSettingsFrom } from '../src/config/config.ts';
import { audioLevelsDb } from '../src/media/analyse.ts';
import { assembleFinal, type MixLevels } from '../src/media/assemble.ts';
import { runFfmpeg } from '../src/media/ffmpeg.ts';
import { streamDurationS } from '../src/media/probe.ts';
import { makeBlankVideo, makeTestTone, makeTestVideo } from '../src/media/test-media.ts';

const RATE = 48_000;
/** The default levels, whatever the user's own .env says. */
const LEVELS = runSettingsFrom(loadConfig({}), {
  review: false,
  subtitles: false,
  reuseGenerations: false,
}).audio;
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
      shots: [{ path: shot, durationS: totalS, useSound: false }],
      voicePath: voice,
      voiceDurationS: takeS,
      levels: LEVELS,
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

/** The clips carry a 1 kHz tone, the voice is a 440 Hz tone that speaks from 0.5 s to 3.5 s. */
describe("the shots' own sound under the voiceover (ADR 0016)", () => {
  const VOICE_HZ = 440;
  const CLIP_HZ = 1000;
  let clip: string;
  let voice: string;
  let n = 0;
  beforeAll(async () => {
    clip = path.join(dir, 'tone.mp4');
    voice = path.join(dir, 'voice.mp3');
    await makeTestVideo(clip, { durationS: 8, width: 90, height: 160, toneHz: CLIP_HZ });
    await makeTestTone(voice, { durationS: 3, hz: VOICE_HZ });
  });

  const mix = async (
    shots: { path: string; durationS: number; useSound: boolean }[],
    levels: Partial<MixLevels> = {},
  ): Promise<string> => {
    const out = path.join(dir, `mix-${n++}.mp4`);
    await assembleFinal({
      shots,
      voicePath: voice,
      voiceDurationS: 3,
      leadInS: 0.5,
      totalS: shots.reduce((s, x) => s + x.durationS, 0),
      levels: { ...LEVELS, ...levels },
      width: 90,
      height: 160,
      fps: 30,
      out,
    });
    return out;
  };
  const one = (useSound: boolean) => [{ path: clip, durationS: 8, useSound }];
  const level = async (file: string, startS: number, durationS: number, hz: number) =>
    (await audioLevelsDb(file, startS, durationS, hz)).meanDb;

  it('keeps the voice at its own level, with or without the background', async () => {
    const alone = await level(await mix(one(false)), 1, 2, VOICE_HZ);
    const mixed = await level(await mix(one(true)), 1, 2, VOICE_HZ);
    expect(Math.abs(mixed - alone)).toBeLessThan(0.5);
  }, 60_000);

  it('by default the background keeps its level while the voice speaks', async () => {
    const file = await mix(one(true));
    const under = await level(file, 1, 2, CLIP_HZ);
    const after = await level(file, 4.5, 3, CLIP_HZ);
    expect(Math.abs(after - under)).toBeLessThan(0.5);
  }, 60_000);

  it('lowers the background by BACKGROUND_DUCK_DB while the voice speaks', async () => {
    for (const backgroundDuckDb of [0, 14]) {
      const file = await mix(one(true), { backgroundDuckDb });
      const under = await level(file, 1, 2, CLIP_HZ);
      const after = await level(file, 4.5, 3, CLIP_HZ);
      expect(Math.abs(after - under - backgroundDuckDb)).toBeLessThan(1);
    }
  }, 60_000);

  it('VOICE_LUFS and BACKGROUND_LUFS each move only their own level', async () => {
    const base = await mix(one(true));
    const quietBg = await mix(one(true), { backgroundLufs: -34 });
    const quietVoice = await mix(one(true), { voiceLufs: -22 });
    const bg = (f: string) => level(f, 4.5, 3, CLIP_HZ);
    const speech = (f: string) => level(f, 1, 2, VOICE_HZ);
    expect((await bg(base)) - (await bg(quietBg))).toBeCloseTo(10, 0);
    expect(Math.abs((await speech(base)) - (await speech(quietBg)))).toBeLessThan(0.5);
    expect((await speech(base)) - (await speech(quietVoice))).toBeCloseTo(6, 0);
    expect(Math.abs((await bg(base)) - (await bg(quietVoice)))).toBeLessThan(0.5);
  }, 60_000);

  it('a shot whose sound is left out is silent, next to one whose sound is used', async () => {
    for (const first of [true, false]) {
      const file = await mix([
        { path: clip, durationS: 6, useSound: first },
        { path: clip, durationS: 6, useSound: !first },
      ]);
      const [used, left] = first ? [4.2, 6.5] : [6.5, 4.2];
      expect(await level(file, used, 1.5, CLIP_HZ)).toBeGreaterThan(-40);
      expect((await audioLevelsDb(file, left, 1.5)).maxDb).toBeLessThan(-60);
    }
  }, 60_000);

  it('two used sounds fade at the cut instead of clicking', async () => {
    const shot = { path: clip, durationS: 6, useSound: true };
    const file = await mix([shot, shot]);
    const steady = await level(file, 4.5, 1, CLIP_HZ);
    expect(steady - (await level(file, 5.98, 0.04, CLIP_HZ))).toBeGreaterThan(6);
  }, 60_000);

  it('the voice starts and ends on time, and the audio is as long as the video', async () => {
    const file = await mix(one(true), { voiceLufs: -16, backgroundLufs: -50 });
    const samples = await decodeSamples(file);
    const loud = (v: number) => Math.abs(v) > 1500;
    expect(Math.abs(samples.findIndex(loud) / RATE - 0.5)).toBeLessThan(0.06);
    expect(Math.abs(samples.findLastIndex(loud) / RATE - 3.5)).toBeLessThan(0.1);
    expect(Math.abs((await streamDurationS(file, 'audio')) - 8)).toBeLessThan(0.05);
  }, 60_000);

  it('does not clip, even when both are as loud as the config allows', async () => {
    const file = await mix(one(true), { voiceLufs: -5, backgroundLufs: -5, backgroundDuckDb: 0 });
    expect((await audioLevelsDb(file, 0, 8)).maxDb).toBeLessThan(-0.5);
  }, 60_000);

  it('a clip whose audio ends early, or is digital silence, does not break the mix', async () => {
    const short = path.join(dir, 'short-audio.mp4');
    const silent = path.join(dir, 'silent-audio.mp4');
    const make = (audio: string, out: string) =>
      runFfmpeg(
        [
          '-y',
          '-f',
          'lavfi',
          '-i',
          'color=c=black:size=90x160:rate=24:duration=8',
          '-f',
          'lavfi',
          '-i',
        ].concat([audio, '-c:a', 'aac', out]),
        { timeoutMs: 60_000 },
      );
    await make(`sine=frequency=${CLIP_HZ}:sample_rate=48000:duration=2`, short);
    await make('anullsrc=r=48000:cl=stereo,atrim=duration=8', silent);
    for (const path_ of [short, silent]) {
      const file = await mix([{ path: path_, durationS: 8, useSound: true }]);
      expect(Math.abs((await streamDurationS(file, 'audio')) - 8)).toBeLessThan(0.05);
      expect(await level(file, 1, 2, VOICE_HZ)).toBeGreaterThan(-30);
      expect((await audioLevelsDb(file, 5, 2)).maxDb).toBeLessThan(-60);
    }
  }, 60_000);
});
