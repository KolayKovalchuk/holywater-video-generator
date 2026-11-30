import { createWorkflowStateReader } from '@mastra/core/workflows';
import { type RunOptions, runSettingsFrom } from '../config/config.ts';
import { errorMessage, InputError } from '../core/errors.ts';
import { sleep } from '../core/time.ts';
import type { Runtime } from './runtime.ts';
import {
  type ReviewResume,
  type ReviewSuspend,
  ReviewSuspendSchema,
  type RunOutput,
  RunOutputSchema,
} from './schemas.ts';

/**
 * The three end states of a run (done, failed, suspended for review) and the operations the CLI
 * and the evals use: start, resume (restart an interrupted run, or re-run a failed one from the
 * failed step), and review (resume a suspended voiceover review).
 */

export type RunOutcome =
  | { status: 'done'; runId: string; output: RunOutput }
  | { status: 'failed'; runId: string; error: string }
  | { status: 'suspended'; runId: string; review: ReviewSuspend };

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
  return {
    status: 'failed',
    runId,
    error: errorText(result.error) || `run ended with status ${result.status}`,
  };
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
  if (state.status === 'failed') return { status: 'failed', runId, error: errorText(state.error) };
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

export async function resumeRun(
  rt: Runtime,
  runId: string,
  opts: { maxWaitMs?: number; onWait?: (msg: string) => void } = {},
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
      if (!step) return toOutcome(rt, runId, { status: 'failed', error: state.error });
      rt.logger.info(`resume: re-running the failed run from step "${step}"`, { runId });
      const result = (await run.timeTravel({ step } as Parameters<typeof run.timeTravel>[0])) as AnyResult;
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
    return { status: 'failed', runId, error: errorMessage(error) };
  }
}

export async function runCostUsd(rt: Runtime, runId: string): Promise<number> {
  const rows = await rt.jobs.listByRun(runId);
  return rows.reduce((sum, r) => sum + (r.reused_from ? 0 : (r.cost_usd ?? 0)), 0);
}
