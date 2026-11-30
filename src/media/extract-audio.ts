import { mkdir, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { runFfmpeg } from './ffmpeg.ts';

/** Writes the first audio track of a clip, the one `assemble` mixes, as an mp3 with no metadata. */
export async function extractAudio(input: string, out: string): Promise<void> {
  await mkdir(path.dirname(out), { recursive: true });
  const tmp = `${out}.part.mp3`;
  await rm(tmp, { force: true });
  const args = ['-y', '-i', input, '-map', '0:a:0', '-map_metadata', '-1'];
  await runFfmpeg([...args, '-c:a', 'libmp3lame', '-b:a', '128k', tmp], { timeoutMs: 60_000 });
  await rename(tmp, out);
}
