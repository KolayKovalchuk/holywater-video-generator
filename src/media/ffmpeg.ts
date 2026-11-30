import { spawn } from 'node:child_process';
import { ffmpegPath } from 'node-av/ffmpeg';
import { ConfigError } from '../core/errors.ts';

/**
 * The FFmpeg CLI runs as a child process, never in the event loop (ADR 0004, ADR 0012).
 * The binary comes from node-av's bundled build unless FFMPEG_PATH points elsewhere.
 */

let binaryOverride: string | undefined;

export function setFfmpegPath(path: string | undefined): void {
  binaryOverride = path;
}

export function ffmpegBinary(): string {
  if (binaryOverride) return binaryOverride;
  if (process.env.FFMPEG_PATH) return process.env.FFMPEG_PATH;
  try {
    return ffmpegPath();
  } catch (error) {
    throw new ConfigError(
      `No FFmpeg binary: node-av's platform package is missing (${(error as Error).message}). ` +
        'Run `pnpm install` again, or set FFMPEG_PATH to a system FFmpeg.',
    );
  }
}

export type FfmpegRun = { stdout: Buffer; stderr: string };

export function runFfmpeg(
  args: string[],
  opts: { timeoutMs?: number; cwd?: string } = {},
): Promise<FfmpegRun> {
  const bin = ffmpegBinary();
  return new Promise((resolve, reject) => {
    const child = spawn(bin, ['-hide_banner', '-nostdin', ...args], {
      stdio: ['ignore', 'pipe', 'pipe'],
      ...(opts.cwd ? { cwd: opts.cwd } : {}),
    });
    const out: Buffer[] = [];
    let err = '';
    const timer = opts.timeoutMs
      ? setTimeout(() => child.kill('SIGKILL'), opts.timeoutMs).unref()
      : undefined;
    child.stdout.on('data', (d: Buffer) => out.push(d));
    child.stderr.on('data', (d: Buffer) => {
      err += d.toString();
      if (err.length > 200_000) err = err.slice(-100_000);
    });
    child.on('error', (e) => {
      if (timer) clearTimeout(timer);
      reject(new ConfigError(`Cannot run FFmpeg at ${bin}: ${e.message}`));
    });
    child.on('close', (code, signal) => {
      if (timer) clearTimeout(timer);
      if (code === 0) resolve({ stdout: Buffer.concat(out), stderr: err });
      else {
        const tail = err.trim().split('\n').slice(-12).join('\n');
        reject(new Error(`FFmpeg failed (${signal ?? `exit ${code}`}): ffmpeg ${args.join(' ')}\n${tail}`));
      }
    });
  });
}

/**
 * Start check for `pnpm generate` and `pnpm smoke`: the binary runs and has the `subtitles` filter.
 */
export async function checkFfmpeg(): Promise<{ binary: string; version: string }> {
  const binary = ffmpegBinary();
  let version: string;
  try {
    const v = await runFfmpeg(['-version'], { timeoutMs: 20_000 });
    version = v.stdout.toString().split('\n')[0] ?? 'unknown';
  } catch (error) {
    throw new ConfigError(`FFmpeg does not run (${binary}): ${(error as Error).message}`);
  }
  const filters = await runFfmpeg(['-filters'], { timeoutMs: 20_000 });
  if (!/\bsubtitles\b/.test(filters.stdout.toString())) {
    throw new ConfigError(
      `FFmpeg at ${binary} has no 'subtitles' filter (needs libass). Set FFMPEG_PATH to a build with libass.`,
    );
  }
  return { binary, version };
}
