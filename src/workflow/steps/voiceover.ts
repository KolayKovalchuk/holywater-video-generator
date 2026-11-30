import { createStep, createWorkflow } from '@mastra/core/workflows';
import { errorMessage, GenerationFailedError, StageError } from '../../core/errors.ts';
import { round } from '../../core/time.ts';
import { downloadTo } from '../../generation/download.ts';
import { generateOnceQueued } from '../../generation/generate-once.ts';
import { probeMedia } from '../../media/index.ts';
import type { SttResult } from '../../providers/types.ts';
import { renderDiff, verbatimDiff } from '../../text/diff.ts';
import { normaliseText } from '../../text/normalise.ts';
import type { PipelineDeps } from '../deps.ts';
import { runPaths } from '../paths.ts';
import {
  ReviewResumeSchema,
  ReviewSuspendSchema,
  ScriptResultSchema,
  type Take,
  VerifiedTakeSchema,
  type VoiceState,
  VoiceStateSchema,
} from '../schemas.ts';

/**
 * tts + verify_audio (ADR 0007, 0008, 0009, 0010).
 *
 *   voiceover = dountil(round, decision !== 'regenerate')
 *   round     = dountil(take, verified || roundTries >= VERIFY_MAX_TRIES) → review
 *   take      = tts → verify_audio
 *
 * Below the cap everything is automatic. At the cap, review mode suspends with the take that has
 * the smallest word diff; `--no-review` fails the run with the diff instead.
 */

export function bestTake(takes: Take[]): Take | undefined {
  return [...takes].sort((a, b) => a.edits - b.edits || b.attempt - a.attempt)[0];
}

export function createTtsStep(deps: PipelineDeps) {
  return createStep({
    id: 'tts',
    description: 'Voiceover of the exact line',
    inputSchema: VoiceStateSchema,
    outputSchema: VoiceStateSchema,
    execute: async ({ inputData, tracingContext }) => {
      const s = inputData;
      const { settings } = s.ctx;
      const attempt = s.attempt + 1;
      const tts = deps.providers.tts(settings.tts.model);
      let result: { audioUrl: string };
      try {
        ({ result } = await generateOnceQueued(
          { ...deps, span: tracingContext?.currentSpan },
          {
            runId: s.ctx.runId,
            stage: 'tts',
            shotIndex: null,
            attempt,
            providerKind: 'tts',
            model: tts.model,
          },
          tts,
          {
            text: s.line,
            voice: {
              voiceId: settings.tts.voiceId,
              speed: settings.tts.speed,
              emotion: settings.tts.emotion,
              englishNormalization: settings.tts.englishNormalization,
            },
          },
          {
            timeoutMs: settings.tts.timeoutMs,
            pollIntervalMs: settings.pollIntervalMs,
            reuse: settings.options.reuseGenerations,
          },
        ));
      } catch (error) {
        // fal reported the job failed or expired: a failed try, so the loop (and a resume) moves on.
        if (!(error instanceof GenerationFailedError)) throw error;
        deps.logger.warn(`tts take ${attempt}: failed`, { error: errorMessage(error) });
        return {
          ...s,
          attempt,
          roundTries: s.roundTries + 1,
          current: null,
          failures: [...s.failures, `take ${attempt}: TTS failed: ${errorMessage(error)}`],
        };
      }
      const audioPath = runPaths.take(s.ctx.runDir, attempt);
      await downloadTo(result.audioUrl, audioPath);
      const info = await probeMedia(audioPath);
      const durationS = round(info.durationS, 3);
      if (!info.audio || durationS <= 0) throw new StageError('tts', `take ${attempt} has no audio`);
      if (durationS > settings.timing.maxVideoS) {
        // Fails before any video is generated (ADR 0007).
        throw new StageError(
          'tts',
          `the voiceover is ${durationS.toFixed(1)} s, over the ${settings.timing.maxVideoS} s limit. Use a shorter line.`,
        );
      }
      deps.logger.info(`tts take ${attempt}: ready`, { duration_s: durationS });
      return {
        ...s,
        attempt,
        roundTries: s.roundTries + 1,
        current: { attempt, audioPath, audioUrl: result.audioUrl, durationS },
      };
    },
  });
}

