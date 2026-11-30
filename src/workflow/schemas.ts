import { z } from 'zod';
import { RunSettingsSchema } from '../config/config.ts';
import { MediaInfoSchema } from '../media/index.ts';

/**
 * Stage artifacts: the zod schemas of every step's input and output. Step outputs live in the
 * Mastra snapshot; the run folder holds media files and reports.
 */

export const RunInputSchema = z.object({
  idea: z.string(),
  settings: RunSettingsSchema,
});
export type RunInput = z.infer<typeof RunInputSchema>;

/** What every later stage needs to know about the run. */
export const RunCtxSchema = z.object({
  /** The top-level run ID. Nested workflows get it from here, since their own ID can change on recovery. */
  runId: z.string(),
  runDir: z.string(),
  idea: z.string(),
  ideaHash: z.string(),
  settings: RunSettingsSchema,
});
export type RunCtx = z.infer<typeof RunCtxSchema>;

export const IngestOutputSchema = RunCtxSchema;

export const ParsedSchema = z.object({
  line: z.string().min(1),
  maskedIdea: z.string(),
  quoted: z.boolean(),
});
export type Parsed = z.infer<typeof ParsedSchema>;

// ---------- script ----------

/** What the LLM returns. Kept simple so every provider's native structured output accepts it. */
export const ScriptSchema = z.object({
  characterAndSetting: z
    .string()
    .describe(
      'One visual description of the main character(s) and the setting, shared by both shots: ' +
        'age, look, clothes, place, time of day, light, mood.',
    ),
  shots: z
    .array(
      z.object({
        prompt: z
          .string()
          .describe('What the camera sees in this shot: framing, camera movement, action. 1-3 sentences.'),
      }),
    )
    .describe('Exactly 2 shots. Shot 1 works alone as the whole video; shot 2 continues it.'),
});
export type Script = z.infer<typeof ScriptSchema>;

export const ScriptLoopSchema = z.object({
  ctx: RunCtxSchema,
  parsed: ParsedSchema,
  attempt: z.number().int(),
  /** The loop stops after this attempt. `pnpm resume --retry` raises it. */
  maxAttempts: z.number().int(),
  ok: z.boolean(),
  feedback: z.string().nullable(),
  script: ScriptSchema.nullable(),
});
export type ScriptLoop = z.infer<typeof ScriptLoopSchema>;

export const ScriptResultSchema = z.object({ ctx: RunCtxSchema, parsed: ParsedSchema, script: ScriptSchema });
export type ScriptResult = z.infer<typeof ScriptResultSchema>;

// ---------- voiceover: tts + verify_audio ----------

export const SttWordSchema = z.object({ text: z.string(), start: z.number(), end: z.number() });

export const TakeSchema = z.object({
  attempt: z.number().int(),
  audioPath: z.string(),
  audioUrl: z.string(),
  durationS: z.number(),
  transcript: z.string(),
  words: z.array(SttWordSchema),
  match: z.boolean(),
  edits: z.number().int(),
  diffText: z.string(),
});
export type Take = z.infer<typeof TakeSchema>;

export const CurrentTakeSchema = z.object({
  attempt: z.number().int(),
  audioPath: z.string(),
  audioUrl: z.string(),
  durationS: z.number(),
});

export const VoiceDecisionSchema = z.enum(['pending', 'stt-pass', 'approve', 'regenerate', 'fail']);

export const VoiceStateSchema = z.object({
  ctx: RunCtxSchema,
  line: z.string(),
  round: z.number().int(),
  attempt: z.number().int(),
  roundTries: z.number().int(),
  verified: z.boolean(),
  current: CurrentTakeSchema.nullable(),
  takes: z.array(TakeSchema),
  /** TTS or STT jobs that fal reported as failed: each counts as a failed try. */
  failures: z.array(z.string()),
  decision: VoiceDecisionSchema,
  note: z.string().nullable(),
});
export type VoiceState = z.infer<typeof VoiceStateSchema>;

export const ReviewSuspendSchema = z.object({
  runId: z.string(),
  line: z.string(),
  round: z.number().int(),
  take: TakeSchema,
});
export type ReviewSuspend = z.infer<typeof ReviewSuspendSchema>;

export const ReviewResumeSchema = z.object({
  decision: z.enum(['approve', 'regenerate', 'fail']),
  note: z.string().optional(),
});
export type ReviewResume = z.infer<typeof ReviewResumeSchema>;

export const VerifiedTakeSchema = z.object({
  ctx: RunCtxSchema,
  line: z.string(),
  take: TakeSchema,
  verifiedBy: z.enum(['stt', 'human']),
  /** "STT-verified" or "human-verified" (ADR 0009). */
  label: z.enum(['STT-verified', 'human-verified']),
});
export type VerifiedTake = z.infer<typeof VerifiedTakeSchema>;

// ---------- shots: video + qc_video + verify_clip_audio ----------

export const TimelineSchema = z.object({
  audioS: z.number(),
  leadInS: z.number(),
  totalS: z.number(),
  shotCount: z.number().int().min(1).max(2),
  /** Silence inserted between the take's sentences (SENTENCE_PAUSES). Absent when there is none. */
  pauses: z
    .array(z.object({ afterWord: z.number().int(), atS: z.number(), durationS: z.number() }))
    .optional(),
});
export type Timeline = z.infer<typeof TimelineSchema>;

export const ShotStateSchema = z.object({
  ctx: RunCtxSchema,
  timeline: TimelineSchema,
  shotIndex: z.number().int(),
  prompt: z.string(),
  /** Seconds of this shot that end up in the video. */
  plannedS: z.number(),
  /** Whole seconds requested from the model (at least plannedS). */
  requestS: z.number().int(),
  attempt: z.number().int(),
  /** The loop stops after this attempt. `pnpm resume --retry` raises it. */
  maxAttempts: z.number().int(),
  ok: z.boolean(),
  file: z.string().nullable(),
  /** Where the provider serves the clip: what verify_clip_audio sends to STT. */
  videoUrl: z.string().nullable(),
  info: MediaInfoSchema.nullable(),
  /** verify_clip_audio heard no words in the clip, so `assemble` may use its sound (ADR 0016). */
  useSound: z.boolean(),
  failures: z.array(z.string()),
});
export type ShotState = z.infer<typeof ShotStateSchema>;

export const ShotDoneSchema = z.object({
  shotIndex: z.number().int(),
  file: z.string(),
  plannedS: z.number(),
  info: MediaInfoSchema,
  useSound: z.boolean(),
  attempts: z.number().int(),
  timeline: TimelineSchema,
});
export type ShotDone = z.infer<typeof ShotDoneSchema>;

// ---------- assemble + qc_final ----------

export const AssembledSchema = z.object({
  ctx: RunCtxSchema,
  finalPath: z.string(),
  timeline: TimelineSchema,
  take: TakeSchema,
  label: z.enum(['STT-verified', 'human-verified']),
  subtitles: z.boolean(),
});
export type Assembled = z.infer<typeof AssembledSchema>;

export const QcCheckSchema = z.object({ name: z.string(), ok: z.boolean(), detail: z.string() });

export const RunOutputSchema = z.object({
  runId: z.string(),
  finalPath: z.string(),
  durationS: z.number(),
  width: z.number().int(),
  height: z.number().int(),
  shotCount: z.number().int(),
  label: z.enum(['STT-verified', 'human-verified']),
  subtitles: z.boolean(),
  checks: z.array(QcCheckSchema),
});
export type RunOutput = z.infer<typeof RunOutputSchema>;
