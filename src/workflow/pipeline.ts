import { createWorkflow } from '@mastra/core/workflows';
import type { PipelineDeps } from './deps.ts';
import { RunInputSchema, RunOutputSchema, ScriptResultSchema } from './schemas.ts';
import { createAssembleStep, createQcFinalStep } from './steps/assemble.ts';
import { createIngestStep, createParseLineStep } from './steps/ingest.ts';
import { createScriptResultStep, createScriptStep } from './steps/script.ts';
import { buildShotWorkflow, createPlanShotsStep } from './steps/shots.ts';
import {
  buildVoiceoverWorkflow,
  createVoiceoverResultStep,
  createVoiceoverStartStep,
} from './steps/voiceover.ts';

export const PIPELINE_ID = 'video-pipeline';

/**
 * The whole pipeline as one Mastra workflow, one step per stage (ADR 0004):
 *
 *   ingest → parse_line
 *   → dountil(script)            → script_result
 *   → voiceover_start → dountil(voiceover round: dountil(tts → verify_audio) → review) → voiceover_result
 *   → plan_shots → foreach(shot: dountil(video → qc_video) → shot_result)
 *   → assemble → qc_final
 */
export function buildPipeline(deps: PipelineDeps, opts: { shotConcurrency: number }) {
  return createWorkflow({
    id: PIPELINE_ID,
    description: 'Idea to an 8–30 s vertical video with the line spoken word for word',
    inputSchema: RunInputSchema,
    outputSchema: RunOutputSchema,
    options: {
      // Runs are restarted on purpose by `pnpm resume`, never by a blanket sweep.
      autoRestartActiveRuns: false,
    },
  })
    .then(createIngestStep(deps))
    .then(createParseLineStep(deps))
    .dountil(
      createScriptStep(deps),
      async ({ inputData }) =>
        inputData.ok || inputData.attempt >= inputData.ctx.settings.caps.scriptMaxAttempts,
    )
    .then(createScriptResultStep())
    .then(createVoiceoverStartStep())
    .dountil(buildVoiceoverWorkflow(deps), async ({ inputData }) => inputData.decision !== 'regenerate')
    .then(createVoiceoverResultStep())
    .then(createPlanShotsStep(deps))
    .foreach(buildShotWorkflow(deps), { concurrency: opts.shotConcurrency })
    .then(createAssembleStep(deps))
    .then(createQcFinalStep(deps))
    .commit();
}

export type Pipeline = ReturnType<typeof buildPipeline>;

export const SCRIPT_ONLY_ID = 'script-only';

/**
 * The first stages only (ingest → parse_line → script). `pnpm eval --script-only` uses it to
 * compare LLMs on the script stage without paying for TTS or video.
 */
export function buildScriptOnlyPipeline(deps: PipelineDeps) {
  return createWorkflow({
    id: SCRIPT_ONLY_ID,
    description: 'Ingest, parse the line and write the script, nothing else',
    inputSchema: RunInputSchema,
    outputSchema: ScriptResultSchema,
  })
    .then(createIngestStep(deps))
    .then(createParseLineStep(deps))
    .dountil(
      createScriptStep(deps),
      async ({ inputData }) =>
        inputData.ok || inputData.attempt >= inputData.ctx.settings.caps.scriptMaxAttempts,
    )
    .then(createScriptResultStep())
    .commit();
}

export type ScriptOnlyPipeline = ReturnType<typeof buildScriptOnlyPipeline>;
