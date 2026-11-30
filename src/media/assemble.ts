import { mkdir, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { runFfmpeg } from './ffmpeg.ts';

/**
 * One FFmpeg pass that builds final.mp4 (ADR 0012, ADR 0013):
 * - every shot is re-encoded (never stream-copied), scaled and cropped to the output size,
 *   padded by cloning its last frame if it runs short, then cut to its planned length;
 * - the shots are joined with the concat filter;
 * - the video's own audio is never mapped: the verified voiceover is the only audio input;
 * - the voiceover is loudness-normalised, delayed by the lead-in and padded with silence to the end;
 * - subtitles are burned in when an ASS file is given.
 */

export type AssembleInput = {
  shots: { path: string; durationS: number }[];
  voicePath: string;
  leadInS: number;
  totalS: number;
  /** ASS file to burn in; omit for `--no-subtitles`. */
  subtitlesPath?: string | undefined;
  width: number;
  height: number;
  fps: number;
  out: string;
};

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
  filters.push(
    `[${n}:a]aresample=48000,aformat=channel_layouts=stereo,loudnorm=I=-16:TP=-1.5:LRA=11,` +
      `aresample=48000,adelay=${leadMs}:all=1,asetpts=N/SR/TB,apad,atrim=duration=${input.totalS.toFixed(3)}[ao]`,
  );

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
