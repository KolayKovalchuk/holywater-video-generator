import { randomUUID } from 'node:crypto';
import { copyFile, mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { z } from 'zod';
import { GenerationFailedError } from '../../core/errors.ts';
import type { FalTransport, MockResponder } from './transport.ts';

/**
 * An offline fal queue. Jobs are files under `dir`, so a job submitted by a process that was
 * killed can be polled by the next one: the crash-resume test relies on this.
 *
 * Faults (for tests) come from options or from env:
 * - FAKE_FAL_DELAY_MS: how long a job stays pending (default 0).
 * - FAKE_FAL_FAULTS: JSON, e.g. {"failJobs":{"google/...":[1]},"speech":{"1":"drop"},"wrongAspect":{"google/...":[2]}}:
 *   fail the 1st job of that endpoint; make the 1st TTS take drop a word; make the 2nd video 16:9.
 *   Also "clipSpeech":{"google/...":{"1":"hello"}}: words can be heard in the 1st video;
 *   "silentClip":{"google/...":[1]}: the 1st video has no audio track.
 */

export const FakeFaultsSchema = z.object({
  failJobs: z.record(z.string(), z.array(z.number().int())).default({}),
  speech: z.record(z.string(), z.enum(['drop', 'swap', 'add'])).default({}),
  wrongAspect: z.record(z.string(), z.array(z.number().int())).default({}),
  clipSpeech: z.record(z.string(), z.record(z.string(), z.string())).default({}),
  silentClip: z.record(z.string(), z.array(z.number().int())).default({}),
});
export type FakeFaults = z.infer<typeof FakeFaultsSchema>;

export type FakeFalOptions = {
  dir: string;
  responders: Record<string, MockResponder>;
  /** Endpoints whose jobs count as TTS takes for `faults.speech`. */
  ttsEndpoints?: string[];
  delayMs?: number;
  faults?: FakeFaults;
};

const JobFileSchema = z.object({
  requestId: z.string(),
  endpointId: z.string(),
  index: z.number().int(),
  input: z.record(z.string(), z.unknown()),
  createdAt: z.number(),
  output: z.unknown().optional(),
});
type JobFile = z.infer<typeof JobFileSchema>;

function slug(endpointId: string): string {
  return endpointId.replace(/[^a-zA-Z0-9]+/g, '_');
}

export function faultsFromEnv(env: NodeJS.ProcessEnv = process.env): FakeFaults {
  return FakeFaultsSchema.parse(env.FAKE_FAL_FAULTS ? JSON.parse(env.FAKE_FAL_FAULTS) : {});
}

export function createFakeFalTransport(
  opts: FakeFalOptions,
): FalTransport & { submittedCount(): Promise<number> } {
  const jobsDir = path.join(opts.dir, 'jobs');
  const filesDir = path.join(opts.dir, 'files');
  const delayMs = opts.delayMs ?? Number(process.env.FAKE_FAL_DELAY_MS ?? 0);
  const faults = opts.faults ?? faultsFromEnv();
  const ttsEndpoints = new Set(opts.ttsEndpoints ?? []);

  const jobPath = (requestId: string) => path.join(jobsDir, `${requestId}.json`);

  async function readJob(requestId: string): Promise<JobFile | undefined> {
    try {
      return JobFileSchema.parse(JSON.parse(await readFile(jobPath(requestId), 'utf8')));
    } catch {
      return undefined;
    }
  }

  async function writeJob(job: JobFile): Promise<void> {
    const tmp = `${jobPath(job.requestId)}.${process.pid}.tmp`;
    await writeFile(tmp, JSON.stringify(job));
    await rename(tmp, jobPath(job.requestId));
  }

  async function nextIndex(endpointId: string): Promise<number> {
    // An exclusive marker file per index makes the count safe across parallel submits and processes.
    const prefix = `${slug(endpointId)}.`;
    for (let i = 1; ; i++) {
      try {
        await writeFile(path.join(jobsDir, `${prefix}${i}.idx`), '', { flag: 'wx' });
        return i;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      }
    }
  }

  return {
    kind: 'fake',
    async submit(endpointId, input) {
      if (!opts.responders[endpointId]) throw new Error(`fake fal: no mock for ${endpointId}`);
      await mkdir(jobsDir, { recursive: true });
      const index = await nextIndex(endpointId);
      const requestId = `fake-${randomUUID()}`;
      await writeJob({ requestId, endpointId, index, input, createdAt: Date.now() });
      return requestId;
    },
    async upload(file, sourceUrl) {
      await mkdir(filesDir, { recursive: true });
      const copy = path.join(filesDir, `upload-${randomUUID()}${path.extname(file)}`);
      await copyFile(file, copy);
      // The sidecar with the words that can be heard comes along from the source.
      await copyFile(`${fileURLToPath(sourceUrl)}.speech.json`, `${copy}.speech.json`);
      return pathToFileURL(copy).href;
    },
    async status(_endpointId, requestId) {
      const job = await readJob(requestId);
      if (!job) throw new GenerationFailedError(`fake fal: unknown request ${requestId}`, true);
      return Date.now() - job.createdAt >= delayMs ? 'done' : 'pending';
    },
    async result(endpointId, requestId) {
      const job = await readJob(requestId);
      if (!job) throw new GenerationFailedError(`fake fal: unknown request ${requestId}`, true);
      if (job.output !== undefined) return job.output;
      if (faults.failJobs[endpointId]?.includes(job.index)) {
        throw new GenerationFailedError(`fake fal: job ${job.index} of ${endpointId} failed (injected)`);
      }
      const responder = opts.responders[endpointId]!;
      await mkdir(filesDir, { recursive: true });
      // `faults.speech` is keyed by the take number of a TTS endpoint (its job index).
      const speechFault = ttsEndpoints.has(endpointId) ? faults.speech[String(job.index)] : undefined;
      const wrongAspect = faults.wrongAspect[endpointId]?.includes(job.index) ?? false;
      const output = await responder(job.input, {
        filesDir,
        requestId,
        jobIndex: job.index,
        speechFault,
        wrongAspect,
        clipSpeech: faults.clipSpeech[endpointId]?.[String(job.index)],
        silentClip: faults.silentClip[endpointId]?.includes(job.index) ?? false,
      });
      await writeJob({ ...job, output });
      return output;
    },
    async submittedCount() {
      try {
        return (await readdir(jobsDir)).filter((f) => f.endsWith('.idx')).length;
      } catch {
        return 0;
      }
    },
  };
}
