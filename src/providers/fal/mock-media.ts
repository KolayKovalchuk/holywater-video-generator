import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { makeTestTone, makeTestVideo } from '../../media/index.ts';

/**
 * Shared helpers for model mocks. A mock TTS take is a tone plus a `.speech.json` sidecar that
 * holds the words it "speaks", and a mock clip has one too; a mock STT "hears" either by reading that sidecar from the audio
 * URL. So the STT request still carries only the audio URL, never the line.
 */

const SECONDS_PER_WORD = 0.38;

export function applySpeechFault(text: string, fault: 'drop' | 'swap' | 'add' | undefined): string {
  if (!fault) return text;
  const words = text.split(/\s+/).filter(Boolean);
  const i = Math.min(1, words.length - 1);
  if (fault === 'drop' && words.length > 1) words.splice(i, 1);
  else if (fault === 'swap') words[i] = 'banana';
  else if (fault === 'add') words.splice(i, 0, 'really');
  return words.join(' ');
}

export function mockSpeechDurationS(text: string): number {
  const words = text.split(/\s+/).filter(Boolean).length;
  return Math.round((0.3 + words * SECONDS_PER_WORD) * 1000) / 1000;
}

export async function writeMockTake(
  filesDir: string,
  requestId: string,
  text: string,
): Promise<{ url: string; durationS: number }> {
  // A voice speaks the words in brackets, not the brackets.
  const spokenText = text
    .replace(/[()[\]]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const file = path.join(filesDir, `${requestId}.mp3`);
  const durationS = mockSpeechDurationS(spokenText);
  // A voice stops for a moment after a sentence.
  const mute = mockWordTimings(spokenText, durationS).flatMap((w, i, all) =>
    /[.!?]$/.test(w.text) && i < all.length - 1 ? [{ startS: w.end - 0.1, endS: all[i + 1]!.start }] : [],
  );
  await makeTestTone(file, { durationS, hz: 440, mute });
  await writeFile(`${file}.speech.json`, JSON.stringify({ text: spokenText, durationS }));
  return { url: pathToFileURL(file).href, durationS };
}

export async function readMockSpeech(audioUrl: string): Promise<{ text: string; durationS: number }> {
  if (!audioUrl.startsWith('file:')) {
    throw new Error(`mock STT can only hear mock takes (file:// URLs), got ${audioUrl}`);
  }
  const file = fileURLToPath(audioUrl);
  return JSON.parse(await readFile(`${file}.speech.json`, 'utf8')) as { text: string; durationS: number };
}

/** Even word timings across the take, with a short pause at the start. */
export function mockWordTimings(
  text: string,
  durationS: number,
): { text: string; start: number; end: number }[] {
  const words = text.split(/\s+/).filter(Boolean);
  const start0 = 0.15;
  const step = (durationS - start0 - 0.1) / Math.max(1, words.length);
  return words.map((w, i) => ({
    text: w,
    start: Math.round((start0 + i * step) * 1000) / 1000,
    end: Math.round((start0 + (i + 0.85) * step) * 1000) / 1000,
  }));
}

const RESOLUTION_HEIGHT: Record<string, number> = { '360p': 640, '480p': 854, '720p': 1280, '1080p': 1920 };

export async function writeMockClip(
  filesDir: string,
  requestId: string,
  opts: {
    durationS: number;
    resolution: string;
    wrongAspect?: boolean | undefined;
    speech?: string | undefined;
    silent?: boolean | undefined;
  },
): Promise<{ url: string; width: number; height: number }> {
  const file = path.join(filesDir, `${requestId}.mp4`);
  const h = Math.min(RESOLUTION_HEIGHT[opts.resolution] ?? 640, 1280);
  let width = Math.round((h * 9) / 16 / 2) * 2;
  let height = h;
  if (opts.wrongAspect) [width, height] = [height, width];
  await makeTestVideo(file, { durationS: opts.durationS, width, height, toneHz: opts.silent ? null : 1000 });
  // What a mock STT "hears" in the clip: nothing, unless a test says so.
  await writeFile(
    `${file}.speech.json`,
    JSON.stringify({ text: opts.speech ?? '', durationS: opts.durationS }),
  );
  return { url: pathToFileURL(file).href, width, height };
}
