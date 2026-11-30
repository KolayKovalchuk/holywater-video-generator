import { probe } from 'node-av/api';
import { z } from 'zod';
import { runFfmpeg } from './ffmpeg.ts';

/**
 * Probe through node-av's probe() (the package ships no ffprobe), mapped to our own schema,
 * so callers never see node-av's types (ADR 0012).
 */

export const MediaInfoSchema = z.object({
  format: z.string(),
  durationS: z.number().nonnegative(),
  video: z
    .object({
      codec: z.string(),
      width: z.number().int().positive(),
      height: z.number().int().positive(),
      fps: z.number().nullable(),
    })
    .nullable(),
  audio: z
    .object({
      codec: z.string(),
      sampleRate: z.number().nullable(),
      channels: z.number().nullable(),
    })
    .nullable(),
  videoStreams: z.number().int(),
  audioStreams: z.number().int(),
});
export type MediaInfo = z.infer<typeof MediaInfoSchema>;

export async function probeMedia(file: string): Promise<MediaInfo> {
  const r = await probe(file);
  const video = r.streams.find((s) => s.type === 'video');
  const audio = r.streams.find((s) => s.type === 'audio');
  return MediaInfoSchema.parse({
    format: r.format,
    durationS: Number.isFinite(r.duration) ? r.duration : 0,
    video:
      video?.width && video.height
        ? { codec: video.codec, width: video.width, height: video.height, fps: video.frameRate ?? null }
        : null,
    audio: audio
      ? { codec: audio.codec, sampleRate: audio.sampleRate ?? null, channels: audio.channels ?? null }
      : null,
    videoStreams: r.streams.filter((s) => s.type === 'video').length,
    audioStreams: r.streams.filter((s) => s.type === 'audio').length,
  });
}

/**
 * Length of one stream, in seconds, read from its packet timestamps. The container duration is
 * the longest stream, so a cut-off audio track would hide behind a longer video track.
 */
export async function streamDurationS(file: string, kind: 'audio' | 'video'): Promise<number> {
  const sel = kind === 'audio' ? '0:a:0' : '0:v:0';
  const { stdout } = await runFfmpeg(
    ['-v', 'error', '-i', file, '-map', sel, '-c', 'copy', '-f', 'null', '-progress', 'pipe:1', '-'],
    { timeoutMs: 60_000 },
  );
  const matches = [...stdout.toString().matchAll(/out_time_us=(\d+)/g)];
  const last = matches.at(-1)?.[1];
  if (!last) throw new Error(`No ${kind} stream timing in ${file}`);
  return Number(last) / 1_000_000;
}
