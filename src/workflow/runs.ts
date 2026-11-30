import { createWorkflowStateReader } from '@mastra/core/workflows';
import { z } from 'zod';
import { type RunOptions, runSettingsFrom } from '../config/config.ts';
import { errorMessage, InputError } from '../core/errors.ts';
import { sleep } from '../core/time.ts';
import type { JobRow } from '../db/jobs.ts';
import type { Runtime } from './runtime.ts';
import {
  type ReviewResume,
  type ReviewSuspend,
  ReviewSuspendSchema,
  type RunOutput,
  RunOutputSchema,
  ScriptLoopSchema,
  ShotStateSchema,
  VoiceStateSchema,
} from './schemas.ts';

/**
 * The three end states of a run (done, failed, suspended for review) and the operations the CLI
 * and the evals use: start, resume (restart an interrupted run, or re-run a failed one from the
 * failed step), and review (resume a suspended voiceover review).
 */

export type RunOutcome =
  | { status: 'done'; runId: string; output: RunOutput }
  | { status: 'failed'; runId: string; error: string; next: NextStep }
  | { status: 'suspended'; runId: string; review: ReviewSuspend };

/**
 * What can bring a failed run back:
 * - `resume`: the same attempt can still work (a timeout, a wrong key, an outage).
 * - `retry`: only with the user's consent, because it pays for new attempts (a cap was reached) or
 *   may pay for one twice (the reply to a submit was lost).
 * - `none`: the same input fails the same way (a line over 30 s, a failed final check).
 */
export type NextStep = 'resume' | 'retry' | 'none';

type AnyResult = { status: string; result?: unknown; error?: unknown };

function errorText(error: unknown): string {
  if (!error) return 'unknown error';
  if (typeof error === 'string') return error;
  if (error instanceof Error) return error.message;
  const e = error as { message?: unknown };
  return typeof e.message === 'string' ? e.message : JSON.stringify(error);
}

async function suspendedReview(rt: Runtime, runId: string): Promise<ReviewSuspend> {
  const state = await rt.workflow.getWorkflowRunById(runId);
  if (!state) throw new Error(`run ${runId} not found`);
  const suspended = createWorkflowStateReader(state).getSuspendedStep();
  return ReviewSuspendSchema.parse(suspended?.suspendPayload);
}

async function toOutcome(rt: Runtime, runId: string, result: AnyResult): Promise<RunOutcome> {
  if (result.status === 'success') {
    return { status: 'done', runId, output: RunOutputSchema.parse(result.result) };
  }
  if (result.status === 'suspended') {
    return { status: 'suspended', runId, review: await suspendedReview(rt, runId) };
  }
  return failedOutcome(rt, runId, errorText(result.error) || `run ended with status ${result.status}`);
}

type StepState = { status?: string; payload?: unknown; output?: unknown };

async function runSteps(rt: Runtime, runId: string): Promise<Record<string, StepState>> {
  const state = await rt.workflow.getWorkflowRunById(runId);
  return (state?.steps ?? {}) as Record<string, StepState>;
}

/** A loop that used up its attempts: its gate step failed, and re-running the gate changes nothing. */
function cappedLoop(step: string | undefined, error: string): 'script' | 'voiceover' | 'shots' | null {
  if (step === 'script_result') return 'script';
  if (step === 'voiceover_result') return 'voiceover';
  if (step === 'shot' && /^\[qc_video\] shot \d+ failed after/.test(error)) return 'shots';
  return null;
}

async function hasUnconfirmed(rt: Runtime, runId: string): Promise<boolean> {
  return (await rt.jobs.listByRun(runId)).some((r) => r.status === 'unconfirmed');
}

async function failedOutcome(
  rt: Runtime,
  runId: string,
  error: string,
): Promise<Extract<RunOutcome, { status: 'failed' }>> {
  const step = failedStepId({ steps: await runSteps(rt, runId) });
  const next: NextStep =
    cappedLoop(step, error) || (await hasUnconfirmed(rt, runId))
      ? 'retry'
      : // Stage errors are verdicts on fixed input; everything else comes from the outside world.
        /^\[\w+\] /.test(error)
        ? 'none'
        : 'resume';
  return { status: 'failed', runId, error, next };
}

