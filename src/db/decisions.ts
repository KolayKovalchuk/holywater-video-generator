import { z } from 'zod';
import { type Db, nowIso } from './db.ts';

/** Who decided on a voiceover take, and what (ADR 0009). */
export type DecidedBy = 'stt' | 'human';
export type Decision = 'pass' | 'mismatch' | 'approve' | 'regenerate' | 'fail';

export const DecisionRowSchema = z.object({
  id: z.number(),
  run_id: z.string(),
  take_attempt: z.number(),
  decided_by: z.enum(['stt', 'human']),
  decision: z.enum(['pass', 'mismatch', 'approve', 'regenerate', 'fail']),
  diff_json: z.string().nullable(),
  note: z.string().nullable(),
  created_at: z.string(),
});
export type DecisionRow = z.infer<typeof DecisionRowSchema>;

export class DecisionsRepo {
  readonly db: Db;
  constructor(db: Db) {
    this.db = db;
  }

  /**
   * Idempotent per (run, take, decider, decision): a step that re-runs after a crash
   * does not record the same verdict twice.
   */
  async record(input: {
    runId: string;
    takeAttempt: number;
    decidedBy: DecidedBy;
    decision: Decision;
    diff?: unknown;
    note?: string | undefined;
  }): Promise<void> {
    const existing = await this.db.execute({
      sql: `SELECT id FROM verify_decisions WHERE run_id = ? AND take_attempt = ? AND decided_by = ?
            AND decision = ? AND COALESCE(note, '') = ?`,
      args: [input.runId, input.takeAttempt, input.decidedBy, input.decision, input.note ?? ''],
    });
    if (existing.rows.length > 0) return;
    await this.db.execute({
      sql: `INSERT INTO verify_decisions (run_id, take_attempt, decided_by, decision, diff_json, note, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?)`,
      args: [
        input.runId,
        input.takeAttempt,
        input.decidedBy,
        input.decision,
        input.diff === undefined ? null : JSON.stringify(input.diff),
        input.note ?? null,
        nowIso(),
      ],
    });
  }

  async listByRun(runId: string): Promise<DecisionRow[]> {
    const res = await this.db.execute({
      sql: 'SELECT * FROM verify_decisions WHERE run_id = ? ORDER BY id',
      args: [runId],
    });
    return res.rows.map((r) => DecisionRowSchema.parse({ ...(r as Record<string, unknown>) }));
  }

  async listAll(): Promise<DecisionRow[]> {
    const res = await this.db.execute('SELECT * FROM verify_decisions ORDER BY id');
    return res.rows.map((r) => DecisionRowSchema.parse({ ...(r as Record<string, unknown>) }));
  }
}
