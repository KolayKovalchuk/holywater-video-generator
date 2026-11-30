import { runFfmpeg } from './ffmpeg.ts';

/**
 * Measurements of media files. `plan_shots` uses the silences; the others are for `pnpm smoke` and tests.
 */

/** Below this level, for at least this long, a take counts as silent. */
const SILENCE_DB = -40;
const SILENCE_MIN_S = 0.12;

/** The silent stretches of the first audio track, in order. */
export async function findSilences(file: string): Promise<{ startS: number; endS: number }[]> {
  const filter = `silencedetect=noise=${SILENCE_DB}dB:d=${SILENCE_MIN_S}`;
  const { stderr } = await runFfmpeg(
    // silencedetect reports at the info level.
    ['-v', 'info', '-i', file, '-map', '0:a:0', '-af', filter, '-f', 'null', '-'],
    { timeoutMs: 60_000 },
  );
  const starts = [...stderr.matchAll(/silence_start: (-?[\d.]+)/g)].map((m) => Number(m[1]));
  const ends = [...stderr.matchAll(/silence_end: (-?[\d.]+)/g)].map((m) => Number(m[1]));
  return starts.flatMap((startS, i) => {
    const endS = ends[i];
    return endS === undefined ? [] : [{ startS: Math.max(0, startS), endS }];
  });
}

/**
 * Mean and max volume (dBFS) of the first audio track between start and start+duration.
 * `bandHz` keeps only the sound around that pitch, to tell a clip's tone from the voice's.
 */
export async function audioLevelsDb(
  file: string,
  startS: number,
  durationS: number,
  bandHz?: number,
): Promise<{ meanDb: number; maxDb: number }> {
  const { stderr } = await runFfmpeg(
    [
      '-ss',
      String(startS),
      '-t',
      String(durationS),
      '-i',
      file,
      '-map',
      '0:a:0',
      '-af',
      bandHz === undefined
        ? 'volumedetect'
        : `${`bandpass=f=${bandHz}:width_type=h:w=60,`.repeat(3)}volumedetect`,
      '-f',
      'null',
      '-',
    ],
    { timeoutMs: 60_000 },
  );
  const mean = /mean_volume:\s*(-?[\d.]+|-inf) dB/.exec(stderr)?.[1];
  const max = /max_volume:\s*(-?[\d.]+|-inf) dB/.exec(stderr)?.[1];
  const toNum = (v: string | undefined) => (v === undefined || v === '-inf' ? -Infinity : Number(v));
  return { meanDb: toNum(mean), maxDb: toNum(max) };
}

/**
 * Share of bright pixels (luma > 200) in one frame at `atS`, inside the band
 * from `fromY` to `toY` (fractions of the height). A burned-in white subtitle raises it.
 */
export async function brightPixelShare(
  file: string,
  atS: number,
  band: { fromY: number; toY: number } = { fromY: 0, toY: 1 },
): Promise<number> {
  const width = 270;
  const height = 480;
  const { stdout } = await runFfmpeg(
    [
      '-ss',
      String(atS),
      '-i',
      file,
      '-frames:v',
      '1',
      '-vf',
      `scale=${width}:${height}`,
      '-f',
      'rawvideo',
      '-pix_fmt',
      'gray',
      'pipe:1',
    ],
    { timeoutMs: 60_000 },
  );
  const y0 = Math.floor(band.fromY * height);
  const y1 = Math.floor(band.toY * height);
  let bright = 0;
  let total = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = 0; x < width; x++) {
      const v = stdout[y * width + x];
      if (v === undefined) continue;
      total++;
      if (v > 200) bright++;
    }
  }
  return total === 0 ? 0 : bright / total;
}