export async function startRun(rt: Runtime, idea: string, options: RunOptions): Promise<RunOutcome> {
  const settings = runSettingsFrom(rt.config, options, rt.providers.mode);
  const run = await rt.workflow.createRun();
  rt.logger.info('run started', { runId: run.runId, mode: rt.providers.mode });
  const result = (await run.start({ inputData: { idea, settings } })) as AnyResult;
  return toOutcome(rt, run.runId, result);
}

export async function runStatus(rt: Runtime, runId: string): Promise<string | undefined> {
  const state = await rt.workflow.getWorkflowRunById(runId);
  return state?.status;
}

/** Reads a run's end state without acting on it. `active` means running or interrupted. */
export async function peekRun(
  rt: Runtime,
  runId: string,
): Promise<RunOutcome | { status: 'active'; runId: string }> {
  const state = await rt.workflow.getWorkflowRunById(runId);
  if (!state) throw new InputError(`No run with ID ${runId} in ${rt.config.dbUrl}.`);
  if (state.status === 'success') return toOutcome(rt, runId, { status: 'success', result: state.result });
  if (state.status === 'suspended')
    return { status: 'suspended', runId, review: await suspendedReview(rt, runId) };
  if (state.status === 'failed') return failedOutcome(rt, runId, errorText(state.error));
  return { status: 'active', runId };
}

function isLeaseHeld(error: unknown): boolean {
  const e = error as { id?: string; message?: string };
  return (
    e?.id === 'WORKFLOW_RESTART_RUN_OWNED' || /still being executed by another process/.test(e?.message ?? '')
  );
}

