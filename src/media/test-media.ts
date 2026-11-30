import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { runFfmpeg } from './ffmpeg.ts';

/**
 * Offline test media, made with the same FFmpeg, for mocks and `pnpm smoke` (ADR 0012).
 */

/** A test-pattern clip with its own tone track, or with no audio track (`toneHz: null`). */
export async function makeTestVideo(
  out: string,
  opts: { durationS: number; width: number; height: number; fps?: number; toneHz?: number | null },
): Promise<void> {
  await mkdir(path.dirname(out), { recursive: true });
  const fps = opts.fps ?? 24;
  const toneHz = opts.toneHz === undefined ? 1000 : opts.toneHz;
  const tone = `sine=frequency=${toneHz}:sample_rate=48000:duration=${opts.durationS}`;
  await runFfmpeg(
    [
      '-y',
      '-f',
      'lavfi',
      '-i',
      `testsrc2=size=${opts.width}x${opts.height}:rate=${fps}:duration=${opts.durationS}`,
      ...(toneHz === null ? [] : ['-f', 'lavfi', '-i', tone]),
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-shortest',
      out,
    ],
    { timeoutMs: 120_000 },
  );
}

/** A plain dark clip with no audio: subtitles burned onto it are easy to detect. */
export async function makeBlankVideo(
  out: string,
  opts: { durationS: number; width: number; height: number; fps?: number },
): Promise<void> {
  await mkdir(path.dirname(out), { recursive: true });
  await runFfmpeg(
    [
      '-y',
      '-f',
      'lavfi',
      '-i',
      `color=c=black:size=${opts.width}x${opts.height}:rate=${opts.fps ?? 24}:duration=${opts.durationS}`,
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-pix_fmt',
      'yuv420p',
      out,
    ],
    { timeoutMs: 120_000 },
  );
}

/** A voiceover stand-in: a tone of the given length, as mp3, silent in the `mute` stretches. */
export async function makeTestTone(
  out: string,
  opts: { durationS: number; hz?: number; mute?: { startS: number; endS: number }[] },
): Promise<void> {
  const mute = (opts.mute ?? [])
    .map((m) => `volume=0:enable='between(t,${m.startS.toFixed(3)},${m.endS.toFixed(3)})'`)
    .join(',');
  await mkdir(path.dirname(out), { recursive: true });
  await runFfmpeg(
    [
      '-y',
      '-f',
      'lavfi',
      '-i',
      `sine=frequency=${opts.hz ?? 440}:sample_rate=44100:duration=${opts.durationS}`,
      ...(mute ? ['-af', mute] : []),
      '-c:a',
      'libmp3lame',
      '-b:a',
      '128k',
      out,
    ],
    { timeoutMs: 60_000 },
  );
}
