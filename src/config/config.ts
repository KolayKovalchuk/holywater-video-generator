import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { parseEnv } from 'node:util';
import { z } from 'zod';

/**
 * Process config: read once from the environment (and `.env`), validated with zod.
 * Model IDs, voice settings, STT settings, caps and tolerances live here, not in stage code.
 * The values that change a run's output are copied into `RunSettings` when the run starts,
 * so a resumed run keeps the settings it started with.
 */

const num = (fallback: number) => z.coerce.number().finite().default(fallback);
const int = (fallback: number) => z.coerce.number().int().default(fallback);
const level = (fallback: number) => z.coerce.number().min(-70).max(-5).default(fallback);
const bool = (fallback: boolean) =>
  z
    .enum(['true', 'false', '1', '0'])
    .default(fallback ? 'true' : 'false')
    .transform((v) => v === 'true' || v === '1');

export const EnvSchema = z.object({
  /** The key of the LLM_MODEL provider, whichever it is (ADR 0015). */
  LLM_API_KEY: z.string().min(1).optional(),
  FAL_KEY: z.string().min(1).optional(),

  // Models (keys of the model registries, see src/providers/*/registry.ts).
  LLM_MODEL: z.string().default('anthropic/claude-haiku-5-5'),
  LLM_EFFORT: z.enum(['low', 'medium', 'high']).default('low'),
  VIDEO_MODEL: z.string().default('gemini-omni-flash-1.2'),
  VIDEO_RESOLUTION: z.string().default('360p'),
  TTS_MODEL: z.string().default('minimax-speech-02-hd'),
  STT_MODEL: z.string().default('elevenlabs-scribe-v2'),

  // Voice: one preset narrator voice (ADR 0008).
  TTS_VOICE_ID: z.string().default('Wise_Woman'),
  TTS_SPEED: num(1),
  TTS_EMOTION: z.string().default('neutral'),
  TTS_ENGLISH_NORMALIZATION: bool(true),

  // STT: English set in the request, audio-event tags off (ADR 0010).
  STT_LANGUAGE: z.string().default('en'),

  // Caps.
  VERIFY_MAX_TRIES: int(2),
  SCRIPT_MAX_ATTEMPTS: int(3),
  VIDEO_MAX_ATTEMPTS: int(3),
  SHOT_CONCURRENCY: int(2),

  // Lengths and tolerances, in seconds.
  MIN_VIDEO_S: num(8),
  MAX_VIDEO_S: num(30),
  MAX_CLIP_S: num(15),
  LEAD_IN_S: num(0.5),
  TAIL_S: num(0.5),
  /** plan_shots: spread the time left over between the sentences instead of after the voiceover. */
  SENTENCE_PAUSES: bool(false),
  DURATION_TOLERANCE_S: num(0.3),
  ASPECT_TOLERANCE: num(0.02),

  // Output.
  OUTPUT_WIDTH: int(1080),
  OUTPUT_HEIGHT: int(1920),
  OUTPUT_FPS: int(30),

  // Assemble: sound levels of the mix (ADR 0016). The LUFS range is what FFmpeg's loudnorm takes.
  VOICE_LUFS: level(-16),
  BACKGROUND_LUFS: level(-24),
  BACKGROUND_DUCK_DB: z.coerce.number().min(0).max(60).default(0),

  // Timeouts, in milliseconds.
  LLM_TIMEOUT_MS: int(60_000),
  TTS_TIMEOUT_MS: int(300_000),
  STT_TIMEOUT_MS: int(300_000),
  VIDEO_TIMEOUT_MS: int(900_000),
  POLL_INTERVAL_MS: int(500), // TTS and STT; video waits at least 2 s

  // Storage.
  RUNS_DIR: z.string().default('runs'),
  DB_URL: z.string().optional(),

  // Media.
  FFMPEG_PATH: z.string().min(1).optional(),
});

export type Env = z.infer<typeof EnvSchema>;

export type AppConfig = Env & {
  runsDir: string;
  dbUrl: string;
};

/**
 * Loads `.env` from the working directory without overriding variables that are already set.
 */
export function loadDotEnv(file = '.env'): void {
  const full = path.resolve(file);
  if (!existsSync(full)) return;
  const parsed = parseEnv(readFileSync(full, 'utf8'));
  for (const [key, value] of Object.entries(parsed)) {
    if (process.env[key] === undefined && value !== undefined) process.env[key] = value;
  }
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  // Empty strings in .env mean "not set".
  const cleaned = Object.fromEntries(Object.entries(env).filter(([, v]) => v !== undefined && v !== ''));
  const parsed = EnvSchema.parse(cleaned);
  const runsDir = path.resolve(parsed.RUNS_DIR);
  const dbUrl = parsed.DB_URL ?? `file:${path.join(runsDir, 'mastra.db')}`;
  return { ...parsed, runsDir, dbUrl };
}