/** The first top-level step that failed, for re-running a failed run from there. */
function failedStepId(state: { steps?: Record<string, { status?: string }> }): string | undefined {
  const entries = Object.entries(state.steps ?? {});
  return entries.find(([id, s]) => s?.status === 'failed' && !/[.[]/.test(id))?.[0];
}

/**
 * The input to re-enter a loop with. Attempt numbers keep counting up, because they are part of the
 * idempotency keys: an attempt that was paid for is replayed from its row, never bought again.
 */
async function loopInput(rt: Runtime, runId: string, step: string, newBudget: boolean) {
  const steps = await runSteps(rt, runId);
  if (step === 'script_result') {
    const s = ScriptLoopSchema.parse(steps.script_result?.payload);
    const maxAttempts = s.attempt + s.ctx.settings.caps.scriptMaxAttempts;
    return { step: 'script', inputData: { ...s, maxAttempts } };
  }
  if (step === 'voiceover_result') {
    const s = VoiceStateSchema.parse(steps.voiceover_result?.payload);
    const inputData = {
      ...s,
      round: s.round + 1,
      roundTries: 0,
      current: null,
      decision: 'pending',
      note: null,
    };
    return { step: 'voiceover-round', inputData };
  }
  if (step === 'shot') {
    // Every shot replays from its first attempt; stored results cost nothing. The budget is worked out
    // from the rows, so a later resume stays inside a budget that an earlier --retry gave.
    const shots = z.array(ShotStateSchema).parse(steps.plan_shots?.output);
    const rows = (await rt.jobs.listByRun(runId)).filter((r) => r.stage === 'video');
    const inputData = shots.map((s) => {
      const cap = s.ctx.settings.caps.videoMaxAttempts;
      const used = Math.max(0, ...rows.filter((r) => r.shot_index === s.shotIndex).map((r) => r.attempt));
      const budget = Math.max(1, Math.ceil(used / cap)) * cap;
      return { ...s, maxAttempts: budget + (newBudget ? cap : 0) };
    });
    return { step, inputData };
  }
  // A loop that failed partway continues from the input of its current round. Without it, timeTravel
  // would start from the previous step's output: a new first round, which forgets human decisions.
  if (step === 'script') return { step, inputData: ScriptLoopSchema.parse(steps.script?.payload) };
  if (step === 'voiceover-round') {
    return { step, inputData: VoiceStateSchema.parse(steps['voiceover-round']?.payload) };
  }
  return { step };
}

export async function resumeRun(
  rt: Runtime,
  runId: string,
  opts: { retry?: boolean; maxWaitMs?: number; onWait?: (msg: string) => void } = {},
): Promise<RunOutcome> {
  const state = await rt.workflow.getWorkflowRunById(runId);
  if (!state) throw new InputError(`No run with ID ${runId} in ${rt.config.dbUrl}.`);
  const run = await rt.workflow.createRun({ runId });
  switch (state.status) {
    case 'success':
      return toOutcome(rt, runId, { status: 'success', result: state.result });
    case 'suspended':
      return { status: 'suspended', runId, review: await suspendedReview(rt, runId) };
    case 'failed': {
      const step = failedStepId(state as { steps?: Record<string, { status?: string }> });
      const error = errorText(state.error);
      if (!step) return failedOutcome(rt, runId, error);
      const capped = cappedLoop(step, error) !== null;
      // Both cost money the user has not agreed to yet: new attempts, or a job that may exist already.
      if ((capped || (await hasUnconfirmed(rt, runId))) && !opts.retry)
        return failedOutcome(rt, runId, error);
      if (opts.retry) await rt.jobs.releaseUnconfirmed(runId);
      const target = await loopInput(rt, runId, step, capped);
      rt.logger.info(`resume: re-running the failed run from step "${target.step}"`, {
        runId,
        new_attempts: capped,
      });
      const result = (await run.timeTravel(target as Parameters<typeof run.timeTravel>[0])) as AnyResult;
      return toOutcome(rt, runId, result);
    }
    default: {
      // running / waiting: an interrupted run. restart() re-runs the interrupted step; paid jobs
      // with a stored request_id are polled, not resubmitted.
      const deadline = Date.now() + (opts.maxWaitMs ?? 30_000);
      let told = false;
      for (;;) {
        try {
          const result = (await run.restart()) as AnyResult;
          return toOutcome(rt, runId, result);
        } catch (error) {
          if (!isLeaseHeld(error) || Date.now() > deadline) {
            if (isLeaseHeld(error)) {
              throw new Error(
                `Run ${runId} is still owned by another process that renews its lease. ` +
                  'If it is still running, let it finish; if it was killed, try again in a few seconds.',
              );
            }
            throw error;
          }
          if (!told) {
            opts.onWait?.(
              'The run is still leased by the process that was running it. A killed process stops renewing ' +
                'the lease, which then expires within about 15 s. Waiting for it…',
            );
            told = true;
          }
          await sleep(1_000);
        }
      }
    }
  }
}

export async function reviewRun(rt: Runtime, runId: string, decision: ReviewResume): Promise<RunOutcome> {
  const state = await rt.workflow.getWorkflowRunById(runId);
  if (!state) throw new InputError(`No run with ID ${runId}.`);
  if (state.status !== 'suspended') {
    throw new InputError(`Run ${runId} is not waiting for review (status: ${state.status}).`);
  }
  const run = await rt.workflow.createRun({ runId });
  try {
    const result = (await run.resume({ resumeData: decision })) as AnyResult;
    return toOutcome(rt, runId, result);
  } catch (error) {
    return failedOutcome(rt, runId, errorMessage(error));
  }
}

/** Finished calls whose cost is missing from the totals because the model has no known price. */
export function unpricedCalls(rows: JobRow[]): number {
  return rows.filter((r) => r.status === 'done' && !r.reused_from && r.cost_usd === null).length;
}

export async function runCostUsd(rt: Runtime, runId: string): Promise<number> {
  const rows = await rt.jobs.listByRun(runId);
  return rows.reduce((sum, r) => sum + (r.reused_from ? 0 : (r.cost_usd ?? 0)), 0);
}
