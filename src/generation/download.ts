import { createWriteStream } from 'node:fs';
import { copyFile, mkdir, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { backoffMs, sleep } from '../core/time.ts';

/**
 * Downloads a generated file into the run folder. A file that is already there is kept, so a
 * resumed step does not download twice. Writes go to a temp file first, then rename.
 */
export async function downloadTo(url: string, dest: string, opts: { retries?: number } = {}): Promise<void> {
  try {
    if ((await stat(dest)).size > 0) return;
  } catch {
    // not there yet
  }
  await mkdir(path.dirname(dest), { recursive: true });
  const tmp = `${dest}.part`;
  const retries = opts.retries ?? 3;
  for (let i = 0; ; i++) {
    try {
      await rm(tmp, { force: true });
      if (url.startsWith('file:')) {
        await copyFile(fileURLToPath(url), tmp);
      } else {
        const res = await fetch(url, { signal: AbortSignal.timeout(300_000) });
        if (!res.ok || !res.body) throw new Error(`download ${url}: HTTP ${res.status}`);
        await pipeline(
          Readable.fromWeb(res.body as import('node:stream/web').ReadableStream),
          createWriteStream(tmp),
        );
      }
      await rename(tmp, dest);
      return;
    } catch (error) {
      if (i >= retries) throw error;
      await sleep(backoffMs(i, 1_000, 10_000));
    }
  }
}
