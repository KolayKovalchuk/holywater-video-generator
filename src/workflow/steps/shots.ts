import { createStep, createWorkflow } from '@mastra/core/workflows';
import { z } from 'zod';
import type { RunSettings } from '../../config/config.ts';
import { errorMessage, GenerationFailedError, StageError } from '../../core/errors.ts';
import { round } from '../../core/time.ts';
import { downloadTo } from '../../generation/download.ts';
import { generateOnceQueued } from '../../generation/generate-once.ts';
import { probeMedia } from '../../media/index.ts';
import { leaksLine } from '../../text/leak.ts';
import { parseLine } from '../../text/line.ts';
import type { PipelineDeps } from '../deps.ts';
import { runPaths } from '../paths.ts';
import {
  type Script,
  ScriptResultSchema,
  ShotDoneSchema,
  type ShotState,
  ShotStateSchema,
  type Timeline,
  VerifiedTakeSchema,
} from '../schemas.ts';

/**
 * Shot planning, video and qc_video (ADR 0005, 0006, 0007).
 *
 * The verified voiceover's length sets the video's length: the shots cover a short lead-in, the
 * voiceover and a short tail, the total is at least MIN_VIDEO_S, and a total over MAX_CLIP_S
 * needs 2 shots. Each shot runs as a nested workflow:
 *   shot = dountil(attempt, ok || attempt >= VIDEO_MAX_ATTEMPTS) → shot_result
 *   attempt = video → qc_video
 * so a failed shot regenerates alone, and the shot throws only after its own tries run out.
 */

export function planTimeline(audioS: number, timing: RunSettings['timing']): Timeline {
  if (audioS > timing.maxVideoS) {
    throw new StageError('plan_shots', `voiceover ${audioS.toFixed(1)} s is over ${timing.maxVideoS} s`);
  }
  let leadInS = timing.leadInS;
  let tailS = timing.tailS;
  // Lead-in and tail are dropped (tail first) if they would push a long line past the limit.
  if (leadInS + audioS + tailS > timing.maxVideoS) tailS = Math.max(0, timing.maxVideoS - audioS - leadInS);
  if (leadInS + audioS + tailS > timing.maxVideoS) leadInS = Math.max(0, timing.maxVideoS - audioS);
  const totalS = round(Math.min(timing.maxVideoS, Math.max(timing.minVideoS, leadInS + audioS + tailS)), 3);
  const shotCount = totalS > timing.maxClipS ? 2 : 1;
  return { audioS, leadInS: round(leadInS, 3), totalS, shotCount };
}

/** The part of a video prompt the LLM wrote: the only part that could hold the line. */
export function writtenPrompt(script: Script, shotIndex: number): string {
  const shot = script.shots[shotIndex]?.prompt ?? script.shots[0]!.prompt;
  return `${script.characterAndSetting.trim()}\n\nShot: ${shot.trim()}`;
}

/** The prompt sent to the video model: shared description + shot + no-dialogue rule. Never the line. */
export function composeVideoPrompt(script: Script, shotIndex: number): string {
  return [
    writtenPrompt(script, shotIndex),
    'Vertical 9:16 frame. No dialogue: nobody speaks or moves their lips. No on-screen text, captions or subtitles.',
  ].join('\n\n');
}

export function createPlanShotsStep(deps: PipelineDeps) {
  return createStep({
    id: 'plan_shots',
    description: 'Size the video to the verified voiceover and plan 1–2 shots',
    inputSchema: VerifiedTakeSchema,
    outputSchema: z.array(ShotStateSchema),
    execute: async ({ inputData, getStepResultAsync }) => {
      const scriptResult = ScriptResultSchema.parse(await getStepResultAsync('script_result'));
      const { ctx } = inputData;
      const { parts } = parseLine(ctx.idea);
      const timeline = planTimeline(inputData.take.durationS, ctx.settings.timing);
      const plannedS = round(timeline.totalS / timeline.shotCount, 3);
      const requestS = Math.ceil(plannedS - 1e-6);
      deps.logger.info('plan_shots: planned', {
        total_s: timeline.totalS,
        shots: timeline.shotCount,
        lead_in_s: timeline.leadInS,
      });
      return Array.from({ length: timeline.shotCount }, (_, shotIndex) => {
        const prompt = composeVideoPrompt(scriptResult.script, shotIndex);
        if (leaksLine(writtenPrompt(scriptResult.script, shotIndex), inputData.line, parts)) {
          throw new StageError('plan_shots', `shot ${shotIndex + 1} prompt contains the line`);
        }
        return {
          ctx,
          timeline,
          shotIndex,
          prompt,
          plannedS,
          requestS,
          attempt: 0,
          maxAttempts: ctx.settings.caps.videoMaxAttempts,
          ok: false,
          file: null,
          info: null,
          failures: [],
        } satisfies ShotState;
      });
    },
  });
}

