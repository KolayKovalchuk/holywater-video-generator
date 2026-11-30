import type { AnySpan } from '@mastra/core/observability';
import type { z } from 'zod';

/**
 * Provider interfaces. Stages call models only through these (CLAUDE.md, "Providers and paid calls").
 * Queued providers (TTS, STT, video) expose submit → status → result, so generateOnce can store
 * the fal request_id before polling and re-poll it after a crash.
 */

export type JobState = 'pending' | 'done';

export type QueuedProvider<Req, Res> = {
  /** The config key of the model, e.g. `minimax-speech-02-hd`. */
  readonly model: string;
  /** The provider's endpoint, e.g. a fal endpoint ID. */
  readonly endpointId: string;
  /**
   * The request used for the idempotency key and stored in generation_jobs. It is what is sent, except
   * that a request with a local file (`SttRequest.audioFile`) is sent with the URL of the uploaded file.
   */
  mapInput(req: Req): Record<string, unknown>;
  submit(req: Req): Promise<string>;
  /** Throws GenerationFailedError when the job failed or expired, TransientError on a network blip. */
  status(requestId: string): Promise<JobState>;
  result(requestId: string, req: Req): Promise<Res>;
};

// ---------- TTS ----------

export type VoiceSettings = {
  voiceId: string;
  speed: number;
  emotion: string;
  englishNormalization: boolean;
};

export type TtsRequest = { text: string; voice: VoiceSettings };
export type TtsResult = {
  audioUrl: string;
  /** Duration reported by the model, if it reports one. The probe of the downloaded file is the real value. */
  durationS: number | null;
};
export type TtsProvider = QueuedProvider<TtsRequest, TtsResult>;

// ---------- STT ----------

/** The STT request carries only the audio and fixed settings: never the expected line (ADR 0010). */
export type SttRequest = {
  audioUrl: string;
  /**
   * A local audio file with the same sound as `audioUrl`, for a URL the model can't read (a clip's mp4).
   * It is uploaded at submit and sent instead. `audioUrl` stays the request's identity, because an
   * upload gets a new URL every time.
   */
  audioFile?: string | undefined;
  language: string;
};
export type SttWord = { text: string; start: number; end: number };
export type SttResult = { transcript: string; words: SttWord[] };
export type SttProvider = QueuedProvider<SttRequest, SttResult>;

// ---------- Video ----------

export type VideoRequest = {
  prompt: string;
  /** Seconds requested from the model (an integer the model accepts). */
  durationS: number;
  resolution: string;
  aspectRatio: '9:16';
};
export type VideoResult = {
  videoUrl: string;
  /** What the model reports, if anything. The probe of the downloaded file is the real value. */
  durationS: number | null;
  width: number | null;
  height: number | null;
};
export type VideoProvider = QueuedProvider<VideoRequest, VideoResult>;

// ---------- LLM ----------

export type LlmRequest<T> = {
  schema: z.ZodType<T>;
  system: string;
  prompt: string;
  /** The trace span of the paid call (`script`). The provider puts the model's own spans under it. */
  span?: AnySpan | undefined;
};

export type LlmResult<T> = {
  object: T;
  model: string;
  latencyMs: number;
};

/** One operation: generate an object from a zod schema, a system prompt and a user prompt. */
export type LlmProvider = {
  readonly model: string;
  generateObject<T>(req: LlmRequest<T>, signal?: AbortSignal): Promise<LlmResult<T>>;
};
