import { mkdir, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { runFfmpeg } from './ffmpeg.ts';

/**
 * One FFmpeg pass that builds final.mp4 (ADR 0012, ADR 0013):
 * - every shot is re-encoded (never stream-copied), scaled and cropped to the output size,
 *   padded by cloning its last frame if it runs short, then cut to its planned length;
 * - the shots are joined with the concat filter;
 * - the voiceover is loudness-normalised, delayed by the lead-in and padded with silence to the end;
 * - a shot's own sound goes under the voiceover only when the caller says so (ADR 0016): normalised
 *   to the background level, faded at its edges, optionally lowered while the voice speaks. Any other shot is
 *   silent there. With no sound at all, the voiceover is the only audio input;
 * - subtitles are burned in when an ASS file is given.
 */

/** Sound levels of the mix, from config (ADR 0016). */
export type MixLevels = {
  /** Loudness of the voiceover, LUFS. */
  voiceLufs: number;
  /** Loudness of the shots' own sound, LUFS. */
  backgroundLufs: number;
  /** How much lower that sound is while the voice speaks, dB. 0: the same all the way. */
  backgroundDuckDb: number;
};

export type AssembleInput = {
  /** `useSound`: mix in the shot's own audio. Only for a clip that has audio and passed verify_clip_audio. */
  shots: { path: string; durationS: number; useSound: boolean }[];
  voicePath: string;
  voiceDurationS: number;
  leadInS: number;
  totalS: number;
  levels: MixLevels;
  /** ASS file to burn in; omit for `--no-subtitles`. */
  subtitlesPath?: string | undefined;
  width: number;
  height: number;
  fps: number;
  out: string;
};

/** Fade of the background at both ends of a shot, and in and out of the ducking. */
const FADE_S = 0.2;
const STEREO_48K = 'aresample=48000,aformat=channel_layouts=stereo';

/** The shots' own sound on one timeline, lowered while the voice speaks. Ends as [bg]. */
function backgroundFilters(input: AssembleInput): string[] {
  const { levels } = input;
  const filters = input.shots.map((shot, i) => {
    const s = shot.durationS.toFixed(3);
    if (!shot.useSound) return `anullsrc=r=48000:cl=stereo,atrim=duration=${s}[b${i}]`;
    const fadeOutAt = Math.max(0, shot.durationS - FADE_S).toFixed(3);
    return (
      `[${i}:a:0]${STEREO_48K},loudnorm=I=${levels.backgroundLufs}:TP=-3:LRA=11,aresample=48000,` +
      `asetpts=N/SR/TB,apad,atrim=duration=${s},` +
      `afade=t=in:d=${FADE_S},afade=t=out:st=${fadeOutAt}:d=${FADE_S}[b${i}]`
    );
  });
  const joined = input.shots.map((_, i) => `[b${i}]`).join('');
  const n = input.shots.length;
  filters.push(n > 1 ? `${joined}concat=n=${n}:v=0:a=1[bj]` : '[b0]anull[bj]');
  // 1 while the voice speaks, 0 elsewhere, with a ramp just before and just after it.
  const from = input.leadInS;
  const to = input.leadInS + input.voiceDurationS;
  const speaking = `clip(min((t-${from.toFixed(3)})/${FADE_S}+1,(${to.toFixed(3)}-t)/${FADE_S}+1),0,1)`;
  // Small frames, so that the volume changes in small steps.
  filters.push(
    `[bj]asetnsamples=n=240:p=0,volume='pow(10,-${levels.backgroundDuckDb}/20*${speaking})':eval=frame[bg]`,
  );
  return filters;
}

export function assembleArgs(input: AssembleInput, cwd: string): string[] {
  const n = input.shots.length;
  if (n === 0) throw new Error('assemble: no shots');
  const { width: w, height: h, fps } = input;
  const filters: string[] = [];
  input.shots.forEach((shot, i) => {
    filters.push(
      `[${i}:v]setpts=PTS-STARTPTS,fps=${fps},scale=${w}:${h}:force_original_aspect_ratio=increase,` +
        `crop=${w}:${h},setsar=1,format=yuv420p,tpad=stop_mode=clone:stop_duration=3,` +
        `trim=duration=${shot.durationS.toFixed(3)},setpts=PTS-STARTPTS[v${i}]`,
    );
  });
  const joined = input.shots.map((_, i) => `[v${i}]`).join('');
  filters.push(n > 1 ? `${joined}concat=n=${n}:v=1:a=0[vc]` : '[v0]null[vc]');
  if (input.subtitlesPath) {
    const rel = path.relative(cwd, input.subtitlesPath).split(path.sep).join('/');
    filters.push(`[vc]subtitles=filename=${rel}[vo]`);
  } else {
    filters.push('[vc]null[vo]');
  }
  // asetpts: after loudnorm, adelay's silence loses its timestamps and is written as a gap instead.
  const leadMs = Math.round(input.leadInS * 1000);
  const withSound = input.shots.some((s) => s.useSound);
  filters.push(
    `[${n}:a]${STEREO_48K},loudnorm=I=${input.levels.voiceLufs}:TP=-1.5:LRA=11,aresample=48000,` +
      `adelay=${leadMs}:all=1,asetpts=N/SR/TB,apad,atrim=duration=${input.totalS.toFixed(3)}` +
      (withSound ? '[voice]' : '[ao]'),
  );
  if (withSound) {
    filters.push(
      ...backgroundFilters(input),
      // The limiter (-1.5 dBFS) only catches a peak of the sum; it must not change either level.
      '[voice][bg]amix=inputs=2:duration=first:normalize=0,alimiter=limit=0.84:level=0:latency=1[ao]',
    );
  }

  const args = ['-y'];
  for (const shot of input.shots) args.push('-i', path.resolve(shot.path));
  args.push('-i', path.resolve(input.voicePath));
  args.push(
    '-filter_complex',
    filters.join(';'),
    '-map',
    '[vo]',
    '-map',
    '[ao]',
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-crf',
    '20',
    '-pix_fmt',
    'yuv420p',
    '-r',
    String(fps),
    '-c:a',
    'aac',
    '-b:a',
    '192k',
    '-ar',
    '48000',
    '-t',
    input.totalS.toFixed(3),
    '-movflags',
    '+faststart',
  );
  return args;
}

export async function assembleFinal(input: AssembleInput): Promise<void> {
  const cwd = path.dirname(input.subtitlesPath ?? input.out);
  await mkdir(path.dirname(input.out), { recursive: true });
  const tmp = `${input.out}.part.mp4`;
  await rm(tmp, { force: true });
  const args = assembleArgs(input, cwd);
  await runFfmpeg([...args, path.resolve(tmp)], { timeoutMs: 600_000, cwd });
  await rename(tmp, input.out);
}
