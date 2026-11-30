import type { z } from 'zod';
import type { JobState, QueuedProvider } from '../types.ts';

/**
 * The fal queue as three calls. The real transport wraps `@fal-ai/client`; the fake one runs the
 * same flow offline with each model's mock, for tests, `pnpm smoke` and `--mock` runs.
 */
export type FalTransport = {
  readonly kind: 'real' | 'fake';
  submit(endpointId: string, input: Record<string, unknown>): Promise<string>;
  /**
   * Uploads a local file and returns its URL. Free, and it creates no job. `sourceUrl` is where the
   * sound came from: only the fake reads it, to find what can be "heard".
   */
  upload(file: string, sourceUrl: string): Promise<string>;
  status(endpointId: string, requestId: string): Promise<JobState>;
  result(endpointId: string, requestId: string): Promise<unknown>;
};

export type MockContext = {
  /** Folder where the mock writes the media it "generates". */
  filesDir: string;
  requestId: string;
  /** 1-based count of jobs submitted to this endpoint, across processes. */
  jobIndex: number;
  /** For TTS mocks: change what is "spoken" on this job, to test the verbatim check. */
  speechFault?: 'drop' | 'swap' | 'add' | undefined;
  /** For video mocks: return a 16:9 clip, to test the qc_video regenerate loop. */
  wrongAspect?: boolean;
  /** For video mocks: words that can be heard in the clip, to test verify_clip_audio. */
  clipSpeech?: string | undefined;
  /** For video mocks: a clip with no audio track. */
  silentClip?: boolean;
};

/** Returns a raw output in the model's own format, as fal would. */
export type MockResponder = (input: Record<string, unknown>, ctx: MockContext) => Promise<unknown>;

/**
 * One model on fal: its endpoint, its input mapper (our request → fal input), its output mapper
 * (fal output → our result) and its mock. Adding a model means adding one spec.
 */
export type FalModelSpec<Req, Res> = {
  key: string;
  endpointId: string;
  /** The fal input schema, written from the model's OpenAPI schema. */
  inputSchema: z.ZodType<Record<string, unknown>>;
  toInput(req: Req): Record<string, unknown>;
  /** Uploads the request's local file, if it has one, and returns the request to send. Called at submit only. */
  upload?(req: Req, upload: FalTransport['upload']): Promise<Req>;
  /** The fal output schema, written from the model's OpenAPI schema. */
  outputSchema: z.ZodType;
  fromOutput(raw: unknown, req: Req): Res;
  mock: MockResponder;
};

export function falProvider<Req, Res>(
  spec: FalModelSpec<Req, Res>,
  transport: FalTransport,
): QueuedProvider<Req, Res> {
  const mapInput = (req: Req) => spec.inputSchema.parse(spec.toInput(req));
  const fake = transport.kind === 'fake';
  return {
    // Mock jobs are recorded as `mock:<model>`, so they never mix with paid jobs in metrics or keys.
    model: fake ? `mock:${spec.key}` : spec.key,
    endpointId: spec.endpointId,
    mapInput,
    submit: async (req) => {
      const ready = spec.upload ? await spec.upload(req, transport.upload) : req;
      return transport.submit(spec.endpointId, mapInput(ready));
    },
    status: (requestId) => transport.status(spec.endpointId, requestId),
    result: async (requestId, req) =>
      spec.fromOutput(await transport.result(spec.endpointId, requestId), req),
  };
}