/** Per-run options that come from the CLI flags. */
export const RunOptionsSchema = z.object({
  review: z.boolean(),
  subtitles: z.boolean(),
  reuseGenerations: z.boolean(),
});
export type RunOptions = z.infer<typeof RunOptionsSchema>;

/**
 * Everything that changes a run's output. Frozen into the workflow input at start,
 * so `pnpm resume` and `pnpm review` continue with the same models and limits.
 */
export const RunSettingsSchema = z.object({
  llm: z.object({ model: z.string(), effort: z.enum(['low', 'medium', 'high']), timeoutMs: z.number() }),
  tts: z.object({
    model: z.string(),
    voiceId: z.string(),
    speed: z.number(),
    emotion: z.string(),
    englishNormalization: z.boolean(),
    timeoutMs: z.number(),
  }),
  stt: z.object({ model: z.string(), language: z.string(), timeoutMs: z.number() }),
  video: z.object({ model: z.string(), resolution: z.string(), timeoutMs: z.number() }),
  caps: z.object({
    verifyMaxTries: z.number().int().min(1),
    scriptMaxAttempts: z.number().int().min(1),
    videoMaxAttempts: z.number().int().min(1),
    shotConcurrency: z.number().int().min(1),
  }),
  timing: z.object({
    minVideoS: z.number(),
    maxVideoS: z.number(),
    maxClipS: z.number(),
    leadInS: z.number(),
    tailS: z.number(),
    /** Absent in runs started before the key existed. */
    sentencePauses: z.boolean().optional(),
    durationToleranceS: z.number(),
    aspectTolerance: z.number(),
  }),
  output: z.object({ width: z.number().int(), height: z.number().int(), fps: z.number().int() }),
  audio: z.object({ voiceLufs: z.number(), backgroundLufs: z.number(), backgroundDuckDb: z.number() }),
  pollIntervalMs: z.number().int(),
  options: RunOptionsSchema,
  /** `mock` runs use the offline mocks; resume and review reopen a run in the mode it started in. */
  providerMode: z.enum(['real', 'mock']),
});
export type RunSettings = z.infer<typeof RunSettingsSchema>;

export function runSettingsFrom(
  config: AppConfig,
  options: RunOptions,
  providerMode: 'real' | 'mock' = 'real',
): RunSettings {
  return {
    providerMode,
    llm: { model: config.LLM_MODEL, effort: config.LLM_EFFORT, timeoutMs: config.LLM_TIMEOUT_MS },
    tts: {
      model: config.TTS_MODEL,
      voiceId: config.TTS_VOICE_ID,
      speed: config.TTS_SPEED,
      emotion: config.TTS_EMOTION,
      englishNormalization: config.TTS_ENGLISH_NORMALIZATION,
      timeoutMs: config.TTS_TIMEOUT_MS,
    },
    stt: { model: config.STT_MODEL, language: config.STT_LANGUAGE, timeoutMs: config.STT_TIMEOUT_MS },
    video: {
      model: config.VIDEO_MODEL,
      resolution: config.VIDEO_RESOLUTION,
      timeoutMs: config.VIDEO_TIMEOUT_MS,
    },
    caps: {
      verifyMaxTries: config.VERIFY_MAX_TRIES,
      scriptMaxAttempts: config.SCRIPT_MAX_ATTEMPTS,
      videoMaxAttempts: config.VIDEO_MAX_ATTEMPTS,
      shotConcurrency: config.SHOT_CONCURRENCY,
    },
    timing: {
      minVideoS: config.MIN_VIDEO_S,
      maxVideoS: config.MAX_VIDEO_S,
      maxClipS: config.MAX_CLIP_S,
      leadInS: config.LEAD_IN_S,
      tailS: config.TAIL_S,
      sentencePauses: config.SENTENCE_PAUSES,
      durationToleranceS: config.DURATION_TOLERANCE_S,
      aspectTolerance: config.ASPECT_TOLERANCE,
    },
    output: { width: config.OUTPUT_WIDTH, height: config.OUTPUT_HEIGHT, fps: config.OUTPUT_FPS },
    audio: {
      voiceLufs: config.VOICE_LUFS,
      backgroundLufs: config.BACKGROUND_LUFS,
      backgroundDuckDb: config.BACKGROUND_DUCK_DB,
    },
    pollIntervalMs: config.POLL_INTERVAL_MS,
    options,
  };
}