export function createVerifyStep(deps: PipelineDeps) {
  return createStep({
    id: 'verify_audio',
    description: 'STT on the take; the normalised transcript must match the line exactly',
    inputSchema: VoiceStateSchema,
    outputSchema: VoiceStateSchema,
    execute: async ({ inputData, tracingContext }) => {
      const s = inputData;
      const cur = s.current;
      if (!cur) return s; // the TTS try failed: nothing to verify
      const { settings } = s.ctx;
      const stt = deps.providers.stt(settings.stt.model);
      // The STT request never contains the line: only the audio URL and fixed settings (ADR 0010).
      let result: SttResult;
      try {
        ({ result } = await generateOnceQueued(
          { ...deps, span: tracingContext?.currentSpan },
          {
            runId: s.ctx.runId,
            stage: 'verify_audio',
            shotIndex: null,
            attempt: cur.attempt,
            providerKind: 'stt',
            model: stt.model,
          },
          stt,
          { audioUrl: cur.audioUrl, language: settings.stt.language },
          {
            timeoutMs: settings.stt.timeoutMs,
            pollIntervalMs: settings.pollIntervalMs,
            reuse: settings.options.reuseGenerations,
          },
        ));
      } catch (error) {
        if (!(error instanceof GenerationFailedError)) throw error;
        // The take exists but could not be checked: unverified, and a human can still review it.
        const message = `STT failed: ${errorMessage(error)}`;
        deps.logger.warn(`verify_audio take ${cur.attempt}: ${message}`);
        const take: Take = {
          ...cur,
          transcript: '',
          words: [],
          match: false,
          edits: normaliseText(s.line).length,
          diffText: message,
        };
        await deps.decisions.record({
          runId: s.ctx.runId,
          takeAttempt: cur.attempt,
          decidedBy: 'stt',
          decision: 'mismatch',
          diff: { edits: take.edits, text: message },
        });
        return {
          ...s,
          current: null,
          takes: [...s.takes.filter((t) => t.attempt !== take.attempt), take],
          failures: [...s.failures, `take ${cur.attempt}: ${message}`],
        };
      }
      const diff = verbatimDiff(s.line, result.transcript);
      const take: Take = {
        ...cur,
        transcript: result.transcript,
        words: result.words,
        match: diff.match,
        edits: diff.edits,
        diffText: renderDiff(diff),
      };
      await deps.decisions.record({
        runId: s.ctx.runId,
        takeAttempt: cur.attempt,
        decidedBy: 'stt',
        decision: diff.match ? 'pass' : 'mismatch',
        diff: { edits: diff.edits, text: take.diffText },
      });
      if (diff.match) deps.logger.info(`verify_audio take ${cur.attempt}: match`);
      else deps.logger.warn(`verify_audio take ${cur.attempt}: mismatch`, { diff: take.diffText });
      return {
        ...s,
        current: null,
        takes: [...s.takes.filter((t) => t.attempt !== take.attempt), take],
        verified: diff.match,
        decision: diff.match ? ('stt-pass' as const) : s.decision,
      };
    },
  });
}