export function createVideoStep(deps: PipelineDeps) {
  return createStep({
    id: 'video',
    description: 'Text-to-video for one shot',
    inputSchema: ShotStateSchema,
    outputSchema: ShotStateSchema,
    execute: async ({ inputData }) => {
      const s = inputData;
      const { settings } = s.ctx;
      const attempt = s.attempt + 1;
      const video = deps.providers.video(settings.video.model);
      const label = `video shot ${s.shotIndex + 1} try ${attempt}`;
      try {
        const { result } = await generateOnceQueued(
          deps,
          {
            runId: s.ctx.runId,
            stage: 'video',
            shotIndex: s.shotIndex,
            attempt,
            providerKind: 'video',
            model: video.model,
          },
          video,
          {
            prompt: s.prompt,
            durationS: s.requestS,
            resolution: settings.video.resolution,
            aspectRatio: '9:16',
          },
          {
            timeoutMs: settings.video.timeoutMs,
            pollIntervalMs: Math.max(settings.pollIntervalMs, 2_000),
            reuse: settings.options.reuseGenerations,
          },
        );
        const file = runPaths.shot(s.ctx.runDir, s.shotIndex, attempt);
        await downloadTo(result.videoUrl, file);
        return { ...s, attempt, file, info: null };
      } catch (error) {
        // fal reported the job failed or expired: this attempt failed, the loop may try again.
        if (!(error instanceof GenerationFailedError)) throw error;
        deps.logger.warn(`${label}: failed`, { error: errorMessage(error) });
        return {
          ...s,
          attempt,
          ok: false,
          file: null,
          info: null,
          failures: [...s.failures, errorMessage(error)],
        };
      }
    },
  });
}

export function qcShot(s: ShotState, info: NonNullable<ShotState['info']>): string[] {
  const { durationToleranceS, aspectTolerance } = s.ctx.settings.timing;
  const problems: string[] = [];
  if (!info.video || info.videoStreams === 0) problems.push('no video stream');
  if (info.durationS + durationToleranceS < s.plannedS) {
    problems.push(`too short: ${info.durationS.toFixed(2)} s, needs ${s.plannedS.toFixed(2)} s`);
  }
  if (info.video) {
    const ratio = info.video.width / info.video.height;
    if (Math.abs(ratio - 9 / 16) > aspectTolerance) {
      problems.push(`not 9:16: ${info.video.width}x${info.video.height}`);
    }
  }
  return problems;
}

export function createQcVideoStep(deps: PipelineDeps) {
  return createStep({
    id: 'qc_video',
    description: 'Probe the shot: length, 9:16, video stream',
    inputSchema: ShotStateSchema,
    outputSchema: ShotStateSchema,
    execute: async ({ inputData }) => {
      const s = inputData;
      if (!s.file) return { ...s, ok: false };
      const info = await probeMedia(s.file);
      const problems = qcShot(s, info);
      const label = `qc_video shot ${s.shotIndex + 1} try ${s.attempt}`;
      if (problems.length > 0) {
        deps.logger.warn(`${label}: failed`, { problems: problems.join('; ') });
        return {
          ...s,
          ok: false,
          info,
          failures: [...s.failures, `try ${s.attempt}: ${problems.join('; ')}`],
        };
      }
      deps.logger.info(`${label}: ok`, {
        duration_s: round(info.durationS, 2),
        size: `${info.video?.width}x${info.video?.height}`,
      });
      return { ...s, ok: true, info };
    },
  });
}

export function createShotResultStep() {
  return createStep({
    id: 'shot_result',
    description: 'Fail only after this shot used all its tries',
    inputSchema: ShotStateSchema,
    outputSchema: ShotDoneSchema,
    execute: async ({ inputData }) => {
      const s = inputData;
      if (!s.ok || !s.file || !s.info) {
        throw new StageError(
          'qc_video',
          `shot ${s.shotIndex + 1} failed after ${s.attempt} tries:\n${s.failures.map((f) => `  ${f}`).join('\n')}`,
        );
      }
      return {
        shotIndex: s.shotIndex,
        file: s.file,
        plannedS: s.plannedS,
        info: s.info,
        attempts: s.attempt,
        timeline: s.timeline,
      };
    },
  });
}

export function buildShotWorkflow(deps: PipelineDeps) {
  const attempt = createWorkflow({
    id: 'shot-attempt',
    inputSchema: ShotStateSchema,
    outputSchema: ShotStateSchema,
  })
    .then(createVideoStep(deps))
    .then(createQcVideoStep(deps))
    .commit();

  return createWorkflow({ id: 'shot', inputSchema: ShotStateSchema, outputSchema: ShotDoneSchema })
    .dountil(attempt, async ({ inputData }) => inputData.ok || inputData.attempt >= inputData.maxAttempts)
    .then(createShotResultStep())
    .commit();
}
