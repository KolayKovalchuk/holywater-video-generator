import type { JobRow } from '../db/jobs.ts';
import { peekRun, unpricedCalls } from '../workflow/runs.ts';
import type { Runtime } from '../workflow/runtime.ts';

/**
 * Eval metrics, computed from generation_jobs, verify_decisions and the Mastra snapshots: the
 * report stores only run IDs, so every number traces back to the database.
 */

export type StageStats = { attempts: number; failed: number; costUsd: number; latencyMs: number };

export type RunMetrics = {
  id: string;
  runId: string;
  status: 'done' | 'failed' | 'suspended' | 'active' | 'script-done';
  error: string | null;
  /** Did the spoken-line regex give the expected line? */
  lineOk: boolean | null;
  /** STT matched a take (false: no take matched within the cap). null: the run never reached verify. */
  verbatimPass: boolean | null;
  label: string | null;
  ttsTakes: number;
  videoTries: number;
  shotCount: number | null;
  durationS: number | null;
  lengthPass: boolean | null;
  scriptFirstTry: boolean | null;
  scriptAttempts: number;
  costUsd: number;
  /** Finished calls with no known price: they are not in costUsd. */
  unpricedCalls: number;
  wallMs: number | null;
  stages: Record<string, StageStats>;
  /** The shared description and shot prompts the LLM wrote (for reading side by side). */
  script: { characterAndSetting: string; shots: string[] } | null;
};

const STAGES = ['script', 'tts', 'verify_audio', 'video'] as const;

function stageStats(rows: JobRow[], stage: string): StageStats {
  const r = rows.filter((x) => x.stage === stage);
  return {
    attempts: r.length,
    failed: r.filter((x) => x.status === 'failed' || x.status === 'expired').length,
    costUsd: r.reduce((s, x) => s + (x.reused_from ? 0 : (x.cost_usd ?? 0)), 0),
    latencyMs: r.reduce((s, x) => s + (x.latency_ms ?? 0), 0),
  };
}

export type EvalKind = 'full' | 'script';

export async function runMetrics(
  rt: Runtime,
  entry: { id: string; runId: string; expectedLine?: string; wallMs?: number | null },
  kind: EvalKind = 'full',
): Promise<RunMetrics> {
  const rows = await rt.jobs.listByRun(entry.runId);
  const decisions = await rt.decisions.listByRun(entry.runId);
  const state =
    kind === 'full'
      ? await rt.workflow.getWorkflowRunById(entry.runId)
      : await rt.scriptWorkflow.getWorkflowRunById(entry.runId);
  const outcome =
    kind === 'full'
      ? await peekRun(rt, entry.runId)
      : state?.status === 'success'
        ? ({ status: 'script-done' } as const)
        : state?.status === 'failed'
          ? ({
              status: 'failed',
              error: String((state.error as { message?: string })?.message ?? state.error),
            } as const)
          : ({ status: 'active' } as const);
  const steps = (state?.steps ?? {}) as Record<string, { status?: string; output?: unknown }>;
  const parsed = steps.parse_line?.output as { parsed?: { line?: string } } | undefined;
  const scriptOut = steps.script_result?.output as
    | { script?: { characterAndSetting: string; shots: { prompt: string }[] } }
    | undefined;

  const stages = Object.fromEntries(STAGES.map((s) => [s, stageStats(rows, s)])) as Record<
    string,
    StageStats
  >;
  const sttVerdicts = decisions.filter((d) => d.decided_by === 'stt');
  const verbatimPass = sttVerdicts.length === 0 ? null : sttVerdicts.some((d) => d.decision === 'pass');
  const done = outcome.status === 'done' ? outcome.output : null;
  const lengthCheck = done?.checks.find((c) => c.name.startsWith('length'));
  const scriptRows = rows.filter((r) => r.stage === 'script');

  return {
    id: entry.id,
    runId: entry.runId,
    status: outcome.status,
    error: outcome.status === 'failed' ? outcome.error : null,
    lineOk:
      entry.expectedLine === undefined || !parsed?.parsed?.line
        ? null
        : parsed.parsed.line === entry.expectedLine,
    verbatimPass,
    label: done?.label ?? null,
    ttsTakes: stages.tts!.attempts,
    videoTries: stages.video!.attempts,
    shotCount: done?.shotCount ?? null,
    durationS: done?.durationS ?? null,
    lengthPass: lengthCheck ? lengthCheck.ok : null,
    scriptFirstTry: scriptRows.length === 0 ? null : scriptRows[0]?.status === 'done' && Boolean(scriptOut),
    scriptAttempts: scriptRows.length,
    costUsd: Object.values(stages).reduce((s, x) => s + x.costUsd, 0),
    unpricedCalls: unpricedCalls(rows),
    wallMs: entry.wallMs ?? null,
    stages,
    script: scriptOut?.script
      ? {
          characterAndSetting: scriptOut.script.characterAndSetting,
          shots: scriptOut.script.shots.map((s) => s.prompt),
        }
      : null,
  };
}

/** Share of human reviews that approved the take: the measured STT false-failure rate (ADR 0009). */
export async function sttFalseFailureRate(rt: Runtime): Promise<{ reviews: number; approved: number }> {
  const human = (await rt.decisions.listAll()).filter(
    (d) => d.decided_by === 'human' && d.decision !== 'regenerate',
  );
  return { reviews: human.length, approved: human.filter((d) => d.decision === 'approve').length };
}