export function createReviewStep(deps: PipelineDeps) {
  return createStep({
    id: 'review',
    description: 'At the verify cap: suspend for a human, or fail when unattended',
    inputSchema: VoiceStateSchema,
    outputSchema: VoiceStateSchema,
    suspendSchema: ReviewSuspendSchema,
    resumeSchema: ReviewResumeSchema,
    execute: async ({ inputData, resumeData, suspend }) => {
      const s: VoiceState = inputData;
      if (s.verified) return { ...s, decision: 'stt-pass' as const };
      const best = bestTake(s.takes);
      if (!best) return { ...s, decision: 'fail' as const, note: 'no take was produced' };
      if (!s.ctx.settings.options.review) {
        // Unattended (--no-review, always on in pnpm eval): the gate fails the run with the diff.
        return { ...s, decision: 'fail' as const, note: 'verify cap reached in --no-review mode' };
      }
      if (!resumeData) {
        deps.logger.warn(`verify_audio: cap reached after ${s.roundTries} tries; suspending for review`, {
          take: best.attempt,
        });
        return await suspend({ runId: s.ctx.runId, line: s.line, round: s.round, take: best });
      }
      await deps.decisions.record({
        runId: s.ctx.runId,
        takeAttempt: best.attempt,
        decidedBy: 'human',
        decision: resumeData.decision,
        diff: { edits: best.edits, text: best.diffText },
        note: resumeData.note,
      });
      deps.logger.info(`review: ${resumeData.decision}`, { take: best.attempt, note: resumeData.note });
      if (resumeData.decision === 'regenerate') {
        return {
          ...s,
          decision: 'regenerate' as const,
          round: s.round + 1,
          roundTries: 0,
          note: resumeData.note ?? null,
        };
      }
      return { ...s, decision: resumeData.decision, note: resumeData.note ?? null };
    },
  });
}

export function buildVoiceoverWorkflow(deps: PipelineDeps) {
  const take = createWorkflow({
    id: 'voiceover-take',
    inputSchema: VoiceStateSchema,
    outputSchema: VoiceStateSchema,
  })
    .then(createTtsStep(deps))
    .then(createVerifyStep(deps))
    .commit();

  const roundWf = createWorkflow({
    id: 'voiceover-round',
    inputSchema: VoiceStateSchema,
    outputSchema: VoiceStateSchema,
  })
    .dountil(
      take,
      async ({ inputData }) =>
        inputData.verified || inputData.roundTries >= inputData.ctx.settings.caps.verifyMaxTries,
    )
    .then(createReviewStep(deps))
    .commit();

  return roundWf;
}

/** Maps the script result to the first voiceover state. */
export function createVoiceoverStartStep() {
  return createStep({
    id: 'voiceover_start',
    description: 'Start the voiceover loop',
    inputSchema: ScriptResultSchema,
    outputSchema: VoiceStateSchema,
    execute: async ({ inputData }) => ({
      ctx: inputData.ctx,
      line: inputData.parsed.line,
      round: 1,
      attempt: 0,
      roundTries: 0,
      verified: false,
      current: null,
      takes: [],
      failures: [],
      decision: 'pending' as const,
      note: null,
    }),
  });
}

export function createVoiceoverResultStep() {
  return createStep({
    id: 'voiceover_result',
    description: 'Fail with the diff report, or pass on the verified take',
    inputSchema: VoiceStateSchema,
    outputSchema: VerifiedTakeSchema,
    execute: async ({ inputData }) => {
      const s = inputData;
      const best = bestTake(s.takes);
      if (s.decision === 'fail' || !best) {
        const report = [
          ...s.takes.map((t) => `  take ${t.attempt}: ${t.edits} word edit(s): ${t.diffText}`),
          ...s.failures.filter((f) => f.includes('TTS failed')).map((f) => `  ${f}`),
        ].join('\n');
        throw new StageError(
          'verify_audio',
          `no take matched the line after ${s.attempt} tries${s.note ? ` (${s.note})` : ''}.\n` +
            `  line: ${s.line}\n${report}`,
        );
      }
      if (s.decision === 'approve') {
        return {
          ctx: s.ctx,
          line: s.line,
          take: best,
          verifiedBy: 'human' as const,
          label: 'human-verified' as const,
        };
      }
      const verified = s.takes.find((t) => t.match);
      if (!verified) throw new StageError('verify_audio', 'internal error: no matching take');
      return {
        ctx: s.ctx,
        line: s.line,
        take: verified,
        verifiedBy: 'stt' as const,
        label: 'STT-verified' as const,
      };
    },
  });
}
