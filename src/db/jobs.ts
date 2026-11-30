import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { type Db, nowIso } from './db.ts';

export const STAGES = ['script', 'tts', 'verify_audio', 'video'] as const;
export type JobStage = (typeof STAGES)[number];
export type ProviderKind = 'llm' | 'tts' | 'stt' | 'video';

/**
 * `not_submitted`: the submit (or LLM call) failed before any job existed; the same attempt may submit again.
 * `unconfirmed`: the reply to the submit was lost, so the job may exist; only `pnpm resume --retry` submits again.
 * `submitting`: row written, submit not confirmed yet (a crash here may leave a paid job we cannot see).
 * `submitted`: the provider returned a request_id; poll it, never resubmit.
 * `done`, `failed`, `expired`: final.
 */
export const JOB_STATUSES = [
  'submitting',
  'not_submitted',
  'unconfirmed',
  'submitted',
  'done',
  'failed',
  'expired',
] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];

export const JobRowSchema = z.object({
  id: z.string(),
  run_id: z.string(),
  stage: z.string(),
  shot_index: z.number().nullable(),
  attempt: z.number(),
  provider_kind: z.string(),
  model: z.string(),
  idempotency_key: z.string(),
  content_key: z.string(),
  request_id: z.string().nullable(),
  status: z.enum(JOB_STATUSES),
  input_json: z.string().nullable(),
  output_json: z.string().nullable(),
  error: z.string().nullable(),
  cost_usd: z.number().nullable(),
  latency_ms: z.number().nullable(),
  reused_from: z.string().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
});
export type JobRow = z.infer<typeof JobRowSchema>;

export type NewJob = {
  runId: string;
  stage: JobStage;
  shotIndex: number | null;
  attempt: number;
  providerKind: ProviderKind;
  model: string;
  idempotencyKey: string;
  contentKey: string;
  input: unknown;
};

function toRow(raw: Record<string, unknown>): JobRow {
  return JobRowSchema.parse({ ...raw });
}

export class JobsRepo {
  readonly db: Db;
  constructor(db: Db) {
    this.db = db;
  }

  async findByKey(idempotencyKey: string): Promise<JobRow | undefined> {
    const res = await this.db.execute({
      sql: 'SELECT * FROM generation_jobs WHERE idempotency_key = ?',
      args: [idempotencyKey],
    });
    const raw = res.rows[0];
    return raw ? toRow(raw as Record<string, unknown>) : undefined;
  }

  /** A finished job with the same output-affecting inputs, from any run (`--reuse-generations`). */
  async findReusable(contentKey: string): Promise<JobRow | undefined> {
    const res = await this.db.execute({
      sql: `SELECT * FROM generation_jobs WHERE content_key = ? AND status = 'done'
            ORDER BY created_at DESC LIMIT 1`,
      args: [contentKey],
    });
    const raw = res.rows[0];
    return raw ? toRow(raw as Record<string, unknown>) : undefined;
  }

  async insert(job: NewJob, status: JobStatus, extra: Partial<JobRow> = {}): Promise<JobRow> {
    const now = nowIso();
    const row: JobRow = {
      id: randomUUID(),
      run_id: job.runId,
      stage: job.stage,
      shot_index: job.shotIndex,
      attempt: job.attempt,
      provider_kind: job.providerKind,
      model: job.model,
      idempotency_key: job.idempotencyKey,
      content_key: job.contentKey,
      request_id: null,
      status,
      input_json: JSON.stringify(job.input ?? null),
      output_json: null,
      error: null,
      cost_usd: null,
      latency_ms: null,
      reused_from: null,
      created_at: now,
      updated_at: now,
      ...extra,
    };
    await this.db.execute({
      sql: `INSERT INTO generation_jobs (id, run_id, stage, shot_index, attempt, provider_kind, model,
              idempotency_key, content_key, request_id, status, input_json, output_json, error, cost_usd,
              latency_ms, reused_from, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      args: [
        row.id,
        row.run_id,
        row.stage,
        row.shot_index,
        row.attempt,
        row.provider_kind,
        row.model,
        row.idempotency_key,
        row.content_key,
        row.request_id,
        row.status,
        row.input_json,
        row.output_json,
        row.error,
        row.cost_usd,
        row.latency_ms,
        row.reused_from,
        row.created_at,
        row.updated_at,
      ],
    });
    return row;
  }

  async update(
    id: string,
    patch: Partial<
      Pick<JobRow, 'request_id' | 'status' | 'output_json' | 'error' | 'cost_usd' | 'latency_ms'>
    >,
  ): Promise<void> {
    const entries = Object.entries(patch).filter(([, v]) => v !== undefined);
    if (entries.length === 0) return;
    const sets = entries.map(([k]) => `${k} = ?`).join(', ');
    await this.db.execute({
      sql: `UPDATE generation_jobs SET ${sets}, updated_at = ? WHERE id = ?`,
      args: [...entries.map(([, v]) => v as string | number | null), nowIso(), id],
    });
  }

  async listByRun(runId: string): Promise<JobRow[]> {
    const res = await this.db.execute({
      sql: 'SELECT * FROM generation_jobs WHERE run_id = ? ORDER BY created_at, attempt',
      args: [runId],
    });
    return res.rows.map((r) => toRow(r as Record<string, unknown>));
  }

  /** The user accepted that an unconfirmed job may exist: its attempt may submit again. Keeps the note. */
  async releaseUnconfirmed(runId: string): Promise<void> {
    await this.db.execute({
      sql: `UPDATE generation_jobs SET status = 'not_submitted', updated_at = ?
            WHERE run_id = ? AND status = 'unconfirmed'`,
      args: [nowIso(), runId],
    });
  }

  /** Sum of recorded cost estimates, optionally since an ISO timestamp. */
  async totalCost(sinceIso?: string): Promise<number> {
    const res = await this.db.execute({
      sql: `SELECT COALESCE(SUM(cost_usd), 0) AS total FROM generation_jobs
            WHERE reused_from IS NULL ${sinceIso ? 'AND created_at >= ?' : ''}`,
      args: sinceIso ? [sinceIso] : [],
    });
    return Number(res.rows[0]?.total ?? 0);
  }
}
